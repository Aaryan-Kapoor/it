//! Displays: bringing a page up on one, sending a notification to one, and what is said of where
//! either went.

use crate::args::Args;
use crate::call::{Kind, call};
use crate::carried::{TAKES_NOTIFY_BY_ID, TAKES_NOTIFY_EVERYWHERE, TAKES_SHOW_BY_ID, TAKES_SHOW_EVERYWHERE};
use crate::commands::Run;
use crate::home::Home;
use crate::js::{self, Making, Value, object, text};
use crate::place::Place;
use crate::problem::{Problem, Tried};
use crate::session::{self, Asking};
use crate::{notes, token, usage};
use std::sync::OnceLock;

/// Where a command was told to show or send something. Only one way of saying it, and none of them empty.
pub enum Where {
    InUse,
    Named(String),
    ById(String),
    Everywhere,
}
/// What is done on a display: a page shown, or a notification sent. The later forms of its call are named for each.
#[derive(Clone, Copy, PartialEq)]
pub enum What {
    Show,
    Notify,
}
impl Where {
    pub fn of(a: &Args) -> Tried<Where> {
        let (name, id, every) = (a.text("on"), a.text("on-id"), a.on("everywhere"));
        if [name.is_some(), id.is_some(), every].into_iter().filter(|g| *g).count() > 1 {
            return Err(Problem::new(
                "A display is named with --on or with --on-id, and every display is asked for with --everywhere: give only one of them.",
                "invalid",
                Some("`it displays` lists each display with its name and its id."),
            ));
        }
        let full = |v: &str, message: &str| if v.trim_matches(js::space).is_empty() { Err(Problem::new(message, "invalid", None)) } else { Ok(()) };
        Ok(match (name, id) {
            (Some(name), _) => {
                full(name, "--on needs the name of a display.")?;
                Where::Named(name.into())
            }
            (_, Some(id)) => {
                full(id, "--on-id needs the id of a display.")?;
                Where::ById(id.trim_matches(js::space).into())
            }
            _ if every => Where::Everywhere,
            _ => Where::InUse,
        })
    }
    /// Whether the It that is asked takes this way of naming a display, asked before anything is
    /// sent or published. False only of `--everywhere`, on its word that it does not: every
    /// display is then asked for with none named, which on such an It is every display.
    pub fn taken(&self, home: &Home, what: What) -> Tried<bool> {
        let form = match (self, what) {
            (Where::ById(_), What::Show) => TAKES_SHOW_BY_ID,
            (Where::ById(_), What::Notify) => TAKES_NOTIFY_BY_ID,
            (Where::Everywhere, What::Show) => TAKES_SHOW_EVERYWHERE,
            (Where::Everywhere, What::Notify) => TAKES_NOTIFY_EVERYWHERE,
            _ => return Ok(true),
        };
        // One command names one place for one thing, and asks once
        static SAID: OnceLock<Option<bool>> = OnceLock::new();
        let place = Place::find(home)?;
        match (*SAID.get_or_init(|| token::takes(&place, form)), self) {
            (Some(true), _) => Ok(true),
            (Some(false), Where::Everywhere) => Ok(false),
            // An id was given to reach that display and no other, so it is never asked for by a name instead
            (Some(false), _) => Err(Problem::new(
                "The It this machine reaches is of an earlier version, and cannot be asked for a display by its id.",
                "invalid",
                Some("Name the display with --on \"<name>\" instead, or update It. `it status` says which version it is."),
            )),
            (None, _) => Err(Problem::new(
                "It could not be asked whether it takes this, so nothing was sent and nothing was published.",
                "offline",
                Some("Check that It is running and can be reached (`it status`), then try again."),
            )),
        }
    }
}

/// A name that a person or an agent chose, as it stands in a sentence: in quotation marks that nothing in it can close.
fn named(name: &Value) -> String {
    match name {
        Value::Text(_) => String::from_utf8_lossy(&name.json()).into_owned(),
        _ => "undefined".into(),
    }
}
pub fn joined(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [most @ .., last] => format!("{} and {last}", most.join(", ")),
    }
}

