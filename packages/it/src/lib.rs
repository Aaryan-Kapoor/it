//! `it`, as an agent runs it: the commands that read and change pages, and wait for what is done on
//! them. Every other word is the full program's, `it-full`, which it is handed to as it was given.
//! README.md says which part is where.

#![deny(unsafe_code)]

pub mod actions;
pub mod args;
pub mod arrives;
pub mod base64;
pub mod call;
// Written by a script, and compared with what the script would write
#[rustfmt::skip]
pub mod carried;
pub mod commands;
pub mod connector;
pub mod env;
pub mod files;
pub mod follow;
pub mod handover;
pub mod home;
pub mod hook;
pub mod http;
pub mod js;
pub mod keep;
pub mod live;
pub mod maps;
pub mod notes;
pub mod pages;
pub mod place;
pub mod problem;
pub mod publish;
pub mod save;
pub mod serve;
pub mod service;
pub mod session;
pub mod sys;
pub mod table;
pub mod token;
pub mod usage;
pub mod wait;
pub mod windows_args;

// What only tests need lets whoever starts the program leave out its checks, so nothing that is given out is built with it
#[cfg(feature = "lab")]
const _: () = assert!(option_env!("IT_RELEASE").is_none());

const MARK_BEGINS: &[u8] = b"it-native-version:";
const MARK_LONG: usize = MARK_BEGINS.len() + carried::VERSION.len() + 1;
/// The text that says which version this is, in the bytes of the program, where an update looks for
/// it. The version is the repository's own, which `carry.mjs` reads.
static MARK: [u8; MARK_LONG] = {
    let mut mark = [b';'; MARK_LONG];
    let (mut i, version) = (0, carried::VERSION.as_bytes());
    while i < MARK_LONG - 1 {
        mark[i] = if i < MARK_BEGINS.len() { MARK_BEGINS[i] } else { version[i - MARK_BEGINS.len()] };
        i += 1;
    }
    mark
};

#[cfg(test)]
#[test]
fn the_version_is_one_and_the_same() {
    assert_eq!(env!("CARGO_PKG_VERSION"), carried::VERSION);
}

/// Runs the command line this program was given, and says how it ends.
pub fn run() -> i32 {
    // A linker leaves out what nobody reads, a static that is marked as used among it
    std::hint::black_box(&MARK);
    // What the full program has this one do is said in the place of its name, where nobody who runs `it` can write it: see `FIRST_WORDS`
    let called = sys::called();
    let first = called.as_deref().and_then(std::path::Path::to_str).unwrap_or_default();
    match first {
        carried::FIRST_KEEP => return keep::keep(&sys::command_line()),
        carried::FIRST_END => return keep::end(&sys::command_line()),
        carried::FIRST_PAGE => return serve::with_it(sys::command_line().first()),
        _ => {}
    }
    // The first is the command, and nothing is passed over to find it: an agent app decides by it whether the person is asked
    let words = sys::command_line();
    #[cfg(feature = "lab")]
    if words.first().is_some_and(|w| w == "lab") {
        return serve::lab::run(&words[1..]);
    }
    let hook = words.first().is_some_and(|w| w == "hook");
    // A fault of this program's own is said in its words, and is no stack for somebody to read. Of a hook nothing is
    std::panic::set_hook(Box::new(move |_| {
        std::process::exit(if hook {
            0
        } else {
            sys::read_out(problem::Problem::error("It met a fault of its own, and may or may not have done what it was asked.").say())
        })
    }));
    // Told to be nothing but the runtime inside it, as the full program tells itself where it needs
    // that: none of the words are It's then, whatever they are
    if std::env::var_os("BUN_BE_BUN").is_some() {
        return handover::hand_over();
    }
    // Built from a checkout, and no release: the folder it would find by itself is the one a person's own It is in
    if option_env!("IT_RELEASE").is_none() && !env::set("IT_HOME") {
        return problem::Problem::new(
            "This `it` was built from its source and is no release, so it is run only with IT_HOME set to a folder of its own.",
            "invalid",
            None,
        )
        .say();
    }
    usage::WITHIN.store([carried::FIRST_STANDS, carried::FIRST_WITHIN].contains(&first), std::sync::atomic::Ordering::Relaxed);
    if first == carried::FIRST_STANDS {
        return commands::conversation(&words);
    }
    match words.first().map(String::as_str) {
        Some("hook") => hook::run(words.get(1).map_or("", String::as_str)),
        Some("serve") => serve::run(&words[1..]),
        _ => commands::run(&words).unwrap_or_else(handover::hand_over),
    }
}
