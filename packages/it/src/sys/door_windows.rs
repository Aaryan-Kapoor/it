//! What the door asks of Windows: a port to listen on, which addresses this computer has, what the
//! disk says of a file, and the whole program kept beside it.
#![allow(unsafe_code)]

use super::windows::{Port, bind, done, fault, ioctlsocket, listen};
use super::{Info, Listed};
use std::fs::File;
use std::io;
use std::net::{Shutdown, SocketAddr};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::{FileExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::ptr::null_mut;
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST, IF_TYPE_SOFTWARE_LOOPBACK, IP_ADAPTER_ADDRESSES_LH,
};
use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows_sys::Win32::Networking::WinSock::{
    AF_INET, AF_INET6, AF_UNSPEC, FIONBIO, INVALID_SOCKET, IPPROTO_TCP, SD_BOTH, SD_RECEIVE, SD_SEND, SO_SNDBUF, SOCKADDR, SOCKADDR_IN, SOCKADDR_IN6, SOCKET,
    SOL_SOCKET, TCP_NODELAY,
};
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

super::windows::later! { "ws2_32.dll":
    fn accept(s: SOCKET, at: *mut SOCKADDR, long: *mut i32) -> SOCKET;
    fn getsockname(s: SOCKET, at: *mut SOCKADDR, long: *mut i32) -> i32;
    fn setsockopt(s: SOCKET, level: i32, name: i32, value: *const u8, long: i32) -> i32;
    fn shutdown_of(s: SOCKET, how: i32) -> i32 = "shutdown";
    fn GetHostNameW(name: *mut u16, room: i32) -> i32;
}
super::windows::later! { "iphlpapi.dll":
    fn GetAdaptersAddresses(family: u32, how: u32, none: *const core::ffi::c_void, into: *mut IP_ADAPTER_ADDRESSES_LH, room: *mut u32) -> u32;
}

/// An address as Windows writes it, and the link it is of.
unsafe fn read(at: *const SOCKADDR) -> Option<(SocketAddr, u32)> {
    // SAFETY: whoever calls this has one of the two kinds there, whole
    unsafe {
        match (*at).sa_family {
            AF_INET => {
                let four = &*at.cast::<SOCKADDR_IN>();
                Some((SocketAddr::from((four.sin_addr.S_un.S_addr.to_ne_bytes(), u16::from_be(four.sin_port))), 0))
            }
            AF_INET6 => {
                let six = &*at.cast::<SOCKADDR_IN6>();
                Some((SocketAddr::from((six.sin6_addr.u.Byte, u16::from_be(six.sin6_port))), six.Anonymous.sin6_scope_id))
            }
            _ => None,
        }
    }
}
pub fn listed() -> Vec<Listed> {
    let mut found = Vec::new();
    // Read a second time with more room where the first is not enough
    let mut room = 32 * 1024u32;
    for _ in 0..4 {
        let mut into = vec![0u64; room as usize / 8 + 1];
        let first = into.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: Windows is told how much room there is, and fills it with a list whose names end with
        // a nought and whose addresses are whole
        unsafe {
            match GetAdaptersAddresses(
                AF_UNSPEC as u32,
                GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER,
                null_mut(),
                first,
                &mut room,
            ) {
                ERROR_BUFFER_OVERFLOW => continue,
                0 => {}
                _ => return found,
            }
            let mut at = first;
            while let Some(one) = at.as_ref() {
                at = one.Next;
                if one.OperStatus != IfOperStatusUp {
                    continue;
                }
                let mut n = 0;
                while *one.FriendlyName.add(n) != 0 {
                    n += 1;
                }
                let interface = String::from_utf16_lossy(std::slice::from_raw_parts(one.FriendlyName, n));
                let mut address = one.FirstUnicastAddress;
                while let Some(a) = address.as_ref() {
                    address = a.Next;
                    if let Some((at, link)) = read(a.Address.lpSockaddr) {
                        found.push(Listed {
                            interface: interface.clone(),
                            address: at.ip().to_string(),
                            link,
                            internal: one.IfType == IF_TYPE_SOFTWARE_LOOPBACK,
                        });
                    }
                }
            }
        }
        break;
    }
    found
}
pub fn host_name() -> String {
    let mut name = [0u16; 256];
    // SAFETY: as many characters are written as there is room for, and they end with a nought. The network is made ready first, which a socket does
    let got = unsafe { Port::new(AF_INET).is_ok() && GetHostNameW(name.as_mut_ptr(), name.len() as i32) == 0 };
    let long = name.iter().position(|c| *c == 0).filter(|_| got).unwrap_or(0);
    String::from_utf16_lossy(&name[..long])
}