/// Asks for something on a display, and gives what the backend said, with `older` where every display was asked for in the old way.
fn on_display(home: &Home, at: &Where, what: What, function: &str, mut args: Making) -> Tried<Value> {
    let taken = at.taken(home, what)?;
    match at {
        Where::Named(name) => args.put("display", text(name)),
        Where::ById(id) => args.put("displayId", text(id)),
        Where::Everywhere if taken => args.put("everywhere", Value::Bool(true)),
        _ => {}
    }
    let said = call(home, Kind::Mutation, function, args.done()).map_err(|p| nowhere(home, at, p))?;
    let mut out = Making::new();
    out.all(&said);
    if !taken {
        out.put("older", Value::Bool(true));
    }
    Ok(out.done())
}
/// Shows a page. Where the one display named shows nothing, that is a refusal: an agent that asked
/// for that display gets no answer that reads as success.
pub fn show(home: &Home, slug: &str, at: &Where, mine: Option<&Asking>, agent: bool) -> Tried<Value> {
    let mut args = Making::new();
    args.put("slug", text(slug));
    args.maybe("session", mine.map(Asking::value).as_ref());
    args.maybe("agent", mine.filter(|_| agent).map(|m| text(&m.harness)).as_ref());
    let shown = on_display(home, at, What::Show, "displays:show", args)?;
    if shown.get("displays").and_then(Value::list).is_none() {
        return Err(crate::problem::odd());
    }
    match not_taken(home, at, &shown) {
        Some(problem) => Err(problem),
        None => Ok(shown),
    }
}

/// The displays there are, as far as It says.
fn displays(home: &Home) -> Option<Vec<Value>> {
    match call(home, Kind::Query, "displays:list", object([])) {
        Ok(Value::List(all)) => Some(all),
        _ => None,
    }
}
fn no_display(home: &Home) -> String {
    let site = Place::find(home).map_or("the site".into(), |p| p.opened());
    format!(
        "No display is paired yet, so there is nowhere to show it. If you are an agent, run `it site` yourself: it opens {site} in a browser on this machine where it can and pairs that browser, and prints the link to give the user. Other displays are added from there."
    )
}
/// The backend says only that no display takes it, and why: which was asked for, and which there are, is said here.
fn nowhere(home: &Home, at: &Where, p: Problem) -> Problem {
    let (id, name) = match at {
        Where::ById(id) => (Some(id.as_str()), None),
        Where::Named(name) => (None, Some(name.as_str())),
        _ => (None, None),
    };
    let is = |d: &Value, key: &str| d.get(key).and_then(Value::str).unwrap_or_default().to_string();
    let of = |d: &Value| format!("{} ({})", named(d.get("name").unwrap_or(&Value::Null)), is(d, "id"));
    match p.code.as_str() {
        "agents_off" | "not_paired" => refused(home, at, &p.code, "Nothing was sent.", "send it to", String::new()),
        "shared_name" => {
            let which = id.map_or_else(|| named(&text(name.unwrap_or_default())), |id| format!("The display {}", named(&text(id))));
            let wanted = name.unwrap_or_default().trim_matches(js::space).to_lowercase();
            let ids: Vec<String> = displays(home).unwrap_or_default().iter().filter(|d| is(d, "name").to_lowercase() == wanted).map(of).collect();
            let hint = if ids.is_empty() { ". `it displays` lists the ids.".into() } else { format!(": {}", joined(&ids)) };
            Problem::new(
                format!("More than one display is called {which}, so it is not clear which one is meant. Nothing was sent."),
                "conflict",
                Some(&format!("Send it to one of them by its id, with --on-id <id>{hint}")),
            )
        }
        // None was named, and none can take it: each display, with why, as far as It says
        "nowhere" => {
            let all = displays(home);
            let no = Some(&Value::Bool(false));
            let why = |d: &Value| if d.get("paired") == no { Some("is not paired any more") } else { (d.get("agents") == no).then_some("is closed to agents") };
            let each: Vec<String> =
                all.iter().flatten().filter_map(|d| why(d).map(|w| format!("{} {w}", named(d.get("name").unwrap_or(&Value::Null))))).collect();
            let hint = if all.as_ref().is_some_and(Vec::is_empty) { Some(no_display(home)) } else { (!each.is_empty()).then(|| format!("{}.", joined(&each))) };
            Problem::new("No display can take it now, so nothing was sent.", "nowhere", hint.as_deref())
        }
        "no_such_display" => {
            let all = displays(home)
                .unwrap_or_default()
                .iter()
                .map(|d| if id.is_some() { of(d) } else { named(d.get("name").unwrap_or(&Value::Null)) })
                .collect::<Vec<_>>()
                .join(", ");
            let said = match id {
                Some(id) => format!("No display has the id {}.", named(&text(id))),
                None => format!("No display is called {}.", named(&text(name.unwrap_or_default()))),
            };
            // "all" is the name of a display like any other: every display is asked for in its own way
            let every = if name.is_some_and(|n| n.trim_matches(js::space).to_lowercase() == "all") {
                " To ask every display, use --everywhere in place of --on."
            } else {
                ""
            };
            let hint = if all.is_empty() { no_display(home) } else { format!("Displays: {all}{}", if every.is_empty() { "" } else { "." }) };
            Problem::new(said, "not_found", Some(&format!("{hint}{every}")))
        }
        _ => p,
    }
}

