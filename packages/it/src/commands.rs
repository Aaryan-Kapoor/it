//! What each command does, and how what came of it is said. Which commands there are, and what
//! each takes, is `table.rs`.

use crate::actions::{bounded, described, known_as, page, payload, printed};
use crate::args::{Args, json, loose, need, number};
use crate::arrives::About;
use crate::call::{Kind, call, queries, within};
use crate::carried::{
    ATTENTION_BYTES, ATTENTION_SENTENCE, HELP, HELP_ATTENTION, PROTOCOL_VERSION, REQUEST_MOST, SLUG_MOST, TAKES_ATTENTION, TAKES_CONVERSATIONS,
    TAKES_WAITING_PAGE, VERSION,
};
use crate::home::Home;
use crate::js::{self, Making, Text, Value, object, text};
use crate::place::Place;
use crate::problem::{self, Problem, Tried};
use crate::publish::One;
use crate::table::{self, command};
use crate::usage::{self, Usage};
use crate::{arrives, connector, env, files, pages, publish, session, sys, token, windows_args};
use std::cell::Cell;
use std::sync::Arc;
use std::sync::atomic::Ordering::Relaxed;
use std::time::{Duration, Instant};

/// What a command goes by.
pub struct Run<'a> {
    pub home: Home,
    pub usage: Usage,
    pub args: Args<'a>,
    /// How the program ends where a part of what was asked was done and said, and a part failed.
    pub ends: Cell<i32>,
}
/// What a command prints: JSON, sentences for a person at a terminal, or both.
pub struct Said {
    pub value: Option<Value>,
    pub lines: Vec<String>,
}
impl From<Value> for Said {
    fn from(value: Value) -> Said {
        Said { value: Some(value), lines: Vec::new() }
    }
}
/// Sentences where a person reads them, and JSON for anything else.
fn either(value: Value, lines: impl FnOnce(&Value) -> Vec<String>) -> Said {
    if problem::for_person() { Said { lines: lines(&value), value: None } } else { value.into() }
}

/// Runs a command, and gives how the program ends. Nothing where the word names none of these.
pub fn run(words: &[String]) -> Option<i32> {
    let began = Instant::now();
    let recovered = windows_args::recovered(sys::line());
    let words = recovered.as_deref().unwrap_or(words);
    let (name, rest) = words.split_first()?;
    let command = command(name)?;
    // Asked for even where the rest cannot be read, so that what is wrong with it is said as was asked for
    let asked = rest.iter().take_while(|w| *w != "--").filter_map(|w| if w == "--json" { Some("") } else { w.strip_prefix("--json=") }).last();
    problem::JSON.store(asked.is_some_and(|v| !["false", "0", "no"].contains(&v.to_lowercase().as_str())), Relaxed);
    let home = Home::find();
    let mut usage = Usage::find(&home);
    let done = (|| {
        if ["action", "save"].contains(&command.name) {
            own_switches(command.name, rest)?;
        }
        let args = Args::parse(rest)?;
        if args.on("help") {
            return Ok(None);
        }
        command.fits(&args)?;
        usage = Usage::heed(&home, command.name != "version");
        let run = Run { home: Home::find(), usage: usage.clone(), args, ends: Cell::new(0) };
        // Those that only say what this machine is ask nothing of anyone
        if !["version", "whoami"].contains(&command.name) {
            bind(&run.home);
        }
        command.run(&run).map(|said| Some((said, run.ends.get())))
    })();
    Some(match done {
        // How to call for the person is a part of its own, which the note a started agent is given points to
        Ok(None) => {
            let said = sys::print(1, if command.name == "attention" { HELP_ATTENTION } else { HELP }.as_bytes());
            Usage::heed(&home, false).counted(&home, command.name, None, began.elapsed());
            (!said).into()
        }
        Ok(Some((said, ends))) => {
            let mut out = said.value.map(|v| [v.pretty(), b"\n".to_vec()].concat()).unwrap_or_default();
            said.lines.iter().for_each(|line| out.extend([line.as_bytes(), b"\n"].concat()));
            // A wait that was ended from its keyboard ended as it was asked to
            let code = match ends {
                0 | 130 => None,
                2 => Some("invalid"),
                _ => Some("error"),
            };
            usage.counted(&home, command.name, code, began.elapsed());
            // What could not be printed is a failure
            if sys::print(1, &out) { ends } else { 1 }
        }
        Err(problem) => {
            usage.counted(&home, command.name, Some(&problem.code), began.elapsed());
            if problem.code == "error" {
                usage.crashed(&home, command.name);
            }
            problem.say()
        }
    })
}
/// What `it action` and `it save` say of switches of each other, before the line is read.
fn own_switches(name: &str, rest: &[String]) -> Tried<()> {
    const SAVE: &str = "Use `it save <action-id> <file> [--number <n>]` to save a file.";
    let saves = |w: &String| ["--save", "--number"].iter().any(|s| w.strip_prefix(s).is_some_and(|r| r.is_empty() || r.starts_with('=')));
    if name == "action" && rest.iter().any(saves) {
        return Err(Problem::new(format!("`it action` only reads actions. {SAVE}"), "invalid", None));
    }
    if rest.iter().any(|w| w == "--") {
        return Err(Problem::new(format!("`it action` and `it save` do not take --. {SAVE}"), "invalid", None));
    }
    Ok(())
}

/// Tells It, where It started this conversation for a workspace, that the workspace is this
/// conversation's, and the connector that its agent was heard from. Neither changes
/// anything about the command that follows.
fn bind(home: &Home) {
    let (Some(workspace), Some(mine)) = (session::workspace(), session::asked()) else { return };
    let heard = object([("workspace", text(&workspace)), ("harness", text(&mine.harness)), ("session", text(&mine.id))]);
    let heard = connector::send(home, "POST", "/heard", Some(&heard), connector::WAIT);
    let args = object([("conversation", text(&mine.id)), ("harness", text(&mine.harness)), ("key", text(&workspace))]);
    let _ = call(home, Kind::Mutation, "workspaces:bind", args);
    heard.map(connector::Sent::answer);
}

