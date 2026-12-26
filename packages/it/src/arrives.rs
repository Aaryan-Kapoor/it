//! Whether what a person does on a page arrives in the conversation by itself, by which way, and
//! what the agent is to do about it.

use crate::carried::{CLAUDE_RELOADS_SINCE, TOUR_START};
use crate::connector;
use crate::env;
use crate::home::{self, Home};
use crate::js::{self, Making, Value, text};
use crate::notes::{self, Claimed};
use crate::session::{self, Asking};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Whether It's add-on runs in the conversation this command was started from, where its app lets that be told.
pub fn addon_here(harness: &str) -> Option<bool> {
    let var = env::text;
    match harness {
        "claude-code" => var("CLAUDE_CODE_SESSION_ID").map(|_| var("IT_HARNESS").as_deref() == Some("claude-code") && var("IT_SESSION").is_some()),
        "pi" => var("PI_SESSION_ID").map(|id| var("IT_PI_SESSION") == Some(id)),
        _ => None,
    }
}

/// What the connector says of the way to a conversation.
struct Route {
    connected: bool,
    chosen: bool,
    listening: bool,
    thread: String,
    runtime: String,
}
fn route(home: &Home, harness: &str, id: &str) -> Option<Route> {
    // The thread of T3 Code this command says it runs in
    let claims = harness == "claude-code" || harness == "codex";
    let shaped = |t: &String| t.encode_utf16().count() <= 1000 && !t.chars().any(|c| c.is_whitespace() || c.is_control());
    let claimed = env::text("T3CODE_THREAD_ID").filter(|t| claims && shaped(t)).and_then(|t| js::encode_component(t.as_bytes()));
    let thread = claimed.map(|t| format!("&thread={t}")).unwrap_or_default();
    let path = format!("/route?harness={}&session={}{thread}", js::encode_component(harness.as_bytes())?, js::encode_component(id.as_bytes())?);
    // The connector gives T3 Code up to eight seconds, the first time a couple of them to issue It a session
    let said = connector::ask(home, "GET", &path, None, Duration::from_secs(10))?;
    let (Some(Value::Bool(connected)), Some(Value::Bool(listening)), Some(thread)) =
        (said.get("connected"), said.get("listening"), said.get("thread").and_then(Value::str))
    else {
        return None;
    };
    ["held", "none", "unknown"].contains(&thread).then(|| Route {
        connected: *connected,
        // One from before this was said leaves it out
        chosen: said.get("chosen") == Some(&Value::Bool(true)),
        listening: *listening,
        thread: thread.into(),
        runtime: said.get("runtime").and_then(Value::str).unwrap_or_default().into(),
    })
}

// ---------- Codex and It's hooks ----------