fn list<'a>(shown: &'a Value, key: &str) -> &'a [Value] {
    shown.get(key).and_then(Value::list).unwrap_or_default()
}
/// Whether an address is a link to a page: at some place, a page's path.
pub fn is_link(said: &str) -> bool {
    let rest = said.strip_prefix("http://").or(said.strip_prefix("https://"));
    rest.and_then(|r| r.find(['/', '?', '#']).map(|at| (at, &r[at..]))).is_some_and(|(at, path)| at > 0 && path.starts_with("/p/"))
}
/// An address of the backend's, as this machine reaches it.
pub fn through(home: &Home, address: &str) -> String {
    Place::find(home).map_or(address.into(), |p| p.through(address))
}
/// The page's address to give the person: the link at the place chosen for links, or the site's own, with why it is not the first.
pub fn address(home: &Home, shown: &Value) -> (Option<Value>, Option<String>) {
    let link = shown.get("link").filter(|l| l.str().is_some_and(|l| l.starts_with("http://") && is_link(l)));
    // The site's own address is said as this machine reaches it
    let own = shown.get("url").and_then(Value::str).map(|u| text(through(home, u)));
    let url = link.or(own.as_ref());
    let note = shown.given("unlinked").filter(|_| link.is_none() && url.is_some()).map(unlinked);
    (url.filter(|u| u.truthy()).cloned(), note)
}
/// What the agent is told where the owner chose another place for links and It cannot be reached there.
pub fn unlinked(unlinked: &Value) -> String {
    let place = match unlinked.get("to").and_then(Value::str) {
        Some("tailnet") => "It’s name on the tailnet",
        Some("network") => "It’s address on the network",
        _ => "another address",
    };
    let why = match unlinked.get("why").and_then(Value::str) {
        Some("off") => ": it answers only the machine it runs on",
        Some("no_tailnet") => ": that machine is on no tailnet",
        Some("no_name") => ": Tailscale does not say the machine’s name there",
        Some("kept_to_tailnet") => ": it is kept to the tailnet",
        Some("no_address") => ": that machine has no address on a network just now",
        _ => "",
    };
    format!(
        "Links are set to be at {place}, and It cannot be reached there now{why}. So this url is the one this machine reaches It by. Tell the user that when you give it."
    )
}

/// What is said where the one display named shows nothing now. Nothing where the page is shown, or no display was named.
fn not_taken(home: &Home, at: &Where, shown: &Value) -> Option<Problem> {
    let reason = list(shown, "notShown").first()?.get("reason")?.str().filter(|r| ["agents_off", "not_paired", "locked"].contains(r))?;
    if !list(shown, "displays").is_empty() || !matches!(at, Where::Named(_) | Where::ById(_)) {
        return None;
    }
    let link = match address(home, shown) {
        (Some(url), note) => format!(" Or give the user its link: {}{}", url.str().unwrap_or_default(), note.map(|n| format!(" {n}")).unwrap_or_default()),
        _ => String::new(),
    };
    Some(refused(home, at, reason, "It was shown nowhere.", "show it on", link))
}
/// What is said where the one display named takes nothing from agents now, alike for a page and a notification.
fn refused(home: &Home, at: &Where, reason: &str, nothing: &str, instead: &str, link: String) -> Problem {
    let said = match at {
        Where::ById(id) => {
            let all = displays(home).unwrap_or_default();
            let of = all.iter().find(|d| d.get("id").and_then(Value::text) == Some(id.as_bytes())).and_then(|d| d.get("name")).filter(|n| n.truthy());
            of.map_or_else(|| format!("the display {}", named(&text(id))), |n| format!("the display {} ({id})", named(n)))
        }
        Where::Named(name) => named(&text(name)),
        _ => named(&text("")),
    };
    // At the head of a sentence, and in the middle of one
    let which = said.strip_prefix('t').map_or(said.clone(), |rest| format!("T{rest}"));
    let instead = format!("Leave out --on and --on-id to {instead} the display in use.{link}");
    match reason {
        "locked" => Problem::new(
            format!("{which} is locked to another page by the user, and keeps to it. {nothing}"),
            "locked",
            Some(&format!(
                "Only the user can unlock it, on that display or on the site under Displays: if the page belongs there, ask them to, and do not try another way. {instead}"
            )),
        ),
        "agents_off" => Problem::new(
            format!("Agents may not use {said}: the user turned that off for it, on the display itself or on the site under Displays. {nothing}"),
            "agents_off",
            Some(&format!("{instead} Only the user can let agents use that display again.")),
        ),
        _ => Problem::new(
            format!("{which} is not paired any more, and takes nothing until its browser is paired again. {nothing}"),
            "not_paired",
            Some(&instead),
        ),
    }
}

