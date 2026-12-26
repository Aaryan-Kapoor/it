//! Linux and macOS.
#![allow(unsafe_code)]

use super::{Stream, left};
use std::ffi::{CString, OsStr, OsString};
use std::io;
use std::os::fd::FromRawFd;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicPtr, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

static ARGV: AtomicPtr<*const libc::c_char> = AtomicPtr::new(std::ptr::null_mut());
static ARGC: AtomicUsize = AtomicUsize::new(0);
/// What was done with SIGPIPE when this program was started.
static PIPE: AtomicUsize = AtomicUsize::new(0);

/// Called once by C's `main`, before anything else. Rust's own start is not used: it changes how
/// SIGPIPE is taken, and the full program would then be started with that changed.
///
/// # Safety
/// `argv` is what the system gave `main`: `argc` words that last as long as the program does.
pub unsafe fn begin(argc: libc::c_int, argv: *const *const libc::c_char) {
    ARGC.store(argc.max(0) as usize, Ordering::Relaxed);
    ARGV.store(argv.cast_mut(), Ordering::Relaxed);
    // Writing to whoever has gone is then an error like any other. `exec` keeps this, so it is put back there
    // SAFETY: SIG_IGN is a disposition, and no handler of this program's is run
    let was = unsafe { libc::signal(libc::SIGPIPE, libc::SIG_IGN) };
    PIPE.store(was, Ordering::Relaxed);
}

/// The words as the system gave them, this program's name among them.
fn words() -> Vec<CString> {
    let argv = ARGV.load(Ordering::Relaxed);
    if argv.is_null() {
        // Only in the tests, which start as Rust's programs do
        return std::env::args_os().filter_map(|w| CString::new(w.into_vec()).ok()).collect();
    }
    (0..ARGC.load(Ordering::Relaxed))
        // SAFETY: see `begin`: each of the first `argc` is a word that ends with a nought and is never changed
        .map(|i| unsafe { std::ffi::CStr::from_ptr(*argv.add(i)) }.to_owned())
        .collect()
}

pub fn command_line() -> Vec<String> {
    words().iter().skip(1).map(|w| w.to_string_lossy().into_owned()).collect()
}
/// The line the words are read from, which only Windows keeps.
pub fn line() -> Option<&'static [u16]> {
    None
}
/// The path this program was called by.
pub fn called() -> Option<PathBuf> {
    words().into_iter().next().map(|w| OsString::from_vec(w.into_bytes()).into())
}

pub fn program() -> Option<PathBuf> {
    let own = std::env::current_exe().ok()?;
    // Linux says so of one whose name was given to another file since it was started, as an update does
    let name = own.as_os_str().as_bytes().strip_suffix(b" (deleted)").map(|name| PathBuf::from(OsStr::from_bytes(name)));
    Some(name.filter(|_| !own.exists()).unwrap_or(own))
}

/// Becomes the full program: this process goes on as it, with the same words, folder and
/// environment. It is called by this program's own name, by
/// which it knows never to hand anything back. Comes back only where that could not be done.
pub fn hand_over(program: &Path) -> i32 {
    let Ok(file) = CString::new(program.as_os_str().as_bytes()) else { return 1 };
    let given = words().split_off(1);
    let own = self::program().and_then(|own| CString::new(own.into_os_string().into_vec()).ok()).unwrap_or(file.clone());
    let mut argv: Vec<*const libc::c_char> = vec![own.as_ptr()];
    argv.extend(given.iter().map(|w| w.as_ptr()));
    argv.push(std::ptr::null());
    // SAFETY: every word ends with a nought and the list with a null, and they live until `execv`
    // has replaced this program or come back
    unsafe {
        libc::signal(libc::SIGPIPE, PIPE.load(Ordering::Relaxed));
        libc::execv(file.as_ptr(), argv.as_ptr());
    }
    1
}

/// A connection to a port.
pub type Port = std::net::TcpStream;
pub fn may_listen() -> bool {
    std::net::TcpListener::bind(("127.0.0.1", 0)).is_ok()
}