impl Run<'_> {
    fn query(&self, name: &str, args: Value) -> Tried<Value> {
        call(&self.home, Kind::Query, name, args)
    }
    fn mutation(&self, name: &str, args: Value) -> Tried<Value> {
        call(&self.home, Kind::Mutation, name, args)
    }
    /// The word at a place, which the command cannot do without.
    fn word(&self, at: usize, what: &str, command: &str) -> Tried<&str> {
        self.args.need(at, what, table::command(command).map_or("", |c| c.usage))
    }
}
fn invalid(message: &str, hint: Option<&str>) -> Problem {
    Problem::new(message, "invalid", hint)
}
/// `{ id, …value }`.
fn with_id(id: &str, value: &Value) -> Value {
    let mut out = Making::new();
    out.put("id", text(id));
    out.all(value);
    out.done()
}
/// Whether a word can be a page's id.
pub fn slug(word: &str) -> bool {
    let first = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    word.len() <= SLUG_MOST && word.bytes().next().is_some_and(first) && word.bytes().all(|c| first(c) || b"._-".contains(&c))
}
/// JSON text as a value, and something else where it is none, or null.
fn parsed(value: Option<&Value>, otherwise: Value) -> Value {
    value.and_then(Value::text).and_then(|t| js::parse(t).ok()).filter(|v| *v != Value::Null).unwrap_or(otherwise)
}
fn json_of(value: &Value) -> String {
    String::from_utf8_lossy(&value.json()).into_owned()
}

// ---------- a page's state ----------

pub fn state(_: &Run, got: Value) -> Tried<Said> {
    let got = problem::whole(got)?;
    let mut said = Making::new();
    said.put("state", parsed(got.get("json"), object([])));
    said.maybe("revision", got.get("revision"));
    Ok(said.done().into())
}
pub fn named(r: &Run, got: Value) -> Tried<Said> {
    Ok(with_id(r.args.words[0], &got).into())
}
/// Sends a change to a page's state, held to the revision it was read at where one is given.
fn change(r: &Run, id: &str, body: &Value) -> Tried<Said> {
    let mut args = Making::new();
    args.put("slug", text(id));
    args.put("patch", Value::Text(body.json()));
    if r.args.on("replace") {
        args.put("replace", Value::Bool(true));
    }
    if let Some(base) = r.args.text("if-revision") {
        let revision = number(base);
        if !revision.is_finite() {
            return Err(invalid(
                &format!("--if-revision is a revision of the page’s state, and \"{base}\" is not one."),
                Some("`it state <id>` prints the one it is at."),
            ));
        }
        args.put("baseRevision", Value::Number(revision));
    }
    r.mutation("state:patch", args.done()).map(Into::into)
}
fn both(what: &str, command: &str) -> Problem {
    invalid(what, Some(&format!("Usage: it {}", table::command(command).map_or("", |c| c.usage))))
}
pub fn patch(r: &Run) -> Tried<Said> {
    let id = r.word(0, "which page", "patch")?;
    let body = match (r.args.text("file"), r.args.words.get(1)) {
        (Some(_), Some(_)) => return Err(both("The patch is given once, on the command line or with --file, and this command was given both.", "patch")),
        (Some(file), None) => json(&file_text(file, "the patch")?, &format!("The patch in {file}"), None)?,
        (None, given) => {
            let piped = if given.is_none() { piped()? } else { None };
            let given = given.map(|g| g.as_bytes().to_vec()).or(piped).filter(|g| !g.is_empty());
            let given = given.ok_or_else(|| need(None, "the patch", table::command("patch").map_or("", |c| c.usage)).err().unwrap_or(Problem::error("")))?;
            json(&given, "The patch", Some(&format!("it patch {id} --file <path>")))?
        }
    };
    change(r, id, &an_object(body, "A patch")?)
}
fn an_object(value: Value, what: &str) -> Tried<Value> {
    if matches!(value, Value::Object(_)) { Ok(value) } else { Err(invalid(&format!("{what} is a JSON object."), None)) }
}
pub fn set(r: &Run) -> Tried<Said> {
    let (id, key) = (r.word(0, "which page", "set")?, r.word(1, "which key", "set")?);
    let words = r.args.rest(2);
    let value = match r.args.text("file") {
        Some(_) if !words.is_empty() => return Err(both("The value is given once, after the key or with --file, and this command was given both.", "set")),
        Some(file) => json(&file_text(file, "the value")?, &format!("The value in {file}"), None)?,
        None => loose(need(Some(&words), "the value", table::command("set").map_or("", |c| c.usage))?, &format!("it set {id} {key} --file <path>"))?,
    };
    if key.split('.').any(|part| ["", "__proto__", "constructor", "prototype"].contains(&part)) {
        return Err(invalid("That is not a usable key.", None));
    }
    // `a.b.c` is the value in an object in an object in an object
    let body = key.rsplit('.').fold(value, |inner, part| Value::Object(vec![(part.as_bytes().to_vec(), inner)]));
    change(r, id, &body)
}
/// What was piped in, or nothing where that is a terminal or has nothing in it.
fn piped() -> Tried<Option<Text>> {
    if sys::terminal(0) {
        return Ok(None);
    }
    let all = sys::input(REQUEST_MOST + 1).unwrap_or_default();
    if all.len() as u64 > REQUEST_MOST {
        return Err(Problem::new(
            format!("What was piped in is larger than this command reads from a pipe ({}).", publish::size_said(REQUEST_MOST as f64)),
            "limit",
            Some("Write it to a file and publish that with --file or --dir."),
        ));
    }
    let all = crate::home::lossy(all);
    let blank = std::str::from_utf8(&all).is_ok_and(|t| t.trim_matches(js::space).is_empty());
    Ok((!blank).then_some(all))
}
/// The text of a file that JSON is given in, read through no link: UTF-8, or UTF-16 where it
/// begins with the mark that says so. What is read here goes into a page, and a link could point at any file.
pub fn file_text(file: &str, what: &str) -> Tried<Text> {
    if file.is_empty() {
        return Err(invalid(&format!("Say which file {what} is in."), None));
    }
    let link =
        || invalid(&format!("{file} is a link, and It does not read JSON through a link."), Some("Give the path of the file itself, not of a link to it."));
    let is = std::fs::symlink_metadata(file).map_err(|e| publish::no_such(file, &e))?;
    if is.file_type().is_symlink() {
        return Err(link());
    }
    // Windows does not so much as open a folder
    let ordinary = |is: &std::fs::Metadata| if is.is_file() { Ok(()) } else { Err(invalid(&format!("{file} is not an ordinary file."), None)) };
    ordinary(&is)?;
    let opened = sys::no_link(std::fs::File::options().read(true)).open(file).map_err(|e| publish::no_such(file, &e))?;
    let is = opened.metadata().map_err(|e| publish::no_such(file, &e))?;
    if is.file_type().is_symlink() {
        return Err(link());
    }
    ordinary(&is)?;
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut std::io::Read::take(opened, REQUEST_MOST + 1), &mut bytes).map_err(|e| publish::no_such(file, &e))?;
    if bytes.len() as u64 > REQUEST_MOST {
        return Err(Problem::new(format!("{file} is larger than this command reads ({}).", publish::size_said(REQUEST_MOST as f64)), "limit", None));
    }
    let wide = |rest: &[u8], unit: fn([u8; 2]) -> u16| {
        let (pairs, odd) = rest.as_chunks::<2>();
        odd.is_empty().then(|| String::from_utf16(&pairs.iter().map(|b| unit(*b)).collect::<Vec<_>>()).ok()).flatten()
    };
    let read = match bytes.as_slice() {
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8(rest.to_vec()).ok(),
        [0xFF, 0xFE, rest @ ..] => wide(rest, u16::from_le_bytes),
        [0xFE, 0xFF, rest @ ..] => wide(rest, u16::from_be_bytes),
        _ => String::from_utf8(bytes).ok(),
    };
    read.map(String::into_bytes).ok_or_else(|| invalid(&format!("{file} is not text in UTF-8 or UTF-16."), Some("Write the file again in UTF-8.")))
}