/// Adds what is printed of where a page was shown.
pub fn shown_as(home: &Home, shown: &Value, out: &mut Making) -> Option<String> {
    let (displays, kept_from) = (list(shown, "displays"), list(shown, "notShown"));
    let of = |reason: &str| {
        kept_from
            .iter()
            .filter(|d| d.get("reason").and_then(Value::str) == Some(reason))
            .map(|d| named(d.get("display").unwrap_or(&Value::Null)))
            .collect::<Vec<_>>()
    };
    let mut said: Vec<String> = Vec::new();
    let url = shown.get("url").is_some_and(Value::truthy);
    if let (Some(chosen), Some(first)) = (shown.get("chosen").filter(|c| c.truthy()), displays.first()) {
        let first = named(first);
        said.push(if chosen.str() == Some("open") {
            format!("No display was named, so it is shown on {first} alone: the most recently used unlocked display with It’s site open.")
        } else {
            format!(
                "No display was named and no unlocked display has It’s site open now, so it was sent to {first} alone, the most recently used unlocked display. A display whose site is closed brings the page up only when its site is next opened in that browser, so the user needs the link to see it now{}.",
                if url { ": give them `url` in the chat" } else { "" }
            )
        });
        said.push(
            "To show it elsewhere, run this again with `--on \"<display>\"` or `--on-id <id>`, or with `--everywhere` for every display agents may use.".into(),
        );
    } else {
        if shown.get("older").is_some() {
            said.push(older("shows the page"));
        }
        let (ended, off, kept) = (of("not_paired"), of("agents_off"), of("locked"));
        if !ended.is_empty() {
            let [is, its, it, shows, until] = if ended.len() == 1 {
                ["is", "its browser", "it", "shows", "that browser is"]
            } else {
                ["are", "their browsers", "they", "show", "those browsers are"]
            };
            said.push(format!(
                "{} {is} not paired any more: the pairing of {its} was ended, and {it} {shows} nothing until {until} paired again. On the machine It runs on, `it site` pairs the browser there. Another screen is paired from the site, under Displays, with “Add a display”.",
                joined(&ended)
            ));
        }
        if !off.is_empty() {
            said.push(format!(
                "Agents may not use {}: the user turned that off for {}, on the display itself or on the site under Displays, and only the user can turn it on again.",
                joined(&off),
                if off.len() == 1 { "it" } else { "each of them" }
            ));
        }
        if !kept.is_empty() {
            let [are, keep, it] = if kept.len() == 1 { ["is", "keeps", "it"] } else { ["are", "keep", "them"] };
            said.push(format!(
                "{} {are} locked to another page by the user, and {keep} to it. Only the user can unlock {it}, on that display or on the site under Displays: ask them to if the page belongs there, and do not try another way.",
                joined(&kept)
            ));
        }
        if displays.is_empty() && kept_from.is_empty() {
            said.push(no_display(home));
        }
        if displays.is_empty() && url {
            said.push("No display brought it up, so give the user `url` in the chat to open it.".into());
        }
    }
    out.put("shownOn", Value::List(displays.to_vec()));
    out.maybe("shownDisplayIds", shown.get("displayIds").filter(|i| i.truthy()));
    if !kept_from.is_empty() {
        out.put("notShownOn", Value::List(kept_from.to_vec()));
    }
    let hint = (!said.is_empty()).then(|| said.join(" "));
    if let Some(hint) = &hint {
        out.put("hint", text(hint));
    }
    hint
}