pub fn connect_port(port: u16, until: Instant) -> io::Result<Stream> {
    connect_to(([127, 0, 0, 1], port).into(), until)
}
pub fn connect_to(address: std::net::SocketAddr, until: Instant) -> io::Result<Stream> {
    std::net::TcpStream::connect_timeout(&address, left(until)?).and_then(Stream::of)
}
/// The addresses a name has, each once, or that it has none.
pub fn look_up(name: &str) -> io::Result<Vec<std::net::IpAddr>> {
    use std::net::ToSocketAddrs;
    let mut found = Vec::new();
    for at in (name, 0).to_socket_addrs().map_err(|_| io::ErrorKind::NotFound)? {
        if !found.contains(&at.ip()) {
            found.push(at.ip());
        }
    }
    if found.is_empty() { Err(io::ErrorKind::NotFound.into()) } else { Ok(found) }
}

pub fn connect_socket(path: &OsStr, until: Instant) -> io::Result<Stream> {
    let bytes = path.as_bytes();
    // SAFETY: all noughts is an address of no name
    let mut at: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    if bytes.is_empty() || bytes.len() >= at.sun_path.len() || bytes.contains(&0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    at.sun_family = libc::AF_UNIX as libc::sa_family_t;
    for (to, from) in at.sun_path.iter_mut().zip(bytes) {
        *to = *from as libc::c_char;
    }
    let left = left(until)?;
    let most = libc::timeval { tv_sec: left.as_secs() as _, tv_usec: left.subsec_micros() as _ };
    // SAFETY: the address and the time are whole and outlive the calls, and the descriptor is this
    // program's own from the moment it is made. The time to write is also the time to connect,
    // which Rust's own connecting to a socket does not limit
    unsafe {
        let fd = libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0);
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let own = std::os::unix::net::UnixStream::from_raw_fd(fd);
        libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
        libc::setsockopt(fd, libc::SOL_SOCKET, libc::SO_SNDTIMEO, (&raw const most).cast(), size_of_val(&most) as _);
        if libc::connect(fd, (&raw const at).cast(), size_of_val(&at) as _) != 0 {
            return Err(io::Error::last_os_error());
        }
        own.set_nonblocking(true).map(|_| Stream::Socket(own))
    }
}
/// Has nothing that is asked of a connection hold this program: it is waited for apart, in `ready`.
pub fn free(port: &Port) -> io::Result<()> {
    port.set_nonblocking(true)
}
/// Reads what there is, or waits for so long until there is something, which is then read when asked again.
pub fn read_in(from: &mut (impl io::Read + std::os::fd::AsRawFd), into: &mut [u8], most: std::time::Duration) -> io::Result<usize> {
    let got = from.read(into);
    if got.as_ref().is_err_and(|e| e.kind() == io::ErrorKind::WouldBlock) {
        ready(from, true, false, most)?;
    }
    got
}
/// The same of writing.
pub fn write_in(to: &mut (impl io::Write + std::os::fd::AsRawFd), from: &[u8], most: std::time::Duration) -> io::Result<usize> {
    let put = to.write(from);
    if put.as_ref().is_err_and(|e| e.kind() == io::ErrorKind::WouldBlock) {
        ready(to, false, true, most)?;
    }
    put
}
/// Waits for so long until something can be read from a connection, or written to it, and says which of the two. One that is over can be both.
pub fn ready(of: &impl std::os::fd::AsRawFd, read: bool, write: bool, most: std::time::Duration) -> io::Result<(bool, bool)> {
    let events = if read { libc::POLLIN } else { 0 } | if write { libc::POLLOUT } else { 0 };
    let mut one = libc::pollfd { fd: of.as_raw_fd(), events, revents: 0 };
    // SAFETY: one entry is given, and it is there
    if unsafe { libc::poll(&mut one, 1, most.as_millis().clamp(1, 86_400_000) as i32) } < 0 {
        return Err(io::Error::last_os_error());
    }
    let over = one.revents & !(libc::POLLIN | libc::POLLOUT) != 0;
    Ok((read && (over || one.revents & libc::POLLIN != 0), write && (over || one.revents & libc::POLLOUT != 0)))
}

