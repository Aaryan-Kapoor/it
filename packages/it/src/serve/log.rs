//! What is written down: one line of JSON for each thing someone running this would need to find
//! later. Never a ticket, a grant, a token, a caller's address, the path of a file in a page, or an
//! error's own words.
//!
//! Anything a caller can make happen as often as they like is said once every ten seconds for
//! each thing it is said about, with how many times it happened in between. What it is said about
//! is never something a stranger chooses, and past so many things the rest are said together.

use super::limits::names;
use super::small::{now_ms, quoted, stops};
use crate::js::{Value, text};
use crate::maps::Map;
use std::sync::Arc;

const QUIET_MS: i64 = 10_000;
const REMEMBERED: usize = 500;

/// Takes one line to where It writes what it does.
pub type Say = Arc<dyn Fn(&str) + Send + Sync>;
pub type Fields<'a> = Vec<(&'a str, Value)>;

#[derive(Clone, Copy, PartialEq)]
pub enum Level {
    Info,
    Warn,
    Error,
}

pub struct Log {
    say: Say,
    last: Map<String, (i64, u64)>,
}
impl Log {
    pub fn new(say: Say) -> Self {
        Log { say, last: Map::default() }
    }
    pub fn log(&self, event: &str, fields: &Fields, level: Level) {
        let mut line = format!("{{\"event\":{}", quoted(event));
        match level {
            Level::Info => {}
            Level::Warn => line.push_str(",\"level\":\"warn\""),
            Level::Error => line.push_str(",\"level\":\"error\""),
        }
        for (name, value) in fields {
            line.push_str(&format!(",{}:{}", quoted(name), String::from_utf8_lossy(&value.json())));
        }
        line.push('}');
        (self.say)(&line);
    }
    pub fn info(&self, event: &str, fields: Fields) {
        self.log(event, &fields, Level::Info);
    }
    pub fn seldom(&mut self, event: &str, about: &str, mut fields: Fields, level: Level) {
        let now = now_ms();
        let mut key = format!("{event}:{about}");
        if stops!("what is remembered of the log stays small, whatever is sent", !self.last.contains_key(&key) && self.last.len() >= REMEMBERED) {
            // Room is made only from what has gone quiet: what is still within its ten seconds stays remembered
            self.last.retain(|_, v| now - v.0 < QUIET_MS);
            if self.last.len() >= REMEMBERED {
                key = format!("{event}:(others)");
                fields = vec![("others", Value::Bool(true))];
            }
        }
        if let Some(before) = self.last.get_mut(&key) {
            if now - before.0 < QUIET_MS {
                before.1 += 1;
                return;
            }
            if before.1 > 0 {
                fields.push(("alsoSince", number(before.1)));
            }
        }
        self.last.insert(key, (now, 0));
        self.log(event, &fields, level);
    }
    pub fn forget(&mut self, id: &str) {
        self.last.retain(|k, _| !names(k, id));
    }
    #[cfg(any(test, feature = "lab"))]
    pub fn keys(&self) -> Vec<String> {
        self.last.keys().cloned().collect()
    }
}
pub fn number(n: u64) -> Value {
    Value::Number(n as f64)
}
/// What is said of why something was refused.
pub fn reason(why: &str) -> (&'static str, Value) {
    ("reason", text(why))
}

#[cfg(test)]
#[test]
fn only_so_much_is_remembered_of_what_was_said() {
    let said: Arc<std::sync::Mutex<Vec<String>>> = Default::default();
    let into = said.clone();
    let mut log = Log::new(Arc::new(move |line: &str| into.lock().unwrap().push(line.into())));
    for n in 0..REMEMBERED + 50 {
        log.seldom("refused", &format!("u{n}"), vec![], Level::Info);
    }
    // The rest are said together, once
    assert_eq!((log.last.len(), said.lock().unwrap().len()), (REMEMBERED + 1, REMEMBERED + 1));
    assert_eq!(said.lock().unwrap().last().unwrap(), r#"{"event":"refused","others":true}"#);
}
