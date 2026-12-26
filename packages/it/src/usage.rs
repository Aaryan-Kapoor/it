//! Usage reporting, as far as a command has to do with it (`usage.ts`): whether it is on, and one
//! line in a file for the background service to send. What a line may say is one of a few fixed words.

use crate::carried::{HARNESSES, RESULTS, VERSION};
use crate::home::Home;
use crate::js::{self, Making, Value, object, text};
use crate::{connector, env, files, session, sys};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Whether the full program started this one, for a part of a command of its own.
pub static WITHIN: AtomicBool = AtomicBool::new(false);

/// Whether anything at all has this name, a link that leads nowhere among them.
fn stands(home: &Home, name: &str) -> bool {
    match std::fs::symlink_metadata(home.file(name)) {
        Ok(_) => true,
        Err(e) => !matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory),
    }
}

/// What a variable holds, without the spaces or quotes a shell or an env file may leave around it.
fn held(name: &str) -> String {
    let said = std::env::var_os(name).unwrap_or_default();
    said.to_string_lossy().trim_matches(|c: char| js::space(c) || c == '\'' || c == '"').to_lowercase()
}
/// Which variable in this program's environment turns reporting off, if one does.
fn off_in_environment() -> Option<&'static str> {
    let said = |name| !["", "0", "false", "no", "off"].contains(&held(name).as_str());
    if ["false", "0", "off", "no", "n", "disabled"].contains(&held("IT_TELEMETRY_ENABLED").as_str()) {
        return Some("IT_TELEMETRY_ENABLED");
    }
    // A machine that builds and tests software is nobody's installation, unless it says where to send
    said("DO_NOT_TRACK").then_some("DO_NOT_TRACK").or_else(|| (said("CI") && !env::set("IT_TELEMETRY_URL")).then_some("CI"))
}

/// The tag counts are made under, where reporting is on: a hash of the installation's random id.
#[derive(Clone)]
pub struct Usage(Option<String>);
/// The installation's settings of it: when counting began, and its id. Where either is odd neither is gone by.
struct Settings {
    told: Option<f64>,
    id: Option<String>,
}
fn settings(home: &Home) -> Settings {
    let kept = files::small(&home.file(SETTINGS), 16 * 1024).and_then(|b| js::parse(&b).ok()).unwrap_or(Value::Null);
    let shaped = |id: &str| {
        id.len() == 36
            && id.bytes().enumerate().all(|(i, c)| match i {
                8 | 13 | 18 | 23 => c == b'-',
                14 => c == b'4',
                19 => b"89ab".contains(&c),
                _ => matches!(c, b'0'..=b'9' | b'a'..=b'f'),
            })
    };
    let told = kept.get("told").map(|t| t.number().filter(|t| t.is_finite() && *t > 0.0));
    let id = kept.get("installation").map(|i| i.str().filter(|i| shaped(i)).map(str::to_string));
    if told == Some(None) || id == Some(None) { Settings { told: None, id: None } } else { Settings { told: told.flatten(), id: id.flatten() } }
}
const SETTINGS: &str = "telemetry.json";
const OFF: &str = "telemetry-off";
/// Makes a file, whole, and passes over where it cannot be.
fn put(home: &Home, name: &str, bytes: &[u8]) {
    let _ = files::put(&home.file(name), bytes);
}
fn save(home: &Home, told: f64, id: Option<&str>) {
    let mut out = Making::new();
    out.put("told", Value::Number(told));
    out.maybe("installation", id.map(text).as_ref());
    put(home, SETTINGS, &out.done().indented(1));
}

fn tag(id: &str) -> String {
    connector::digest(format!("it-usage-tag:{id}").as_bytes())[..12].to_string()
}

impl Usage {
    /// Run by every command before anything else is written (`heed` and `begin`). Where a variable
    /// turns reporting off, that is written down, so that the background service, which never sees
    /// a shell's variables, stops too, and what was waiting is thrown away. Where it is on and has
    /// not begun, the installation is given its random id, by a command that `begins` it.
    pub fn heed(home: &Home, begins: bool) -> Usage {
        let Settings { told, id } = settings(home);
        if let Some(variable) = off_in_environment() {
            if !stands(home, OFF) {
                put(home, OFF, variable.as_bytes());
                // A sender that is deciding at this moment has a file that says so for as long as that takes
                let until = Instant::now() + Duration::from_secs(1);
                while stands(home, "telemetry-sending") && Instant::now() < until {
                    files::sleep(5.0);
                }
                let _ = std::fs::remove_file(home.file("telemetry-sending"));
            }
            if id.is_some() {
                // The id is forgotten, and when counting first began is kept
                match told {
                    Some(told) => save(home, told, None),
                    None => put(home, SETTINGS, b"{}"),
                }
            }
            for left in ["usage.jsonl", "usage.jsonl.taken", "running.json"] {
                let _ = std::fs::remove_file(home.file(left));
            }
            return Usage(None);
        }
        if stands(home, OFF) {
            return Usage(None);
        }
        match (told, id) {
            (Some(_), Some(id)) => Usage(Some(tag(&id))),
            (told, _) if begins => {
                if let Some((id, now)) = sys::uuid().zip(now()) {
                    save(home, told.unwrap_or(now.as_millis() as f64), Some(&id));
                }
                Usage::find(home)
            }
            _ => Usage(None),
        }
    }
    /// What is counted under as things stand, with nothing changed: how a command that is refused before it began is counted.
    pub fn find(home: &Home) -> Usage {
        let Settings { told, id } = settings(home);
        let on = off_in_environment().is_none() && !stands(home, OFF) && told.is_some();
        Usage(id.filter(|_| on).map(|id| tag(&id)))
    }

