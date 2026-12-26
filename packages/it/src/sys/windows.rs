//! Windows.
#![allow(unsafe_code)]

use super::{Stream, left};
use crate::windows_args;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::Arc;
use std::sync::atomic::{AtomicPtr, Ordering};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Networking::WinSock::{
    ADDRESS_FAMILY, ADDRINFOW, AF_INET, AF_INET6, AF_UNSPEC, FD_SET, FIONBIO, INVALID_SOCKET, IPPROTO_TCP, LPWSAOVERLAPPED_COMPLETION_ROUTINE,
    SIO_TCP_INITIAL_RTO, SO_ERROR, SOCK_STREAM, SOCKADDR, SOCKADDR_IN, SOCKADDR_IN6, SOCKET, SOCKET_ERROR, SOL_SOCKET, TCP_INITIAL_RTO_PARAMETERS, TIMEVAL,
    WSA_FLAG_NO_HANDLE_INHERIT, WSA_FLAG_OVERLAPPED, WSA_IO_PENDING, WSA_OPERATION_ABORTED, WSABUF, WSADATA, WSAEWOULDBLOCK, WSAPROTOCOL_INFOW,
};
use windows_sys::Win32::Security::Authorization::SDDL_REVISION_1;
use windows_sys::Win32::Security::{SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, CREATE_NEW, CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_TYPE_CHAR, GetFileInformationByHandle, GetFileType,
    GetFinalPathNameByHandleW,
};
use windows_sys::Win32::System::Console::*;
use windows_sys::Win32::System::Environment::GetCommandLineW;
use windows_sys::Win32::System::IO::{CancelIoEx, OVERLAPPED};
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Threading::{
    CREATE_NO_WINDOW, CreateEventW, CreateProcessW, EXTENDED_STARTUPINFO_PRESENT, ExitProcess, GetCurrentProcess, GetExitCodeProcess, GetProcessTimes,
    GetStartupInfoW, INFINITE, InitializeProcThreadAttributeList, OpenProcess, PROC_THREAD_ATTRIBUTE_JOB_LIST, PROCESS_INFORMATION,
    PROCESS_QUERY_LIMITED_INFORMATION, STARTF_USESTDHANDLES, STARTUPINFOEXW, STARTUPINFOW, UpdateProcThreadAttribute, WaitForSingleObject,
};
use windows_sys::core::BOOL;

/// This program's own command line, as Windows keeps it.
fn whole_line() -> &'static [u16] {
    // SAFETY: Windows gives the address of a text that ends with a nought and lasts as long as the
    // process, and nothing here changes it
    unsafe {
        let at = GetCommandLineW();
        let mut n = 0;
        while *at.add(n) != 0 {
            n += 1;
        }
        std::slice::from_raw_parts(at, n)
    }
}

pub fn command_line() -> Vec<String> {
    windows_args::words(whole_line())
}
/// The line the words are read from.
pub fn line() -> Option<&'static [u16]> {
    Some(whole_line())
}
/// The path this program was called by.
pub fn called() -> Option<PathBuf> {
    let name = String::from_utf16_lossy(&whole_line()[..windows_args::name_end(whole_line())]);
    Some(name.trim_matches([' ', '\t', '"']).into())
}

pub fn program() -> Option<PathBuf> {
    std::env::current_exe().ok()
}

/// The full program while it runs, for the thread Windows tells of a closed window or a logout.
static RUNNING: AtomicPtr<core::ffi::c_void> = AtomicPtr::new(null_mut());

/// What this program does where someone presses Ctrl+C, or closes the window. Both programs are
/// told, and it is for the full one to say what comes of it. So this one goes on: Ctrl+C is said
/// to be dealt with, and where the window closes, which ends a program as soon as it has answered,
/// it answers once the full one has ended.
unsafe extern "system" fn told(kind: u32) -> BOOL {
    if kind != CTRL_C_EVENT && kind != CTRL_BREAK_EVENT {
        let running = RUNNING.load(Ordering::Acquire);
        if !running.is_null() {
            // SAFETY: the handle is never closed while this program runs
            unsafe { WaitForSingleObject(running, INFINITE) };
        }
    }
    1
}

