//! The commands: what each is called, which words and switches it takes, and what does it. How a
//! line is read, what is refused, and the usage that is said with it all follow from this list. A
//! word that is not in it is the full program's, in every form.

use crate::args::{Args, help, need, number};
use crate::call::Kind::{Mutation, Query};
use crate::call::{Kind, call};
use crate::commands::{self as own, Run, Said};
use crate::js::{Value, text};
use crate::problem::{Problem, Tried};

/// What a function of the backend is given for one of its arguments.
pub enum Give {
    /// The word at a place, which has to be there, and what it is called where it is not.
    Word(usize, &'static str),
    /// The same, for a whole number from 1.
    Count(usize, &'static str),
}
use Give::{Count, Word};

pub enum Does {
    /// One function is called with words of the line, and what it returned is printed in a shape.
    Ask { kind: Kind, function: &'static str, with: &'static [(&'static str, Give)], print: fn(&Run, Value) -> Tried<Said> },
    /// More than that.
    Own(fn(&Run) -> Tried<Said>),
}
use Does::{Ask, Own};

pub struct Command {
    pub name: &'static str,
    pub usage: &'static str,
    /// How many words it takes, or from which word on the rest is one text or value, and which.
    takes: Takes,
    switches: &'static [&'static str],
    does: Does,
}
enum Takes {
    Words(usize),
    Rest(usize, &'static str),
}
use Takes::{Rest, Words};

pub const SAY: &str = "say <id> \"<text>\"";
pub const ATTENTION: &str = "attention \"<what it is, in one sentence>\" [--id <id>] [--html \"<…>\" | --file <path>]";
const PAGE: Give = Word(0, "which page");

pub const COMMANDS: [Command; 23] = [
    Command {
        name: "state",
        usage: "state <id>",
        takes: Words(1),
        switches: &[],
        does: Ask { kind: Query, function: "state:get", with: &[("slug", PAGE)], print: own::state },
    },
    Command { name: "read", usage: "read <id>", takes: Words(1), switches: &[], does: Own(own::read) },
    Command {
        name: "patch",
        usage: "patch <id> ('<json>' | --file <path>) [--replace] [--if-revision <n>]",
        takes: Words(2),
        switches: &["replace", "if-revision", "file"],
        does: Own(own::patch),
    },
    Command {
        name: "set",
        usage: "set <id> <key> (<value> | --file <path>) [--if-revision <n>]",
        takes: Rest(2, "value"),
        switches: &["if-revision", "file"],
        does: Own(own::set),
    },
    Command { name: "say", usage: SAY, takes: Rest(1, "text"), switches: &[], does: Own(own::say) },
    Command { name: "doing", usage: "doing \"<text>\"", takes: Words(usize::MAX), switches: &[], does: Own(own::doing) },
    Command { name: "title", usage: "title \"<text>\"", takes: Words(usize::MAX), switches: &[], does: Own(own::title) },
    Command { name: "attention", usage: ATTENTION, takes: Words(usize::MAX), switches: &["id", "html", "file", "off"], does: Own(own::attention) },
    Command { name: "ack", usage: "ack <action-id> [--failed]", takes: Words(1), switches: &["failed"], does: Own(own::ack) },
    Command {
        name: "action",
        usage: "action <action-id>",
        takes: Words(1),
        switches: &[],
        does: Ask { kind: Query, function: "delivery:get", with: &[("id", Word(0, "which action"))], print: own::action },
    },
    Command {
        name: "actions",
        usage: "actions [--id <id> [--after <cursor>] [--follow]]",
        takes: Words(0),
        switches: &["id", "all", "follow", "after"],
        does: Own(own::actions),
    },
    Command { name: "save", usage: "save <action-id> <file> [--number <n>]", takes: Words(2), switches: &["number"], does: Own(own::save) },
    Command { name: "list", usage: "list", takes: Words(0), switches: &[], does: Ask { kind: Query, function: "artifacts:list", with: &[], print: own::list } },
    Command {
        name: "displays",
        usage: "displays",
        takes: Words(0),
        switches: &[],
        does: Ask { kind: Query, function: "displays:list", with: &[], print: own::displays },
    },
    Command {
        name: "whoami",
        usage: "whoami",
        takes: Words(0),
        switches: &[],
        does: Ask { kind: Query, function: "machines:me", with: &[], print: own::whoami },
    },
    Command {
        name: "open",
        usage: "open <id> [--on \"<display>\" | --on-id <display-id> | --everywhere]",
        takes: Words(1),
        switches: &["on", "on-id", "everywhere"],
        does: Own(own::open),
    },
    Command {
        name: "notify",
        usage: "notify \"<text>\"",
        takes: Rest(0, "text"),
        switches: &["id", "on", "on-id", "everywhere", "sticky", "button"],
        does: Own(own::notify),
    },
    Command {
        name: "create",
        usage: "create \"<title>\" [--id <id>] (--file f | --dir d | --html \"<…>\" | pipe)",
        takes: Words(1),
        switches: &["id", "file", "dir", "html", "state", "state-file", "agent", "open", "on", "on-id", "everywhere", "take", "tour"],
        does: Own(own::create),
    },
    Command {
        name: "update",
        usage: "update <id> (--file f | --dir d | --html \"<…>\" | pipe)",
        takes: Words(1),
        switches: &["id", "file", "dir", "html", "title", "agent", "open", "on", "on-id", "everywhere", "take"],
        does: Own(own::update),
    },
    Command { name: "delete", usage: "delete <id> [--status]", takes: Words(1), switches: &["status"], does: Own(own::delete) },
    Command {
        name: "rollback",
        usage: "rollback <id> <version>",
        takes: Words(2),
        switches: &[],
        does: Ask { kind: Mutation, function: "artifacts:rollback", with: &[("slug", PAGE), ("version", Count(1, "which version"))], print: own::named },
    },
    Command {
        name: "wait",
        usage: "wait [--id <id>] [--follow] [--timeout <seconds>]",
        takes: Words(0),
        switches: &["id", "follow", "timeout"],
        does: Own(crate::wait::wait),
    },
    Command { name: "version", usage: "version", takes: Words(usize::MAX), switches: &[], does: Own(own::version) },
];

/// The command a word names. `--version` and `-v` are another way to write one of them.
pub fn command(word: &str) -> Option<&'static Command> {
    let word = if matches!(word, "--version" | "-v") { "version" } else { word };
    COMMANDS.iter().find(|c| c.name == word)
}

fn invalid(message: String, hint: &str) -> Problem {
    Problem::new(message, "invalid", Some(hint))
}
impl Command {
    /// Refuses, before anything is read, asked or changed, a switch the command does not take, a
    /// word it has no use for, and a word for the help where that would be taken as text: a word
    /// dropped in silence could leave a switch read as given that was meant not to be.
    pub fn fits(&self, a: &Args) -> Tried<()> {
        let name = self.name;
        if let Some(switch) = a.other_than(self.switches) {
            return Err(invalid(format!("`it {name}` does not take --{switch}."), "`it help` lists what each command takes."));
        }
        if name == "save" {
            own::save_fits(a)?;
        }
        let asks = |word: &str| if word == "-h" { "-h" } else { "--help" };
        match self.takes {
            Words(usize::MAX) => Ok(()),
            Words(most) => {
                let stray = a.before_dashes().iter().position(|w| help(w));
                let extra = match (stray, a.words.len() > most) {
                    (Some(at), _) if at < most => at,
                    (None, false) => return Ok(()),
                    _ => most,
                };
                let word = a.words[extra];
                // A patch or a state with more words after it is one whose JSON a shell split at a space
                let split = match name {
                    "patch" => format!(" If your shell split the JSON at a space, write it to a file and run `it patch {} --file <path>`.", a.words[0]),
                    "create" if a.text("state").is_some() => {
                        " If your shell split the JSON of --state at a space, write it to a file and give it with `--state-file <path>`.".into()
                    }
                    _ => String::new(),
                };
                let help = if Some(extra) == stray { format!(" To see the help, put {} straight after `it {name}`.", asks(word)) } else { String::new() };
                Err(invalid(format!("It does not know what to do with \"{word}\"."), &format!("Usage: it {}{split}{help}", self.usage)))
            }
            Rest(from, what) => match a.before_dashes().iter().take(from + 1).find(|w| help(w)) {
                None => Ok(()),
                Some(word) => Err(invalid(
                    format!("It does not know what to do with \"{word}\"."),
                    &format!(
                        "Usage: it {} To see the help, put {} straight after `it {name}`. To give {word} as the {what}, put -- before it.",
                        self.usage,
                        asks(word)
                    ),
                )),
            },
        }
    }
    pub fn run(&self, r: &Run) -> Tried<Said> {
        let (kind, function, with, print) = match &self.does {
            Own(does) => return does(r),
            Ask { kind, function, with, print } => (*kind, *function, *with, *print),
        };
        let mut args = Vec::new();
        for (name, give) in with {
            let value = match give {
                Word(at, what) => text(need(r.args.words.get(*at).copied(), what, self.usage)?),
                Count(at, what) => {
                    let n = number(need(r.args.words.get(*at).copied(), what, self.usage)?);
                    if n.fract() != 0.0 || n < 1.0 || n.is_nan() {
                        return Err(Problem::new("A version is a whole number.", "invalid", None));
                    }
                    Value::Number(n)
                }
            };
            args.push((name.as_bytes().to_vec(), value));
        }
        print(r, call(&r.home, kind, function, Value::Object(args))?)
    }
}

#[cfg(test)]
#[test]
fn both_programs_have_the_same_list() {
    // An agent app runs the first of these, which takes no words as a command does, and `serve` hands its own on. The others are other ways to write one
    let mut own: Vec<&str> = COMMANDS.iter().map(|c| c.name).chain(["hook", "serve", "--version", "-v"]).collect();
    let mut theirs = crate::carried::NATIVE_COMMANDS.to_vec();
    own.sort_unstable();
    theirs.sort_unstable();
    assert_eq!(own, theirs);
}
