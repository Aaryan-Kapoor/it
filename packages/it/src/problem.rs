//! What a command says where it could not do what it was asked: `Problem` and `failure`.

use crate::home::Home;
use crate::js::{Making, Text, Value, object, text};
use crate::{session, sys};
use std::sync::atomic::{AtomicBool, Ordering};

/// A failure the person or agent can act on. `hint` says what to do next.
#[derive(Clone, Debug)]
pub struct Problem {
    pub code: String,
    pub message: Text,
    pub hint: Option<String>,
    /// Set where the backend says that the refusal is of what was asked, with nothing under way or made by it.
    pub settled: bool,
    /// It's own word on what was asked, which it did not do. Without it, whether that was done need not be known.
    pub refused: bool,
    /// It is not running on this machine. What to do about that takes asking the system, which is done only where it is said.
    pub not_running: bool,
}
/// What something gives, or why it gives nothing.
pub type Tried<T> = Result<T, Problem>;

/// An answer of It's that is not what the function asked for gives.
pub fn odd() -> Problem {
    Problem::error("It answered with something else than was asked for.")
}
/// An answer that has to be an object.
pub fn whole(value: Value) -> Tried<Value> {
    if matches!(value, Value::Object(_)) { Ok(value) } else { Err(odd()) }
}

/// Whether `--json` was given, which has everything said as JSON at a terminal too.
pub static JSON: AtomicBool = AtomicBool::new(false);
/// Whether what a command prints is read by a person: standard output is a terminal, JSON was not
/// asked for, and no agent app marked the command as its agent's.
pub fn for_person() -> bool {
    sys::terminal(1) && !JSON.load(Ordering::Relaxed) && session::asked().is_none()
}

impl Problem {
    pub fn new(message: impl AsRef<[u8]>, code: &str, hint: Option<&str>) -> Problem {
        Problem { code: code.into(), message: message.as_ref().to_vec(), hint: hint.map(Into::into), settled: false, refused: false, not_running: false }
    }
    /// One that has no word of its own.
    pub fn error(message: impl AsRef<[u8]>) -> Problem {
        Problem::new(message, "error", None)
    }
    pub fn is(&self, codes: &[&str]) -> bool {
        codes.contains(&self.code.as_str())
    }
    pub fn hint(&self) -> Option<String> {
        self.hint.clone().or_else(|| self.not_running.then(|| crate::service::not_running_hint(&Home::find())))
    }
    /// It as a value: its code, what it says, and what to do.
    pub fn value(&self) -> Value {
        let mut out = Making::new();
        out.put("code", text(&self.code));
        out.put("message", Value::Text(self.message.clone()));
        out.maybe("hint", self.hint().map(text).as_ref());
        out.done()
    }
    /// Says it on standard error, in sentences for a person at a terminal and as JSON for
    /// anything else, and gives how the program then ends.
    pub fn say(&self) -> i32 {
        let mut said = if for_person() {
            let mut said = crate::home::lossy(self.message.clone());
            if let Some(hint) = self.hint() {
                said.push(b'\n');
                said.extend_from_slice(hint.as_bytes());
            }
            said
        } else {
            object([("error", self.value())]).json()
        };
        said.push(b'\n');
        sys::print(2, &said);
        if self.code == "invalid" { 2 } else { 1 }
    }
}