/// What is said where `--everywhere` was asked of an It of an earlier version.
fn older(does: &str) -> String {
    format!(
        "The It this machine asked is of an earlier version than this command, and does not take `--everywhere`. It was asked with no display named, which on that It {does} on every display, those closed to agents among them. Update that It, with `it upgrade` on the machine it runs on, or the Update button on its Machines page."
    )
}

/// Brings a page up for the person, which makes it this conversation's from then on.
pub fn open(r: &Run, slug: &str) -> Tried<Value> {
    let (home, mine) = (&r.home, session::asked());
    let at = Where::of(&r.args)?;
    let shown = show(home, slug, &at, mine, true)?;
    // Noted only once It has answered: a page it refuses to show leaves no note of the conversation
    if let Some(mine) = mine {
        notes::conversation(home, mine, None);
    }
    let mut out = Making::new();
    out.put("id", text(slug));
    let (url, note) = address(home, &shown);
    out.maybe("url", url.as_ref());
    out.maybe("urlNote", note.map(text).as_ref());
    shown_as(home, &shown, &mut out);
    if shown.get("took") == Some(&Value::Bool(true)) {
        out.put("note", text("This page was another conversation’s, and is this one’s now: what is done on it comes here."));
    }
    let otherwise = format!("run `it open {slug}` again with IT_HARNESS and IT_SESSION set to your own.");
    out.maybe("session", session::note("This page was shown for", &otherwise).map(text).as_ref());
    Ok(out.done())
}

/// Sends a notification.
pub fn notify(r: &Run, at: &Where, words: &str) -> Tried<Value> {
    let (home, a) = (&r.home, &r.args);
    let mut buttons = Vec::new();
    for button in a.texts("button") {
        let (label, action) =
            button.rsplit_once('=').filter(|(label, _)| !label.is_empty()).ok_or_else(|| Problem::new("A button is \"Label=action\".", "invalid", None))?;
        buttons.push(object([("action", text(action)), ("label", text(label))]));
    }
    let page = a.text("id").filter(|id| !id.is_empty());
    let (any, sticky) = (!buttons.is_empty(), a.on("sticky"));
    let mut args = Making::new();
    args.put("text", text(words));
    args.maybe("slug", page.map(text).as_ref());
    if sticky {
        args.put("sticky", Value::Bool(true));
    }
    if any {
        args.put("buttons", Value::List(buttons));
    }
    let sent = on_display(home, at, What::Notify, "notifications:send", args)?;
    let agent = usage::agent(session::asked().map(|m| m.harness.as_str()));
    let to = if matches!(at, Where::Everywhere) { "all" } else { "one" };
    let counted = [
        ("agent", text(agent)),
        ("buttons", Value::Bool(any)),
        ("sticky", Value::Bool(sticky)),
        ("page", Value::Bool(a.text("id").is_some())),
        ("to", text(to)),
    ];
    r.usage.record(home, "notification.sent", object(counted));
    let mut out = Making::new();
    out.maybe("id", sent.get("id"));
    let Some(displays) = sent.get("displays").and_then(Value::list) else {
        // A backend that does not say where it went is printed as it answered
        if sent.get("older").is_some() {
            out.put("hint", text(older("sends the notification")));
        }
        return Ok(out.done());
    };
    out.put("sentTo", Value::List(displays.to_vec()));
    out.maybe("sentToIds", sent.get("displayIds").filter(|i| i.truthy()));
    out.maybe("notSentTo", sent.get("notShown").filter(|n| n.list().is_some_and(|l| !l.is_empty())));
    if let (Some(chosen), Some(first)) = (sent.get("chosen").filter(|c| c.truthy()), displays.first()) {
        let first = named(first);
        out.put("hint", text(if chosen.str() == Some("open") {
            format!("No display was named, so it went to {first} alone: of the displays with It’s site open, that is the one used most recently. To send it elsewhere, use `--on \"<display>\"` or `--on-id <id>`, or `--everywhere` for every display agents may use.")
        } else {
            format!("No display was named and none has It’s site open now, so it went to {first} alone, where it waits in the tray and comes as a notification if that display takes them.")
        }));
    }
    Ok(out.done())
}