// ---------- words ----------

/// Says something for the workspace this conversation is, or was started for: the agent's words,
/// its line of what it is doing, or a name for the workspace.
fn speaks(r: &Run, function: &str, name: &str, words: &str, whereto: &str, hint: Option<&str>) -> Tried<Said> {
    let none =
        || Problem::new(format!("This conversation is not one that It started from a workspace, so there is no workspace to {whereto}."), "not_found", hint);
    let workspace = session::workspace();
    let mine = session::asked().ok_or_else(none)?;
    let mut args = Making::new();
    args.put("conversation", mine.value());
    args.maybe("key", workspace.as_ref().map(text).as_ref());
    args.put(name, text(words));
    let said = r.mutation(function, args.done()).map_err(|p| if unknown(&p) { none() } else { p })?;
    let mut out = Making::new();
    out.maybe("workspace", workspace.map(text).as_ref());
    out.all(&said);
    Ok(out.done().into())
}
/// Whether It says that it knows nothing of what was asked for: that it is not there, or, of an It too old for it, that it has no such function.
fn unknown(p: &Problem) -> bool {
    p.code == "not_found" || String::from_utf8_lossy(&p.message).to_lowercase().contains("could not find")
}
fn says(r: &Run, words: &str) -> Tried<Said> {
    speaks(r, "workspaces:say", "text", words, "say that in", Some("To say something above a page, name it: `it say <id> \"<text>\"`."))
}
pub fn say(r: &Run) -> Tried<Said> {
    let id = r.args.need(0, "which page, or your words for your workspace", "say [<id>] \"<text>\"")?;
    let alone = r.args.words.len() == 1;
    // Words with no page before them, which no id could be, are said to the workspace this conversation is
    if alone && !slug(id) {
        return says(r, id);
    }
    // Everything after the id is what is said. With nothing after it, what was said before is taken away
    match r.mutation("artifacts:say", object([("slug", text(id)), ("text", text(r.args.rest(1)))])) {
        Ok(said) => Ok(with_id(id, &said).into()),
        // One word that is no page's id, said in a conversation, is said to its workspace
        Err(p) if alone && p.code == "not_found" && session::asked().is_some() => says(r, id).map_err(|_| p),
        Err(p) => Err(p),
    }
}
pub fn doing(r: &Run) -> Tried<Said> {
    speaks(r, "workspaces:doing", "text", &r.args.rest(0), "say what you are doing in", None)
}
pub fn title(r: &Run) -> Tried<Said> {
    let words = r.args.rest(0);
    speaks(r, "workspaces:title", "title", need(Some(&words), "the name to give your workspace", "title \"<text>\"")?, "name", None)
}

