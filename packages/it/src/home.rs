//! Where It keeps its files, and where each agent app keeps its own: `home.ts`, `profiles.ts` and `installation-home.ts`.

use crate::carried::LICENSE_SHA256;
use crate::js::{Making, Text, Value, text};
use crate::{connector, env, sys};
use std::path::{Component, Path, PathBuf};

pub struct Home(PathBuf);

impl Home {
    pub fn at(folder: impl Into<PathBuf>) -> Home {
        Home(folder.into())
    }
    pub fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
    pub fn folder(&self) -> &Path {
        &self.0
    }
    /// It's folder. One named from where the shell stands is read from there, which is where this
    /// program stands as well; one that is set and empty names none.
    pub fn find() -> Home {
        let named = env::path("IT_HOME").and_then(|named| resolved(&named));
        Home(named.or_else(|| installed(&sys::program()?)).unwrap_or_else(|| Path::new(&own()).join(".it")))
    }
    pub fn there(&self, name: &str) -> bool {
        self.file(name).exists()
    }
    /// A file's text as `readFileSync(file, 'utf8')` gives it.
    pub fn read(&self, name: &str) -> Option<Text> {
        std::fs::read(self.file(name)).ok().map(lossy)
    }
    /// `readJson(file)`: nothing where it is not there or is not JSON.
    pub fn json(&self, name: &str) -> Option<Value> {
        crate::js::parse(&self.read(name)?).ok()
    }
}

/// `path.resolve(path)`: from where this program stands, with every dot worked out by the names
/// alone, whether or not the folders are there.
pub fn resolved(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in std::path::absolute(path).ok()?.components() {
        match part {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other),
        }
    }
    Some(out)
}

/// Bytes read as UTF-8, where what is none becomes a mark that says so.
pub fn lossy(bytes: Vec<u8>) -> Text {
    match String::from_utf8(bytes) {
        Ok(s) => s.into_bytes(),
        Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned().into_bytes(),
    }
}

/// The person's own folder, as each agent app finds it for itself: the variable this kind of
/// system has for it, then the other kind's, then what the system says.
pub fn own() -> String {
    let (first, second) = if cfg!(windows) { ("USERPROFILE", "HOME") } else { ("HOME", "USERPROFILE") };
    env::text(first).or_else(|| env::text(second)).or_else(|| crate::sys::home()?.into_os_string().into_string().ok()).unwrap_or_default()
}

/// The same bytes the installers write.
const INSTALLATION: &str = "{\"product\":\"It\",\"format\":1,\"about\":\"This folder holds an installation of It.\"}\n";

