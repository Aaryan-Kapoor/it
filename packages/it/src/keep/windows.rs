//! Windows, where a run is kept in a job of the system's: whatever something in it starts is in it
//! as well, all of it can be ended at once, and it ends by itself with the last hold on it, which
//! is the keeper's. So nothing is left either where the keeper is ended by force.
#![allow(unsafe_code)]

use super::Went;
use crate::{sys, windows_args::name_end};
use std::fs::File;
use std::io::{Error, Read};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::System::Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Pipes::PeekNamedPipe;
use windows_sys::Win32::System::Threading::*;

/// The hold and the word, which the app is not given. Windows knows no numbers for a program's
/// files: whoever starts one says them in a way of C's own, which is how many there are, a byte for
/// each on what it is, and the handle of each.
pub fn pipes() -> Option<(File, File)> {
    // SAFETY: what is read is as long as Windows says it is. The two are this program's own from here on
    unsafe {
        let mut start: STARTUPINFOW = std::mem::zeroed();
        GetStartupInfoW(&mut start);
        let said = if start.lpReserved2.is_null() { &[] } else { std::slice::from_raw_parts(start.lpReserved2, start.cbReserved2 as usize) };
        let count = u32::from_le_bytes(said.get(..4)?.try_into().ok()?) as usize;
        let mut files = [3, 4].map(|n| {
            let at = 4 + count + n * size_of::<HANDLE>();
            let handle = usize::from_le_bytes(said.get(at..at + size_of::<HANDLE>()).filter(|_| n < count)?.try_into().ok()?) as HANDLE;
            (SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) != 0).then(|| File::from_raw_handle(handle))
        });
        Some((files[0].take()?, files[1].take()?))
    }
}

/// The name of a run's job. It is in the namespace of the whole machine, so that it is found from
/// whichever session of Windows asks.
fn job_name(run: &str) -> Vec<u16> {
    format!("Global\\it-run-{run}\0").encode_utf16().collect()
}
/// Says whether everything in a job ends with the last hold on it.
fn ends_with_hold(job: HANDLE, ends: bool) -> bool {
    // SAFETY: the structure is whole, and its size is the one said
    unsafe {
        let mut how: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        how.BasicLimitInformation.LimitFlags = if ends { JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE } else { 0 };
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const how).cast(), size_of_val(&how) as u32) != 0
    }
}

/// Whether this may be started as it is named. In full, or Windows would look for it in the folder
/// the conversation was held in as well, where a program of that name would be whatever that folder's
/// files put there. And no command script, which Windows would give to `cmd.exe`, that reads the
/// words after it as commands of its own. A dot or a space at the end of a name is as good as none.
fn may_start(program: &str) -> bool {
    let ends = |with: &str| program.trim_end_matches(['.', ' ']).to_ascii_lowercase().ends_with(with);
    std::path::Path::new(program).is_absolute() && !ends(".cmd") && !ends(".bat")
}