/// Whether Codex has yet to run It's hooks as they are now. It runs none until the person has
/// approved it, and says nothing when it skips one. Codex 0.167 ties the approval to the contents of
/// the whole plugin: so those it noted with the approval, or with an approval by the hooks' text
/// alone those it kept when they first ran, are held to the plugin as Codex runs it now. Where
/// either cannot be read, nothing is asked.
fn codex_waits(home: &Home) -> bool {
    let Some(codex) = home::app_folder("CODEX_HOME").map(PathBuf::from) else { return false };
    let settings = std::fs::read(codex.join("config.toml")).unwrap_or_default();
    let Some((noted, approved)) = approved(&String::from_utf8_lossy(&settings)) else { return false };
    if !noted {
        return !home.file("addons").join("codex.hooks-seen").exists();
    }
    let kept = if approved.is_empty() {
        // Not there yet, Codex takes the plugin as it finds it when a hook first runs
        let Some(kept) = home::resolved(&codex.join("config.toml")).and_then(|c| std::fs::read_to_string(baseline(&c)).ok()) else { return false };
        vec![kept.trim().to_string()]
    } else {
        approved
    };
    let now = plugin(&codex.join("plugins/cache/it/it-bridge")).and_then(|folder| plugin_hash(&folder));
    now.is_some_and(|now| kept.iter().any(|kept| *kept != now))
}
/// The names of a key at the start of some TOML, each with whether it was quoted, and what comes after it.
fn key(mut rest: &str) -> (Vec<(String, bool)>, &str) {
    let mut names = Vec::new();
    loop {
        rest = rest.trim_start();
        if let Some((name, after)) = quoted(rest) {
            names.push((name, true));
            rest = after;
        } else {
            let end = rest.find(|c: char| c.is_whitespace() || "=.\"'[]{}#,".contains(c)).unwrap_or(rest.len());
            names.push((rest[..end].into(), false));
            rest = &rest[end..];
        }
        rest = rest.trim_start();
        match rest.strip_prefix('.') {
            Some(after) => rest = after,
            None => return (names, rest),
        }
    }
}
/// A string at the start of some TOML, of either kind and closed on the same line, and what comes after it.
fn quoted(said: &str) -> Option<(String, &str)> {
    let mark = said.chars().next().filter(|c| *c == '"' || *c == '\'')?;
    let three = mark.to_string().repeat(3);
    if let Some(rest) = said.strip_prefix(&three) {
        return rest.split_once(&three).map(|(inner, after)| (inner.into(), after));
    }
    let (mut out, mut all) = (String::new(), said.char_indices().skip(1));
    while let Some((at, c)) = all.next() {
        match c {
            c if c == mark => return Some((out, &said[at + 1..])),
            '\\' if mark == '"' => {
                let (_, next) = all.next()?;
                if !"\"\\".contains(next) {
                    out.push('\\');
                }
                out.push(next);
            }
            c => out.push(c),
        }
    }
    None
}
/// Whether any hook of It's is noted in Codex's settings, and the contents of It's plugin they were
/// approved for: under a table for each hook, as Codex writes it, or as dotted keys or an inline
/// table, as a person may. Nothing where one of these cannot be read.
fn approved(settings: &str) -> Option<(bool, Vec<String>)> {
    let ours = |names: &[(String, bool)]| matches!(names, [(a, _), (b, _), rest @ ..] if a == "hooks" && b == "state" && rest.iter().any(|(name, quoted)| *quoted && name.starts_with("it-bridge@it:")));
    let contents = |names: &[(String, bool)]| names.last().is_some_and(|(name, _)| name == "trusted_content_hash");
    let (mut noted, mut found, mut table) = (false, Vec::new(), Vec::new());
    for line in settings.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
        if let Some(header) = line.strip_prefix('[') {
            // An array of tables is never It's
            table = if header.starts_with('[') { Vec::new() } else { key(header).0 };
            noted |= ours(&table);
            continue;
        }
        let (own, rest) = key(line);
        let Some(value) = rest.strip_prefix('=').map(str::trim_start) else { continue };
        if !ours(&[table.as_slice(), &own].concat()) {
            continue;
        }
        noted = true;
        if contents(&own) {
            found.push(quoted(value)?.0);
        } else if value.starts_with('{') {
            let inside = value.match_indices(['{', ',']).map(|(at, _)| key(&value[at + 1..]));
            if let Some((_, rest)) = inside.into_iter().find(|(names, rest)| contents(names) && rest.starts_with('=')) {
                found.push(quoted(rest[1..].trim_start())?.0);
            }
        }
    }
    Some((noted, found))
}
/// The folder Codex runs It's plugin from: the newest of the versions it keeps, each a folder named for its version.
fn plugin(kept: &Path) -> Option<PathBuf> {
    let versions = std::fs::read_dir(kept).ok()?.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).filter_map(|e| {
        let name = e.file_name().into_string().ok()?;
        let plain = name.split(['-', '+']).next()?;
        let numbers = plain.split('.').map(|n| n.parse::<u32>().ok().filter(|_| !n.starts_with('+'))).collect::<Option<Vec<_>>>()?;
        Some((numbers, e.path()))
    });
    versions.max_by(|a, b| a.0.cmp(&b.0)).map(|(_, path)| path)
}
/// Where Codex 0.167 keeps what It's plugin held when a hook approved by its text alone first ran.
fn baseline(config: &Path) -> PathBuf {
    let mut hash = Sha256::new();
    for part in [config.as_os_str().as_encoded_bytes(), b"it-bridge@it"] {
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part);
    }
    config.with_file_name(".hook-trust").join(connector::hex(&hash.finalize()))
}
/// What Codex takes a plugin's contents to be (`codexPluginHash`): every entry by its path, its
/// kind, and a file's length and bytes. Nothing where the folder holds something Codex would refuse.
fn plugin_hash(root: &Path) -> Option<String> {
    let mut hash = Sha256::new_with_prefix("codex-plugin-bundle-v1");
    let mut pending = vec![PathBuf::new()];
    while let Some(rel) = pending.pop() {
        let at = root.join(&rel);
        let name = rel.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if name == "__pycache__" || name == ".venv" || name.ends_with(".pyc") || name.ends_with(".egg-info") {
            continue;
        }
        let said = rel.to_str()?;
        hash.update((said.len() as u64).to_le_bytes());
        hash.update(said);
        let kind = std::fs::symlink_metadata(&at).ok()?;
        if kind.is_dir() {
            hash.update("directory");
            let mut entries: Vec<_> = std::fs::read_dir(&at).ok()?.map(|e| e.ok()?.file_name().into_string().ok()).collect::<Option<_>>()?;
            entries.sort();
            pending.extend(entries.into_iter().rev().map(|e| rel.join(e)));
        } else if kind.is_file() {
            let bytes = std::fs::read(&at).ok()?;
            hash.update("file");
            hash.update((bytes.len() as u64).to_le_bytes());
            hash.update(bytes);
        } else {
            return None;
        }
    }
    Some(format!("sha256:{}", connector::hex(&hash.finalize())))
}