/// Calls for the person, or with `--off` takes the open call back.
pub fn attention(r: &Run) -> Tried<Said> {
    let a = &r.args;
    let usage = format!("Usage: it {}", table::ATTENTION);
    let wrong = |message: &str, code: &str| Problem::new(message, code, Some(&usage));
    let (html, file) = (a.text("html"), a.text("file"));
    if a.on("off") {
        if !a.words.is_empty() || html.is_some() || file.is_some() {
            return Err(wrong("`it attention --off` takes back the open call, and takes nothing but --id.", "invalid"));
        }
    } else if html.is_some() && file.is_some() {
        return Err(wrong("The small page of a call is given once, with --html or with --file, and this command was given both.", "invalid"));
    }
    if token::takes(&Place::find(&r.home)?, TAKES_ATTENTION) == Some(false) {
        return Err(invalid(
            "The It this machine asks is of an earlier version than this command, and takes no calls.",
            Some("Ask on your page instead, or update that It with `it upgrade` on the machine it runs on."),
        ));
    }
    // Whom it calls for: the page it names, or with none named the workspace this conversation is
    let none = || {
        Problem::new(
            "This conversation is not one that It started from a workspace, so there is no workspace to call for.",
            "not_found",
            Some("Call for one of your pages: `it attention \"<what it is>\" --id <id>`."),
        )
    };
    let mine = session::asked();
    let page = a.text("id");
    if page.is_none() && mine.is_none() {
        return Err(none());
    }
    let mut whom = Making::new();
    whom.maybe("slug", page.map(text).as_ref());
    whom.maybe("conversation", mine.map(|m| m.value()).as_ref());
    whom.maybe("key", session::workspace().filter(|_| page.is_none()).map(text).as_ref());
    let whom = whom.done();
    let asked = |kind, function: &str, args| call(&r.home, kind, function, args).map_err(|p| if page.is_none() && unknown(&p) { none() } else { p });
    if a.on("off") {
        return asked(Kind::Mutation, "attention:off", whom).map(Into::into);
    }
    let sentence = a.rest(0);
    need(Some(&sentence), "what the call is, in one sentence", table::ATTENTION)?;
    let fault = |bytes: Option<u64>| {
        let said = sentence.trim_matches(js::space);
        if said.is_empty() || said.encode_utf16().count() > ATTENTION_SENTENCE || said.chars().any(|c| (c as u32) < 32 || c as u32 == 127) {
            return Err(wrong(&format!("A call is one sentence of 1 to {ATTENTION_SENTENCE} characters, on one line."), "invalid"));
        }
        match bytes {
            Some(0) => Err(wrong("The small page of a call is empty.", "invalid")),
            Some(n) if n > ATTENTION_BYTES => {
                Err(wrong(&format!("The small page of a call is at most {} KB. Put anything larger on the page itself.", ATTENTION_BYTES / 1024), "limit"))
            }
            _ => Ok(()),
        }
    };
    // One too large to be a call's small page is never read
    let small = match (html, file) {
        (Some(html), _) => Some(Arc::new(One::held("index.html".into(), html.as_bytes().to_vec()))),
        (_, Some(file)) => {
            fault(Some(publish::found(file)?))?;
            Some(Arc::new(One::read(std::path::Path::new(file), "index.html".into(), None)?))
        }
        _ => None,
    };
    fault(small.as_ref().map(|s| s.size))?;
    let mut args = Making::new();
    args.all(&whom);
    args.put("sentence", text(&sentence));
    args.maybe("html", small.as_ref().map(|s| object([("sha256", text(&s.sha256)), ("size", Value::Number(s.size as f64))])).as_ref());
    let begun = problem::whole(asked(Kind::Action, "attention:call", args.done())?)?;
    let mut replaced = begun.get("replaced").cloned();
    if let (Some(small), Some(upload)) = (&small, begun.given("upload")) {
        publish::upload(&r.home, upload, std::slice::from_ref(small)).map_err(|mut p| {
            p.message = String::from_utf8_lossy(&p.message).replacen("index.html", "The small page of the call", 1).into_bytes();
            p.hint = Some("Call again once that is mended.".into());
            p
        })?;
        // The call may have opened even where the answer was lost. Finishing it again leaves it open without notifying twice
        let finish = || r_action(r, "attention:finish", object([("call", begun.get("call").cloned().unwrap_or(Value::Null))]));
        let done = finish().or_else(|p| if p.code == "unavailable" { finish() } else { Err(p) })?;
        replaced = done.get("replaced").cloned();
    }
    let id = begun.get("id").and_then(Value::str);
    // The answer to a workspace's own call reopens its conversation. A page's reaches this conversation by itself only where what is done on that page does
    let waits = id.is_some_and(|id| {
        arrives::arrival(&r.home, About { page: Some(id), ..About::default() }).is_none_or(|a| a.get("byItself") != Some(&Value::Bool(true)))
    });
    let ends = if small.is_some() {
        "What they choose on its small page ends the call"
    } else {
        "The call is its sentence, and ends once they have seen it with the page open"
    };
    let next = if waits {
        let it = arrives::it(&r.home);
        format!(
            "{ends}. It does not know that what they do on that page arrives here by itself, so do not end your turn without waiting for it: `{it} wait --id {} --timeout 100`, run again when it prints {{\"timedOut\": true}}.",
            id.unwrap_or_default()
        )
    } else {
        format!(
            "{ends}{}. End your turn, and do not wait for it.",
            if small.is_some() { ", and reaches this conversation as a message that begins [It]" } else { "" }
        )
    };
    let mut out = Making::new();
    for key in ["call", "id", "workspace"] {
        out.maybe(key, begun.get(key));
    }
    out.maybe("replaced", replaced.as_ref());
    out.put("next", text(next));
    Ok(out.done().into())
}
fn r_action(r: &Run, function: &str, args: Value) -> Tried<Value> {
    call(&r.home, Kind::Action, function, args)
}

// ---------- what a person did ----------