/// The folder of whoever runs this, as the system says it where no variable does.
pub fn home() -> Option<PathBuf> {
    std::env::home_dir()
}

pub fn random(bytes: &mut [u8]) -> bool {
    // SAFETY: writes at most as many bytes as there are. No more than 256 are asked for at once,
    // which either system gives whole
    #[cfg(target_os = "linux")]
    let whole = unsafe { libc::getrandom(bytes.as_mut_ptr().cast(), bytes.len(), 0) } == bytes.len() as isize;
    #[cfg(not(target_os = "linux"))]
    let whole = unsafe { libc::getentropy(bytes.as_mut_ptr().cast(), bytes.len()) } == 0;
    whole && bytes.len() <= 256
}

/// Whether this is a terminal.
pub fn terminal(fd: i32) -> bool {
    // SAFETY: asks of a number, whether or not anything is open there
    unsafe { libc::isatty(fd) == 1 }
}

/// Whether this is a device that is read a character at a time, as a terminal and `/dev/null` are.
/// Nothing where it cannot be told, as where nothing is open there.
pub fn device(fd: i32) -> Option<bool> {
    // SAFETY: `fstat` fills what it is given, which is read only where it says that it has
    unsafe {
        let mut stat: libc::stat = std::mem::zeroed();
        (libc::fstat(fd, &mut stat) == 0).then_some(stat.st_mode & libc::S_IFMT == libc::S_IFCHR)
    }
}

/// What standard input gives, up to so many bytes, or nothing where it cannot be read.
pub fn input(most: u64) -> Option<Vec<u8>> {
    let mut all = Vec::new();
    io::Read::read_to_end(&mut io::Read::take(io::stdin().lock(), most), &mut all).ok()?;
    Some(all)
}

/// Writes to standard output (1) or standard error (2), and passes over what cannot be written.
pub fn print(fd: i32, mut bytes: &[u8]) -> bool {
    while !bytes.is_empty() {
        // SAFETY: reads no more than there is
        let n = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
        if n < 0 {
            let e = io::Error::last_os_error();
            match e.kind() {
                io::ErrorKind::Interrupted => continue,
                // Somebody made it one that does not wait: it is waited for here
                io::ErrorKind::WouldBlock => {
                    let mut one = libc::pollfd { fd, events: libc::POLLOUT, revents: 0 };
                    // SAFETY: one entry is given, and it is there
                    unsafe { libc::poll(&mut one, 1, -1) };
                    continue;
                }
                _ => return false,
            }
        }
        bytes = &bytes[n as usize..];
    }
    true
}
/// What this program ends with, once all it printed at a terminal has been read. macOS throws away what
/// is still on its way there when the last program that has the terminal open ends. That is this one
/// where an agent app or a script gave it a terminal of its own, and it can end before the other side
/// has looked. A terminal that nobody reads is not waited for: two seconds in which nothing goes out are enough.
pub fn read_out(code: i32) -> i32 {
    for fd in [1, 2].into_iter().filter(|fd| terminal(*fd)) {
        let (mut least, mut since, mut pause) = (i32::MAX, Instant::now(), Duration::from_micros(20));
        loop {
            let mut waits: libc::c_int = 0;
            // SAFETY: how many bytes wait there is written into the number it is given
            if unsafe { libc::ioctl(fd, libc::TIOCOUTQ as _, &mut waits) } != 0 || waits <= 0 {
                break;
            }
            if waits < least {
                (least, since) = (waits, Instant::now());
            } else if since.elapsed() > Duration::from_secs(2) {
                return code;
            }
            std::thread::sleep(pause);
            pause = (pause * 2).min(Duration::from_millis(5));
        }
    }
    code
}