/// Starts the full program as this one was started, and ends as it does. Comes back only where it
/// could not be started.
pub fn hand_over(program: &Path) -> i32 {
    // Called by this program's own name, by which it knows never to hand anything back. The line is
    // as it was given, from just after that name: put together again from its words it could be read as other words
    let own = self::program();
    match run(program, own.as_deref().unwrap_or(program).as_os_str(), &whole_line()[windows_args::name_end(whole_line())..]) {
        // SAFETY: ends this process, which has nothing left to do
        Some(code) => unsafe { ExitProcess(code) },
        None => 1,
    }
}
/// Starts the full program, called by this name and with the rest on its line behind that, and answers with the code it ends with: nothing where it could not be started.
pub(super) fn run(program: &Path, name: &std::ffi::OsStr, rest: &[u16]) -> Option<u32> {
    let file: Vec<u16> = program.as_os_str().encode_wide().chain([0]).collect();
    let mut line: Vec<u16> = Vec::with_capacity(rest.len() + 300);
    line.push(b'"' as u16);
    line.extend(name.encode_wide());
    line.push(b'"' as u16);
    line.extend_from_slice(rest);
    line.push(0);

    // SAFETY: every structure is whole before it is given, each says its own size, and what they
    // point at (the line, the list, the names) outlives the call that reads it. The handles are
    // this process's own, and are left to its end, which closes them
    unsafe {
        SetConsoleCtrlHandler(Some(told), 1);

        // What was said to this program as it was started is said to the full one: the window it
        // is to open, and the files a program written in C keeps open beside the three
        let mut start: STARTUPINFOEXW = std::mem::zeroed();
        GetStartupInfoW(&mut start.StartupInfo);
        start.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        start.StartupInfo.dwFlags |= STARTF_USESTDHANDLES;
        start.StartupInfo.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
        start.StartupInfo.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
        start.StartupInfo.hStdError = GetStdHandle(STD_ERROR_HANDLE);
        for handle in [start.StartupInfo.hStdInput, start.StartupInfo.hStdOutput, start.StartupInfo.hStdError] {
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
            }
        }

        // Where this program is ended, so is the full one: the job ends what is in it once nobody
        // holds it any more. What the full one starts is not in it, and lives on as it always did:
        // the background service, a browser, an agent app
        let job = CreateJobObjectW(null(), null());
        let mut held = false;
        let mut size = 0;
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
        let mut list = vec![0usize; size.div_ceil(size_of::<usize>()).max(1)];
        if !job.is_null() {
            let mut how: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            how.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
            held = SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const how).cast(), size_of_val(&how) as u32) != 0
                && InitializeProcThreadAttributeList(list.as_mut_ptr().cast(), 1, 0, &mut size) != 0
                && UpdateProcThreadAttribute(
                    list.as_mut_ptr().cast(),
                    0,
                    PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                    (&raw const job).cast(),
                    size_of::<HANDLE>(),
                    null_mut(),
                    null(),
                ) != 0;
        }
        if held {
            start.lpAttributeList = list.as_mut_ptr().cast();
        }
        // Where this program has no console, the full one would be given one of its own, and a window
        // would open in the person's face
        let quiet = if GetConsoleCP() == 0 { CREATE_NO_WINDOW } else { 0 };
        let mut made: PROCESS_INFORMATION = std::mem::zeroed();
        let mut begin = |list: bool, start: &mut STARTUPINFOEXW| {
            start.StartupInfo.cb = if list { size_of::<STARTUPINFOEXW>() } else { size_of::<STARTUPINFOW>() } as u32;
            CreateProcessW(
                file.as_ptr(),
                line.as_mut_ptr(),
                null(),
                null(),
                1,
                quiet | if list { EXTENDED_STARTUPINFO_PRESENT } else { 0 },
                null(),
                null(),
                &start.StartupInfo,
                &mut made,
            ) != 0
        };
        // Where a job this program is in itself allows no other, the full one is started without
        if !(held && begin(true, &mut start)) && !begin(false, &mut start) {
            return None;
        }
        RUNNING.store(made.hProcess, Ordering::Release);
        WaitForSingleObject(made.hProcess, INFINITE);
        let mut code = 1;
        GetExitCodeProcess(made.hProcess, &mut code);
        Some(code)
    }
}

