//! Linux and macOS.
//!
//! What a run has started is found in three ways, since neither system keeps a list of it: it
//! descends from the keeper, or is in the group the app was started in, or carries the run's name
//! in its environment. On Linux the first is enough, since the keeper takes in whatever loses its
//! parent. macOS has no such thing, and shows nobody the environment of its own programs.
#![allow(unsafe_code)]

use super::Went;
use crate::maps::Map;
use libc::{c_int, pid_t};
use std::ffi::CString;
use std::fs::File;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStringExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::time::{Duration, Instant};

/// How long what is asked to end is given before it is ended.
const GRACE: Duration = Duration::from_secs(5);
/// The same where the run is looked for by its name. Its keeper may be ending it at that moment, and knows more of it.
const GRACE_NAMED: Duration = Duration::from_secs(8);

/// The hold and the word, which the app is not given.
pub fn pipes() -> Option<(File, File)> {
    // SAFETY: a number at which nothing is open is said to be so. The two are this program's own from here on
    unsafe {
        (libc::fcntl(3, libc::F_SETFD, libc::FD_CLOEXEC) == 0 && libc::fcntl(4, libc::F_SETFD, libc::FD_CLOEXEC) == 0)
            .then(|| (File::from_raw_fd(3), File::from_raw_fd(4)))
    }
}

/// Whether this program was asked to end, which it does as where the hold is let go of.
static ASKED: AtomicBool = AtomicBool::new(false);
/// Where a signal is said to have come, for whoever waits.
static BELL: AtomicI32 = AtomicI32::new(-1);
extern "C" fn came(signal: c_int) {
    if signal != libc::SIGCHLD {
        ASKED.store(true, Ordering::Relaxed);
    }
    // SAFETY: may be called from a signal's handler, and writes one byte that is there. A full pipe has rung already
    unsafe { libc::write(BELL.load(Ordering::Relaxed), b"x".as_ptr().cast(), 1) };
}
/// Has the signals that say something to a keeper ring, and gives what they ring at.
fn listen() -> Option<File> {
    let mut ends = [0; 2];
    // SAFETY: there is room for the two, which are this program's own. The handler is one that may be, and the structure is whole
    unsafe {
        if libc::pipe(ends.as_mut_ptr()) != 0 {
            return None;
        }
        for end in ends {
            libc::fcntl(end, libc::F_SETFD, libc::FD_CLOEXEC);
            libc::fcntl(end, libc::F_SETFL, libc::O_NONBLOCK);
        }
        BELL.store(ends[1], Ordering::Relaxed);
        let mut how: libc::sigaction = std::mem::zeroed();
        how.sa_sigaction = came as extern "C" fn(c_int) as libc::sighandler_t;
        how.sa_flags = libc::SA_RESTART;
        for signal in [libc::SIGCHLD, libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
            libc::sigaction(signal, &how, std::ptr::null_mut());
        }
        Some(File::from_raw_fd(ends[0]))
    }
}
/// Waits until something has come, at most so many milliseconds, or for as long as it takes for -1.
/// Whether the run is to be ended.
fn let_go(hold: &File, bell: &File, ms: c_int) -> bool {
    let mut both = [hold, bell].map(|file| libc::pollfd { fd: file.as_raw_fd(), events: libc::POLLIN, revents: 0 });
    let mut bytes = [0u8; 64];
    // SAFETY: two entries are given and they are there, and no more is read than there is room for
    unsafe {
        libc::poll(both.as_mut_ptr(), 2, ms);
        while libc::read(both[1].fd, bytes.as_mut_ptr().cast(), bytes.len()) > 0 {}
        ASKED.load(Ordering::Relaxed) || both[0].revents != 0 && libc::read(both[0].fd, bytes.as_mut_ptr().cast(), bytes.len()) <= 0
    }
}