pub fn ack(r: &Run) -> Tried<Said> {
    let id = r.word(0, "which action", "ack")?;
    let done = r.mutation("delivery:handedOff", object([("id", text(id)), ("route", text("manual"))]))?;
    // Nothing had delivered it: the agent came and took it from what was waiting
    if done.truthy() && !done.get("already").is_some_and(Value::truthy) {
        let after = usage::now().map_or(0.0, |n| n.as_millis() as f64) - done.get("at").and_then(Value::number).unwrap_or(f64::NAN);
        let agent = usage::agent(done.get("harness").and_then(Value::str));
        r.usage.record(&r.home, "answer.delivered", object([("path", text("waited")), ("after", text(usage::band(after))), ("agent", text(agent))]));
    }
    let outcome = text(if r.args.on("failed") { "failed" } else { "succeeded" });
    r.mutation("delivery:settle", object([("id", text(id)), ("outcome", outcome.clone())]))?;
    Ok(object([("id", text(id)), ("outcome", outcome)]).into())
}

/// One action in full: for data too long to have been shown, or to check a repeat.
fn whole(c: &Value) -> Making {
    let mut out = Making::new();
    out.all(&printed(c));
    for key in ["delivery", "route", "outcome"] {
        out.maybe(key, c.get(key));
    }
    // The calls of its agent's are said with an action as it arrives, and not again with one that is looked up
    let mut alone = Making::new();
    c.entries().iter().filter(|(k, _)| k != b"callPutAway" && k != b"callOpen").for_each(|(k, v)| alone.put(&String::from_utf8_lossy(k), v.clone()));
    out.put("text", text(described(&alone.done())));
    out
}
/// What an agent in Codex is told to do so that saving what an action carried is approved once:
/// Codex asks before each `it save`, and runs what is approved inside its sandbox, where `it` reaches nothing.
const CODEX_SAVE_ESCALATE: &str = "Codex asks the user before every `it save`, and runs the command they approve inside its sandbox, where `it` cannot reach It, unless you asked for it outside. Give every `it save` with `sandbox_permissions` set to `\"require_escalated\"` and a `justification` from the start, and the user is asked once. If Codex refuses that without asking the user, do not ask again: at once, say so above the page with `it say <page-id> \"<words>\"`, and carry on with the action text. Where they have this conversation open in Codex in a terminal and Codex said its automatic review refused it, the words are: Codex would not let me save the file you sent. If /permissions in Codex offers “Ask for approval”, choose it and send the file again, and Codex will ask you first. Anywhere else, they say what Codex said.";
/// Whether Codex may be the app that ran this command.
fn in_codex() -> bool {
    env::set("CODEX_THREAD_ID") && session::asked().is_some_and(|a| a.harness == "codex" || a.unsettled.iter().any(|h| h == "codex"))
}
pub fn action(_: &Run, c: Value) -> Tried<Said> {
    let c = problem::whole(c)?;
    let mut out = whole(&c);
    let written = || {
        let mut left = Vec::new();
        crate::actions::without_files(&payload(&c), 0, &mut left);
        !left.is_empty()
    };
    // In Codex, how to save what it carried with one approval, said where there is something to save
    if in_codex() && (c.get("files").and_then(Value::list).is_some_and(|f| !f.is_empty()) || written()) {
        out.put("saveInCodex", text(CODEX_SAVE_ESCALATE));
    }
    Ok(out.done().into())
}

/// What `it save` says of its words and switches, whatever else is wrong with them.
pub fn save_fits(a: &Args) -> Tried<()> {
    if a.words.len() != 2 || a.words.iter().any(|w| w.is_empty() || w.starts_with('-')) {
        return Err(both("Say which action and file to save.", "save"));
    }
    let given = a.texts("number");
    if given.len() > 1 {
        return Err(invalid("--number may be given only once.", None));
    }
    let whole = |n: &str| n.bytes().all(|c| c.is_ascii_digit()) && !n.starts_with('0') && n.parse::<u64>().is_ok_and(|n| n < 1 << 53);
    if given.first().is_some_and(|n| !whole(n)) {
        return Err(invalid("--number is the number of one of the files the action carried, from 1.", None));
    }
    Ok(())
}
pub fn save(r: &Run) -> Tried<Said> {
    let (id, to) = (r.args.words[0], r.args.words[1]);
    let c = r.query("delivery:get", object([("id", text(id))])).map_err(|mut p| {
        // Codex runs what the person approves inside its sandbox, unless the agent asked for it outside
        if in_codex() && p.code == "blocked" {
            p.hint = Some(format!("{CODEX_SAVE_ESCALATE} {}", p.hint.unwrap_or_default()).trim().to_string());
        }
        p
    })?;
    let number = r.args.text("number").map_or(1.0, number);
    let mut out = whole(&c);
    if c.get("files").and_then(Value::list).is_some_and(|f| !f.is_empty()) {
        out.put("saved", crate::save::attached(&r.home, id, number, to)?);
        return Ok(out.done().into());
    }
    // An action from a page that wrote a picture into what it carried, as text
    if number != 1.0 {
        return Err(invalid("That action carried no files but a picture written into what it carried, which is number 1.", None));
    }
    let mut left = Vec::new();
    let rest = crate::actions::without_files(&payload(&c), 0, &mut left);
    let (kind, base64) = left
        .into_iter()
        .next()
        .ok_or_else(|| invalid("This action carried no picture or other file to save.", Some(&format!("Run `it action {id}` to read what it carried."))))?;
    let (at, bytes) = crate::save::written(to, &base64)?;
    // Printed without the picture's text, which is what the file is for
    out.put("data", rest);
    out.put("saved", object([("file", text(at)), ("type", text(kind)), ("bytes", Value::Number(bytes as f64))]));
    Ok(out.done().into())
}