/// Has a function of one of Windows's own libraries found as it is first needed. A library that a
/// program names in itself is loaded each time it starts, and those for the network, for accounts
/// and for chance take a millisecond or two between them, which every command that is handed over
/// would wait for in vain. They are looked for in Windows's own folder and nowhere else.
macro_rules! later {
    ($library:literal: $($(#[$what:meta])* fn $name:ident($($arg:ident: $kind:ty),*) -> $back:ty $(= $real:literal)?;)*) => {$(
        $(#[$what])*
        #[allow(non_snake_case, clippy::too_many_arguments)]
        pub(super) unsafe fn $name($($arg: $kind),*) -> $back {
            use std::sync::atomic::{AtomicPtr, Ordering};
            use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExA};
            static FOUND: AtomicPtr<core::ffi::c_void> = AtomicPtr::new(std::ptr::null_mut());
            let mut at = FOUND.load(Ordering::Relaxed);
            // SAFETY: the names end with a nought, and what is found has the shape Microsoft
            // documents for it, written out here. A library is never let go of again
            unsafe {
                if at.is_null() {
                    let library = LoadLibraryExA(concat!($library, "\0").as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32);
                    // By its own name, or by the one given for it where it is called otherwise here
                    let name = [$(concat!($real, "\0"),)? concat!(stringify!($name), "\0")][0];
                    at = GetProcAddress(library, name.as_ptr()).map_or(std::ptr::null_mut(), |f| f as *mut core::ffi::c_void);
                    // There on every Windows a program of Rust's runs on
                    assert!(!at.is_null());
                    FOUND.store(at, Ordering::Relaxed);
                }
                let f: unsafe extern "system" fn($($kind),*) -> $back = std::mem::transmute(at);
                f($($arg),*)
            }
        }
    )*};
}
pub(super) use later;
later! { "ws2_32.dll":
    fn WSAStartup(version: u16, data: *mut WSADATA) -> i32;
    fn WSAGetLastError() -> i32;
    fn WSASocketW(family: i32, kind: i32, protocol: i32, info: *const WSAPROTOCOL_INFOW, group: u32, flags: u32) -> SOCKET;
    fn WSAIoctl(s: SOCKET, code: u32, given: *const core::ffi::c_void, long: u32, back: *mut core::ffi::c_void, room: u32, got: *mut u32, over: *mut OVERLAPPED, done: usize) -> i32;
    fn ioctlsocket(s: SOCKET, what: i32, how: *mut u32) -> i32;
    fn connect(s: SOCKET, at: *const SOCKADDR, long: i32) -> i32;
    fn bind(s: SOCKET, at: *const SOCKADDR, long: i32) -> i32;
    fn listen(s: SOCKET, most: i32) -> i32;
    fn select(n: i32, read: *mut FD_SET, write: *mut FD_SET, fault: *mut FD_SET, most: *const TIMEVAL) -> i32;
    fn getsockopt(s: SOCKET, level: i32, name: i32, value: *mut u8, long: *mut i32) -> i32;
    fn WSARecv(s: SOCKET, into: *const WSABUF, many: u32, got: *mut u32, how: *mut u32, asked: *mut OVERLAPPED, then: LPWSAOVERLAPPED_COMPLETION_ROUTINE) -> i32;
    fn WSASend(s: SOCKET, from: *const WSABUF, many: u32, put: *mut u32, how: u32, asked: *mut OVERLAPPED, then: LPWSAOVERLAPPED_COMPLETION_ROUTINE) -> i32;
    fn WSAGetOverlappedResult(s: SOCKET, asked: *const OVERLAPPED, n: *mut u32, wait: BOOL, how: *mut u32) -> BOOL;
    fn closesocket(s: SOCKET) -> i32;
    fn GetAddrInfoW(name: *const u16, service: *const u16, hints: *const ADDRINFOW, found: *mut *mut ADDRINFOW) -> i32;
    fn FreeAddrInfoW(found: *const ADDRINFOW) -> ();
}
later! { "userenv.dll":
    fn GetUserProfileDirectoryW(token: HANDLE, into: *mut u16, room: *mut u32) -> BOOL;
}
later! { "bcryptprimitives.dll":
    /// What Rust's own library asks for chance as well.
    fn ProcessPrng(data: *mut u8, length: usize) -> BOOL;
}
later! { "advapi32.dll":
    fn OpenProcessToken(process: HANDLE, access: u32, token: *mut HANDLE) -> BOOL;
    fn GetTokenInformation(token: HANDLE, class: i32, into: *mut core::ffi::c_void, room: u32, needs: *mut u32) -> BOOL;
    fn ConvertSidToStringSidW(sid: *mut core::ffi::c_void, said: *mut *mut u16) -> BOOL;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(said: *const u16, revision: u32, kept: *mut *mut core::ffi::c_void, size: *mut u32) -> BOOL;
}

/// A connection to a port, closed where the last that holds it lets go of it.
pub struct Port(Arc<Socket>);
struct Socket(SOCKET);
impl Drop for Socket {
    fn drop(&mut self) {
        // SAFETY: it is open, and nobody else has it
        unsafe { closesocket(self.0) };
    }
}
/// What went wrong last with a socket, on this thread.
pub(super) fn fault() -> io::Error {
    // SAFETY: only asks
    io::Error::from_raw_os_error(unsafe { WSAGetLastError() })
}
/// Whether a call on a socket did what it was asked.
pub(super) fn done(back: i32) -> io::Result<i32> {
    if back == SOCKET_ERROR { Err(fault()) } else { Ok(back) }
}
impl Port {
    /// One that Windows has just made, whose closing is this one's from then on.
    pub(super) fn of(socket: SOCKET) -> Port {
        Port(Arc::new(Socket(socket)))
    }
    pub(super) fn again(&self) -> Port {
        Port(self.0.clone())
    }
    pub(super) fn handle(&self) -> SOCKET {
        self.0.0
    }
    pub(super) fn new(family: ADDRESS_FAMILY) -> io::Result<Port> {
        // SAFETY: the structure is whole and outlives the call
        unsafe {
            let mut data = std::mem::zeroed();
            if WSAStartup(0x202, &mut data) != 0 {
                return Err(io::ErrorKind::Unsupported.into());
            }
            let socket = WSASocketW(family as i32, SOCK_STREAM, IPPROTO_TCP, null(), 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
            if socket == INVALID_SOCKET { Err(fault()) } else { Ok(Port::of(socket)) }
        }
    }
    fn at(port: u16) -> SOCKADDR_IN {
        // SAFETY: all noughts is an address
        let mut at: SOCKADDR_IN = unsafe { std::mem::zeroed() };
        at.sin_family = AF_INET;
        at.sin_port = port.to_be();
        at.sin_addr.S_un.S_addr = u32::from_ne_bytes([127, 0, 0, 1]);
        at
    }
    /// Waits for what was begun on this connection for so long and no longer. Where it is not done by then it is called off, and what was done of it all the same is what counts.
    fn wait(&self, asked: &mut OVERLAPPED, begun: i32, most: Duration) -> io::Result<usize> {
        let (mut n, mut how) = (0, 0);
        // SAFETY: what was asked for and what it reads or writes live until this has come back, by
        // when Windows has let go of both: it is waited for whether or not it was called off
        unsafe {
            if begun == SOCKET_ERROR {
                let why = WSAGetLastError();
                if why != WSA_IO_PENDING {
                    return Err(io::Error::from_raw_os_error(why));
                }
                if WaitForSingleObject(asked.hEvent, most.as_millis().clamp(1, 86_400_000) as u32) != WAIT_OBJECT_0 {
                    CancelIoEx(self.handle() as HANDLE, asked);
                }
            }
            if WSAGetOverlappedResult(self.handle(), asked, &mut n, 1, &mut how) == 0 {
                let why = WSAGetLastError();
                return Err(if why == WSA_OPERATION_ABORTED { io::ErrorKind::WouldBlock.into() } else { io::Error::from_raw_os_error(why) });
            }
        }
        Ok(n as usize)
    }
}
/// What stands for one thing asked of Windows that this thread waits for: it asks one at a time.
fn asked() -> OVERLAPPED {
    struct Event(HANDLE);
    impl Drop for Event {
        fn drop(&mut self) {
            // SAFETY: it is open, and this thread's alone
            unsafe { CloseHandle(self.0) };
        }
    }
    // SAFETY: makes an event that nobody else has. All noughts is what Windows asks for of the rest
    thread_local! { static DONE: Event = Event(unsafe { CreateEventW(null(), 1, 0, null()) }) }
    let mut one: OVERLAPPED = unsafe { std::mem::zeroed() };
    one.hEvent = DONE.with(|e| e.0);
    one
}
/// Nothing is to be done here for a connection to be waited for: that is part of how it is read and written.
pub fn free(_: &Port) -> io::Result<()> {
    Ok(())
}
pub fn read_in(from: &mut Port, into: &mut [u8], most: Duration) -> io::Result<usize> {
    let (mut one, mut how) = (asked(), 0);
    let room = WSABUF { len: into.len().min(i32::MAX as usize) as u32, buf: into.as_mut_ptr() };
    // SAFETY: as many bytes as there is room for are written, and no more, and nothing after `wait`
    let begun = unsafe { WSARecv(from.handle(), &room, 1, null_mut(), &mut how, &mut one, None) };
    from.wait(&mut one, begun, most)
}
pub fn write_in(to: &mut Port, from: &[u8], most: Duration) -> io::Result<usize> {
    let mut one = asked();
    let all = WSABUF { len: from.len().min(i32::MAX as usize) as u32, buf: from.as_ptr().cast_mut() };
    // SAFETY: reads no more than there is, and nothing after `wait`
    let begun = unsafe { WSASend(to.handle(), &all, 1, null_mut(), 0, &mut one, None) };
    to.wait(&mut one, begun, most)
}
/// Waits for so long until something can be read from a connection, or there is room to write to it, and says which of the two. Fails where it could not be made.
pub fn ready(of: &Port, read: bool, write: bool, most: Duration) -> io::Result<(bool, bool)> {
    let most = TIMEVAL { tv_sec: most.as_secs().min(86_400) as i32, tv_usec: most.subsec_micros() as i32 };
    // SAFETY: each set is whole and has one connection in it, or none where it is not asked about, and they outlive the call
    unsafe {
        let one = |asked: bool| FD_SET { fd_count: asked as u32, fd_array: [of.handle(); 64] };
        let (mut reads, mut writes, mut faults) = (one(read), one(write), one(true));
        done(select(0, &mut reads, &mut writes, &mut faults, &most))?;
        if faults.fd_count > 0 {
            // Why is asked only here: the answer can take Windows a whole tick of its clock, 15 ms
            let (mut why, mut long) = (0i32, 4);
            done(getsockopt(of.handle(), SOL_SOCKET, SO_ERROR, (&raw mut why).cast(), &mut long))?;
            return Err(io::Error::from_raw_os_error(why));
        }
        Ok((reads.fd_count > 0, writes.fd_count > 0))
    }
}

/// Whether this command may so much as listen on this machine's own address.
pub fn may_listen() -> bool {
    let Ok(port) = Port::new(AF_INET) else { return false };
    let at = Port::at(0);
    // SAFETY: the address is whole and outlives the call
    unsafe { bind(port.handle(), (&raw const at).cast(), size_of_val(&at) as i32) == 0 && listen(port.handle(), 1) == 0 }
}

/// The addresses a name has, each once, or that it has none.
pub fn look_up(name: &str) -> io::Result<Vec<IpAddr>> {
    // The network is made ready first, which a socket that is let go of again does
    Port::new(AF_INET)?;
    let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let mut found = Vec::new();
    // SAFETY: the name ends with a nought. What Windows gives is a list whose every address is as
    // long as its family has it, and it is given back once it has been read
    unsafe {
        let hints = ADDRINFOW { ai_family: AF_UNSPEC as i32, ai_socktype: SOCK_STREAM, ai_protocol: IPPROTO_TCP, ..std::mem::zeroed() };
        let mut first = null_mut();
        if GetAddrInfoW(name.as_ptr(), null(), &hints, &mut first) != 0 {
            return Err(io::ErrorKind::NotFound.into());
        }
        let mut at = first;
        while !at.is_null() {
            let address = match (*at).ai_family as u16 {
                AF_INET => Some(IpAddr::from((*(*at).ai_addr.cast::<SOCKADDR_IN>()).sin_addr.S_un.S_addr.to_ne_bytes())),
                AF_INET6 => Some(IpAddr::from((*(*at).ai_addr.cast::<SOCKADDR_IN6>()).sin6_addr.u.Byte)),
                _ => None,
            };
            found.extend(address.filter(|a| !found.contains(a)));
            at = (*at).ai_next;
        }
        FreeAddrInfoW(first);
    }
    if found.is_empty() { Err(io::ErrorKind::NotFound.into()) } else { Ok(found) }
}

pub fn connect_port(port: u16, until: Instant) -> io::Result<Stream> {
    connect_to(SocketAddr::from(([127, 0, 0, 1], port)), until)
}
pub fn connect_to(address: SocketAddr, until: Instant) -> io::Result<Stream> {
    let (mut four, mut six) = (Port::at(address.port()), SOCKADDR_IN6::default());
    let (family, at, long): (_, *const SOCKADDR, _) = match address.ip() {
        IpAddr::V4(ip) => {
            four.sin_addr.S_un.S_addr = u32::from_ne_bytes(ip.octets());
            (AF_INET, (&raw const four).cast(), size_of_val(&four))
        }
        IpAddr::V6(ip) => {
            six.sin6_family = AF_INET6;
            six.sin6_port = address.port().to_be();
            six.sin6_addr.u.Byte = ip.octets();
            (AF_INET6, (&raw const six).cast(), size_of_val(&six))
        }
    };
    let stream = Port::new(family)?;
    // SAFETY: the structures are whole and outlive the calls
    unsafe {
        // Where nothing listens, this machine says so at once, and Windows asks three times more
        // over two seconds all the same. It is told not to, as Node and Bun tell it for this machine
        let once = TCP_INITIAL_RTO_PARAMETERS { Rtt: u16::MAX, MaxSynRetransmissions: 254 };
        let mut got = 0;
        if address.ip().is_loopback() {
            WSAIoctl(stream.handle(), SIO_TCP_INITIAL_RTO, (&raw const once).cast(), size_of_val(&once) as u32, null_mut(), 0, &mut got, null_mut(), 0);
        }
        // Connecting is waited for no longer than the whole exchange may take, for which it must not hold this program
        done(ioctlsocket(stream.handle(), FIONBIO, &mut 1))?;
        if connect(stream.handle(), at, long as i32) != 0 {
            let why = WSAGetLastError();
            if why != WSAEWOULDBLOCK {
                return Err(io::Error::from_raw_os_error(why));
            }
            if !ready(&stream, false, true, left(until)?)?.1 {
                return Err(io::ErrorKind::TimedOut.into());
            }
        }
    }
    Ok(Stream::Port(stream))
}

/// The folder Windows keeps for whoever runs this, where no variable says one.
pub fn home() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    let (mut into, mut room) = ([0; 1024], 1024);
    // SAFETY: it writes no more than there is room for, and says how much that was with the nought at its end. -4 stands for this program's own token
    let said = unsafe { GetUserProfileDirectoryW(-4isize as HANDLE, into.as_mut_ptr(), &mut room) } != 0;
    said.then(|| std::ffi::OsString::from_wide(&into[..(room as usize).saturating_sub(1)]).into())
}

pub fn random(bytes: &mut [u8]) -> bool {
    // SAFETY: fills as many bytes as there are
    unsafe { ProcessPrng(bytes.as_mut_ptr(), bytes.len()) != 0 }
}

fn standard(fd: i32) -> HANDLE {
    let which = match fd {
        0 => STD_INPUT_HANDLE,
        1 => STD_OUTPUT_HANDLE,
        _ => STD_ERROR_HANDLE,
    };
    // SAFETY: asks for a handle, which may be none
    unsafe { GetStdHandle(which) }
}
/// Whether this is a console.
pub fn terminal(fd: i32) -> bool {
    let mut mode = 0;
    // SAFETY: fails on anything that is no console, whatever it is
    unsafe { GetConsoleMode(standard(fd), &mut mode) != 0 }
}
/// Whether this is a console or the system's own nothing. Nothing where it cannot be told, as
/// where nothing is open there.
pub fn device(fd: i32) -> Option<bool> {
    let handle = standard(fd);
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return None;
    }
    // SAFETY: the handle is one this process was given
    match unsafe { GetFileType(handle) } {
        0 => None,
        kind => Some(kind == FILE_TYPE_CHAR),
    }
}

