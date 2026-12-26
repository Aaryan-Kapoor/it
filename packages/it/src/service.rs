//! Why It does not answer, and what to do about it: `keptFromIt`, `unreachable`, `silent`, `shutIn`,
//! `keptOut` and `notRunningHint` of `lib.ts`, and what those have to know of the background service
//! (`installedHere` and `reachable` of `service.ts`).

#[cfg(windows)]
use crate::base64::{PLAIN, decode, encode};
use crate::carried::{CODEX_ESCALATE, CODEX_SHUT_SAID};
use crate::home::Home;
use crate::http::Fault;
use crate::js::Value;
use crate::place::Place;
use crate::problem::Problem;
use crate::{connector, env, home};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const SERVE_IS: &str = "`it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.";

/// What is said where a place could not be reached, or was lost before it had answered.
pub fn unreached(home: &Home, place: &Place, fault: Fault) -> Problem {
    // On the machine It runs on, the part of It that hands clicks on is asked as well: where that
    // answers and the backend's port does not, It is running and this command is shut in
    let healthy = || connector::ask(home, "GET", "/health", None, connector::WAIT).is_some_and(|h| h.get("ok") == Some(&Value::Bool(true)));
    if fault == Fault::NotLet || !crate::sys::may_listen() || place.own && healthy() {
        return shut_in();
    }
    if place.own {
        return Problem { not_running: true, ..Problem::new("It is not running on this machine.", "offline", None) };
    }
    Problem::new(
        format!("It could not reach the It at {}.", place.site.said),
        "offline",
        Some(
            "Check that It is running on the machine it runs on, that its network is on, which `it network` says there, and that this machine can reach that address.",
        ),
    )
}
/// What is said where It took the connection and gave no answer in the time it had. That is not It being stopped.
pub fn silent(place: &Place) -> Problem {
    if place.own {
        return Problem::new(
            "It did not answer in time on this machine.",
            "timeout",
            Some(
                "Something took the connection where It listens, so It is most likely running and busy: try again in a moment. If it goes on, `it service logs` says what It met.",
            ),
        );
    }
    Problem::new(
        format!("The It at {} did not answer in time.", place.site.said),
        "timeout",
        Some("Try again in a moment. If it goes on, check that It is running on the machine it runs on, and that this machine can reach that address."),
    )
}

/// What an agent that is kept from It in a sandbox is told to do. Codex is the app that does this
/// as it comes, and the person is the one who can change it.
fn out_of_the_sandbox(otherwise: &str) -> String {
    if !env::set("CODEX_THREAD_ID") {
        return otherwise.into();
    }
    // The file is named where this Codex looks for it
    let rules = env::path("CODEX_HOME").and_then(|h| home::resolved(&h)).map(|h| h.join("rules").join("it.rules").display().to_string());
    let said = CODEX_SHUT_SAID.replace("~/.codex/rules/it.rules", rules.as_deref().unwrap_or("~/.codex/rules/it.rules"));
    format!(
        "It may well be running: this says nothing of that, so do not start It again, and do not change Codex’s settings yourself. {CODEX_ESCALATE} If the asking is refused, or you may not ask, tell the user what follows, in these words and no others: {said}"
    )
}
pub fn shut_in() -> Problem {
    Problem::new(
        "It could not be asked from here: this command is run where it may not open a connection, as an agent app runs commands when it gives them no network. It may well be running.",
        "blocked",
        Some(&out_of_the_sandbox("Run `it` outside that sandbox, or let commands use the network there. Do not start It again.")),
    )
}
/// Said where this command runs as an account that may not read It's folder.
pub fn kept_out() -> Problem {
    Problem::new(
        "It could not be asked from here: this command runs as an account that may not read It’s folder, as Codex’s sandbox on Windows runs commands. It may well be running.",
        "blocked",
        Some(&out_of_the_sandbox("Run `it` outside that sandbox, as the account It runs as. Do not start It again.")),
    )
}
/// Whether It's folder, or a record It cannot do without, is there and this command may not read it.
pub fn kept_from(home: &Home) -> bool {
    let refused = |e: std::io::Error| e.kind() == std::io::ErrorKind::PermissionDenied;
    std::fs::read_dir(home.folder()).is_err_and(refused)
        || ["service.json", "machine.json"].iter().any(|name| std::fs::File::open(home.file(name)).is_err_and(refused))
}
/// Said where It's folder may not be written, as a sandbox keeps it, by a command that has to.
pub fn read_only() -> Problem {
    Problem::new(
        "It could not be asked from here: this command runs where It’s folder may not be written, as an agent app’s sandbox keeps it. It may well be running.",
        "blocked",
        Some(&out_of_the_sandbox("Run `it` outside that sandbox. Do not start It again.")),
    )
}

