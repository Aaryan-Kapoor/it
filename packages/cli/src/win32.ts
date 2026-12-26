// What It asks Windows itself, without starting a program to ask it. The standalone program runs
// under Bun, which can call the functions of Windows' own libraries. A call takes a fraction of
// a millisecond, where `icacls`, `whoami` and PowerShell each take from a twentieth of a second
// to many seconds, for all of which a program that waits for them does nothing else.
//
// Only four things are asked. Three are the ones that everything else waited for: which account
// this is, that a file be kept to it, and when a process was started. The fourth is what kind of
// disk a folder is on. Each is asked by functions that
// Microsoft documents, and each answer is checked before it is gone by. Under Node, away from
// Windows, and wherever a call fails or an answer does not hold up, a function here says that it
// could not be done, with `undefined` or `false`, and whoever asked starts the program that did
// it before, or does without.
import path from 'node:path'

/** What of `bun:ffi` the program uses, as far as it uses it. */
export interface Ffi {
  dlopen<T extends Record<string, { args: unknown[]; returns: unknown }>>(
    library: string,
    symbols: T,
  ): { symbols: { [K in keyof T]: (...args: (number | bigint | ArrayBufferView | null)[]) => number } }
  FFIType: { ptr: unknown; u64: unknown; u32: unknown; i32: unknown }
}

function load() {
  // Asked of the runtime by its name, so that the bundle made for Node does not look for it
  const { dlopen, FFIType } = process.getBuiltinModule('bun:ffi') as unknown as Ffi
  const { ptr, u64, u32, i32 } = FFIType
  // Windows loads both libraries from its own folder alone, whatever folder this is run in
  return {
    kernel: dlopen('kernel32.dll', {
      OpenProcess: { args: [u32, i32, u32], returns: u64 },
      CloseHandle: { args: [u64], returns: i32 },
      GetProcessId: { args: [u64], returns: u32 },
      GetExitCodeProcess: { args: [u64, ptr], returns: i32 },
      GetProcessTimes: { args: [u64, ptr, ptr, ptr, ptr], returns: i32 },
      GetVolumePathNameW: { args: [ptr, ptr, u32], returns: i32 },
      GetDriveTypeW: { args: [ptr], returns: u32 },
      GetVolumeInformationW: { args: [ptr, ptr, u32, ptr, ptr, ptr, ptr, u32], returns: i32 },
    }).symbols,
    security: dlopen('advapi32.dll', {
      OpenProcessToken: { args: [u64, u32, ptr], returns: i32 },
      GetTokenInformation: { args: [u64, i32, ptr, u32, ptr], returns: i32 },
      CheckTokenMembership: { args: [u64, ptr, ptr], returns: i32 },
      SetNamedSecurityInfoW: { args: [ptr, i32, u32, ptr, ptr, ptr, ptr], returns: u32 },
      GetFileSecurityW: { args: [ptr, u32, ptr, u32, ptr], returns: i32 },
    }).symbols,
  }
}
type Calls = ReturnType<typeof load>

let loaded: Calls | null | undefined
/** Asks Windows something, and gives `undefined` where this program cannot ask it, or the asking fails. */
function asked<T>(ask: (w: Calls) => T | undefined): T | undefined {
  if (process.platform !== 'win32' || !('Bun' in globalThis)) return undefined
  try {
    if (loaded === undefined) {
      loaded = null
      loaded = load()
    }
    return loaded ? ask(loaded) : undefined
  } catch {
    return undefined
  }
}
/** Whether this program can ask Windows itself. */
export const asksWindows = (): boolean => asked(() => true) ?? false

// ---------- whose something is ----------

/** This very process, as Windows' functions take it. */
const ITSELF = 0xffff_ffff_ffff_ffffn

/**
 * An account's id as it is written, from the bytes Windows keeps it as: a revision, a count, six
 * bytes of who gave it out, high byte first, and that many numbers. Undefined for anything else.
 */
export function writtenSid(bytes: Uint8Array): string | undefined {
  const count = bytes[1]
  if (bytes[0] !== 1 || !count || count > 15 || bytes.length < 8 + 4 * count) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts = [view.getUint16(2) * 2 ** 32 + view.getUint32(4)]
  for (let n = 0; n < count; n++) parts.push(view.getUint32(8 + 4 * n, true))
  return `S-1-${parts.join('-')}`
}
/** The bytes Windows keeps an account's id as. */
export function sidBytes(sid: string): Uint8Array {
  const [from = 0, ...rest] = sid.split('-').slice(2).map(Number)
  const bytes = new Uint8Array(8 + 4 * rest.length)
  const view = new DataView(bytes.buffer)
  bytes[0] = 1
  bytes[1] = rest.length
  view.setUint16(2, Math.floor(from / 2 ** 32))
  view.setUint32(4, from >>> 0)
  for (const [n, part] of rest.entries()) view.setUint32(8 + 4 * n, part, true)
  return bytes
}

/**
 * The id of the account this program runs as. It is gone by only where Windows, asked about the
 * id as it is written here, says that this program runs under it.
 */
export const accountHere = (): string | undefined =>
  asked((w) => {
    const token = new BigUint64Array(1)
    // TOKEN_QUERY
    if (!w.security.OpenProcessToken(ITSELF, 0x8, token)) return undefined
    try {
      // TokenUser: sixteen bytes that say where the id is and what it is for, and then the id
      const told = new Uint8Array(256)
      if (!w.security.GetTokenInformation(token[0]!, 1, told, told.length, new Uint32Array(1))) return undefined
      const sid = writtenSid(told.subarray(16))
      const its = new Int32Array(1)
      return sid && w.security.CheckTokenMembership(0, sidBytes(sid), its) && its[0] ? sid : undefined
    } finally {
      w.kernel.CloseHandle(token[0]!)
    }
  })