/// How It's program is named in a command that an agent is told to run (`itForAgent`): on Windows by its whole path.
pub fn it(home: &Home) -> String {
    if !cfg!(windows) {
        return "it".into();
    }
    let file = ["bin\\it.exe", "bin\\it.cmd"].into_iter().map(|f| home.file(f)).find(|f| f.exists());
    let slashed = file.and_then(|f| f.to_str().map(|f| f.replace('\\', "/")));
    let plain = |f: &String| {
        f.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            && f[1..].starts_with(":/")
            && f[2..].bytes().all(|c| c.is_ascii_alphanumeric() || b"._~/-".contains(&c))
    };
    slashed.filter(plain).unwrap_or("it.exe".into())
}

/// An agent app by the name a person knows it by.
pub fn app(harness: &str) -> &'static str {
    match harness {
        "claude-code" => "Claude Code",
        "codex" => "Codex",
        "openclaw" => "OpenClaw",
        "hermes" => "Hermes Agent",
        "opencode" => "OpenCode",
        "pi" => "Pi",
        _ => "this agent app",
    }
}
/// The Claude Code a command runs inside is older than the first that loads an add-on into an open conversation.
fn too_old() -> bool {
    let version = |part: &str| -> Option<[u32; 3]> {
        let parts: Vec<u32> = part.split('.').map(|n| n.parse().ok().filter(|_| n.bytes().all(|c| c.is_ascii_digit()))).collect::<Option<_>>()?;
        parts.try_into().ok()
    };
    env::text("CLAUDE_CODE_EXECPATH").unwrap_or_default().split(['/', '\\']).find_map(version).is_some_and(|v| v < CLAUDE_RELOADS_SINCE)
}