/// A folder that is always there, and nobody's own.
pub fn elsewhere() -> PathBuf {
    std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into()).into()
}
pub fn keep(run: &str, app: &[String], folder: Option<&Path>, mut hold: File) -> Option<Went> {
    if !may_start(&app[0]) {
        return Some(Went::Refused);
    }
    // SAFETY: every handle is open and is left to the end of this program, which closes it. Every
    // structure is whole, and it, the line and the list outlive the calls that are given them
    unsafe {
        SetLastError(0);
        let job = CreateJobObjectW(null(), job_name(run).as_ptr());
        // A job of that name that is there already is given back as well, and is not this run's
        if job.is_null() || GetLastError() == ERROR_ALREADY_EXISTS || !ends_with_hold(job, true) {
            return Some(Went::Unkept);
        }
        // The service's runtime has a job of its own for what it starts, which ends that with the
        // service, and lets out what is started from there. With this program in one that lets
        // nothing out, what an app that ended well left running ends with the service at last
        AssignProcessToJobObject(CreateJobObjectW(null(), null()), GetCurrentProcess());
        if PeekNamedPipe(hold.as_raw_handle(), null_mut(), 0, null_mut(), null_mut(), null_mut()) == 0 {
            return Some(Went::Ended);
        }
        let app = match start(job, folder) {
            Ok(app) => app,
            Err(why) if matches!(why.raw_os_error().map(|n| n as u32), Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND)) => return Some(Went::Missing),
            Err(_) => return Some(Went::Refused),
        };
        // Nothing is ever said there: it is read until it ends
        let held = std::thread::spawn(move || while hold.read(&mut [0; 16]).is_ok_and(|n| n > 0) {});
        if WaitForMultipleObjects(2, [app, held.as_raw_handle()].as_ptr(), 0, INFINITE) != WAIT_OBJECT_0 {
            end(job, None);
            return Some(Went::Ended);
        }
        let mut code = 1;
        GetExitCodeProcess(app, &mut code);
        if code == 0 {
            ends_with_hold(job, false);
        } else {
            end(job, None);
        }
        Some(Went::Ran(code))
    }
}
/// Starts the app in the job and in its folder, with the rest of this program's own line to the letter, and gives its process.
unsafe fn start(job: HANDLE, folder: Option<&Path>) -> Result<HANDLE, Error> {
    let folder: Option<Vec<u16>> = folder.map(|folder| folder.as_os_str().encode_wide().chain([0]).collect());
    let at = folder.as_ref().map_or(null(), |folder| folder.as_ptr());
    let line = sys::line().unwrap_or_default();
    let mut line: Vec<u16> = line[name_end(line)..].iter().copied().chain([0]).collect();
    let first = line.iter().take_while(|c| **c == b' ' as u16).count();
    // SAFETY: see `keep`
    unsafe {
        let mut start: STARTUPINFOEXW = std::mem::zeroed();
        start.StartupInfo.cb = size_of_val(&start) as u32;
        start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        let files = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE].map(|which| GetStdHandle(which));
        for file in files {
            SetHandleInformation(file, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        }
        [start.StartupInfo.hStdInput, start.StartupInfo.hStdOutput, start.StartupInfo.hStdError] = files;
        let mut size = 0;
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
        let mut list = vec![0usize; size.div_ceil(size_of::<usize>())];
        start.lpAttributeList = list.as_mut_ptr().cast();
        let mut made: PROCESS_INFORMATION = std::mem::zeroed();
        // With no window, in a console of its own that has none, which is then what everything it starts has as well
        let how = CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT;
        let started = InitializeProcThreadAttributeList(start.lpAttributeList, 1, 0, &mut size) != 0
            && UpdateProcThreadAttribute(
                start.lpAttributeList,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                (&raw const job).cast(),
                size_of::<HANDLE>(),
                null_mut(),
                null(),
            ) != 0
            && CreateProcessW(null(), line[first..].as_mut_ptr(), null(), null(), 1, how, null(), at, &start.StartupInfo, &mut made) != 0;
        if started { Ok(made.hProcess) } else { Err(Error::last_os_error()) }
    }
}

/// Ends everything in a job, and says whether nothing is left of it. A program is out of its job a
/// moment before it is gone and has let go of its files, so each is waited for by itself.
fn end(job: HANDLE, longest: Option<Duration>) -> bool {
    let began = Instant::now();
    loop {
        // How many there are and how many are listed, and then their numbers. Those there is no room for are ended all the same
        let mut said = [0usize; 1024];
        // SAFETY: the job is open, and the list is as large as is said. Each program that is opened
        // is made sure of, since its number may be another's by now, and is closed again
        unsafe {
            if QueryInformationJobObject(job, JobObjectBasicProcessIdList, said.as_mut_ptr().cast(), size_of_val(&said) as u32, null_mut()) != 0 && said[0] == 0
            {
                return true;
            }
            let inside: Vec<HANDLE> = said[1..]
                .iter()
                .take_while(|pid| **pid != 0)
                .map(|pid| OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, *pid as u32))
                .filter(|process| !process.is_null())
                .collect();
            TerminateJobObject(job, 1);
            for process in inside {
                let mut its = 0;
                if IsProcessInJob(process, job, &mut its) != 0 && its != 0 {
                    let left = longest.map_or(INFINITE, |longest| longest.saturating_sub(began.elapsed()).as_millis() as u32);
                    WaitForSingleObject(process, left);
                }
                CloseHandle(process);
            }
        }
        if longest.is_some_and(|longest| began.elapsed() >= longest) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(1));
    }
}
pub fn end_named(run: &str, longest: Duration) -> bool {
    // JOB_OBJECT_QUERY and JOB_OBJECT_TERMINATE. SAFETY: the name ends with a nought and outlives the call
    let job = unsafe { OpenJobObjectW(0x4 | 0x8, 0, job_name(run).as_ptr()) };
    if !job.is_null() {
        return end(job, Some(longest));
    }
    let gone = Error::last_os_error().raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32);
    // It went with its keeper, and what was in it was ended with it. Windows may still be at that, and does not say so
    std::thread::sleep(Duration::from_millis(500));
    gone
}

#[cfg(test)]
#[test]
fn a_program_is_named_in_full_and_is_no_command_script() {
    for (program, may) in [
        (r"C:\npm\node.exe", true),
        (r"\\server\apps\pi.com", true),
        ("claude", false),
        (r".\claude.exe", false),
        (r"C:claude.exe", false),
        (r"\claude.exe", false),
    ] {
        assert_eq!(may_start(program), may, "{program}");
    }
    for script in [r"C:\npm\pi.cmd", r"C:\npm\PI.BAT", r"C:\npm\pi.cmd.", r"C:\npm\pi.bat .. "] {
        assert!(!may_start(script), "{script}");
    }
}