/// A folder that is always there, and nobody's own.
pub fn elsewhere() -> PathBuf {
    "/".into()
}
pub fn keep(run: &str, app: &[String], folder: Option<&Path>, hold: File) -> Option<Went> {
    let Some(bell) = listen() else { return Some(Went::Refused) };
    // What the app starts and leaves is taken in by this program, as a child of its own
    #[cfg(target_os = "linux")]
    // SAFETY: says one thing about this process
    unsafe {
        libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1)
    };
    if let_go(&hold, &bell, 0) {
        return Some(Went::Ended);
    }
    let mut start = std::process::Command::new(&app[0]);
    if let Some(folder) = folder {
        start.current_dir(folder);
    }
    let (places, words) = (places(&app[0]), app.iter().filter_map(|word| CString::new(word.as_bytes()).ok()).collect::<Vec<_>>());
    let argv: Vec<usize> = words.iter().map(|word| word.as_ptr() as usize).chain([0]).collect();
    // SAFETY: called between `fork` and `exec`, in a copy of this program, which has one thread. The
    // words and the places live until then, each ends with a nought and the list with a null. The app
    // is at the head of a session and a group of its own, as it always was
    unsafe {
        start.pre_exec(move || {
            libc::setsid();
            // Not by `execvp`, as Rust does it: that gives a file the system will not run to a shell to read
            let mut why = std::io::Error::from_raw_os_error(libc::ENOENT);
            for place in &places {
                libc::execv(place.as_ptr(), argv.as_ptr().cast());
                let this = std::io::Error::last_os_error();
                if !matches!(this.raw_os_error(), Some(libc::ENOENT | libc::ENOTDIR)) {
                    why = this;
                }
                if !matches!(why.raw_os_error(), Some(libc::ENOENT | libc::EACCES)) {
                    break;
                }
            }
            Err(why)
        })
    };
    let app = match start.spawn() {
        Ok(child) => child.id() as pid_t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Went::Missing),
        Err(_) => return Some(Went::Refused),
    };
    loop {
        if let Some(went) = ended(app) {
            return (matches!(went, Went::Ran(0)) || end(run, Some(app), GRACE, None, processes)).then_some(went);
        }
        if let_go(&hold, &bell, -1) {
            return end(run, Some(app), GRACE, None, processes).then_some(Went::Ended);
        }
    }
}

/// Where a program may be that is named so: there, or in each folder of the PATH that is named in full.
fn places(program: &str) -> Vec<CString> {
    if program.contains('/') {
        return CString::new(program).into_iter().collect();
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|folder| folder.is_absolute())
        .filter_map(|folder| CString::new(folder.join(program).into_os_string().into_vec()).ok())
        .collect()
}

/// How the app ended, where it has. Other children that ended are let go of, and the app itself is
/// not: as long as it is not, nothing else is given its number, by which its group is known.
fn ended(app: pid_t) -> Option<Went> {
    loop {
        // SAFETY: the structure is whole, and is read as what `waitid` says it filled in
        unsafe {
            let mut of: libc::siginfo_t = std::mem::zeroed();
            if libc::waitid(libc::P_ALL, 0, &mut of, libc::WEXITED | libc::WNOWAIT | libc::WNOHANG) != 0 || of.si_pid() == 0 {
                return None;
            }
            if of.si_pid() == app {
                return Some(if of.si_code == libc::CLD_EXITED { Went::Ran(of.si_status() as u32) } else { Went::Killed(of.si_status()) });
            }
            libc::waitpid(of.si_pid(), std::ptr::null_mut(), 0);
        }
    }
}

pub fn end_named(run: &str, longest: Duration) -> bool {
    end(run, None, GRACE_NAMED, Some(longest), processes)
}
/// Ends all of a run: each is asked first, and ended where it is there still after a while. Whether
/// nothing is left, which is so once two looks in a row find nothing: one may pass over what is just
/// being started. Where the system does not say what there is, the app is ended and nothing is known.
/// Of the app itself the list is not believed: it is this program's own child, and whoever started a
/// program is told for sure whether it has ended, where a list has now and then left out one that was there.
fn end(run: &str, app: Option<pid_t>, grace: Duration, longest: Option<Duration>, processes: impl Fn() -> Vec<Process>) -> bool {
    let began = Instant::now();
    let (mut asked, mut empty, mut pause) = (Vec::new(), 0, Duration::from_millis(5));
    if let Some(app) = app {
        // The app and its group at once, which are known without looking. The number is the app's own: see `ended`
        // SAFETY: sends a signal to one group
        unsafe { libc::kill(-app, libc::SIGTERM) };
        asked.push(app);
    }
    loop {
        let mut left = left(run, app, &processes());
        if let (Some(app), Some(left)) = (app.filter(|app| ended(*app).is_none()), &mut left)
            && !left.contains(&app)
        {
            left.push(app);
        }
        empty = if left.as_ref().is_some_and(Vec::is_empty) { empty + 1 } else { 0 };
        if empty == 2 {
            // Those that ended are let go of, so that not even their numbers are there any more
            // SAFETY: asks for the next child that ended, until there is none
            while unsafe { libc::waitpid(-1, std::ptr::null_mut(), libc::WNOHANG) } > 0 {}
            return true;
        }
        if longest.is_some_and(|longest| began.elapsed() >= longest) || left.is_none() && began.elapsed() >= grace + Duration::from_secs(1) {
            return false;
        }
        for pid in left.unwrap_or_else(|| app.into_iter().collect()) {
            let how = if began.elapsed() >= grace { libc::SIGKILL } else { libc::SIGTERM };
            if how == libc::SIGKILL || !asked.contains(&pid) {
                asked.push(pid);
                // SAFETY: sends a signal to one process
                unsafe { libc::kill(pid, how) };
            }
        }
        std::thread::sleep(pause);
        pause = (pause * 2).min(Duration::from_millis(100));
    }
}

