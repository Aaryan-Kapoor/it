//! Keeping a run of an agent app, which It's service starts on its own where nobody is watching
//! (`carryOn` in `wake.ts`), so that the app and everything it starts can be ended for sure.
//!
//! - `keep`, given the app's program and words, starts it and stays for as long as it runs. The run
//!   has a name of its own, in `IT_RUN`, which the app is given with the rest of the environment,
//!   and hands on to what it starts.
//! - `end`, given that name, ends whatever is left of a run, for a service that finds a run noted by
//!   the one before it, or whose keeper was ended by force. It ends with 0 once nothing is left.
//!
//! Neither is a command. A keeper starts whatever program it is given, in no sandbox and with nobody
//! asked, so what has this program be one is not among the words of `it` (`FIRST_WORDS`).
//!
//! Beside the input and the two outputs, which are the app's, the keeper is given two pipes:
//!
//! - **the hold** (3). The run goes on for as long as the service holds its end. Let go of, as by
//!   a service that stops the run and as by one that has ended, however it did, the run is ended.
//! - **the word** (4). It is said last, once, when nothing is left of the run that is to be ended:
//!   how the app went, or that the run was ended. A keeper that ends without a word was ended by
//!   force, or could not tell what is there still.
//!
//! An app that ends well by itself is done, and what it left running is let be, such as a server
//! it was asked to start. One that fails or is killed was in the middle of something, and what it
//! left is ended before the word is said.

#[cfg_attr(unix, path = "unix.rs")]
#[cfg_attr(windows, path = "windows.rs")]
mod system;

use std::io::Write;
use std::time::Duration;

/// How long `end` looks for what is left of a run before it says that something may be there.
const LONGEST: Duration = Duration::from_secs(12);

/// What a keeper says at its end, as `carryOn` reads it.
enum Went {
    /// The app ended by itself, with this code.
    Ran(u32),
    /// A signal ended the app, which nobody here sent.
    #[cfg(unix)]
    Killed(i32),
    /// The hold was let go of, and nothing of the run is left.
    Ended,
    /// Nothing was started: the program was not found, or the system would not start it, or would
    /// not have the run be kept.
    Missing,
    Refused,
    #[cfg(windows)]
    Unkept,
}
impl std::fmt::Display for Went {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Went::Ran(code) => write!(f, "ran {code}"),
            #[cfg(unix)]
            Went::Killed(signal) => write!(f, "killed {signal}"),
            Went::Ended => f.write_str("ended"),
            Went::Missing => f.write_str("missing"),
            Went::Refused => f.write_str("refused"),
            #[cfg(windows)]
            Went::Unkept => f.write_str("unkept"),
        }
    }
}

/// Whether this can be a run's name. It goes into the name of something of the system's.
fn is_name(name: &str) -> bool {
    (1..=64).contains(&name.len()) && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

pub fn keep(app: &[String]) -> i32 {
    let run = std::env::var("IT_RUN").ok().filter(|run| is_name(run));
    let (Some(run), Some((hold, mut word)), false) = (run, system::pipes(), app.is_empty()) else { return 2 };
    // The folder this was started in is the app's, and a person's. This program would hold it for as
    // long as the run goes on, wherever the app has gone, and for a moment after its word, and
    // Windows removes no folder that a program is in. So it leaves it, and the app is started there
    let folder = std::env::current_dir().ok().filter(|_| std::env::set_current_dir(system::elsewhere()).is_ok());
    // Where it is not known that nothing is left, nothing is said either
    let Some(went) = system::keep(&run, app, folder.as_deref(), hold) else { return 1 };
    // Where nobody hears it any more, the service has ended
    let _ = word.write_all(went.to_string().as_bytes());
    0
}

pub fn end(words: &[String]) -> i32 {
    match words {
        [run] if is_name(run) => i32::from(!system::end_named(run, LONGEST)),
        _ => 2,
    }
}

#[cfg(test)]
#[test]
fn a_name_that_can_go_into_one_of_the_systems() {
    for (name, is) in
        [("0b5fe963-935c-4a", true), (&"r".repeat(64), true), ("", false), ("a b", false), ("x\\y", false), ("é", false), (&"r".repeat(65), false)]
    {
        assert_eq!(is_name(name), is, "{name}");
    }
}