/// A port that is listened on. No program that this one starts is given it.
pub struct Listener(Port);
impl Listener {
    pub fn bind(at: SocketAddr) -> io::Result<Listener> {
        // SAFETY: the structures are whole and outlive the calls
        unsafe {
            let (mut four, mut six): (SOCKADDR_IN, SOCKADDR_IN6) = (std::mem::zeroed(), std::mem::zeroed());
            let (family, place, long): (_, *const SOCKADDR, _) = match at {
                SocketAddr::V4(at) => {
                    (four.sin_family, four.sin_port) = (AF_INET, at.port().to_be());
                    four.sin_addr.S_un.S_addr = u32::from_ne_bytes(at.ip().octets());
                    (AF_INET, (&raw const four).cast(), size_of_val(&four))
                }
                SocketAddr::V6(at) => {
                    (six.sin6_family, six.sin6_port) = (AF_INET6, at.port().to_be());
                    six.sin6_addr.u.Byte = at.ip().octets();
                    six.Anonymous.sin6_scope_id = at.scope_id();
                    (AF_INET6, (&raw const six).cast(), size_of_val(&six))
                }
            };
            let port = Port::new(family)?;
            done(bind(port.handle(), place, long as i32))?;
            done(listen(port.handle(), 511))?;
            done(ioctlsocket(port.handle(), FIONBIO, &mut 1))?;
            Ok(Listener(port))
        }
    }
    pub(super) fn port(&self) -> &Port {
        &self.0
    }
    pub fn accept(&self) -> io::Result<(Port, SocketAddr)> {
        // SAFETY: there is room for the larger of the two kinds of address, and it is read as what it says it is
        unsafe {
            let (mut at, mut long): (SOCKADDR_IN6, i32) = (std::mem::zeroed(), size_of::<SOCKADDR_IN6>() as i32);
            let one = accept(self.0.handle(), (&raw mut at).cast(), &mut long);
            if one == INVALID_SOCKET {
                return Err(fault());
            }
            let port = Port::of(one);
            // As the port itself, it is given to no program that this one starts
            SetHandleInformation(one as HANDLE, HANDLE_FLAG_INHERIT, 0);
            let (now, room) = (1u32, 1024 * 1024u32);
            // What is written is sent at once, and a large file goes out in larger pieces than Windows has room for by itself
            setsockopt(one, IPPROTO_TCP, TCP_NODELAY, (&raw const now).cast(), 4);
            setsockopt(one, SOL_SOCKET, SO_SNDBUF, (&raw const room).cast(), 4);
            let (from, _) = read((&raw const at).cast()).ok_or(io::ErrorKind::InvalidData)?;
            Ok((port, from))
        }
    }
    pub fn at(&self) -> io::Result<SocketAddr> {
        // SAFETY: as in `accept`
        unsafe {
            let (mut at, mut long): (SOCKADDR_IN6, i32) = (std::mem::zeroed(), size_of::<SOCKADDR_IN6>() as i32);
            done(getsockname(self.0.handle(), (&raw mut at).cast(), &mut long))?;
            Ok(read((&raw const at).cast()).ok_or(io::ErrorKind::InvalidData)?.0)
        }
    }
}
/// The same connection held a second time, so that one thread can end what another reads. It is closed with the last of them.
pub fn twin(port: &Port) -> io::Result<Port> {
    Ok(port.again())
}
pub fn shutdown(port: &Port, how: Shutdown) {
    let how = match how {
        Shutdown::Read => SD_RECEIVE,
        Shutdown::Write => SD_SEND,
        Shutdown::Both => SD_BOTH,
    };
    // SAFETY: it is open for as long as this is there
    unsafe { shutdown_of(port.handle(), how) };
}

