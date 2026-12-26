//! Which conversation a command runs in, and which workspace that was started for.

use crate::env;
use crate::js::{Value, object, text};
use crate::maps::Map;
use std::sync::OnceLock;
use std::sync::atomic::Ordering::Relaxed;

/// The variable each app sets, by itself, for the commands its agent runs, in the order they are guessed in.
const OWN_MARKS: [(&str, &str); 6] = [
    ("CODEX_THREAD_ID", "codex"),
    ("OPENCLAW_SESSION_ID", "openclaw"),
    ("HERMES_SESSION_ID", "hermes"),
    ("OPENCODE_SESSION_ID", "opencode"),
    ("PI_SESSION_ID", "pi"),
    ("CLAUDE_CODE_SESSION_ID", "claude-code"),
];

/// The conversation a command is taken to be in.
#[derive(Debug, PartialEq)]
pub struct Asking {
    pub harness: String,
    pub id: String,
    /// The other apps whose marks were on the command too, where which of them ran it could not be seen.
    pub unsettled: Vec<String>,
}
impl Asking {
    pub fn value(&self) -> Value {
        conversation(&self.harness, &self.id)
    }
}
pub fn conversation(harness: &str, id: &str) -> Value {
    object([("harness", text(harness)), ("id", text(id))])
}

/// The conversation this command runs in, where an app marked it as its agent's.
pub fn asked() -> Option<&'static Asking> {
    static ASKED: OnceLock<Option<Asking>> = OnceLock::new();
    let find = || {
        let marks = OWN_MARKS.iter().filter_map(|(name, harness)| Some((*harness, env::text(name)?))).collect();
        choose(env::text("IT_HARNESS").zip(env::text("IT_SESSION")), marks, above)
    };
    ASKED.get_or_init(find).as_ref()
}

fn choose(pair: Option<(String, String)>, marks: Vec<(&str, String)>, above: impl Fn() -> Vec<&'static str>) -> Option<Asking> {
    // Every app whose mark is there, with the conversation it names, in the order of the guess
    let mut marked: Vec<(String, String)> = pair.iter().filter(|(harness, _)| harness != "claude-code").cloned().collect();
    let extra = marks.into_iter().map(|(h, id)| (h.to_string(), id)).chain(pair.clone());
    for (harness, id) in extra {
        if !marked.iter().any(|(h, _)| *h == harness) {
            marked.push((harness, id));
        }
    }
    let mut known = marked.len() == 1;
    let mut harness = marked.first()?.0.clone();
    if !known {
        // Two apps' marks are there: the one whose process is nearest above this command ran it
        let apps = above();
        let named = pair.as_ref().map(|(h, _)| h.clone());
        match apps.iter().find(|app| marked.iter().any(|(h, _)| h == *app)) {
            None => harness = named.unwrap_or(harness),
            // A pair that names an app that is nowhere above was set by someone who meant it
            Some(_) if named.as_ref().is_some_and(|h| h != "claude-code" && !apps.contains(&h.as_str())) => harness = named.unwrap_or(harness),
            Some(nearest) => {
                harness = nearest.to_string();
                known = true;
            }
        }
    }
    let id = marked.iter().find(|(h, _)| *h == harness).map(|(_, id)| id.clone())?;
    let unsettled = if known { Vec::new() } else { marked.into_iter().map(|(h, _)| h).filter(|h| *h != harness).collect() };
    Some(Asking { harness, id, unsettled })
}

/// The workspace this command's conversation was started for. The variables that name it reach
/// commands of other conversations too, so it is given only where they fit this one.
pub fn workspace() -> Option<String> {
    let (workspace, app) = env::text("IT_WORKSPACE").zip(env::text("IT_WORKSPACE_FOR"))?;
    let id = workspace.strip_prefix('w')?;
    let shaped = (16..=32).contains(&id.len()) && id.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    let chosen = env::text("IT_WORKSPACE_SESSION");
    let fits = |a: &Asking| a.unsettled.is_empty() && a.harness == app && chosen.is_none_or(|c| c == a.id);
    (shaped && asked().is_some_and(fits)).then_some(workspace)
}