/// What is asked about: a page this conversation published or showed, or all of its pages.
#[derive(Default)]
pub struct About<'a> {
    pub page: Option<&'a str>,
    /// Whether that is a page of It's tour, which the agent gives by the tour's own rules.
    pub tour: bool,
    /// What came of giving this conversation a page that an OpenCode had made which names none.
    pub claimed: Option<Claimed>,
}
/// How the conversation stands that a command runs in.
pub struct Stands {
    /// Whether what the person does arrives there by itself, by which way, and what the agent is to do.
    pub arrives: Value,
    /// What is left for the person to do there, in the words they are to be told.
    pub tell: Option<&'static str>,
    /// Whether that has the agent app started again, which ends the agent's turn.
    pub restarts: bool,
    /// Whether nothing arrives because the conversation has not loaded It's add-on, and it can load it as it goes on.
    pub asleep: bool,
}
/// Whether what the person does on a page arrives in this conversation by itself, and what the agent is to do about it.
pub fn arrival(home: &Home, about: About) -> Option<Value> {
    stands(home, about).map(|s| s.arrives)
}
/// Nothing where the command cannot tell which conversation it runs in, unless that is in an OpenCode that says none.
pub fn stands(home: &Home, about: About) -> Option<Stands> {
    let mine = session::asked();
    if mine.is_none() && !notes::unloaded_opencode() {
        return None;
    }
    let (harness, id) = mine.map_or(("opencode", "unnamed"), |m| (&*m.harness, &*m.id));
    let (route, addon) = (route(home, harness, id), addon_here(harness));
    let is = |what: fn(&Route) -> bool| route.as_ref().is_some_and(what);
    let (held, none) = (is(|r| r.thread == "held"), is(|r| r.thread == "none"));
    // Said outright only where no thread of T3 Code holds the conversation, which never asks to approve hooks and takes clicks there another way
    let t3 = || env::path("T3CODE_HOME").or_else(|| Some(Path::new(&home::own()).join(".t3"))).is_some_and(|f| f.join("userdata").exists());
    let nowhere = none || !held && !t3();
    let waits = harness == "codex" && codex_waits(home);
    let tell = match (harness, addon) {
        ("claude-code", Some(false)) if too_old() => Some(if held {
            T3_CLAUDE_OLD
        } else if nowhere {
            CLAUDE_OLD
        } else {
            CLAUDE_OLD_OR_T3
        }),
        ("claude-code", Some(false)) => Some(if held {
            T3_CLAUDE
        } else if nowhere {
            CLAUDE
        } else {
            CLAUDE_OR_T3
        }),
        ("pi", Some(false)) => Some(PI),
        _ if waits => Some(if held {
            T3_CODEX
        } else if nowhere {
            CODEX
        } else {
            CODEX_OR_T3
        }),
        _ => None,
    };
    let asleep = tell == Some(CLAUDE) && is(|r| r.connected && !r.listening && r.thread == "none" && r.runtime != "incompatible");
    let restarts = tell == Some(CODEX);
    let apart = is(|r| !r.connected);
    let (by_itself, via, mut next) = as_is(home, mine, &about, route);
    if let Some(line) = tell.filter(|_| waits && !held && !apart) {
        next = format!("{next} Codex has not run It’s hooks in this conversation, which it does only once it is started again. {}", once(line, about.tour));
    }
    let mut out = Making::new();
    out.put("byItself", by_itself.map_or(text("unknown"), Value::Bool));
    out.maybe("via", via.map(text).as_ref());
    out.put("next", text(next));
    Some(Stands { arrives: out.done(), tell, restarts, asleep })
}

// What a person is told, in so many words and in the agent's voice, since the agent passes it on as it stands
const CLAUDE: &str = "Type /reload-plugins in this chat, so that what you do on It’s pages reaches me without you telling me. If I’m still replying, it takes effect when I’m done.";
const CLAUDE_OLD: &str = "Start a new Claude Code chat to use It. This Claude Code is too old to load It’s add-on into this one.";
/// The same where T3 Code is on this machine and it cannot be told whether one of its threads holds the conversation: what is so in each case.
const CLAUDE_OR_T3: &str = "Type /reload-plugins in this chat, so that what you do on It’s pages reaches me without you telling me. If I’m still replying, it takes effect when I’m done. In a T3 Code thread it reaches me already, and typing it lets it reach me in the middle of a reply too.";
const CLAUDE_OLD_OR_T3: &str = "Start a new Claude Code chat to use It: this Claude Code is too old to load It’s add-on into this one. In a T3 Code thread there’s no need: what you do on It’s pages reaches the thread through T3 Code.";
const T3_CLAUDE: &str =
    "What you do on It’s pages already reaches this thread through T3 Code. Type /reload-plugins here too, so it also reaches me in the middle of a reply.";
const T3_CLAUDE_OLD: &str = "What you do on It’s pages already reaches this thread through T3 Code.";
const CODEX: &str = "Quit Codex and start it again now, then choose “Trust all and continue” when it asks to review hooks. Until then, Codex may ask you to approve every `it` command I run, and It’s hooks don’t run. In a terminal, `codex resume --last` brings this chat back.";
const CODEX_OR_T3: &str = "If you’re using Codex in a terminal or its desktop app, quit it and start it again now, then choose “Trust all and continue” when it asks to review hooks: until then it may ask you to approve every `it` command I run. In a T3 Code thread there’s nothing to approve: what you do on It’s pages reaches the thread through T3 Code.";
const T3_CODEX: &str = "What you do on It’s pages reaches this thread through T3 Code, even while I’m replying. Codex never asks about It’s hooks here, so there’s nothing to approve.";
const PI: &str = "Type /reload in this chat, so that what you do on It’s pages reaches me.";
const OPENCODE: &str = "Quit OpenCode and start it again, then open this chat and send me a message, so that what you do on It’s pages reaches me.";

