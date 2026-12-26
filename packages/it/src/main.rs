#![cfg_attr(unix, no_main)]

/// It holds SIGPIPE as it was given it, for the full program, so C's own `main` is this one
/// (see `begin`).
#[cfg(unix)]
#[unsafe(no_mangle)]
extern "C" fn main(argc: libc::c_int, argv: *const *const libc::c_char) -> libc::c_int {
    // SAFETY: these are what the system gave `main`
    unsafe { it::sys::begin(argc, argv) };
    it::sys::read_out(it::run())
}

#[cfg(windows)]
fn main() {
    std::process::exit(it::sys::read_out(it::run()))
}