/**
 * The permissions of something that `sids` alone are let do everything with, as Windows writes
 * them down: a head that says they are closed to the folder above, and a list with an entry for
 * each account, the last named first, which is the order `icacls` leaves them in. In a folder an
 * entry is handed on to all the files and folders in it.
 */
export function ownerOnlyBytes(sids: readonly string[], folder: boolean): Uint8Array {
  const ids = sids.map(sidBytes).reverse()
  const bytes = new Uint8Array(HEAD + 8 + ids.reduce((size, id) => size + 8 + id.length, 0))
  const view = new DataView(bytes.buffer)
  // The head: its revision, what it says of itself (SE_SELF_RELATIVE, SE_DACL_PROTECTED, SE_DACL_AUTO_INHERITED and SE_DACL_PRESENT), and where the list is
  bytes[0] = 1
  view.setUint16(2, 0x9404, true)
  view.setUint32(16, HEAD, true)
  // The list's own head: its revision, its size and how many entries it has
  bytes[HEAD] = 2
  view.setUint16(HEAD + 2, bytes.length - HEAD, true)
  view.setUint16(HEAD + 4, ids.length, true)
  let at = HEAD + 8
  for (const id of ids) {
    // An entry that lets in: its kind (0), how it is handed on (OBJECT_INHERIT_ACE and CONTAINER_INHERIT_ACE), its size, what may be done (FILE_ALL_ACCESS), and who
    bytes[at + 1] = folder ? 0x3 : 0
    view.setUint16(at + 2, 8 + id.length, true)
    view.setUint32(at + 4, 0x1f01ff, true)
    bytes.set(id, at + 8)
    at += 8 + id.length
  }
  return bytes
}
const HEAD = 20

/**
 * Gives a file or a folder permissions that name `sids` alone, each with the whole of it, and
 * that take nothing from the folder it is in, now or later: what `icacls` does when it is told
 * `/inheritance:r` and `/grant:r`. True only where the permissions, read back, are those to the
 * last byte. A disk that keeps none, and whatever else would have it otherwise, gives false.
 */
export const keptTo = (target: string, sids: readonly string[], folder: boolean): boolean =>
  asked((w) => {
    // In the form the runtime gives every address to Windows in, which has no limit to its length
    const file = Buffer.from(`${path.win32.toNamespacedPath(target)}\0`, 'utf16le')
    const wanted = ownerOnlyBytes(sids, folder)
    // SE_FILE_OBJECT, and of its permissions the list alone (DACL_SECURITY_INFORMATION), closed to what is above it (PROTECTED_DACL_SECURITY_INFORMATION)
    if (w.security.SetNamedSecurityInfoW(file, 1, 0x8000_0004, null, null, wanted.subarray(HEAD), null) !== 0) return false
    const found = new Uint8Array(wanted.length)
    const length = new Uint32Array(1)
    return w.security.GetFileSecurityW(file, 0x4, found, found.length, length) !== 0 && length[0] === found.length && Buffer.compare(found, wanted) === 0
  }) ?? false

// ---------- what runs ----------

/**
 * When a process that is running was started, in the hundred nanoseconds since 1601 that Windows
 * counts in, which is what PowerShell tells of it as well, digit for digit. Undefined where there
 * is none, where it has ended, whether or not it has gone yet, and where this account may not ask
 * of it, as of the system's own: PowerShell is then to say which.
 */
export const startedAt = (pid: number): string | undefined =>
  asked((w) => {
    // The least there is to ask for, PROCESS_QUERY_LIMITED_INFORMATION
    const handle = w.kernel.OpenProcess(0x1000, 0, pid)
    if (!handle) return undefined
    try {
      // Windows opens the process of the nearest number below one that no process has
      if (w.kernel.GetProcessId(handle) !== pid) return undefined
      const code = new Uint32Array(1)
      // STILL_ACTIVE
      if (!w.kernel.GetExitCodeProcess(handle, code) || code[0] !== 259) return undefined
      const [started, ended, inSystem, inItself] = [new BigUint64Array(1), new BigUint64Array(1), new BigUint64Array(1), new BigUint64Array(1)]
      if (!w.kernel.GetProcessTimes(handle, started, ended, inSystem, inItself)) return undefined
      // A moment that has been: nothing else can be when a process that runs was started
      const now = (BigInt(Date.now() + 1) + 11_644_473_600_000n) * 10_000n
      return started[0]! > 0n && started[0]! <= now ? started[0]!.toString() : undefined
    } finally {
      w.kernel.CloseHandle(handle)
    }
  })

// ---------- what a folder is on ----------

/**
 * The disk a folder is on: whether Windows holds it for one that is fixed in this machine, and
 * the name of its file system, as `NTFS`. The folder is given as it really is, with no link or
 * drive's letter that leads elsewhere in it.
 */
export const diskOf = (folder: string): { fixed: boolean; kind: string } | undefined =>
  asked((w) => {
    const wide = (text: string) => Buffer.from(`${text}\0`, 'utf16le')
    const read = (bytes: Buffer) => bytes.toString('utf16le').split('\0')[0]!
    const root = Buffer.alloc(2 * 1024)
    if (!w.kernel.GetVolumePathNameW(wide(folder), root, 1024)) return undefined
    const name = Buffer.alloc(2 * 64)
    if (!w.kernel.GetVolumeInformationW(root, null, 0, null, null, null, name, 64)) return undefined
    // DRIVE_FIXED
    return { fixed: w.kernel.GetDriveTypeW(root) === 3, kind: read(name) }
  })