    /// Notes that something happened. Whatever goes wrong here, what is counted was done and is not affected.
    pub fn record(&self, home: &Home, name: &str, properties: Value) {
        // Of a command that is a part of one of the full program's, that one is counted
        if WITHIN.load(Relaxed) {
            return;
        }
        // Another program may have turned it off since this one began
        let Some(tag) = self.0.as_ref().filter(|_| !stands(home, OFF)) else { return };
        let (Some(id), Some(now)) = (sys::uuid(), now()) else { return };
        let event = object([("id", text(id)), ("name", text(name)), ("at", text(hour(now.as_secs()))), ("properties", properties), ("tag", text(tag))]);
        let mut line = event.json();
        line.push(b'\n');
        // One that has grown large has not been picked up for long, and is left as it is
        if let Some((mut file, size)) = files::ordinary(&home.file("usage.jsonl"), std::fs::File::options().append(true).create(true))
            && size + line.len() as u64 <= 256 * 1024
        {
            let _ = file.write(&line);
        }
    }

    /// Counts that a command was run: which, who ran it, how it ended and how long it took, in bands.
    pub fn counted(&self, home: &Home, command: &str, code: Option<&str>, took: Duration) {
        let by = match session::asked().map(|a| a.harness.as_str()) {
            Some(h) if HARNESSES.contains(&h) => h,
            Some(_) => "other",
            None if sys::terminal(1) || sys::terminal(2) => "person",
            None => "script",
        };
        let result = match code {
            None => "ok",
            Some(code) if code != "ok" && RESULTS.contains(&code) => code,
            Some(_) => "other",
        };
        self.record(
            home,
            "command.run",
            object([("command", text(command)), ("by", text(by)), ("result", text(result)), ("took", text(band(took.as_millis() as f64)))]),
        );
    }
    /// Counts where a command ended with an error It has no word for. Of the error itself nothing is said.
    pub fn crashed(&self, home: &Home, command: &str) {
        let os = if cfg!(windows) {
            "windows"
        } else if cfg!(target_os = "macos") {
            "macos"
        } else {
            "linux"
        };
        let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
        let said = [
            ("command", command),
            ("kind", "Problem"),
            ("code", "none"),
            ("frames", "none"),
            ("version", VERSION),
            ("build", "script"),
            ("os", os),
            ("arch", arch),
        ];
        self.record(home, "command.crashed", object(said.map(|(k, v)| (k, text(v)))));
    }
}

pub fn now() -> Option<Duration> {
    SystemTime::now().duration_since(UNIX_EPOCH).ok()
}
/// How long something took, as one of a few bands (`timeBand`).
pub fn band(ms: f64) -> &'static str {
    match ms {
        ms if ms < 1e3 => "under 1 second",
        ms if ms < 1e4 => "1 to 10 seconds",
        ms if ms < 6e4 => "10 to 60 seconds",
        ms if ms < 6e5 => "1 to 10 minutes",
        ms if ms < 3.6e6 => "10 to 60 minutes",
        ms if ms < 8.64e7 => "1 to 24 hours",
        _ => "over 24 hours",
    }
}
/// Which agent app, as one of the names It knows (`agentOf`).
pub fn agent(harness: Option<&str>) -> &str {
    match harness {
        None | Some("" | "unknown") => "unknown",
        Some(h) if HARNESSES.contains(&h) => h,
        Some(_) => "other",
    }
}

/// A moment, to the hour, as `toISOString` writes it. Days are counted from the first of March,
/// which puts the odd day of a leap year at a year's end.
fn hour(seconds: u64) -> String {
    let days = seconds / 86_400 + 719_468;
    let era = days / 146_097;
    let of_era = days % 146_097;
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let m = (5 * of_year + 2) / 153;
    let (month, day) = (if m < 10 { m + 3 } else { m - 9 }, of_year - (153 * m + 2) / 5 + 1);
    let year = year_of_era + era * 400 + (month <= 2) as u64;
    format!("{year:04}-{month:02}-{day:02}T{:02}:00:00.000Z", seconds / 3600 % 24)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_hour_is_written_as_javascript_writes_it() {
        assert_eq!(hour(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(hour(951_827_696), "2000-02-29T12:00:00.000Z");
        assert_eq!(hour(1_766_710_799), "2025-12-26T00:00:00.000Z");
        assert_eq!(hour(1_735_689_599), "2024-12-31T23:00:00.000Z");
    }
}