pub fn parent() -> u32 {
    std::os::unix::process::parent_id()
}
pub fn own_user() -> u32 {
    // SAFETY: always answers
    unsafe { libc::getuid() }
}
pub fn os_string(bytes: &[u8]) -> OsString {
    OsString::from_vec(bytes.to_vec())
}
/// Has a file opened so that a link is refused and nothing is waited for, and made for its owner alone.
pub fn no_link(how: &mut std::fs::OpenOptions) -> &mut std::fs::OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;
    how.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).mode(0o600)
}
/// Makes a file that only this person can read, new or not at all.
pub fn private(path: &Path) -> io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::File::options().write(true).create_new(true).mode(0o600).open(path)
}
/// Makes a folder that only this person can look into, where there is none.
pub fn private_folder(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(path)
}
/// When a process was started, by the system's own count, or nothing in it where the system does not
/// say, as macOS says it only through another program. None where no process has the number.
pub fn started(pid: u32) -> Option<String> {
    if let Ok(stat) = std::fs::read(format!("/proc/{pid}/stat")) {
        // What follows the program's name, which may itself hold spaces and brackets
        let stat = String::from_utf8_lossy(&stat).into_owned();
        let after: Vec<&str> = stat.rsplit_once(") ")?.1.split(' ').collect();
        // One that has ended, and has only not been collected yet, is no more
        return if matches!(after[0], "Z" | "X") { None } else { Some(after.get(19)?.to_string()) };
    }
    // SAFETY: no signal is sent. It is only asked whether one could be
    let there = pid <= i32::MAX as u32 && unsafe { libc::kill(pid as i32, 0) } == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM);
    there.then(String::new)
}
/// Which file this is, whatever name it has.
pub type Identity = (u64, u64);
pub fn identity(file: &std::fs::File) -> io::Result<Identity> {
    use std::os::unix::fs::MetadataExt;
    file.metadata().map(|m| (m.dev(), m.ino()))
}

/// Where an open file really is, whatever name it was opened by.
pub fn whereabouts(file: &std::fs::File) -> Option<PathBuf> {
    use std::os::fd::AsRawFd;
    #[cfg(target_os = "linux")]
    return std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())).ok();
    #[cfg(not(target_os = "linux"))]
    {
        let mut at = vec![0u8; libc::PATH_MAX as usize];
        // SAFETY: `F_GETPATH` writes a path that ends with a nought, of at most as many bytes as there are
        (unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, at.as_mut_ptr()) } != -1).then(|| {
            at.truncate(at.iter().position(|c| *c == 0).unwrap_or(at.len()));
            PathBuf::from(OsString::from_vec(at))
        })
    }
}

/// Tells once of Ctrl+C and once of being asked to end. A second one of the same kind ends the program as though nobody listened.
pub fn told_to_end(told: impl Fn() + Send + 'static) {
    const BOTH: [libc::c_int; 2] = [libc::SIGINT, libc::SIGTERM];
    let set = |of: &[libc::c_int]| {
        // SAFETY: the set is made empty before anything is added to it
        unsafe {
            let mut set: libc::sigset_t = std::mem::zeroed();
            libc::sigemptyset(&mut set);
            of.iter().for_each(|s| {
                libc::sigaddset(&mut set, *s);
            });
            set
        }
    };
    // Kept from every thread but the one that waits for them: those made from here on take this over.
    // A shell starts what it runs in the background with Ctrl+C passed over, and what is passed over
    // is never waited for, so each is taken as it comes first
    // SAFETY: plain calls with whole sets
    unsafe {
        BOTH.iter().for_each(|s| {
            libc::signal(*s, libc::SIG_DFL);
        });
        libc::pthread_sigmask(libc::SIG_BLOCK, &set(&BOTH), std::ptr::null_mut());
    }
    std::thread::spawn(move || {
        let mut heard = Vec::new();
        loop {
            let mut came = 0;
            // Both are waited for to the end, also one that has come. On macOS a thread that waits for
            // some signals has every other kept from it meanwhile, whatever it lets through itself:
            // one let through here and not waited for would end nothing there
            // SAFETY: waits for one of the set, and says which
            if unsafe { libc::sigwait(&set(&BOTH), &mut came) } != 0 || !BOTH.contains(&came) {
                continue;
            }
            if heard.contains(&came) {
                // SAFETY: from here on one of this kind reaches this thread, and this one ends the program
                unsafe {
                    libc::pthread_sigmask(libc::SIG_UNBLOCK, &set(&[came]), std::ptr::null_mut());
                    libc::raise(came);
                }
            }
            heard.push(came);
            told();
        }
    });
}
