//! What the door asks of Linux and macOS: which addresses this machine has, what the disk says of
//! a file, and the whole program kept beside it.
#![allow(unsafe_code)]

use super::{Info, Listed};
use std::fs::File;
use std::io;
use std::os::unix::fs::{FileExt, MetadataExt};
use std::path::Path;
use std::sync::atomic::{AtomicI32, Ordering};

/// The addresses of every interface that is up.
pub fn listed() -> Vec<Listed> {
    use std::net::IpAddr;
    let mut found = Vec::new();
    // SAFETY: the system gives a list that it says the end of, whose names end with a nought and whose
    // addresses are as long as their family has them. It is given back once it has been read
    unsafe {
        let mut first = std::ptr::null_mut();
        if libc::getifaddrs(&mut first) != 0 {
            return found;
        }
        let mut at = first;
        while let Some(one) = at.as_ref() {
            at = one.ifa_next;
            let up = libc::IFF_UP | libc::IFF_RUNNING;
            if one.ifa_addr.is_null() || one.ifa_flags as i32 & up != up {
                continue;
            }
            let (address, link) = match (*one.ifa_addr).sa_family as i32 {
                libc::AF_INET => (IpAddr::from((*one.ifa_addr.cast::<libc::sockaddr_in>()).sin_addr.s_addr.to_ne_bytes()), 0),
                libc::AF_INET6 => {
                    let six = &*one.ifa_addr.cast::<libc::sockaddr_in6>();
                    (IpAddr::from(six.sin6_addr.s6_addr), six.sin6_scope_id)
                }
                _ => continue,
            };
            let interface = std::ffi::CStr::from_ptr(one.ifa_name).to_string_lossy().into_owned();
            found.push(Listed { interface, address: address.to_string(), link, internal: one.ifa_flags as i32 & libc::IFF_LOOPBACK != 0 });
        }
        libc::freeifaddrs(first);
    }
    found
}
pub fn host_name() -> String {
    let mut name = [0u8; 256];
    // SAFETY: as many bytes are written as there is room for, and the last is left a nought
    unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len() - 1) };
    String::from_utf8_lossy(&name[..name.iter().position(|b| *b == 0).unwrap_or(0)]).into_owned()
}

fn info(m: &std::fs::Metadata) -> Info {
    let ns = |s: i64, ns: i64| s as i128 * 1_000_000_000 + ns as i128;
    Info {
        is_file: m.file_type().is_file(),
        is_dir: m.file_type().is_dir(),
        size: m.len(),
        names: m.nlink(),
        dev: m.dev(),
        ino: m.ino(),
        written_ns: ns(m.mtime(), m.mtime_nsec()),
        changed_ns: ns(m.ctime(), m.ctime_nsec()),
    }
}
pub fn look(path: &Path) -> io::Result<Info> {
    Ok(info(&std::fs::symlink_metadata(path)?))
}
pub fn look_open(file: &File) -> io::Result<Info> {
    Ok(info(&file.metadata()?))
}
pub fn read_at(file: &File, into: &mut [u8], at: u64) -> io::Result<usize> {
    file.read_at(into, at)
}
pub fn write_at(file: &File, bytes: &[u8], at: u64) -> io::Result<()> {
    file.write_all_at(bytes, at)
}
/// Closes a file, and says so where the disk fails at that.
pub fn close(file: File) -> io::Result<()> {
    use std::os::fd::IntoRawFd;
    // SAFETY: the number is this file's own, given up by it here, and closed once
    if unsafe { libc::close(file.into_raw_fd()) } != 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}
/// How many bytes are free on the disk a folder is on. A block size of nought, which some systems give, says nothing.
pub fn disk_free(dir: &Path) -> io::Result<Option<u64>> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes())?;
    // SAFETY: the path ends in a nought, and the structure is plain numbers that the system fills
    let stat = unsafe {
        let mut stat: libc::statvfs = std::mem::zeroed();
        if libc::statvfs(path.as_ptr(), &mut stat) != 0 {
            return Err(io::Error::last_os_error());
        }
        stat
    };
    #[allow(clippy::unnecessary_cast)]
    Ok((stat.f_frsize > 0).then_some(stat.f_bavail as u64 * stat.f_frsize as u64))
}
/// Whether a program with this number is running. One that may not be asked about is.
pub fn running(pid: u32) -> bool {
    // SAFETY: signal nought is sent to nobody, and only asks
    unsafe { libc::kill(pid as i32, 0) == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM) }
}