/// What a command says beside its result where the conversation it acted for was a choice among
/// several: which one was chosen, which other apps had marked the command, and what to do if that is wrong.
pub fn note(did: &str, otherwise: &str) -> Option<String> {
    asked().filter(|a| !a.unsettled.is_empty()).map(|asked| noted(asked, did, otherwise))
}
fn noted(asked: &Asking, did: &str, otherwise: &str) -> String {
    let others = crate::pages::joined(&asked.unsettled.iter().map(|h| name(h).to_string()).collect::<Vec<_>>());
    format!(
        "{did} the {} conversation {}. This command also carried the marks of {others}, and which of them ran it could not be told. If that is not the conversation you are in, {otherwise}",
        name(&asked.harness),
        asked.id
    )
}
/// An agent app's name as a person knows it (`APP_NAMES`).
fn name(harness: &str) -> &str {
    match harness {
        "hermes" => "Hermes",
        harness => match crate::arrives::app(harness) {
            "this agent app" => harness,
            app => app,
        },
    }
}

/// A process, as far as this needs to know it.
#[derive(Clone, Default)]
struct Process {
    parent: u32,
    /// Its program, and the first words after it.
    words: Vec<String>,
    /// It is a runtime, and which script it runs cannot be told, since the system gives its words run together.
    unsure: bool,
}
/// The agent apps this program was started from, the nearest first. On Windows it is not looked up.
pub fn above() -> Vec<&'static str> {
    let (from, asked) = (crate::sys::parent(), crate::usage::WITHIN.load(Relaxed));
    if !cfg!(target_os = "macos") {
        return apps(begins(from, asked, process), process);
    }
    let mut all = table(&ps(&["-A", "-o", "pid=", "-o", "ppid=", "-o", "comm="]));
    let from = begins(from, asked, |pid| all.get(&pid).cloned());
    // What a runtime runs is asked only of those above this program
    let mut runs = Vec::new();
    apps(from, |pid| {
        let one = all.get(&pid)?;
        runs.extend(one.words.first().filter(|program| runtime(&named(program))).map(|_| pid.to_string()));
        Some(one.clone())
    });
    if !runs.is_empty() {
        put_words(&mut all, &ps(&["-o", "pid=", "-o", "args=", "-p", &runs.join(",")]));
    }
    apps(from, |pid| all.get(&pid).cloned())
}
/// Where the looking begins: above the full program where that asked, which is no app, and which is
/// itself a script that a runtime runs where It is run from its source. On a Mac such a one ends the looking.
fn begins(parent: u32, asked: bool, mut look: impl FnMut(u32) -> Option<Process>) -> u32 {
    if asked { look(parent).map_or(0, |full| full.parent) } else { parent }
}
/// The apps among a process and those above it, up to the first that cannot be read, or that may
/// be an app which this cannot tell: one further up is then not taken for the one that ran the command.
fn apps(mut pid: u32, mut look: impl FnMut(u32) -> Option<Process>) -> Vec<&'static str> {
    let (mut found, mut seen) = (Vec::new(), Vec::new());
    while pid > 1 && !seen.contains(&pid) && seen.len() < 40 {
        seen.push(pid);
        let Some(one) = look(pid).filter(|one| !one.unsure) else { break };
        found.extend(app(&one.words).filter(|a| !found.contains(a)));
        pid = one.parent;
    }
    found
}
/// A process on Linux, as the system describes it: what started it, and the first words of its command line.
fn process(pid: u32) -> Option<Process> {
    use std::io::Read;
    let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
    // "pid (name) state parent ...": the name can itself hold brackets, so it ends at the last
    let close = stat.iter().rposition(|c| *c == b')')?;
    let parent = String::from_utf8_lossy(stat.get(close + 2..)?).split(' ').nth(1)?.parse().ok()?;
    let mut start = Vec::new();
    if let Ok(file) = std::fs::File::open(format!("/proc/{pid}/cmdline")) {
        let _ = file.take(4096).read_to_end(&mut start);
    }
    let whole = String::from_utf8_lossy(&start).into_owned();
    let mut words: Vec<&str> = whole.split('\0').collect();
    // A full buffer may have cut the last word short
    if start.len() == 4096 {
        words.pop();
    }
    Some(Process { parent, words: words.into_iter().filter(|w| !w.is_empty()).take(16).map(str::to_string).collect(), unsure: false })
}
/// What the `ps` of a Mac prints, or nothing. Each column is asked for by an option of its own: given
/// as one list, everything after the first `=` is taken for a heading.
fn ps(what: &[&str]) -> String {
    let mut ps = std::process::Command::new("/bin/ps");
    let ran = crate::service::run(ps.arg("-ww").args(what), std::time::Duration::from_secs(2));
    ran.filter(|(code, _)| *code == 0).map(|(_, said)| String::from_utf8_lossy(&said).into_owned()).unwrap_or_default()
}
/// The processes in what `ps` printed of them: number, parent, and the program, which runs to the end of its line and may have spaces in it.
fn table(said: &str) -> Map<u32, Process> {
    let row = |line: &str| {
        let (pid, rest) = line.trim().split_once(char::is_whitespace)?;
        let (parent, program) = rest.trim_start().split_once(char::is_whitespace)?;
        Some((pid.parse().ok()?, Process { parent: parent.parse().ok()?, words: vec![program.trim().into()], unsure: false }))
    };
    said.lines().filter_map(row).collect()
}
/// Adds the words after each program, which `ps` prints run together: the program is taken off the
/// front, as it is already known, and the rest is split. A script in a folder with a space in its name is then two words.
fn put_words(all: &mut Map<u32, Process>, said: &str) {
    let file = |path: &str| std::path::Path::new(path).is_file();
    for line in said.lines() {
        let Some((pid, words)) = line.trim().split_once(char::is_whitespace) else { continue };
        let Some(one) = pid.parse().ok().and_then(|pid: u32| all.get_mut(&pid)) else { continue };
        let program = one.words.first().cloned().unwrap_or_default();
        let Some(after) = words.trim_start().strip_prefix(program.as_str()) else { continue };
        one.words.truncate(1);
        one.words.extend(after.split_whitespace().take(15).map(str::to_string));
        // What stands where an app's launcher does may be only the beginning of a longer path. A path
        // among the words after it does not make it so where the launcher is there and nothing longer is
        let longer = script(&one.words).filter(|s| launcher(s).is_some()).is_some_and(|script| {
            let at = one.words.iter().position(|w| *w == script).unwrap_or(0) + 1;
            let mut path = script.clone();
            one.words[at..].iter().any(|w| !w.starts_with('-') && w.contains('/'))
                && (!file(&script)
                    || one.words[at..].iter().any(|word| {
                        path = format!("{path} {word}");
                        file(&path)
                    }))
        });
        one.unsure = runtime(&named(&program)) && (app(&one.words).is_none() || longer);
    }
}
/// Which agent app a process is, if it is one: by its program's own name, or for a runtime by the
/// script it runs.
fn app(words: &[String]) -> Option<&'static str> {
    let own = |name: &str| ["codex", "pi", "hermes", "opencode", "openclaw"].into_iter().find(|p| *p == name).or((name == "claude").then_some("claude-code"));
    let program = named(words.first()?);
    if let Some(app) = own(&program) {
        return Some(app);
    }
    let script = script(words).filter(|_| runtime(&program))?.replace('\\', "/");
    const PACKAGES: [(&str, &str); 6] = [
        ("@anthropic-ai/claude-code", "claude-code"),
        ("@openai/codex", "codex"),
        ("@mariozechner/pi-coding-agent", "pi"),
        ("@earendil-works/pi-coding-agent", "pi"),
        ("opencode-ai", "opencode"),
        ("openclaw", "openclaw"),
    ];
    let packaged = PACKAGES.iter().find(|(folder, _)| script.contains(&format!("/node_modules/{folder}/"))).map(|(_, app)| *app);
    packaged.or_else(|| own(&launcher(&script)?.to_lowercase()))
}
/// A program by its name alone.
fn named(program: &str) -> String {
    let name = program.replace('\\', "/").rsplit('/').next().unwrap_or_default().to_lowercase();
    name.strip_suffix(".exe").map(str::to_string).unwrap_or(name)
}
/// Whether a program is one that runs scripts, by its name.
fn runtime(name: &str) -> bool {
    ["node", "nodejs", "bun", "deno"].contains(&name) || name.strip_prefix("python").is_some_and(|v| v.bytes().all(|c| c.is_ascii_digit() || c == b'.'))
}
/// What a script is called that stands where an install leaves an app's launcher.
fn launcher(script: &str) -> Option<&str> {
    let (folder, name) = script.rsplit_once('/')?;
    Some(name).filter(|name| !name.is_empty() && matches!(folder.rsplit('/').next(), Some("bin" | ".bin")))
}
/// The script a runtime was given: its first word that is neither a switch nor what a switch is followed by.
fn script(words: &[String]) -> Option<String> {
    const TAKES_A_WORD: [&str; 13] =
        ["-r", "--require", "--import", "--loader", "--experimental-loader", "-C", "--conditions", "--env-file", "--title", "--preload", "--cwd", "-W", "-X"];
    const RUNS_NO_FILE: [&str; 7] = ["-e", "--eval", "-p", "--print", "-c", "-m", "-"];
    let mut i = 1;
    while let Some(word) = words.get(i).map(String::as_str) {
        if RUNS_NO_FILE.contains(&word) {
            return None;
        }
        if word == "--" {
            return words.get(i + 1).cloned();
        }
        if TAKES_A_WORD.contains(&word) {
            i += 1;
        } else if !word.starts_with('-') && !(i == 1 && word == "run") {
            return Some(word.into());
        }
        i += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pick(pair: Option<(&str, &str)>, marks: &[(&'static str, &str)], apps: &[&'static str]) -> (String, String, usize) {
        let pair = pair.map(|(h, s)| (h.to_string(), s.to_string()));
        let a = choose(pair, marks.iter().map(|(h, s)| (*h, s.to_string())).collect(), || apps.to_vec()).unwrap();
        (a.harness, a.id, a.unsettled.len())
    }
    fn said(h: &str, id: &str, n: usize) -> (String, String, usize) {
        (h.into(), id.into(), n)
    }
    #[test]
    fn the_app_that_ran_the_command_is_told_as_the_full_program_tells_it() {
        assert_eq!(choose(None, vec![], Vec::new), None);
        // One app: Claude Code's own variable over the pair, any other app's pair over its variable
        assert_eq!(pick(Some(("claude-code", "old")), &[("claude-code", "new")], &[]), said("claude-code", "new", 0));
        assert_eq!(pick(Some(("codex", "pair")), &[("codex", "own")], &[]), said("codex", "pair", 0));
        // Two: the nearest above, then the pair, then the first of the guess
        assert_eq!(pick(None, &[("codex", "x"), ("claude-code", "c")], &["claude-code", "codex"]), said("claude-code", "c", 0));
        assert_eq!(pick(Some(("claude-code", "c")), &[("codex", "x"), ("claude-code", "c")], &[]), said("claude-code", "c", 1));
        assert_eq!(pick(None, &[("codex", "x"), ("claude-code", "c")], &[]), said("codex", "x", 1));
        assert_eq!(pick(Some(("openclaw", "o")), &[("codex", "x")], &["codex"]), said("openclaw", "o", 1));
    }
    #[test]
    fn with_two_apps_on_a_command_the_other_is_named_wherever_it_is_not_known() {
        let marks: [(&str, Option<&'static str>); 6] = [
            ("claude-code", Some("claude-code")),
            ("codex", Some("codex")),
            ("pi", Some("pi")),
            ("hermes", Some("hermes")),
            ("opencode", None),
            ("openclaw", None),
        ];
        const GUESS: [&str; 6] = ["codex", "openclaw", "hermes", "opencode", "pi", "claude-code"];
        for (outer, one) in marks {
            for (inner, two) in marks.into_iter().filter(|(app, _)| *app != outer) {
                // What each leaves on the commands of its agent: a variable of its own, or a pair that is put over the other's
                let mut own: Vec<(&'static str, &str)> = [(one, "outer"), (two, "inner")].into_iter().filter_map(|(app, id)| Some((app?, id))).collect();
                own.sort_by_key(|(app, _)| GUESS.iter().position(|a| a == app));
                let pair = if two.is_none() { Some((inner, "inner")) } else { one.is_none().then_some((outer, "outer")) };
                if pair.is_none() || own.len() == 1 {
                    assert_eq!(pick(pair, &own, &[inner_of(inner), inner_of(outer)]), said(inner, "inner", 0), "{inner} in {outer}");
                    let (app, id, others) = pick(pair, &own, &[]);
                    let chosen = pair.map_or(own[0].0, |(app, _)| app);
                    assert_eq!((app.as_str(), id == "inner", others), (chosen, chosen == inner, 1), "{inner} in {outer}");
                }
            }
        }
        // Claude Code's pair is inherited by all that is started inside it, and one that somebody set for an app that is nowhere above is meant
        assert_eq!(pick(Some(("claude-code", "o")), &[("codex", "i"), ("claude-code", "o")], &["codex"]), said("codex", "i", 0));
        assert_eq!(pick(Some(("a-name-of-their-own", "p")), &[("claude-code", "b")], &["claude-code"]), said("a-name-of-their-own", "p", 1));
        // An app above that left no mark settles nothing
        assert_eq!(pick(None, &[("codex", "i"), ("claude-code", "o")], &["opencode"]), said("codex", "i", 1));
    }
    fn inner_of(app: &str) -> &'static str {
        ["claude-code", "codex", "pi", "hermes", "opencode", "openclaw"].into_iter().find(|a| *a == app).unwrap()
    }
    #[test]
    fn a_process_is_an_app_by_its_program_or_its_script() {
        let is = |line: &str| app(&line.split(' ').map(str::to_string).collect::<Vec<_>>());
        for (line, which) in [
            ("claude --output-format stream-json", Some("claude-code")),
            ("node --require /work/preload.js /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", Some("claude-code")),
            ("/opt/lib/node_modules/@openai/codex/vendor/x86_64-unknown-linux-musl/bin/codex app-server", Some("codex")),
            ("node /work/app/node_modules/.bin/codex app-server", Some("codex")),
            ("bun run /home/a/.bun/bin/pi", Some("pi")),
            ("/home/a/.hermes/venv/bin/python3 /home/a/.local/bin/hermes", Some("hermes")),
            ("python3.12 -X utf8 /home/a/.local/bin/hermes chat", Some("hermes")),
            (r"C:\Users\a\opencode\opencode.exe", Some("opencode")),
            ("/opt/bin/node /opt/lib/node_modules/openclaw/dist/index.js gateway", Some("openclaw")),
            // A mention of an app, a script of somebody's own named after one, code on the line, what a switch is followed by
            ("/bin/bash -c codex", None),
            ("node /work/scripts/codex.js", None),
            ("node /work/codex", None),
            ("python3 /home/a/projects/openclaw-task-command-center/command_center.py serve", None),
            ("node -e x /opt/bin/codex", None),
            ("python3 -m http.server /home/a/.local/bin/hermes", None),
            ("node --require /opt/bin/codex /work/server.js", None),
            ("npm exec it create", None),
            ("node", None),
        ] {
            assert_eq!(is(line), which, "{line}");
        }
        assert_eq!(app(&["/Users/claude tools/editor".into()]), None);
        assert_eq!(app(&["/Users/Chris Work/.local/bin/claude".into()]), Some("claude-code"));
        assert_eq!(app(&[]), None);
    }
    #[test]
    fn the_nearest_app_comes_first_and_the_walk_ends() {
        let mut all = table(
            "  500 1 claude\n600 500 /bin/bash\n 700 600 node\n 800 700 /opt/node_modules/@openai/codex/bin/codex\n900 800 /bin/sh\n 10 11 sh\n 11 10 /usr/local/bin/pi\n",
        );
        let of = |all: &Map<u32, Process>, from| apps(from, |pid| all.get(&pid).cloned());
        assert_eq!(of(&all, 900), ["codex", "claude-code"]);
        // A ring, nothing there, and the top
        assert_eq!((of(&all, 10), of(&all, 5), of(&all, 1)), (vec!["pi"], vec![], vec![]));
        assert_eq!(
            apps(1000, |pid| Some(Process { parent: pid - 1, words: vec![if pid == 5 { "codex" } else { "sh" }.into()], unsure: false })),
            Vec::<&str>::new()
        );
        // A runtime of which it cannot be told what it runs may be the inner app: the outer one is not taken for it
        put_words(&mut all, "700 node /Volumes/Work Drive/npm/bin/pi --print");
        all.remove(&800);
        assert_eq!(of(&all, 700), Vec::<&str>::new());
    }
    #[test]
    fn what_a_mac_says_of_processes_is_read_whole() {
        let folder = std::env::temp_dir().join(format!("it-ps-{}", std::process::id()));
        let pi = folder.join("bin/pi");
        std::fs::create_dir_all(folder.join("bin")).unwrap();
        std::fs::write(&pi, "").unwrap();
        let pi = pi.to_str().unwrap().replace('\\', "/");
        let read = |words: &str| {
            let mut all = table("101 1 /opt/bin/claude\n 102 101 /bin/zsh\n 103 102 /opt/a b/node\n 104 103 /bin/sh");
            put_words(&mut all, &format!(" 103 /opt/a b/node {words}\n 999 gone"));
            apps(104, |pid| all.get(&pid).cloned())
        };
        // A path among an app's arguments leaves it the app it is, where its launcher is there
        for args in ["", "--cwd /tmp/project", "inspect /tmp/project", "project/file.ts"] {
            assert_eq!(read(&format!("{pi} {args}")), ["pi", "claude-code"], "{args}");
        }
        // One that is not there may be the beginning of a longer path, and so may one that is, where the longer is there too
        assert_eq!(read("/Volumes/bin/pi tools/node_modules/@anthropic-ai/claude-code/cli.js"), Vec::<&str>::new());
        std::fs::create_dir_all(folder.join("bin/pi tools")).unwrap();
        std::fs::write(folder.join("bin/pi tools/x.js"), "").unwrap();
        assert_eq!(read(&format!("{pi} tools/x.js")), Vec::<&str>::new());
        std::fs::remove_dir_all(&folder).unwrap();
        #[cfg(target_os = "macos")]
        assert!(table(&ps(&["-A", "-o", "pid=", "-o", "ppid=", "-o", "comm="])).contains_key(&std::process::id()));
    }
    #[test]
    fn a_full_program_run_from_its_source_stands_in_the_way_of_no_app() {
        // As a Mac says it: an OpenCode that Node runs, a full program that Node runs too, and what that asks of this one
        let mut all = table("10 1 /bin/zsh\n 20 10 /opt/bin/node\n 30 20 /opt/bin/node");
        put_words(&mut all, "20 /opt/bin/node /opt/lib/bin/opencode\n 30 /opt/bin/node /work/it.mjs site");
        let look = |pid| all.get(&pid).cloned();
        assert_eq!(apps(begins(30, true, look), look), ["opencode"]);
        // Any other script that may be an app ends the looking, so that no outer one is taken for it
        assert_eq!(apps(begins(30, false, look), look), Vec::<&str>::new());
        assert_eq!(begins(40, true, look), 0);
    }
    #[test]
    fn the_choice_is_said_with_everyone_who_marked_the_command() {
        let of = |harness: &str, others: &[&str]| {
            let asked = Asking { harness: harness.into(), id: "c".into(), unsettled: others.iter().map(|o| o.to_string()).collect() };
            noted(&asked, "It was given to", "say so.")
        };
        assert_eq!(
            of("claude-code", &["codex"]),
            "It was given to the Claude Code conversation c. This command also carried the marks of Codex, and which of them ran it could not be told. If that is not the conversation you are in, say so."
        );
        assert!(of("pi", &["codex", "hermes", "their-own"]).contains("the marks of Codex, Hermes and their-own,"));
    }
}