/// How an agent is told to pass such words on: word for word, and once.
fn once(line: &str, tour: bool) -> String {
    let when = if tour {
        "Unless you told the person this with the pairing link, tell them this once, word for word, after the tour’s ending"
    } else {
        "Unless you have told the person already in this conversation, tell them this in your next message, word for word"
    };
    format!("{when}: “{line}”")
}
/// Whether it arrives by itself, or nothing where that cannot be told, by which way, and what the agent is to do.
type Said = (Option<bool>, Option<&'static str>, String);
fn as_is(home: &Home, mine: Option<&Asking>, about: &About, route: Option<Route>) -> Said {
    let it = it(home);
    let (on, at, id) = match about.page {
        Some(slug) => ("this page", "the page", format!("wait --id {slug} ")),
        None => ("your pages", "the person a page", "wait ".into()),
    };
    // On the tour's first page the wait is the tour's own
    let wait = if about.tour && about.page == Some(TOUR_START) { "tour next".into() } else { format!("{id}--timeout 100") };
    let windows = if cfg!(windows) {
        format!(
            " On Windows, name It’s program as {} and not as a bare `it`: in Windows PowerShell a bare `it` runs Pester’s `It` command instead, until It’s folder is on the PATH of an app started after It was installed.",
            if it == "it.exe" { "it.exe, or by its whole path," } else { "it is written here" }
        )
    } else {
        String::new()
    };
    let wait = format!(
        "After you show {at}, run `{it} {wait}`, act on what it prints, and run it again when it prints {{\"timedOut\": true}}: do not put it in the background, since it has to end for you to see what it printed.{windows}"
    );
    let unknown = |why: &str| (None, None, format!("{why} {wait}"));
    let not = |why: &str| (Some(false), None, format!("Nothing the person does on {on} arrives here by itself{why} {wait}"));
    let incompatible = |app: &str| {
        (
            Some(false),
            None,
            format!(
                "The add-on that {app} has loaded cannot take clicks from this It, so nothing the person does arrives here by itself. `{it} status` says what to do about it. {wait}"
            ),
        )
    };
    let apart = |app: &str| {
        (Some(false), None, format!("It’s add-on for {app} is not connected on this machine, so nothing the person does arrives here by itself. {wait}"))
    };
    let end = |via: &'static str, through: &str| {
        let next = format!(
            "End your turn. What the person does on {on} arrives in this conversation by itself, {through}, as a message that begins [It]. Do not run `{it} wait`."
        );
        (Some(true), Some(via), next)
    };
    // Whatever this conversation's add-on does, a page that is no conversation's is not brought here by it
    const MADE: &str = ": it was made before OpenCode had loaded It’s add-on, so it belongs to no conversation, and";
    match about.claimed {
        Some(Claimed::Older) => {
            return not(&format!(
                "{MADE} the It this machine joined is older than this one and cannot give it to this conversation. Tell the person that It needs updating on the computer this machine joined; once it is, waiting on the page by its id gives it to this conversation."
            ));
        }
        Some(Claimed::Unanswered) => {
            return not(&format!("{MADE} It gave no answer just now when this conversation asked for it. Waiting on it by its id asks again."));
        }
        _ => {}
    }
    let Some(mine) = mine else {
        // An OpenCode that has loaded the add-on and is heard from may be this one, with a conversation its add-on could not name
        return match route {
            Some(route) if !route.connected => apart("OpenCode"),
            Some(route) if route.runtime == "incompatible" => incompatible("OpenCode"),
            Some(route) if route.runtime != "active" => not(&format!(
                " yet: this OpenCode has not loaded It’s add-on, which OpenCode reads only as it starts, so It cannot tell which conversation this command runs in, and a page made now belongs to none. {}{} Until then, wait for it.",
                once(OPENCODE, about.tour), about.page.map(|slug| format!(" Once OpenCode has been started again, `{it} update {slug}` or `{it} wait --id {slug}`, run in this conversation, makes this page this conversation’s, and what was done on it meanwhile comes here.")).unwrap_or_default()
            )),
            _ => unknown("It cannot tell which conversation this command runs in, so it cannot tell whether what the person does arrives here by itself."),
        };
    };
    let Some(route) = route else {
        return unknown(&format!(
            "It could not ask its connector, which is what hands what the person does to a conversation, so it cannot tell. `{it} status` says how It stands."
        ));
    };
    let (harness, app, addon) = (&*mine.harness, app(&mine.harness), addon_here(&mine.harness));
    // One whose add-on is turned off is still handed what is done on its pages through its thread, which asks nothing of the add-on
    if !route.connected && route.chosen && route.thread == "held" {
        return end("t3", "through its thread of T3 Code");
    }
    if !route.connected {
        return apart(app);
    }
    if route.listening {
        return match (harness, addon) {
            // Hermes lets its add-on speak only in some of the places it runs, and the add-on cannot say which this is
            ("hermes", _) => unknown(
                "It’s add-on for Hermes is listening, and Hermes lets it speak only in some places: up to Hermes 0.21.5 in its plain terminal alone; in a later Hermes, in its plain terminal, TUI and desktop app, only where the person has allowed it with `hermes config set plugins.entries.it-bridge.allow_gateway_injection true`; and in its messaging gateway never.",
            ),
            (_, Some(false)) => unknown("It’s add-on is listening for this conversation in another copy of it, and not in this one."),
            _ => end("addon", "through It’s add-on"),
        };
    }
    if route.thread == "held" {
        return end("t3", "through its thread of T3 Code");
    }
    let compatible = route.runtime != "incompatible";
    if compatible && session::workspace().is_some() {
        let next = format!(
            "End your turn. It started this conversation from the person’s workspace, and reopens it with what they type to you there and with what they do on {on}, as a message that begins [It]. What {} sends by itself, with nobody at it, reaches you that way only where Auto-wake is on for {app} on this machine, and otherwise waits until you are next reopened, when `{it} actions` lists it. Do not run `{it} wait`.",
            if about.page.is_some() { "the page" } else { "a page" }
        );
        return (Some(true), Some("reopen"), next);
    }
    if route.thread == "unknown" {
        return unknown(
            "T3 Code is running here and has not said whether one of its threads holds this conversation, so It cannot tell whether what the person does arrives here through it.",
        );
    }
    if !compatible {
        return incompatible(app);
    }
    let unloaded = |which: &str, line: &str| {
        not(&format!(
            " yet: It’s add-on is not running in this {which}, as happens when the conversation was already open when the add-on was installed. {} From then on what they do arrives by itself. Until then, wait for it.",
            once(line, about.tour)
        ))
    };
    match (harness, addon) {
        ("claude-code", Some(false)) if too_old() => unloaded("conversation", CLAUDE_OLD),
        ("claude-code", Some(false)) => unloaded("conversation", CLAUDE),
        ("pi", Some(false)) => unloaded("Pi conversation", PI),
        ("claude-code", Some(true)) => unknown(&format!(
            "It’s add-on runs in this conversation, and It has not heard from it in the last few seconds: `{it} status` says why, such as a proxy that keeps the add-on from reaching It."
        )),
        _ => unknown(
            "It has not heard from It’s add-on in this conversation in the last few seconds, so it cannot tell whether what the person does arrives here by itself.",
        ),
    }
}

#[cfg(test)]
#[test]
fn what_codex_approved_is_read_however_it_is_written() {
    let hash = |s: &str| approved(s);
    let of = |hashes: &[&str]| Some((true, hashes.iter().map(|h| h.to_string()).collect::<Vec<_>>()));
    assert_eq!(hash("model = \"x\"\n[hooks.state.\"other@x:1\"]\ntrusted_content_hash = \"a\"\n"), Some((false, vec![])));
    assert_eq!(hash("[hooks.state.\"it-bridge@it:h:0\"] # x\ntrusted_hash = \"b\"\r\ntrusted_content_hash = \"sha256:a\" # y\n"), of(&["sha256:a"]));
    assert_eq!(
        hash(
            "[ hooks . state ]\n'it-bridge@it:h'.\"trusted_content_hash\" = 'a'\n\"it-bridge@it:i\" = { enabled = true, trusted_content_hash = \"\"\"b\"\"\" }"
        ),
        of(&["a", "b"])
    );
    assert_eq!(hash("hooks.state.\"it-bridge@it:h\".trusted_hash = 'a'"), of(&[]));
    assert_eq!(hash("hooks.state.\"it-bridge@it:h\".trusted_content_hash = \"\"\"\na"), None);
}