pub fn not_running_hint(home: &Home) -> String {
    match registered(home) {
        Some(_) if !reachable() => format!(
            "Nothing can keep It running in the background on this machine, which has no systemd for your account that can be reached from here, as in a container. Run `it serve` in a terminal of your own and leave that terminal open, or under a supervisor of your own. {SERVE_IS}"
        ),
        Some(true) => format!(
            "It's background service is registered on this machine and is not running: `it service install` starts it again and keeps it running. {SERVE_IS}"
        ),
        Some(false) => format!("Run `it setup`, which starts It and keeps it running in the background. {SERVE_IS}"),
        None => format!(
            "Where `it setup` registered It's background service on this machine, `it service install` starts it again; where it did not, run `it setup`. Either keeps It running in the background. {SERVE_IS}"
        ),
    }
}

/// Runs one of the system's own commands, and gives how it ended and what it printed.
pub fn run(command: &mut Command, wait: Duration) -> Option<(i32, Vec<u8>)> {
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut out = child.stdout.take()?;
    // Read apart, so that one that prints and never ends is given up on all the same
    let reads = std::thread::spawn(move || {
        let mut all = Vec::new();
        let _ = std::io::Read::read_to_end(&mut out, &mut all);
        all
    });
    let until = Instant::now() + wait;
    loop {
        match child.try_wait().ok()? {
            Some(how) => return Some((how.code().unwrap_or(-1), reads.join().ok()?)),
            None if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            None => {
                let _ = child.kill();
                return None;
            }
        }
    }
}

fn reachable() -> bool {
    !cfg!(target_os = "linux")
        || run(Command::new("systemctl").args(["--user", "show-environment"]), Duration::from_secs(10)).is_some_and(|(code, _)| code == 0)
}

/// Whether a background service is registered for this folder. Nothing where the system could not be asked.
#[cfg(target_os = "linux")]
fn registered(home: &Home) -> Option<bool> {
    let quoted = |v: &str| format!("\"{}\"", v.replace('\\', "\\\\").replace('"', "\\\"").replace('%', "%%").replace('$', "$$"));
    let config = env::path("XDG_CONFIG_HOME").filter(|c| c.is_absolute()).or_else(|| Some(crate::sys::home()?.join(".config")))?;
    let Ok(definition) = std::fs::read(config.join("systemd/user/it.service")) else { return Some(false) };
    let definition = String::from_utf8_lossy(&definition).into_owned();
    let folder = home.folder();
    if definition.contains(&quoted(folder.join("logs/it.log").to_str()?)) {
        return Some(true);
    }
    // The same folder by another name, as where setup was given a link to it
    let named = definition.lines().filter(|l| l.starts_with("ExecStart=")).find_map(|l| l.trim_end().rsplit_once(" \"--log\" "));
    let Some(crate::js::Value::Text(log)) = named.and_then(|(_, token)| crate::js::parse(token.as_bytes()).ok()) else { return Some(false) };
    let log = String::from_utf8(log).ok()?.replace("%%", "%").replace("$$", "$");
    Some(log.strip_suffix("/logs/it.log").is_some_and(|f| matches!((std::fs::canonicalize(f), std::fs::canonicalize(folder)), (Ok(a), Ok(b)) if a == b)))
}

/// On macOS the definition has to name this folder and launchd has to hold it. Whether the label
/// is switched off as well, which the full program also asks, is not asked here.
#[cfg(target_os = "macos")]
fn registered(home: &Home) -> Option<bool> {
    let log = home.folder().join("logs/it.log");
    let named = format!("<string>{}</string>", log.to_str()?.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;"));
    let file = crate::sys::home()?.join("Library/LaunchAgents/dev.it.plist");
    if !std::fs::read(file).is_ok_and(|d| String::from_utf8_lossy(&d).contains(&named)) {
        return Some(false);
    }
    let asked = run(Command::new("launchctl").args(["print", &format!("gui/{}/dev.it", crate::sys::own_user())]), Duration::from_secs(10));
    // It ends with 113 where it holds no such agent. Any other answer leaves the definition to say
    Some(!matches!(asked, Some((113, _))))
}

/// On Windows the task is asked which folder it is started in.
#[cfg(windows)]
fn registered(home: &Home) -> Option<bool> {
    use std::os::windows::process::CommandExt;
    let script = format!(
        "{}\nforeach ($owned in @($task, $legacy)) {{\n  if ($owned) {{ [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($owned.Actions[0].WorkingDirectory)) }}\n}}",
        crate::carried::WINDOWS_TASK
    );
    let code = encode(&script.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>(), PLAIN);
    let shell =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into())).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    let ask = || {
        run(Command::new(&shell).args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &code]).creation_flags(0x0800_0000), Duration::from_secs(30))
            .filter(|(code, _)| *code == 0)
            .map(|(_, out)| out)
    };
    let said = String::from_utf8(ask().or_else(ask)?).ok()?;
    let plain = |f: &str| f.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let own = plain(home.folder().join("bin").to_str()?);
    let mut here = false;
    for line in said.lines().map(str::trim).filter(|l| !l.is_empty()) {
        here |= plain(&String::from_utf8(decode(line, PLAIN)?).ok()?) == own;
    }
    Some(here)
}
