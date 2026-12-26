//! `it actions --id <page> --follow`: prints each action that waits on one page and each one that
//! comes after, once, as a line of JSON each, until it is stopped. It only reads: nothing is taken,
//! held or answered by it, so whatever else delivers the person's actions goes on as it would.
//!
//! The page's waiting actions are read a bounded page at a time and watched after a place
//! (`live.rs`), moving on past each page that comes back full, so that a new one is printed as soon
//! as It has it, however many older ones wait. Only what stands after the last one printed is
//! printed, so nothing need be remembered but that place. An It of an earlier version gives the
//! oldest 50 instead, whole each time, of which each that was printed is remembered.

use crate::actions::printed;
use crate::call::{Kind, call};
use crate::commands::{OLDER, Run, Said, UPDATE, aside, paged};
use crate::home::Home;
use crate::js::{Making, Value, text};
use crate::live::{self, Heard};
use crate::maps::Set;
use crate::problem::{Problem, Tried};
use crate::sys;
use std::cmp::Ordering;
use std::sync::Arc;
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

/// How long a watch that could not ask It whether it still reads this way waits before it asks again, at the least and at the most.
const ASK_AGAIN: [Duration; 2] = [Duration::from_secs(5), Duration::from_secs(60)];

/// Where an action stands among those of its page (`ActionPlace` in the protocol): from the start,
/// first those kept from before actions were numbered, by when they were made and then by id.
#[derive(Clone, Debug, PartialEq, PartialOrd)]
enum Spot {
    Start,
    Old(f64, String),
    Numbered(f64),
}
/// The page's own record that a cursor names, and the place on it. "0" by itself is the start of whatever page there is.
fn spot(cursor: &str) -> Option<(Option<String>, Spot)> {
    if cursor == "0" {
        return Some((None, Spot::Start));
    }
    let (page, rest) = cursor.split_once('.')?;
    let id = |s: &str| (1..=64).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"_;-".contains(&c));
    let at = match rest.strip_prefix('o').and_then(|old| old.split_once(':')) {
        Some((at, of)) => Spot::Old(at.parse().ok().filter(|_| at.bytes().all(|c| c.is_ascii_digit() || c == b'.') && id(of))?, of.into()),
        None if rest == "0" => Spot::Start,
        None => Spot::Numbered(rest.parse().ok().filter(|_| rest.len() <= 16 && !rest.starts_with('0') && rest.bytes().all(|c| c.is_ascii_digit()))?),
    };
    id(page).then(|| (Some(page.into()), at))
}

enum Came {
    /// From the watch with this number.
    Live(u32, Heard),
    Signal,
}