/// What standard input gives, up to so many bytes, or nothing where it cannot be read.
pub fn input(most: u64) -> Option<Vec<u8>> {
    let mut all = Vec::new();
    io::Read::read_to_end(&mut io::Read::take(io::stdin().lock(), most), &mut all).ok()?;
    Some(all)
}

/// Writes to standard output (1) or standard error (2), and passes over what cannot be written.
/// A console is given characters, which Rust's own library sees to, and anything else the bytes.
pub fn print(fd: i32, bytes: &[u8]) -> bool {
    use io::Write;
    if fd == 1 {
        let mut out = io::stdout().lock();
        out.write_all(bytes).and_then(|()| out.flush()).is_ok()
    } else {
        io::stderr().write_all(bytes).is_ok()
    }
}
/// What this program ends with. A console keeps what was printed there, whoever ends.
pub fn read_out(code: i32) -> i32 {
    code
}

/// Has a link opened itself, and not what it leads to: whoever opens it then sees that it is one.
pub fn no_link(how: &mut std::fs::OpenOptions) -> &mut std::fs::OpenOptions {
    use std::os::windows::fs::OpenOptionsExt;
    how.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT)
}
/// Makes a file that only this person, the system and the computer's administrators can open, new
/// or not at all. It is made with these permissions, which `owner.ts` gives a file it has just made,
/// and takes none from the folder it is in, which other programs open to accounts of their own.
pub fn private(path: &Path) -> io::Result<std::fs::File> {
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: every buffer is as large as is said and outlives the call it is given to, what
    // Windows allocates is freed by the function it names for that, and the handle that is made
    // is the file's own from then on
    unsafe {
        let mut token = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        // Which account this is: a pointer, a number, and the account's id behind them, which is at most 68 bytes
        let mut user = [0u64; 32];
        let mut size = 0;
        let got = GetTokenInformation(token, TokenUser, user.as_mut_ptr().cast(), size_of_val(&user) as u32, &mut size);
        CloseHandle(token);
        let mut said = null_mut();
        if got == 0 || ConvertSidToStringSidW((*user.as_ptr().cast::<TOKEN_USER>()).User.Sid, &mut said) == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut n = 0;
        while *said.add(n) != 0 {
            n += 1;
        }
        let me = String::from_utf16_lossy(std::slice::from_raw_parts(said, n));
        LocalFree(said.cast());
        let rules: Vec<u16> = format!("D:PAI(A;;FA;;;BA)(A;;FA;;;SY)(A;;FA;;;{me})").encode_utf16().chain([0]).collect();
        let mut kept = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(rules.as_ptr(), SDDL_REVISION_1, &mut kept, null_mut()) == 0 {
            return Err(io::Error::last_os_error());
        }
        let with = SECURITY_ATTRIBUTES { nLength: size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: kept, bInheritHandle: 0 };
        let file = CreateFileW(name.as_ptr(), GENERIC_WRITE, FILE_SHARE_READ, &with, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, null_mut());
        let why = io::Error::last_os_error();
        LocalFree(kept);
        if file == INVALID_HANDLE_VALUE { Err(why) } else { Ok(std::os::windows::io::FromRawHandle::from_raw_handle(file)) }
    }
}
/// Makes a folder where there is none.
pub fn private_folder(path: &Path) -> io::Result<()> {
    std::fs::create_dir_all(path)
}
/// When a process was started, by the system's own count, or nothing in it where the system does not
/// say. None where no process has the number.
pub fn started(pid: u32) -> Option<String> {
    // SAFETY: the handle is this program's own and is let go of here. Each number is read only where the call says it was filled
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            // One of another person's is there, and is not to be asked
            return (GetLastError() != ERROR_INVALID_PARAMETER).then(String::new);
        }
        let mut times: [FILETIME; 4] = std::mem::zeroed();
        let [began, ended, system, own] = &mut times;
        let mut code = 0;
        let said = GetProcessTimes(process, began, ended, system, own) != 0;
        let over = GetExitCodeProcess(process, &mut code) != 0 && code != STILL_ACTIVE as u32;
        CloseHandle(process);
        let began = (times[0].dwHighDateTime as u64) << 32 | times[0].dwLowDateTime as u64;
        (!over).then(|| if said { began.to_string() } else { String::new() })
    }
}
/// Which file this is, whatever name it has.
pub type Identity = (u64, u64);
pub fn identity(file: &std::fs::File) -> io::Result<Identity> {
    use std::os::windows::io::AsRawHandle;
    // SAFETY: the structure is filled where the call says so, and is read only then
    unsafe {
        let mut is: BY_HANDLE_FILE_INFORMATION = std::mem::zeroed();
        if GetFileInformationByHandle(file.as_raw_handle(), &mut is) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((is.dwVolumeSerialNumber as u64, (is.nFileIndexHigh as u64) << 32 | is.nFileIndexLow as u64))
    }
}
/// What started this program is not looked up here.
pub fn parent() -> u32 {
    0
}

