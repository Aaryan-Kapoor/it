//! What the system is asked directly. Every `unsafe` of this program is in the two files below
//! this one, one for each kind of system, and in the two of `keep`, and each says why it holds.
//!
//! Both give the same functions:
//!
//! - `command_line()`: the words this program was given after its own name, and `line()`, what
//!   they were read from where the system keeps that;
//! - `hand_over(program)`: becomes the full program;
//! - `connect_port`, `connect_socket`: a connection on this machine, given up on in time, and
//!   `may_listen()`, whether this command may use the network at all;
//! - `random(bytes)`, `terminal(fd)`, `device(fd)`, `program()`, `called()`, `input(most)`,
//!   `print(fd, bytes)`, `read_out(code)`, `started(pid)` and `identity(file)`.

#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub use unix::*;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::*;

#[cfg(unix)]
#[path = "door_unix.rs"]
mod door;
#[cfg(windows)]
#[path = "door_windows.rs"]
mod door;
pub use door::*;

/// An address of this machine as the system lists it, under the name of the interface it is on.
#[derive(Clone, Debug)]
pub struct Listed {
    pub interface: String,
    pub address: String,
    /// The number of the link the address is of, where it means something on that one alone.
    pub link: u32,
    pub internal: bool,
}
/// What something on the disk is, by which one that was changed or put in its place since is told from it.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Info {
    pub is_file: bool,
    pub is_dir: bool,
    pub size: u64,
    pub names: u64,
    pub dev: u64,
    pub ino: u64,
    pub written_ns: i128,
    pub changed_ns: i128,
}

use std::io::ErrorKind;
use std::time::{Duration, Instant};

/// A connection of either kind, which is read and written until a moment and no longer. Neither
/// system's own time limit for a read or a write is used: Windows promises nothing of a connection
/// once one has run out, and bytes were lost by it.
pub enum Stream {
    Port(Port),
    #[cfg(unix)]
    Socket(std::os::unix::net::UnixStream),
}
macro_rules! either {
    ($self:expr, $s:ident => $what:expr) => {
        match $self {
            Stream::Port($s) => $what,
            #[cfg(unix)]
            Stream::Socket($s) => $what,
        }
    };
}
/// The time left until a moment.
pub fn left(until: Instant) -> std::io::Result<Duration> {
    let left = until.saturating_duration_since(Instant::now());
    if left.is_zero() { Err(ErrorKind::TimedOut.into()) } else { Ok(left.max(Duration::from_millis(1))) }
}
impl Listener {
    /// The next caller, or nothing where none has come for so long: whoever waits looks up now and then, and hears that the port is closed.
    pub fn next(&self, most: Duration) -> std::io::Result<Option<(Port, std::net::SocketAddr)>> {
        if !ready(self.port(), true, false, most)?.0 {
            return Ok(None);
        }
        match self.accept() {
            // Gone again before it was taken
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => Ok(None),
            one => one.map(Some),
        }
    }
    /// Wakes whoever waits for the next caller, by being one. Where nobody can come by this address, as by one the machine has lost, that one looks up by itself.
    pub fn wake(&self) {
        let _ = self.at().and_then(|at| connect_to(at, Instant::now() + Duration::from_millis(100)));
    }
}
impl Stream {
    pub fn of(port: Port) -> std::io::Result<Stream> {
        free(&port).map(|_| Stream::Port(port))
    }
    /// The same connection held a second time.
    pub fn twin(&self) -> std::io::Result<Stream> {
        match self {
            Stream::Port(p) => twin(p).map(Stream::Port),
            #[cfg(unix)]
            Stream::Socket(s) => s.try_clone().map(Stream::Socket),
        }
    }
    /// Ends the connection, or one direction of it, for whoever holds it: a read that waits is over at once.
    pub fn shutdown(&self, how: std::net::Shutdown) {
        match self {
            Stream::Port(p) => shutdown(p, how),
            #[cfg(unix)]
            Stream::Socket(s) => drop(s.shutdown(how)),
        }
    }
    /// Whether there is something to read, or the other end has said its last. Where there is not, it waits until there is, or until there is room to write.
    pub fn answers_first(&self, until: Instant) -> std::io::Result<bool> {
        loop {
            match either!(self, s => ready(s, true, true, left(until)?)) {
                Ok((false, false)) => {}
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
                Ok((may_read, _)) => return Ok(may_read),
            }
        }
    }
    pub fn read(&mut self, into: &mut [u8], until: Instant) -> std::io::Result<usize> {
        self.within(until, |s, left| either!(s, s => read_in(s, into, left)))
    }
    /// Writes as much as there is room for, which is something.
    pub fn write(&mut self, from: &[u8], until: Instant) -> std::io::Result<usize> {
        let n = self.within(until, |s, left| either!(s, s => write_in(s, from, left)))?;
        if n == 0 { Err(ErrorKind::WriteZero.into()) } else { Ok(n) }
    }
    /// Asks the system for something until it is done or the moment has come. The system may give up a little early.
    fn within(&mut self, until: Instant, mut ask: impl FnMut(&mut Stream, Duration) -> std::io::Result<usize>) -> std::io::Result<usize> {
        loop {
            let left = left(until)?;
            match ask(self, left) {
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
                other => return other,
            }
        }
    }
    pub fn write_all(&mut self, mut bytes: &[u8], until: Instant) -> std::io::Result<()> {
        while !bytes.is_empty() {
            left(until)?;
            bytes = &bytes[self.write(bytes, until)?..];
        }
        Ok(())
    }
}