fn list_of(value: Value) -> Tried<Vec<Value>> {
    match value {
        Value::List(list) if list.iter().all(|one| matches!(one, Value::Object(_))) => Ok(list),
        _ => Err(problem::odd()),
    }
}
/// Says something beside what is printed, on standard error.
pub fn aside(note: &str) {
    sys::print(2, &[object([("note", text(note))]).json(), b"\n".to_vec()].concat());
}
/// `it actions`: what waits to be answered.
pub fn actions(r: &Run) -> Tried<Said> {
    let a = &r.args;
    let (id, after, all) = (a.text("id"), a.text("after"), a.on("all"));
    if a.on("follow") {
        return match id.filter(|id| !id.is_empty() && !all) {
            Some(id) => crate::follow::actions(r, id, after),
            None => Err(invalid("A read-only action stream needs exactly one --id.", Some("it actions --id <id> --follow"))),
        };
    }
    let named = id.filter(|id| !id.is_empty());
    if after.is_some() && named.is_none() {
        return Err(invalid("--after pages through what waits on one page: name it with --id.", Some("it actions --id <id> --after <cursor>")));
    }
    if named.is_some() && all {
        return Err(invalid("--id lists what waits on one page, and --all what waits on every one: give one of them.", None));
    }
    if let Some(id) = named {
        return on_page(r, id, after);
    }
    // An agent is listed what waits on its own conversation's pages, under every id the conversation
    // has had, and on pages no conversation has: what is done on another's page is that one's to answer
    let mine = session::asked();
    let ids = mine.map(|m| known_as(r.home.json("aliases.json").as_ref(), &m.harness, &m.id)).unwrap_or_default();
    let of = |c: &Value, key: &str| c.get(key).cloned().unwrap_or(Value::Null);
    let own = || -> Tried<(Vec<Value>, bool)> {
        let mut own: Vec<Value> = Vec::new();
        for (harness, id) in &ids {
            let each = match r.query("delivery:allWaiting", object([("for", session::conversation(harness, id))])) {
                Ok(each) => list_of(each)?,
                // An It of an earlier version lists for no conversation. Only on its word that it does not is everyone's read here for this one's
                Err(p) if token::takes(&Place::find(&r.home)?, TAKES_CONVERSATIONS) != Some(false) => return Err(p),
                Err(_) => {
                    let everyones = list_of(r.query("delivery:allWaiting", object([]))?)?;
                    let ours = |c: &Value| c.given("session").is_none_or(|s| ids.iter().any(|(h, i)| *s == session::conversation(h, i)));
                    return Ok((everyones.into_iter().filter(ours).collect(), false));
                }
            };
            for click in each {
                match own.iter_mut().find(|c| of(c, "id") == of(&click, "id")) {
                    Some(there) => *there = click,
                    None => own.push(click),
                }
            }
        }
        own.sort_by(|a, b| of(b, "at").number().unwrap_or(0.0).total_cmp(&of(a, "at").number().unwrap_or(0.0)));
        own.truncate(50);
        Ok((own, true))
    };
    if mine.is_some() && !all {
        if let Some(unsure) = session::note("These are the actions on the pages of", "run it again with IT_HARNESS and IT_SESSION set to your own.") {
            aside(&unsure);
        }
        let (own, whole) = own()?;
        if !whole {
            aside(
                "The It this machine asked is of an earlier version than this command, and lists only the newest 50 actions across every conversation. These are the ones among them on this conversation’s pages and on pages that no conversation has, so they may not be all of them until that It is updated: with `it upgrade` on the machine it runs on, or the Update button on its Machines page.",
            );
        }
        return Ok(Value::List(own.iter().map(printed).collect()).into());
    }
    // A person or a script is listed everything, and so is whoever asks for it with --all. An agent is told which are another conversation's
    let everyones = list_of(r.query("delivery:allWaiting", object([]))?)?;
    let own = if mine.is_some() { Some(own()?.0) } else { None };
    let said = everyones.iter().map(|c| {
        let mut out = Making::new();
        out.all(&printed(c));
        if own.as_ref().is_some_and(|own| !own.iter().any(|m| of(m, "id") == of(c, "id"))) {
            out.put("forAnotherConversation", Value::Bool(true));
        }
        out.done()
    });
    Ok(Value::List(said.collect()).into())
}
pub(crate) const OLDER: &str = "The It this machine asked is of an earlier version than this command";
pub(crate) const UPDATE: &str = "until that It is updated: with `it upgrade` on the machine it runs on, or the Update button on its Machines page";
/// Whether the It this machine asks lists the actions on a page a few at a time.
pub(crate) fn paged(home: &Home, place: &Place) -> Tried<bool> {
    token::says(place, TAKES_WAITING_PAGE).map_err(|fault| {
        // Kept from the network, as a sandbox keeps a command, says nothing of whether It is running
        let why = crate::service::unreached(home, place, fault);
        if why.code == "blocked" {
            return why;
        }
        Problem::new("It could not be asked which ways of reading a page’s actions it takes, so none was asked for.", "offline", Some("Run `it status`."))
    })
}
/// The actions waiting on one page, within what is printed at the most.
fn on_page(r: &Run, id: &str, after: Option<&str>) -> Tried<Said> {
    if !paged(&r.home, &Place::find(&r.home)?)? {
        if after.is_some() {
            return Err(invalid(&format!("{OLDER}, and cannot list the actions on a page after a cursor {UPDATE}."), None));
        }
        // What such an It lists: the oldest 50, which is all of them while fewer wait
        let old: Vec<Value> = list_of(r.query("delivery:waiting", object([("slug", text(id))]))?)?.iter().map(printed).collect();
        let many = old.len() >= 50;
        let (list, left) = bounded(old, false);
        if many || left > 0 {
            aside(&format!("{OLDER}, and lists only the oldest 50 actions waiting on a page: newer ones are not listed here while those wait, {UPDATE}."));
        }
        return Ok(Value::List(list).into());
    }
    let mut args = Making::new();
    args.put("slug", text(id));
    args.maybe("after", after.map(text).as_ref());
    let got = r.query("delivery:waitingPage", args.done())?;
    let waiting = got.get("actions").and_then(Value::list).unwrap_or_default().iter().map(printed).collect();
    let (list, left) = bounded(waiting, after.is_none());
    let is = |key| got.get(key).is_some_and(Value::truthy);
    match after {
        None if is("earlier") || left > 0 => {
            aside(&format!(
                "Older actions wait on this page than these. To read every one, oldest first, run `it actions --id {id} --after 0`, and again with --after set to the cursor of the last one listed."
            ));
        }
        Some(after) if is("more") || left > 0 => {
            let last = list.last().and_then(|l| l.get("cursor")).and_then(Value::str).unwrap_or(after);
            aside(&format!("More actions wait after these: run `it actions --id {id} --after {last}`."));
        }
        _ => {}
    }
    Ok(Value::List(list).into())
}

