//! Reading a command line: which words and switches it has, and what is said of one that cannot be
//! read. It knows nothing of what a command does with them.

use crate::carried::{SWITCHES, VALUED};
use crate::js;
use crate::problem::Problem;
use crate::usage::WITHIN;
use std::sync::atomic::Ordering::Relaxed;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Flag<'a> {
    On(bool),
    Text(&'a str),
}
#[derive(Debug, Default)]
pub struct Args<'a> {
    pub words: Vec<&'a str>,
    /// Every switch as it was given, in order. Of one given twice the last counts.
    flags: Vec<(&'a str, Flag<'a>)>,
    /// How many words stood before `--`, after which every word is taken as written.
    dashed: Option<usize>,
}

fn wrong(message: String, hint: &str) -> Problem {
    Problem::new(message, "invalid", Some(hint))
}
/// Whether a word asks for the help where it stands before a command's first value.
pub fn help(word: &str) -> bool {
    word == "-h" || word == "--help" || word.starts_with("--help=")
}
/// Whether a word is a switch, or meant as one: two dashes and something after them.
fn switch(word: &str) -> bool {
    word.starts_with("--") && word.len() > 2
}

impl<'a> Args<'a> {
    pub fn parse(argv: &'a [String]) -> Result<Args<'a>, Problem> {
        let mut args = Args::default();
        // Whether a value has been given. A word for the help after one is most likely a part of it,
        // as where a shell took the quotes out of JSON that has such a word in it
        let mut valued = false;
        let mut rest = argv.iter().map(String::as_str);
        while let Some(word) = rest.next() {
            if word == "--" {
                args.dashed = Some(args.words.len());
                args.words.extend(rest);
                break;
            }
            if word == "-h" && !valued {
                args.flags.push(("help", Flag::On(true)));
                continue;
            }
            if !switch(word) || help(word) && valued {
                args.words.push(word);
                valued = true;
                continue;
            }
            let (name, given) = word[2..].split_once('=').map_or((&word[2..], None), |(name, value)| (name, Some(value)));
            let flag = if SWITCHES.contains(&name) {
                Flag::On(match given.map(str::to_lowercase).as_deref() {
                    None | Some("true" | "1" | "yes") => true,
                    Some("false" | "0" | "no") => false,
                    Some(_) => {
                        return Err(wrong(
                            format!("--{name} is a switch, and \"{}\" is neither yes nor no.", given.unwrap_or_default()),
                            &format!("Write --{name} to switch it on, or leave it out."),
                        ));
                    }
                })
            } else if VALUED.contains(&name) || name == "tour" && WITHIN.load(Relaxed) {
                // The last is the full program's alone to give, for a page of It's own tour
                valued = true;
                Flag::Text(match given {
                    Some(value) => value,
                    None => {
                        let next = rest.next().ok_or_else(|| Problem::new(format!("--{name} needs a value."), "invalid", None))?;
                        if switch(next) {
                            return Err(wrong(
                                format!("--{name} needs a value, and what follows it is {}.", next.split('=').next().unwrap_or_default()),
                                &format!("Write --{name}=<value> for a value that begins with two dashes."),
                            ));
                        }
                        next
                    }
                })
            } else {
                return Err(wrong(format!("--{name} is not something `it` knows."), "`it help` lists what each command takes."));
            };
            args.flags.push((name, flag));
        }
        Ok(args)
    }
    /// The first switch that is none of these, in the order they were first given.
    pub fn other_than(&self, allowed: &[&str]) -> Option<&'a str> {
        self.flags.iter().map(|(name, _)| *name).find(|name| !allowed.contains(name) && !["json", "help"].contains(name))
    }
    fn flag(&self, name: &str) -> Option<Flag<'a>> {
        self.flags.iter().rev().find(|(n, _)| *n == name).map(|(_, flag)| *flag)
    }
    pub fn on(&self, name: &str) -> bool {
        self.flag(name) == Some(Flag::On(true))
    }
    pub fn text(&self, name: &str) -> Option<&'a str> {
        match self.flag(name) {
            Some(Flag::Text(text)) => Some(text),
            _ => None,
        }
    }
    /// Every value a switch was given, for one that may be given several times.
    pub fn texts(&self, name: &str) -> Vec<&'a str> {
        let given = self.flags.iter().filter(|(n, _)| *n == name);
        given.filter_map(|(_, flag)| if let Flag::Text(text) = flag { Some(*text) } else { None }).collect()
    }
    /// The words given before `--`, where one for the help may have been meant as that.
    pub fn before_dashes(&self) -> &[&'a str] {
        &self.words[..self.dashed.unwrap_or(self.words.len())]
    }
    /// A word a command cannot do without.
    pub fn need(&self, at: usize, what: &str, usage: &str) -> Result<&'a str, Problem> {
        need(self.words.get(at).copied(), what, usage)
    }
    /// All the words from one on, as one text.
    pub fn rest(&self, from: usize) -> String {
        self.words.get(from..).unwrap_or_default().join(" ")
    }
}
pub fn need<'a>(value: Option<&'a str>, what: &str, usage: &str) -> Result<&'a str, Problem> {
    value.filter(|v| !v.is_empty()).ok_or_else(|| wrong(format!("Say {what}."), &format!("Usage: it {usage}")))
}
/// `Number(text)`, as far as one is given on a command line. What is no number is `NaN`, which JSON writes as `null`.
pub fn number(said: &str) -> f64 {
    let said = said.trim_matches(js::space);
    let radix =
        |of, digits: &str| (!digits.is_empty()).then(|| digits.chars().try_fold(0.0, |n, c| c.to_digit(of).map(|d| n * of as f64 + d as f64))).flatten();
    match said.get(..2) {
        Some("0x" | "0X") => radix(16, &said[2..]).unwrap_or(f64::NAN),
        Some("0b" | "0B") => radix(2, &said[2..]).unwrap_or(f64::NAN),
        Some("0o" | "0O") => radix(8, &said[2..]).unwrap_or(f64::NAN),
        _ if said.is_empty() => 0.0,
        _ if said.bytes().all(|c| c.is_ascii_digit() || b"+-.eE".contains(&c)) => said.parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

// ---------- JSON on a command line ----------

/// Whether a value is what a shell leaves of JSON once it has taken every double quote out of it.
/// It is never made back into JSON, since where the quotes were cannot be known.
pub fn quotes_taken_out(value: &str) -> bool {
    let t = value.trim_matches(js::space);
    let ends = |a, b| t.len() > 1 && t.starts_with(a) && t.ends_with(b);
    !t.contains('"') && (ends('{', '}') || ends('[', ']')) && js::parse(t.as_bytes()).is_err()
}
/// Whether JSON text has a backslash inside a string that begins none of the escapes JSON has, as
/// a Windows path written with single ones does. Where a shell took the quotes no string can be
/// told, and one is counted unless it stands where a quote may have been.
fn stray_backslash(text: &str) -> bool {
    let t = text.trim_start_matches(js::space);
    let first = t.strip_prefix('{').map(|r| r.trim_start_matches(js::space));
    let quoted = text.contains('"') && first.is_none_or(|r| r.starts_with(['"', '}']));
    let units: Vec<char> = text.chars().collect();
    let (mut inside, mut i) = (false, 0);
    while i < units.len() {
        let c = units[i];
        i += 1;
        if quoted && c == '"' {
            inside = !inside;
        }
        if c != '\\' {
            continue;
        }
        let next = units.get(i).copied();
        if if quoted { !inside } else { next.is_none_or(|n| js::space(n) || ",:}]".contains(n)) } {
            continue;
        }
        let begins = match next {
            Some('u') => units.get(i + 1..i + 5).is_some_and(|four| four.iter().all(char::is_ascii_hexdigit)),
            Some(n) => "\"\\/bfnrt".contains(n),
            None => false,
        };
        if !begins {
            return true;
        }
        i += 1;
    }
    false
}
const SHELL_TOOK: &str = "as when a shell takes them out of an argument";
// Shown with no backslash in it, since a refusal reaches an agent as JSON, where each is written twice again, and a shell may halve them
const TWICE: &str = "a backslash inside a JSON string is written twice, and this arrived with one: write two, or forward slashes, as in \"D:/work\"";
fn in_a_file(command: &str) -> String {
    format!("Write the JSON to a file and run `{command}`, which works the same in every shell.")
}
/// Reads JSON. `file` is the command that reads the same from a file, where it was given on the
/// command line: a refusal names it, since a file is the way that works in every shell.
pub fn json(text: &[u8], what: &str, file: Option<&str>) -> Result<js::Value, Problem> {
    js::parse(text).map_err(|_| {
        let said = String::from_utf8_lossy(text);
        let (stray, taken) = (stray_backslash(&said), file.is_some() && quotes_taken_out(&said));
        let why = match (taken, stray) {
            (true, true) => format!(": it has no double quotes, {SHELL_TOOK}. Its backslash is wrong too: {TWICE}."),
            (true, false) => format!(": it has no double quotes, {SHELL_TOOK}."),
            (false, true) => format!(": {TWICE}."),
            (false, false) => ".".into(),
        };
        // A file is no way round a backslash written once, which is as wrong there
        let instead = file.filter(|_| !stray || taken).map(in_a_file);
        Problem::new(format!("{what} is not valid JSON{why}"), "invalid", instead.as_deref())
    })
}
/// A value given on a command line: JSON where it is JSON, and text otherwise. What a shell leaves
/// of a JSON object or array is refused: as text it would put on the page what nobody wrote.
pub fn loose(value: &str, file: &str) -> Result<js::Value, Problem> {
    if quotes_taken_out(value) {
        let twice = if stray_backslash(value) { format!(" Its backslash is wrong too: {TWICE}.") } else { String::new() };
        return Err(wrong(
            format!("The value {value} begins and ends as JSON does, but is not JSON and has no double quotes, {SHELL_TOOK}.{twice} Nothing was changed."),
            &format!("{} To set this very text, write it in the file as a JSON string.", in_a_file(file)),
        ));
    }
    Ok(js::parse(value.as_bytes()).unwrap_or(js::text(value)))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn said(line: &str) -> String {
        let argv: Vec<String> = line.split(' ').map(str::to_string).collect();
        match Args::parse(&argv) {
            Ok(a) => format!("{:?} {}", a.words, a.flags.iter().map(|(n, f)| format!("{n}={f:?}")).collect::<Vec<_>>().join(" ")),
            Err(p) => String::from_utf8(p.message).unwrap(),
        }
    }
    #[test]
    fn a_line_is_read_word_by_word() {
        for (line, read) in [
            ("board --file x", r#"["board"] file=Text("x")"#),
            ("--file=a=b --replace=NO", r#"[] file=Text("a=b") replace=On(false)"#),
            ("-h board", r#"["board"] help=On(true)"#),
            ("board -h", r#"["board", "-h"] "#),
            ("--file x --help", r#"["--help"] file=Text("x")"#),
            ("a -- --file -h", r#"["a", "--file", "-h"] "#),
            ("- -x", r#"["-", "-x"] "#),
            ("--file", "--file needs a value."),
            ("--file --id=x", "--file needs a value, and what follows it is --id."),
            ("--replace=perhaps", "--replace is a switch, and \"perhaps\" is neither yes nor no."),
            ("--%", "--% is not something `it` knows."),
        ] {
            assert_eq!(said(line), read, "{line}");
        }
    }
    #[test]
    fn json_is_refused_with_what_is_wrong_with_it() {
        let why = |t: &str| json(t.as_bytes(), "It", Some("it x")).map_err(|p| (String::from_utf8(p.message).unwrap(), p.hint.is_some())).unwrap_err();
        assert_eq!(why("{x"), ("It is not valid JSON.".into(), true));
        assert!(why("{a:1}").0.contains("no double quotes"));
        assert_eq!(why(r#"{"a":"D:\work"}"#), (format!("It is not valid JSON: {TWICE}."), false));
        assert_eq!(why(r"{a:C:\x\}"), (format!("It is not valid JSON: it has no double quotes, {SHELL_TOOK}. Its backslash is wrong too: {TWICE}."), true));
        assert!(!stray_backslash(r"{dir:C:\}"));
        assert!(loose("[a]", "it x").is_err());
        assert_eq!(loose("a [b", "it x").unwrap(), js::text("a [b"));
    }
    #[test]
    fn a_number_is_read_as_javascript_reads_it() {
        for (text, n) in [("7", 7.0), (" 1e3 ", 1000.0), ("0x1F", 31.0), ("", 0.0), ("-1.5", -1.5), (".5", 0.5)] {
            assert_eq!(number(text), n, "{text}");
        }
        assert!(["x", "1_0", "0x", "1 2", "inf", "--1"].iter().all(|t| number(t).is_nan()));
    }
}