pub fn actions(r: &Run, slug: &str, after: Option<&str>) -> Tried<Said> {
    let ask = |after: Option<&str>| {
        let mut args = Making::new();
        args.maybe("after", after.map(text).as_ref());
        args.put("slug", text(slug));
        args.done()
    };
    call(&r.home, Kind::Query, "artifacts:get", ask(None))?;
    let place = crate::place::Place::find(&r.home)?;
    // After which cursor the page is watched and what place that is, or, with none, the older read
    let mut start = None;
    if paged(&r.home, &place)? {
        // Where It says these begin, which names the page's record: a watch from there is refused if the page is made again
        let first = call(&r.home, Kind::Query, "delivery:waitingPage", ask(after))?;
        let from = first.get("from").and_then(Value::str).and_then(|from| Some((from.to_string(), spot(from)?)));
        start = Some(from.ok_or_else(|| Problem::error("It gave no place among the actions on the page to begin from."))?);
    } else if after.is_some() {
        return Err(Problem::new(format!("{OLDER}, and cannot follow the actions on a page from a cursor {UPDATE}."), "invalid", None));
    } else {
        aside(&format!(
            "{OLDER}, which tells it only the oldest 50 actions waiting on a page: while 50 wait unanswered, newer ones are not printed here {UPDATE}."
        ));
    }
    let (start, mut last) = start.unzip();
    let mut seen = Set::default();

    let (says, hears) = channel();
    let signal = says.clone();
    sys::told_to_end(move || drop(signal.send(Came::Signal)));
    let home = Arc::new(Home::at(r.home.folder()));
    let watch = |n: u32, after: Option<&str>| {
        let (name, says) = (if after.is_some() { "delivery:waitingPage" } else { "delivery:waiting" }, says.clone());
        live::open(home.clone(), vec![(name, ask(after))], move |heard| drop(says.send(Came::Live(n, heard))))
    };
    let (mut n, mut _live) = (0, watch(0, start.as_deref()));
    let ended = |p: Problem| match p.is(&["error", "unavailable", "timeout"]) {
        true => Problem::new([format!("The stream of actions on {slug} ended: ").as_bytes(), &p.message].concat(), "offline", None),
        false => p,
    };
    // The cursor the watch is to move on to, when It is to be asked for that, and how long after that again
    let mut on: Option<(String, Instant, Duration)> = None;
    loop {
        let came = match &on {
            Some((_, at, _)) => hears.recv_timeout(at.saturating_duration_since(Instant::now())).ok(),
            None => hears.recv().ok(),
        };
        let page = match came {
            Some(Came::Signal) => return Ok(Said { value: None, lines: Vec::new() }),
            Some(Came::Live(_, Heard::Refused(p))) => return Err(ended(p)),
            Some(Came::Live(of, Heard::Answer(_, page))) => (of, page),
            None => {
                let Some((cursor, _, wait)) = on.take() else { continue };
                match paged(&r.home, &place) {
                    Ok(true) => {
                        n += 1;
                        _live = watch(n, Some(&cursor));
                    }
                    Ok(false) => {
                        return Err(Problem::new(
                            "The It this machine asks no longer reads a page's actions a page at a time: its functions are of an earlier version now. Start the watch again.",
                            "unavailable",
                            None,
                        ));
                    }
                    // It could not be asked: the watch that there is goes on
                    Err(_) => on = Some((cursor, Instant::now() + wait, (wait * 2).min(ASK_AGAIN[1]))),
                }
                continue;
            }
        };
        let (of, page) = page;
        let actions = page.get("actions").unwrap_or(&page).list().unwrap_or_default();
        for action in actions {
            match &mut last {
                Some((record, last)) => {
                    let (on, at) = action
                        .get("cursor")
                        .and_then(Value::str)
                        .and_then(spot)
                        .ok_or_else(|| ended(Problem::error("It gave an action no place among the actions on its page.")))?;
                    if record.is_some() && on != *record {
                        return Err(Problem::new(
                            format!(
                                "The page {slug} that this was following was deleted, and another made under its id. Start again without --after to follow the new one."
                            ),
                            "conflict",
                            None,
                        ));
                    }
                    if at.partial_cmp(last) != Some(Ordering::Greater) {
                        continue;
                    }
                    *last = at;
                }
                None if !seen.insert(action.get("id").map(Value::json)) => continue,
                None => {}
            }
            if !sys::print(1, &[printed(action).json(), b"\n".to_vec()].concat()) {
                return Err(Problem::new("An action could not be written to the output.", "output_failed", None));
            }
        }
        // A full page: what comes after it is watched next, once It has said that it still has this read
        if of == n
            && page.get("more").is_some_and(Value::truthy)
            && let Some(cursor) = actions.last().and_then(|a| a.get("cursor")?.str())
        {
            on = Some((cursor.into(), Instant::now(), ASK_AGAIN[0]));
        }
    }
}

#[cfg(test)]
#[test]
fn places_stand_in_the_order_the_protocol_gives_them() {
    let at = |cursor| spot(cursor).unwrap().1;
    assert_eq!((spot("0"), spot("p.0")), (Some((None, Spot::Start)), Some((Some("p".into()), Spot::Start))));
    let ordered = ["0", "p.o12.5:a", "p.o12.5:b", "p.o100:a", "p.9", "p.10"];
    assert!(ordered.windows(2).all(|two| at(two[0]) < at(two[1])));
    assert!(["p", "", "00", ".1", "p.", "p.01", "p.-1", "p.o1", "p.ox:a", "p q.1", "p.1.5"].iter().all(|odd| spot(odd).is_none()));
}