pub fn look(path: &Path) -> io::Result<Info> {
    // Opened for its attributes alone, as itself where it is a link, and with nothing of it kept from others
    look_open(&File::options().access_mode(FILE_READ_ATTRIBUTES).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS).open(path)?)
}
pub fn look_open(file: &File) -> io::Result<Info> {
    let handle = file.as_raw_handle();
    // SAFETY: the handle is this open file's, both structures are plain numbers, and Windows is told how long each is
    let (by, basic) = unsafe {
        let (mut by, mut basic): (BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO) = (std::mem::zeroed(), std::mem::zeroed());
        if GetFileInformationByHandle(handle, &mut by) == 0
            || GetFileInformationByHandleEx(handle, FileBasicInfo, (&raw mut basic).cast(), size_of::<FILE_BASIC_INFO>() as u32) == 0
        {
            return Err(io::Error::last_os_error());
        }
        (by, basic)
    };
    const SINCE_1970: i128 = 116_444_736_000_000_000;
    let (folder, link) = (by.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0, by.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0);
    Ok(Info {
        is_file: !folder && !link,
        is_dir: folder && !link,
        size: (by.nFileSizeHigh as u64) << 32 | by.nFileSizeLow as u64,
        names: by.nNumberOfLinks as u64,
        dev: by.dwVolumeSerialNumber as u64,
        ino: (by.nFileIndexHigh as u64) << 32 | by.nFileIndexLow as u64,
        written_ns: (basic.LastWriteTime as i128 - SINCE_1970) * 100,
        changed_ns: (basic.ChangeTime as i128 - SINCE_1970) * 100,
    })
}
pub fn read_at(file: &File, into: &mut [u8], at: u64) -> io::Result<usize> {
    file.seek_read(into, at)
}
pub fn write_at(file: &File, mut bytes: &[u8], mut at: u64) -> io::Result<()> {
    while !bytes.is_empty() {
        let n = file.seek_write(bytes, at)?;
        if n == 0 {
            return Err(io::ErrorKind::WriteZero.into());
        }
        (bytes, at) = (&bytes[n..], at + n as u64);
    }
    Ok(())
}
pub fn close(file: File) -> io::Result<()> {
    drop(file);
    Ok(())
}
pub fn disk_free(dir: &Path) -> io::Result<Option<u64>> {
    let path: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    // SAFETY: the path ends in a nought, and one number is written where it is asked for
    if unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut free, null_mut(), null_mut()) } == 0 { Err(io::Error::last_os_error()) } else { Ok(Some(free)) }
}
/// Whether a program with this number is running. One that may not be asked about is.
pub fn running(pid: u32) -> bool {
    // SAFETY: a handle that is given is closed here, once
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return GetLastError() == ERROR_ACCESS_DENIED;
        }
        let mut code = 0;
        let alive = GetExitCodeProcess(handle, &mut code) != 0 && code == STILL_ACTIVE as u32;
        CloseHandle(handle);
        alive
    }
}
/// Starts the whole program beside this one, as every other word that is handed to it, and answers with the code it ends with.
pub fn beside(program: &Path, words: &[String]) -> io::Result<i32> {
    // A word is written so that it is read as the one it is: in quotes where it has a space in it
    let written = |w: &String| {
        if w.is_empty() || w.contains([' ', '\t']) { format!("\"{w}{}\"", "\\".repeat(w.len() - w.trim_end_matches('\\').len())) } else { w.clone() }
    };
    let line: Vec<u16> = words.iter().flat_map(|w| format!(" {}", written(w)).encode_utf16().collect::<Vec<_>>()).collect();
    super::windows::run(program, crate::carried::FIRST_TEND.as_ref(), &line).map(|code| code as i32).ok_or_else(io::Error::last_os_error)
}

/// Ends this program as that one ended.
pub fn end_as(ended: i32) -> i32 {
    ended
}

/// The name of an error of Windows's, as Node gives it.
pub fn code_of(n: i32) -> String {
    let name = match n {
        2 | 3 | 15 | 53 | 67 | 123 | 126 | 161 | 267 => "ENOENT",
        5 | 1314 => "EPERM",
        32 | 33 | 170 => "EBUSY",
        80 | 183 => "EEXIST",
        145 => "ENOTEMPTY",
        39 | 112 | 277 | 1129 => "ENOSPC",
        1 | 50 => "ENOTSUP",
        6 => "EBADF",
        17 => "EXDEV",
        19 => "EROFS",
        4 => "EMFILE",
        87 => "EINVAL",
        681 | 1921 => "ELOOP",
        10013 => "EACCES",
        10048 => "EADDRINUSE",
        10049 => "EADDRNOTAVAIL",
        10054 => "ECONNRESET",
        10060 => "ETIMEDOUT",
        10061 => "ECONNREFUSED",
        _ => return format!("WIN_{n}"),
    };
    name.into()
}