struct Process {
    pid: pid_t,
    parent: pid_t,
    group: pid_t,
}
/// What there is of a run in a list of processes, other than this program and what it was started
/// by. A list in which this very program is not says nothing.
fn left(run: &str, app: Option<pid_t>, all: &[Process]) -> Option<Vec<pid_t>> {
    let me = std::process::id() as pid_t;
    all.iter().find(|p| p.pid == me)?;
    let parents: Map<pid_t, pid_t> = all.iter().map(|p| (p.pid, p.parent)).collect();
    // A process that is listed while others come and go may seem to be its own ancestor
    let up = |pid: pid_t| std::iter::successors(Some(pid), |pid| parents.get(pid).copied().filter(|pid| *pid > 1)).take(1000);
    let above: Vec<pid_t> = up(me).collect();
    let mark = format!("\0IT_RUN={run}\0");
    let its = |p: &&Process| Some(p.group) == app || app.is_some() && up(p.pid).any(|pid| pid == me) || carries(p.pid, mark.as_bytes());
    Some(all.iter().filter(|p| !above.contains(&p.pid)).filter(its).map(|p| p.pid).collect())
}
fn holds(bytes: &[u8], what: &[u8]) -> bool {
    bytes.windows(what.len()).any(|part| part == what)
}

/// The processes there are. One that has ended and is not let go of by its parent does nothing any more.
#[cfg(target_os = "linux")]
fn processes() -> Vec<Process> {
    let Ok(all) = std::fs::read_dir("/proc") else { return Vec::new() };
    all.filter_map(|one| {
        let pid = one.ok()?.file_name().to_str()?.parse().ok()?;
        let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
        // The name stands in brackets, and may hold anything
        let after = std::str::from_utf8(&stat[stat.iter().rposition(|c| *c == b')')? + 2..]).ok()?;
        let mut words = after.split(' ');
        let state = words.next()?;
        (state != "Z" && state != "X").then_some(Process { pid, parent: words.next()?.parse().ok()?, group: words.next()?.parse().ok()? })
    })
    .collect()
}
#[cfg(target_os = "linux")]
fn carries(pid: pid_t, mark: &[u8]) -> bool {
    std::fs::read(format!("/proc/{pid}/environ")).is_ok_and(|environ| environ.starts_with(&mark[1..]) || holds(&environ, mark))
}