// ---------- pages and displays ----------

/// How long ago something was, in a word or two.
pub fn ago(at: Option<&Value>) -> String {
    let Some(at) = at.and_then(Value::number).filter(|n| n.is_finite()) else { return String::new() };
    let s = ((usage::now().map_or(at, |n| n.as_millis() as f64) - at) / 1000.0 + 0.5).floor().max(0.0);
    let whole = |of: f64| (s / of + 0.5).floor();
    match s {
        s if s < 45.0 => "just now".into(),
        s if s < 3600.0 => format!("{} min ago", whole(60.0).max(1.0)),
        s if s < 86_400.0 => format!("{} h ago", whole(3600.0)),
        _ => format!("{} d ago", whole(86_400.0)),
    }
}
/// Rows set in columns, each as wide as its widest cell, for a person to read.
fn columns(rows: &[Vec<String>]) -> Vec<String> {
    let long = |cell: &String| cell.encode_utf16().count();
    let wide = |i: usize| rows.iter().filter_map(|r| r.get(i)).map(long).max().unwrap_or(0);
    let row = |r: &Vec<String>| {
        let cells: Vec<String> =
            r.iter().enumerate().map(|(i, c)| if i + 1 == r.len() { c.clone() } else { format!("{c}{}", " ".repeat(wide(i) - long(c))) }).collect();
        cells.join("  ").trim_end_matches(js::space).to_string()
    };
    rows.iter().map(row).collect()
}
/// A cell of a value, as text has it.
fn cell(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::Text(t)) => String::from_utf8_lossy(t).into_owned(),
        Some(v) => json_of(v),
    }
}
pub fn app_name(id: Option<&Value>) -> String {
    let id = id.and_then(Value::str).unwrap_or_default();
    match arrives::app(id) {
        "this agent app" => id.into(),
        app => app.into(),
    }
}
pub fn list(_: &Run, got: Value) -> Tried<Said> {
    let pages = Value::List(list_of(got)?.iter().map(page).collect());
    Ok(either(pages, |pages| {
        let pages = pages.list().unwrap_or_default();
        if pages.is_empty() {
            return vec!["No pages yet. An agent makes one with `it create`.".into()];
        }
        let row = |p: &Value| {
            let on: Vec<String> = [app_name(p.get("agent")), cell(p.get("machine"))].into_iter().filter(|s| !s.is_empty()).collect();
            let pending = p.get("pending").and_then(Value::number).filter(|n| *n > 0.0);
            vec![
                format!("  {}", cell(p.get("id"))),
                // By the name the person sees it under on the site, where a workspace shows it
                cell(p.given("shownAs").or(p.get("title"))),
                format!("{}{}", on.join(" on "), if p.get("workspace").is_some_and(Value::truthy) { ", in a workspace" } else { "" }),
                ago(p.get("updatedAt")),
                pending.map(|n| format!("{n} waiting")).unwrap_or_default(),
            ]
        };
        let mut said = vec![format!("{} {}, the newest first:", pages.len(), if pages.len() == 1 { "page" } else { "pages" })];
        said.extend(columns(&pages.iter().map(row).collect::<Vec<_>>()));
        said
    }))
}
pub fn displays(_: &Run, got: Value) -> Tried<Said> {
    let got = Value::List(list_of(got)?);
    Ok(either(got, |got| {
        let all = got.list().unwrap_or_default();
        if all.is_empty() {
            return vec!["No display is paired. `it site` opens the site in a browser on this machine and pairs that browser.".into()];
        }
        let no = Some(&Value::Bool(false));
        let row = |d: &Value| {
            let locked = d.given("lockedTo").map(|l| format!(", locked to {}", json_of(l.get("title").unwrap_or(&Value::Null)))).unwrap_or_default();
            vec![
                format!("  {}", cell(d.get("name"))),
                format!(
                    "{}{}{locked}",
                    if d.get("paired") == no { "not paired any more" } else { "paired" },
                    if d.get("agents") == no { ", closed to agents" } else { "" }
                ),
                if d.get("lastSeenAt").is_some_and(Value::truthy) { format!("seen {}", ago(d.get("lastSeenAt"))) } else { "never seen".into() },
                cell(d.get("id")),
            ]
        };
        let mut said = vec![format!("{} display{}:", all.len(), if all.len() == 1 { "" } else { "s" })];
        said.extend(columns(&all.iter().map(row).collect::<Vec<_>>()));
        said.push("A display is named with --on \"<name>\", or by the id beside it with --on-id <id>.".into());
        said
    }))
}
pub fn whoami(_: &Run, me: Value) -> Tried<Said> {
    if me == Value::Null {
        return Ok(me.into());
    }
    Ok(either(me, |me| {
        let of = |key: &str| me.get(key).and_then(Value::list).unwrap_or_default().to_vec();
        let on: Vec<String> = of("harnesses")
            .iter()
            .filter(|h| matches!(h.get("addon").and_then(Value::str), Some("connected" | "needs_approval")))
            .map(|h| app_name(h.get("id")))
            .collect();
        let woken: Vec<String> = of("wakes").iter().map(|w| app_name(w.get("harness"))).collect();
        vec![
            format!("It knows this machine as “{}”.", cell(me.get("name"))),
            if on.is_empty() { "No agent app is connected here.".into() } else { format!("Connected here: {}.", on.join(", ")) },
            if woken.is_empty() {
                "No closed conversation is reopened here: Auto-wake is off for every agent app.".into()
            } else {
                format!("Closed conversations are reopened for: {}.", woken.join(", "))
            },
        ]
    }))
}
pub fn read(r: &Run) -> Tried<Said> {
    let id = r.word(0, "which page", "read")?;
    let of = || object([("slug", text(id))]);
    let [found, state, actions] = queries(&r.home, [("artifacts:get", of()), ("state:get", of()), ("actions:forArtifact", of())])?;
    let mut out = Making::new();
    out.all(&page(&found));
    out.put("state", parsed(state.get("json"), object([])));
    out.maybe("stateRevision", state.get("revision"));
    let recent = list_of(actions)?.into_iter().map(|a| {
        let mut one = Making::new();
        a.entries().iter().filter(|(k, _)| k != b"payload").for_each(|(k, v)| one.put(&String::from_utf8_lossy(k), v.clone()));
        one.put("data", payload(&a));
        one.done()
    });
    out.put("recentActions", Value::List(recent.collect()));
    Ok(out.done().into())
}