/// Where an open file really is, whatever name it was opened by, as `canonicalize` writes it.
pub fn whereabouts(file: &std::fs::File) -> Option<PathBuf> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    let mut at = vec![0u16; 32_768];
    // SAFETY: as many characters are written as there is room for, and how many is said
    let n = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), at.as_mut_ptr(), at.len() as u32, 0) } as usize;
    (n > 0 && n < at.len()).then(|| std::ffi::OsString::from_wide(&at[..n]).into())
}

/// Tells once of Ctrl+C. A second one ends the program, as a closed window, a logout and Ctrl+Break end any.
pub fn told_to_end(told: impl Fn() + Send + 'static) {
    use std::sync::Mutex;
    static TOLD: Mutex<Option<Box<dyn Fn() + Send>>> = Mutex::new(None);
    unsafe extern "system" fn came(kind: u32) -> BOOL {
        let first = (kind == CTRL_C_EVENT).then(|| TOLD.lock().ok()?.take()).flatten();
        first.map(|told| told()).is_some().into()
    }
    *TOLD.lock().unwrap_or_else(|e| e.into_inner()) = Some(Box::new(told));
    // SAFETY: the function lasts as long as the program, and is told of nothing but a number
    unsafe { SetConsoleCtrlHandler(Some(came), 1) };
}