/// What macOS lists and says nothing of has most often just ended. But its `ps` has now and then said nothing of
/// one that was there, so those are asked after again, a few times and no more than some milliseconds in all.
#[cfg(target_os = "macos")]
fn processes() -> Vec<Process> {
    let mut found = Vec::new();
    // SAFETY: each call is told how much room there is, and what it says it filled in is read
    unsafe {
        let mut pids = vec![0 as pid_t; libc::proc_listallpids(std::ptr::null_mut(), 0).max(0) as usize + 256];
        let n = libc::proc_listallpids(pids.as_mut_ptr().cast(), size_of_val(&pids[..]) as c_int);
        pids.truncate(n.max(0) as usize);
        for again in 0..5 {
            if again > 0 && !pids.is_empty() {
                std::thread::sleep(Duration::from_millis(1));
            }
            pids.retain(|&pid| {
                let mut of: libc::proc_bsdshortinfo = std::mem::zeroed();
                let size = size_of_val(&of) as c_int;
                let got = libc::proc_pidinfo(pid, libc::PROC_PIDT_SHORTBSDINFO, 0, (&raw mut of).cast(), size) == size;
                if got && of.pbsi_status != libc::SZOMB {
                    found.push(Process { pid, parent: of.pbsi_ppid as pid_t, group: of.pbsi_pgid as pid_t });
                }
                !got
            });
        }
    }
    found
}
/// What a process was started with: how many words, its program, the words and its environment, as far as macOS shows it.
#[cfg(target_os = "macos")]
fn carries(pid: pid_t, mark: &[u8]) -> bool {
    let mut which = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut size = 0;
    // SAFETY: asked first how much there is, and then for no more than there is room for
    unsafe {
        if libc::sysctl(which.as_mut_ptr(), 3, std::ptr::null_mut(), &mut size, std::ptr::null_mut(), 0) != 0 {
            return false;
        }
        let mut bytes = vec![0u8; size];
        libc::sysctl(which.as_mut_ptr(), 3, bytes.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) == 0 && holds(&bytes[..size.min(bytes.len())], mark)
    }
}

#[cfg(test)]
#[test]
fn a_run_is_what_descends_from_its_keeper_or_is_in_its_group() {
    let me = std::process::id() as pid_t;
    // Numbers no process can have
    let n = |n| 1_900_000_000 + n;
    let of = |all: &[(pid_t, pid_t, pid_t)]| {
        left("no-such-run", Some(n(1)), &all.iter().map(|(pid, parent, group)| Process { pid: *pid, parent: *parent, group: *group }).collect::<Vec<_>>())
    };
    let own = (me, n(9), n(9));
    // The app, a command of its in a group of its own, and one of the group whose parent has gone; and not who started this, nor another child of theirs
    assert_eq!(of(&[(1, 0, 1), (n(9), 1, n(9)), own, (n(1), me, n(1)), (n(2), n(1), n(2)), (n(3), 1, n(1)), (n(4), n(9), n(9))]), Some(vec![n(1), n(2), n(3)]));
    assert_eq!(of(&[own]), Some(vec![]));
    // Two that each seem to be the other's parent, as where numbers were given anew while they were listed
    assert_eq!(of(&[own, (n(5), n(6), n(5)), (n(6), n(5), n(6))]), Some(vec![]));
    // The system did not say what there is
    assert_eq!(of(&[]), None);
    assert_eq!(of(&[(n(1), 1, n(1))]), None);
    // And it does say, of this very program too
    assert!(processes().iter().any(|p| p.pid == me));
}
/// The app is a child of this program's: that it is there is known for sure, whatever the list of processes says of it.
#[cfg(test)]
#[test]
fn an_app_that_the_system_says_nothing_of_is_not_taken_for_gone() {
    // It waits for whatever child of this program's ends, so it is run in a program of its own, where no other test has one
    if std::env::var_os("ALONE").is_none() {
        let own = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "keep::system::an_app_that_the_system_says_nothing_of_is_not_taken_for_gone"])
            .env("ALONE", "1")
            .output()
            .unwrap();
        assert!(own.status.success() && String::from_utf8_lossy(&own.stdout).contains("1 passed"), "{own:?}");
        return;
    }
    let only_me = || vec![Process { pid: std::process::id() as pid_t, parent: 1, group: 1 }];
    // One that does as it is asked, and one that has to be ended
    for does in ["echo; exec sleep 60", "trap '' TERM; echo; while :; do sleep 0.05; done"] {
        let mut app = std::process::Command::new("/bin/sh");
        let mut app = app.args(["-c", does]).process_group(0).stdout(std::process::Stdio::piped()).spawn().unwrap();
        std::io::Read::read_exact(app.stdout.as_mut().unwrap(), &mut [0]).unwrap();
        let pid = app.id() as pid_t;
        assert!(ended(pid).is_none());
        assert!(end("no-such-run", Some(pid), Duration::from_millis(200), Some(Duration::from_secs(5)), only_me));
        // Ended and let go of, so that nobody can wait for it any more
        let there = app.try_wait().is_ok();
        if there {
            app.kill().unwrap();
        }
        assert!(!there, "{does}");
    }
}