/// The installation a program belongs to, by its real place: the folder whose `bin` it is in,
/// where that says that it is one, by its record or, from before there was one, by It's terms.
fn installed(program: &Path) -> Option<PathBuf> {
    let real = std::fs::canonicalize(program).ok()?;
    let named = |p: &Path, name: &str| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.eq_ignore_ascii_case(name));
    let in_bin = |p: &Path| p.parent().filter(|bin| named(bin, "bin")).and_then(Path::parent).map(Path::to_path_buf);
    if !["it", "it.exe"].iter().any(|name| named(&real, name)) {
        return None;
    }
    let folder = in_bin(&real)?;
    let holds = |name: &str| std::fs::symlink_metadata(folder.join(name)).is_ok_and(|m| m.is_file());
    let record = holds("installation.json") && std::fs::read(folder.join("installation.json")).is_ok_and(|b| b == INSTALLATION.as_bytes());
    let terms = || {
        holds("LICENSE.md")
            && holds("THIRD_PARTY_NOTICES.md")
            && std::fs::read(folder.join("LICENSE.md")).is_ok_and(|b| connector::digest(&b) == LICENSE_SHA256)
    };
    if !record && !terms() {
        return None;
    }
    // The folder is kept as it was named: a junction is the same installation
    let as_named = in_bin(program).filter(|f| std::fs::canonicalize(f).is_ok_and(|f| f == folder));
    as_named.or(Some(plain(folder)))
}
/// A path as it is written everywhere else: Windows gives a real one with a mark before it.
fn plain(path: PathBuf) -> PathBuf {
    path.to_str().and_then(|p| p.strip_prefix(r"\\?\").filter(|p| !p.starts_with("UNC"))).map(PathBuf::from).unwrap_or(path)
}

/// `path.isAbsolute(text)`.
pub fn absolute(path: &[u8]) -> bool {
    match path {
        [b'/', ..] => true,
        [b'\\', ..] if cfg!(windows) => true,
        [d, b':', b'/' | b'\\', ..] if cfg!(windows) => d.is_ascii_alphabetic(),
        _ => false,
    }
}
/// `path.join(folder, …)`, for a folder that is there: its parts with a single separator between
/// them, and every dot worked out.
fn joined(folder: &str, more: &[&str]) -> String {
    let by = std::path::MAIN_SEPARATOR;
    let is = |c: char| c == '/' || c == by;
    let (root, rest) = match folder.as_bytes() {
        [d, b':', ..] if cfg!(windows) && d.is_ascii_alphabetic() => {
            (format!("{}{}", &folder[..2], if folder[2..].starts_with(is) { "\\" } else { "" }), &folder[2..])
        }
        [a, b, ..] if cfg!(windows) && is(*a as char) && is(*b as char) => ("\\\\".into(), folder),
        [a, ..] if is(*a as char) => (by.to_string(), folder),
        _ => (String::new(), folder),
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split(is).chain(more.iter().copied()) {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|p| *p != "..") => {
                parts.pop();
            }
            ".." if !root.is_empty() => {}
            part => parts.push(part),
        }
    }
    format!("{root}{}", parts.join(&by.to_string()))
}

/// The folders each agent app keeps its settings and conversations in, by the variable that names
/// each and where it is without one (`KEYS` in `profiles.ts`). Nothing else of a profile is kept.
type Folder = (&'static str, &'static [&'static str]);
const PROFILES: [(&str, &[Folder]); 5] = [
    ("claude-code", &[("CLAUDE_CONFIG_DIR", &[".claude"])]),
    ("codex", &[("CODEX_HOME", &[".codex"])]),
    ("pi", &[("PI_CODING_AGENT_DIR", &[".pi", "agent"])]),
    ("hermes", &[("HERMES_HOME", &[".hermes"])]),
    (
        "opencode",
        &[
            ("XDG_CONFIG_HOME", &[".config"]),
            ("XDG_DATA_HOME", &[".local", "share"]),
            ("XDG_STATE_HOME", &[".local", "state"]),
            ("XDG_CACHE_HOME", &[".cache"]),
            ("OPENCODE_CONFIG_DIR", &[]),
            ("OPENCODE_CONFIG", &[]),
        ],
    ),
];
/// Where a folder that names an app's profile is, now: by its variable, or where the app has it without one.
pub fn app_folder(variable: &str) -> Option<String> {
    let (_, usual) = PROFILES.iter().flat_map(|(_, keys)| *keys).find(|(key, _)| *key == variable)?;
    env::text(variable).or_else(|| (!usual.is_empty()).then(|| joined(&own(), usual)))
}
/// `profileOf(harness)`: which of its folders an app keeps this conversation in. Nothing for an app that is not started again by It.
pub fn profile(harness: &str) -> Option<Value> {
    let (_, keys) = PROFILES.iter().find(|(name, _)| *name == harness)?;
    let folders: Vec<(&str, Option<String>)> = keys.iter().map(|(key, _)| (*key, app_folder(key))).collect();
    let odd = folders.iter().filter_map(|(_, f)| f.as_ref()).any(|f| !absolute(f.as_bytes()) || f.encode_utf16().count() > 4096);
    let mut out = Making::new();
    out.put("version", Value::Number(1.0));
    out.put("paths", Value::Object(folders.iter().map(|(key, f)| (key.as_bytes().to_vec(), f.as_ref().map_or(Value::Null, text))).collect()));
    if harness == "opencode" {
        out.put("configPresent", Value::Bool(folders[0].1.as_ref().is_some_and(|f| Path::new(f).join("opencode").exists())));
    }
    if odd || harness == "opencode" && env::text("OPENCODE_CONFIG_CONTENT").is_some() {
        out.put("unsupported", Value::Bool(true));
    }
    Some(out.done())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_folder_is_joined_as_the_apps_join_it() {
        let cases: &[(&str, &str)] = if cfg!(windows) {
            &[(r"C:\Users\ä b", r"C:\Users\ä b\x"), ("C:/a//b/../c/", r"C:\a\c\x"), (r"\\h\s\", r"\\h\s\x"), (r"C:\..", r"C:\x"), ("a", r"a\x"), ("", "x")]
        } else {
            &[("/home/ä b", "/home/ä b/x"), ("/a//b/../c/", "/a/c/x"), ("/..", "/x"), ("a/./b", "a/b/x"), ("..", "../x")]
        };
        for (folder, said) in cases {
            assert_eq!(joined(folder, &["x"]), *said, "{folder}");
        }
    }
}