/// Takes a page away. That is asked for and not yet done: it is waited for briefly, and there is a way to look again.
pub fn delete(r: &Run) -> Tried<Said> {
    let id = r.word(0, "which page", "delete")?;
    let status = r.args.on("status");
    let job = if status { None } else { r.mutation("artifacts:remove", object([("slug", text(id))]))?.get("job").filter(|j| j.truthy()).cloned() };
    let hint = format!("Run `it delete {id} --status` to check again. It keeps trying while it is running.");
    let pending = |hint: &str| object([("requested", text(id)), ("job", job.clone().unwrap_or(Value::Null)), ("state", text("pending")), ("hint", text(hint))]);
    // Earlier functions take a deletion without a receipt, which proves no completion
    if !status && job.is_none() {
        return Ok(pending("Deletion was requested, but this backend cannot confirm completion. Start It with the current backend functions.").into());
    }
    let until = Instant::now() + Duration::from_secs(5);
    while Instant::now() < until {
        let asked = job.clone().map_or_else(|| object([("slug", text(id))]), |job| object([("job", job)]));
        let left = until.saturating_duration_since(Instant::now());
        let receipt = match within(&r.home, Kind::Query, "deletions:get", asked, left) {
            Ok(receipt) => receipt,
            Err(p) if status => return Err(p),
            Err(_) => return Ok(pending(&format!("Completion could not be checked. {hint}")).into()),
        };
        let mut out = Making::new();
        out.put("requested", text(id));
        for key in ["job", "state", "attempts", "nextAt", "completedAt"] {
            out.maybe(key, receipt.get(key));
        }
        match receipt.get("state").and_then(Value::str) {
            Some("completed") => out.put("deleted", text(id)),
            state if status || state == Some("retrying") => out.put("hint", text(&hint)),
            _ => {
                files::sleep(250.0);
                continue;
            }
        }
        return Ok(out.done().into());
    }
    Ok(pending(&hint).into())
}

pub fn open(r: &Run) -> Tried<Said> {
    let id = r.word(0, "which page", "open")?;
    pages::open(r, id).map(Into::into)
}
pub fn notify(r: &Run) -> Tried<Said> {
    let at = pages::Where::of(&r.args)?;
    let words = r.args.rest(0);
    let piped = if words.is_empty() { piped()?.map(|p| String::from_utf8_lossy(&p).into_owned()) } else { None };
    let words = need(Some(piped.as_deref().unwrap_or(&words)), "what to say", "notify \"<text>\"")?;
    pages::notify(r, &at, words).map(Into::into)
}
fn published(r: &Run, update: bool) -> Tried<Said> {
    let piped = || piped();
    let (value, hint) = publish::run(r, update, piped)?;
    // A person at a terminal is told it in a line of its own, beside the JSON
    Ok(Said { value: Some(value), lines: hint.filter(|_| problem::for_person()).into_iter().collect() })
}
pub fn create(r: &Run) -> Tried<Said> {
    published(r, false)
}
pub fn update(r: &Run) -> Tried<Said> {
    published(r, true)
}
/// Which conversation this runs in, as far as its app lets that be told, and with `--arrives` how
/// what the person does gets there, for the page named after it or for all of them. The full
/// program asks it before some commands of its own (`FIRST_WORDS`).
pub fn conversation(words: &[String]) -> i32 {
    let (home, mut out) = (Home::find(), Making::new());
    if let Some(mine) = session::asked() {
        out.all(&mine.value());
        out.maybe("workspace", session::workspace().map(text).as_ref());
        out.maybe("addon", arrives::addon_here(&mine.harness).map(Value::Bool).as_ref());
    } else if crate::notes::unloaded_opencode() {
        // One that has not loaded It's add-on does not say which conversation a command is of
        out.put("harness", text("opencode"));
    }
    if words.first().is_some_and(|w| w == "--arrives") {
        bind(&home);
        if let Some(stands) = arrives::stands(&home, About { page: words.get(1).map(String::as_str), ..About::default() }) {
            out.put("arrives", stands.arrives);
            out.maybe("tell", stands.tell.map(text).as_ref());
            for (name, _) in [("restarts", stands.restarts), ("asleep", stands.asleep)].into_iter().filter(|(_, so)| *so) {
                out.put(name, Value::Bool(true));
            }
        }
    }
    (!sys::print(1, &out.done().json())).into()
}
pub fn version(_: &Run) -> Tried<Said> {
    Ok(object([("version", text(VERSION)), ("protocol", Value::Number(PROTOCOL_VERSION as f64))]).into())
}