/// Tells the whole program who started it: by the time it could ask, that one may be gone, and another its parent.
const DOOR: &str = "IT_DOOR";
static BESIDE: AtomicI32 = AtomicI32::new(0);
/// A signal that came before there was anybody to pass it on to.
static EARLY: AtomicI32 = AtomicI32::new(0);
extern "C" fn told(signal: libc::c_int) {
    EARLY.store(signal, Ordering::SeqCst);
    pass_on();
}
fn pass_on() {
    let pid = BESIDE.load(Ordering::SeqCst);
    let signal = if pid > 0 { EARLY.swap(0, Ordering::SeqCst) } else { 0 };
    if signal > 0 {
        // SAFETY: may be called where a signal is taken, and is sent to this program's own child
        unsafe { libc::kill(pid, signal) };
    }
}
/// Starts the whole program beside this one, called by what it is to do (`FIRST_WORDS`), and answers with the code it ends with, or the signal that ended it, below nought.
/// Whoever asks this one to stop asks that one: a signal is passed on, and this one goes on until that
/// one has ended. It is in a group of its own, so that Ctrl+C reaches it once and by this one.
pub fn beside(program: &Path, words: &[String]) -> io::Result<i32> {
    use std::os::unix::process::{CommandExt, ExitStatusExt};
    for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP, libc::SIGQUIT] {
        // SAFETY: what is run where a signal is taken calls nothing but `kill`. One that whoever started
        // this has it pass over, as `nohup` does, is passed over as before, by the other program too
        unsafe {
            if libc::signal(signal, told as *const () as libc::sighandler_t) == libc::SIG_IGN {
                libc::signal(signal, libc::SIG_IGN);
            }
        };
    }
    let mut child =
        std::process::Command::new(program).arg0(crate::carried::FIRST_TEND).args(words).env(DOOR, std::process::id().to_string()).process_group(0).spawn()?;
    BESIDE.store(child.id() as i32, Ordering::SeqCst);
    pass_on();
    more_files();
    let ended = child.wait()?;
    BESIDE.store(0, Ordering::SeqCst);
    Ok(ended.code().unwrap_or_else(|| -ended.signal().unwrap_or(1)))
}
/// Ends this program as that one ended: by the same signal, where it was one. What keeps the service
/// running goes by that, and systemd takes some signals for a stop and no code for one.
pub fn end_as(ended: i32) -> i32 {
    if ended < 0 {
        // SAFETY: the signal does again what it does by itself, and is sent to this program alone
        unsafe {
            libc::signal(-ended, libc::SIG_DFL);
            libc::kill(std::process::id() as i32, -ended);
        }
    }
    if ended < 0 { 128 - ended } else { ended }
}
/// Lets this program have as many files and connections open as the system lets it ask for.
fn more_files() {
    // SAFETY: the structure is two numbers, which the system fills and reads
    unsafe {
        let mut most: libc::rlimit = std::mem::zeroed();
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut most) == 0 {
            most.rlim_cur = most.rlim_max.min(65_536);
            libc::setrlimit(libc::RLIMIT_NOFILE, &most);
        }
    }
}

/// The name of an error of the system's, as Node gives it.
pub fn code_of(n: i32) -> String {
    use libc::*;
    let names = [
        (ENOENT, "ENOENT"),
        (ENOTDIR, "ENOTDIR"),
        (EACCES, "EACCES"),
        (EPERM, "EPERM"),
        (EEXIST, "EEXIST"),
        (ENOTEMPTY, "ENOTEMPTY"),
        (EISDIR, "EISDIR"),
        (ELOOP, "ELOOP"),
        (ENOSPC, "ENOSPC"),
        (EDQUOT, "EDQUOT"),
        (EROFS, "EROFS"),
        (EIO, "EIO"),
        (EINVAL, "EINVAL"),
        (ENOTSUP, "ENOTSUP"),
        (EBADF, "EBADF"),
        (EMFILE, "EMFILE"),
        (ENFILE, "ENFILE"),
        (EBUSY, "EBUSY"),
        (EXDEV, "EXDEV"),
        (EMLINK, "EMLINK"),
        (ENAMETOOLONG, "ENAMETOOLONG"),
        (ECONNREFUSED, "ECONNREFUSED"),
        (ECONNRESET, "ECONNRESET"),
        (ETIMEDOUT, "ETIMEDOUT"),
        (EADDRINUSE, "EADDRINUSE"),
        (EADDRNOTAVAIL, "EADDRNOTAVAIL"),
    ];
    names.iter().find(|(c, _)| *c == n).map_or(format!("ERRNO_{n}"), |(_, name)| name.to_string())
}

/// A port that is listened on. Rust's own does all that is needed here.
pub struct Listener(std::net::TcpListener);
impl Listener {
    pub fn bind(at: std::net::SocketAddr) -> io::Result<Listener> {
        let port = std::net::TcpListener::bind(at)?;
        port.set_nonblocking(true).map(|_| Listener(port))
    }
    pub(super) fn port(&self) -> &std::net::TcpListener {
        &self.0
    }
    pub fn accept(&self) -> io::Result<(super::Port, std::net::SocketAddr)> {
        let (one, from) = self.0.accept()?;
        one.set_nodelay(true)?;
        Ok((one, from))
    }
    pub fn at(&self) -> io::Result<std::net::SocketAddr> {
        self.0.local_addr()
    }
}
/// The same connection held a second time, so that one thread can end what another reads.
pub fn twin(port: &super::Port) -> io::Result<super::Port> {
    port.try_clone()
}
pub fn shutdown(port: &super::Port, how: std::net::Shutdown) {
    let _ = port.shutdown(how);
}