/// A number from 0 up to 1, for waits that are not to end together.
pub fn chance() -> f64 {
    let mut four = [0; 4];
    random(&mut four);
    u32::from_ne_bytes(four) as f64 / 4_294_967_296.0
}
/// A random id, as `crypto.randomUUID()` gives one.
pub fn uuid() -> Option<String> {
    let mut b = [0; 16];
    if !random(&mut b) {
        return None;
    }
    b[6] = b[6] & 0x0F | 0x40;
    b[8] = b[8] & 0x3F | 0x80;
    let hex = crate::connector::hex(&b);
    Some([&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-"))
}

/// A connection to another computer, or to this one by an address: the name is looked up, and all
/// the addresses it has are tried at once. The first that answers is the one, so that a name with
/// an address that leads nowhere is no slower than the address that does.
pub fn connect(host: &str, port: u16, until: Instant) -> std::io::Result<Stream> {
    use std::net::{IpAddr, SocketAddr};
    use std::sync::mpsc::channel;
    if let Ok(address) = host.parse::<IpAddr>() {
        return connect_to(SocketAddr::new(address, port), until);
    }
    // Looking a name up has no time limit of its own in either system, so it is given up on from here
    let (said, hears) = channel();
    let host = host.to_string();
    std::thread::spawn(move || said.send(look_up(&host)));
    let found = hears.recv_timeout(left(until)?).map_err(|_| ErrorKind::TimedOut)??;
    if let [one] = found.as_slice() {
        return connect_to(SocketAddr::new(*one, port), until);
    }
    let (said, hears) = channel();
    for address in found {
        let said = said.clone();
        std::thread::spawn(move || said.send(connect_to(SocketAddr::new(address, port), until)));
    }
    drop(said);
    let mut why = ErrorKind::NotFound.into();
    // There is nothing more to hear once each has failed
    while let Ok(tried) = hears.recv_timeout(left(until)?) {
        match tried {
            Ok(stream) => return Ok(stream),
            Err(e) => why = e,
        }
    }
    left(until)?;
    Err(why)
}
#[cfg(test)]
#[test]
fn whoever_waits_at_a_port_looks_up_where_nobody_comes() {
    let port = Listener::bind(([127, 0, 0, 1], 0).into()).unwrap();
    assert!(port.next(Duration::from_millis(20)).unwrap().is_none());
    port.wake();
    assert!(port.next(Duration::from_secs(5)).unwrap().is_some());
}
