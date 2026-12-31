// What every command shares: where things are kept on this machine, how the machine proves who
// it is, and how to reach the backend.
import { randomBytes } from 'node:crypto'
import {
  accessSync,
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  constants as fsConstants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { type Harness, PORTS, TOKEN_WAIT_MS, WORKSPACE_ID } from '@it/protocol'
import { ConvexClient, ConvexHttpClient } from 'convex/browser'
import { anyApi } from 'convex/server'
import { ConvexError } from 'convex/values'
import { importJWK, type JWK, SignJWT } from 'jose'
import { agentAppsAbove } from './ancestry'
import { CODEX_SHUT_SAID } from './codex-settings'
import { home, inHome } from './home'
import { keepToOwner, keepToOwnerAsync } from './owner'
import { keepOriginal, putAbsent, removeOriginal, restoreAbsent } from './preserve'
import { added, shellEnv } from './shell-env'

export { home, inHome } from './home'

export const VERSION = '0.1.51'
export const api: any = anyApi

/** A failure the person or agent can act on. `hint` says what to do next. */
export class Problem extends Error {
  /** Set by `translate` on a refusal the backend says is of what was asked, with nothing under way or made by it. */
  settled?: boolean
  /**
   * Set by `token` where It itself said, asked for a token, that this machine is not one of its
   * machines: that it was revoked, or that It holds no record of it, as after everything was
   * erased. No other refusal carries it, whatever its code.
   */
  gone?: boolean
  constructor(
    message: string,
    readonly code = 'error',
    readonly hint?: string,
  ) {
    super(message)
  }
}

// ---------- files on this machine ----------

/**
 * A piece of text as PowerShell reads it back exactly. Between apostrophes nothing is more
 * than itself but the apostrophe, which is written twice, and PowerShell reads three curled
 * marks and a low one as that apostrophe, so they are written twice too.
 */
export const psQuote = (v: string) => `'${v.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`

/** The private queue of literal paths Windows removes after uninstall has ended. */
export const WINDOWS_CLEANUP = 'HKCU\\Software\\It\\PendingRemoval'
/** Where Windows keeps what it runs once, the next time this person signs in. */
export const RUN_ONCE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce'
/**
 * The longest path Windows PowerShell 5.1 can be counted on to delete, counted as Windows
 * counts it, in UTF-16 code units. Windows holds a path to MAX_PATH, 260 characters with the
 * null that ends it, unless the machine's LongPathsEnabled policy is on and the program says in
 * its manifest that it takes longer paths (Microsoft's "Maximum Path Length Limitation").
 * Windows PowerShell 5.1 says so in its manifest, and the .NET Framework under it hands a longer
 * path on to Windows, where for a program built for 4.6.1 or earlier it would refuse the path
 * itself (".NET 4.6.2 and long paths on Windows 10", from the .NET team). The policy is off
 * unless someone has turned it on, so a longer path is deleted on some machines and not on
 * others.
 */
export const WINDOWS_PATH_MOST = 259
/**
 * The line RunOnce is given to delete a file the next time this person signs in. It carries
 * only the queue entry's name, never the file's path, which is kept under WINDOWS_CLEANUP as
 * literal registry data. There is no line where the name is not one It makes, where the line
 * would not fit the 260 characters RunOnce takes, or where the file's path is longer than
 * Windows PowerShell can be counted on to delete.
 */
export function windowsDeletionCommand(entry: string, file: string): string | undefined {
  if (!/^ItRemoved[0-9]+[a-z0-9-]*$/.test(entry) || file.length > WINDOWS_PATH_MOST) return undefined
  const script = `$k='HKCU:\\Software\\It\\PendingRemoval';$n='${entry}';try{[IO.File]::Delete((gpv -LiteralPath $k -Name $n));rp -LiteralPath $k -Name $n}catch{exit 1}`
  const line = `powershell.exe -NoProfile -NonInteractive -Command "${script}"`
  return line.length <= 260 ? line : undefined
}

/**
 * The line that puts a folder first on the PATH Windows keeps for this account, for a person
 * to run in PowerShell. That PATH is read and written as it is kept, with a name such as
 * %USERPROFILE% left as a name and the value left the kind it was: read the usual way, every
 * such name comes back as what it stands for today, and writing that back would fix it there
 * for good. Setting and removing a variable at the end is what tells running programs that the
 * PATH has changed.
 */
export function windowsPathCommand(folder: string): string {
  const dir = psQuote(folder)
  return [
    "$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
    "$p = [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
    `if (($p -split ';') -notcontains ${dir}) { $kind = if ($k.GetValueNames() -contains 'Path') { $k.GetValueKind('Path') } else { 'ExpandString' }; $k.SetValue('Path', (@(${dir}, $p) | Where-Object { $_ }) -join ';', $kind); [Environment]::SetEnvironmentVariable('IT_PATH_CHANGED', '1', 'User'); [Environment]::SetEnvironmentVariable('IT_PATH_CHANGED', [NullString]::Value, 'User') }`,
    '$k.Close()',
  ].join('; ')
}

/**
 * What takes a folder off the PATH Windows keeps for this account, for PowerShell to run. Every
 * entry that is that folder, as Windows would read the entry, goes, and the rest is written
 * back as it was kept, in its order, with a name such as %USERPROFILE% left as a name and the
 * value left the kind it was. Where the folder is not there, and no removal was begun (below),
 * nothing is written. It says `off` where it took the folder off and `absent` where it was not
 * on it, and running programs are told as `windowsPathCommand` tells them. So that where this was ended partway, running it
 * again finishes what it began, a mark is put beside the PATH before it is written, without a
 * word to anyone, and taken away the same way only once running programs have been told. A
 * mark still there is taken for a removal that was begun: running programs are told, and that
 * says `off`. Running programs are told once more after the mark is gone, so that they let go
 * of it too; where this is ended just before that, the PATH they have is already the new one,
 * and they keep the mark among their variables until they are next told of a change.
 */
export function windowsPathRemoval(folder: string): string {
  const dir = psQuote(folder.replace(/[\\/]+$/, ''))
  return [
    "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
    "if (-not $k) { 'absent'; exit 0 }",
    "$all = @(([string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')) -split ';')",
    `$keep = @($all | Where-Object { -not ($_ -and [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -eq ${dir}) })`,
    "$begun = $null -ne [Environment]::GetEnvironmentVariable('IT_PATH_CHANGED', 'User')",
    "if ($keep.Count -eq $all.Count -and -not $begun) { 'absent' } else { $k.SetValue('IT_PATH_CHANGED', '1'); if ($keep.Count -ne $all.Count) { $k.SetValue('Path', ($keep -join ';'), $k.GetValueKind('Path')) }; [Environment]::SetEnvironmentVariable('IT_PATH_CHANGED', '1', 'User'); $k.DeleteValue('IT_PATH_CHANGED', $false); [Environment]::SetEnvironmentVariable('IT_PATH_CHANGED', [NullString]::Value, 'User'); 'off' }",
    '$k.Close()',
  ].join('; ')
}

/**
 * What asks whether a folder is on the PATH Windows keeps for this account, for PowerShell to
 * run. An entry is that folder as Windows would read the entry, with a name such as
 * %USERPROFILE% taken for what it stands for. It says `on` where it is and `absent` where not.
 */
export function windowsPathHas(folder: string): string {
  const dir = psQuote(folder.replace(/[\\/]+$/, ''))
  return [
    "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')",
    "if (-not $k) { 'absent'; exit 0 }",
    "$all = @(([string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')) -split ';')",
    `if (@($all | Where-Object { $_ -and [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -eq ${dir} }).Count) { 'on' } else { 'absent' }`,
    '$k.Close()',
  ].join('; ')
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}
/**
 * Everything a stream gives, as text. The bytes are put together first and read as text once: a
 * character can arrive split across two pieces, and each piece read by itself would turn it
 * into something else.
 */
export async function textOf(stream: AsyncIterable<Buffer | string>, most?: number): Promise<string> {
  const pieces: Buffer[] = []
  let size = 0
  for await (const piece of stream) {
    const bytes = typeof piece === 'string' ? Buffer.from(piece) : piece
    size += bytes.length
    // Given up as soon as it is more than may be taken, with none of it kept
    if (most !== undefined && size > most) throw Object.assign(new Error('more than may be taken'), { code: 'too_much' })
    pieces.push(bytes)
  }
  return Buffer.concat(pieces).toString('utf8')
}
/**
 * Gives a file or a folder another name. Windows refuses that while another program has the
 * file open in a way that does not allow it, and a program that looks into every new file may
 * have it open so for a moment, so there it is tried again for a little while.
 */
export function rename(from: string, to: string): void {
  for (let tries = 0; ; tries++) {
    try {
      renameSync(from, to)
      return
    } catch (err) {
      if (process.platform !== 'win32' || tries >= 30 || !['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
}

/**
 * A name beside a file, to write it under before it is given its own: another each time. macOS can
 * go on finding a file under a name that was one of its two, after that name was taken away, where
 * another program looked it up in that moment. What is written under that name again then goes into
 * the file that has the other, and there is nothing to be given its name. `by` is the number of the
 * process that writes it, where that is how uninstall tells one that was left behind.
 */
export const beside = (file: string, by?: number): string => `${file}${by === undefined ? '' : `.${by}`}.${randomBytes(8).toString('hex')}.tmp`

/**
 * Takes away one of the two names of a file that was just given its second by `linkSync`. Where
 * there is no such name nothing is done.
 *
 * It is done by `unlinkSync`, and with nothing asked about the file first. Windows can come to
 * refuse for good that a file be replaced which was looked up (`stat`) while it had two names,
 * and `rmSync` looks a file up before it removes it, in Node and in Bun from 1.4 on.
 */
export function dropName(file: string): void {
  try {
    unlinkSync(file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}

/**
 * Gives an open file every byte that is to go to it. The system may take fewer bytes than it
 * is given and say so without failing, as it does where a disk is nearly full, so it is given
 * the rest until it has taken them all.
 */
export function writeAll(to: number, bytes: Uint8Array): void {
  for (let at = 0; at < bytes.length; ) {
    const taken = writeSync(to, bytes, at, bytes.length - at)
    if (taken <= 0) throw Object.assign(new Error('the system took no more of the file'), { code: 'ENOSPC' })
    at += taken
  }
}

/**
 * Writes a file for this person alone, with every byte it is to have, and has it on the disk
 * before anything goes on from it. A file that could not be written whole is taken away again.
 *
 * The file is written under a name that is not yet the one it is to be found under: what It
 * keeps is given its name only once it is all there, by `writePrivate`, or by the one step
 * that makes a file once where it must be made once.
 */
export function writeFlushed(file: string, text: string): void {
  try {
    const out = openSync(file, 'w', 0o600)
    try {
      writeAll(out, Buffer.from(text))
      fsyncSync(out)
    } finally {
      closeSync(out)
    }
  } catch (err) {
    rmSync(file, { force: true })
    throw err
  }
}

/**
 * Changes a file that is not It's alone: Codex's settings, which Codex saves itself, or a
 * shell's profile, which the person may have open in an editor. `change` is given what the
 * file holds and gives what it is to hold: nothing where it is to stay as it is, and null where
 * nothing of it is left. An ordinary file is then removed; a symlink and its empty target
 * remain. True where the file was changed.
 *
 * The new text is written and flushed first, under the original permissions. Changes noticed
 * before replacement are retried. The original is then moved to a recovery folder, and the
 * new file is published only if nobody has recreated its name. This is not a transaction with
 * other programs: the file is briefly absent, and an interrupted change leaves the original
 * in recovery. A confirmed change drops its original. A symlink is kept, and its target is
 * handled this way instead.
 */
export function changeWhole(file: string, change: (text: string) => string | null | undefined, kept: (original: string) => void = () => {}): boolean {
  for (let tries = 1; ; tries++) {
    const named = lstatSync(file, { bigint: true })
    const linked = named.isSymbolicLink()
    const target = realpathSync(file)
    const part = `${target}.it-${crypto.randomUUID()}.part`
    const stillNamed = () => {
      const now = lstatSync(file, { bigint: true })
      return now.dev === named.dev && now.ino === named.ino && realpathSync(file) === target
    }
    const before = statSync(target, { bigint: true })
    const text = readFileSync(target, 'utf8')
    const changed = change(text)
    const after = changed === null && linked ? '' : changed
    if (after === undefined || after === text) {
      if (stillNamed()) return false
      if (tries >= 5) throw new Error(`${file} was saved by another program each time It was about to change it, and was left as it is`)
      continue
    }
    const mode = statSync(target).mode & 0o777
    try {
      if (after !== null) {
        const out = openSync(part, 'wx', mode)
        try {
          // Every byte, or an error: a disk that is nearly full takes a part of what it is given
          // and says so without failing, and a part is not what is given the file's name
          writeAll(out, Buffer.from(after))
          // The permissions the file had, whatever this program's own mask would have left of them
          fchmodSync(out, mode)
          fsyncSync(out)
        } finally {
          closeSync(out)
        }
      }
      const now = statSync(target, { bigint: true })
      // Same-size writes can share identity and times, so compare the content once more
      // before replacement rather than trusting the precision of those times.
      if (
        now.dev === before.dev &&
        now.ino === before.ino &&
        now.size === before.size &&
        now.mtimeNs === before.mtimeNs &&
        now.ctimeNs === before.ctimeNs &&
        readFileSync(target, 'utf8') === text &&
        stillNamed()
      ) {
        const original = keepOriginal(target)
        try {
          // A save caught by the move was not part of the text we changed. Leave it for
          // recovery and report the change unfinished instead of deleting that save later.
          if (readFileSync(original, 'utf8') !== text) throw new Error('Another program saved the original')
          if (after !== null) putAbsent(part, target)
          else {
            try {
              lstatSync(target)
              throw new Error('Another program recreated the file')
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
            }
          }
          if (readFileSync(original, 'utf8') !== text) throw new Error('Another program saved the original')
        } catch (err) {
          restoreAbsent(original, target)
          kept(original)
          throw new Error(`${file} could not be ${after === null ? 'removed' : 'replaced'}. Its original is kept at ${original}`, { cause: err })
        }
        removeOriginal(original)
        return true
      }
    } finally {
      try {
        rmSync(part, { force: true })
      } catch {}
    }
    if (tries >= 5) throw new Error(`${file} was saved by another program each time It was about to change it, and was left as it is`)
  }
}

/**
 * Keeps something in a file of It's folder: written whole and on the disk first, and then
 * given its name in one step, in the place of what the file held before. Whoever reads the
 * file finds what it held before or what it holds now, and never a part of it, also where the
 * machine lost its power in the moment it was kept. The folder is told to the disk as well,
 * where the system lets a folder be. The only copy of this machine's key is kept this way, and
 * so is every record the service acts on.
 *
 * It is readable only by this user. Elsewhere than Windows the file is made for its owner alone
 * by its mode. Windows takes no mode from a program and gives a file the permissions of the
 * folder it is in, which another program may have opened to other accounts: Codex's sandbox
 * opens a person's profile to accounts of its own. So there the file is given permissions of
 * its own, which name the person and the system alone, while it is still empty, and keeps them
 * when it is given its name. A disk that keeps no permissions, and a sandbox that lets no other
 * program be started, leave it as private as its folder is, as it always was.
 */
export function writePrivate(file: string, data: unknown): void {
  const made = mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  if (made) keepToOwner(made, true)
  const whole = `${file}.${process.pid}.tmp`
  if (process.platform === 'win32') {
    // Made anew, so that one left behind by a program that ended carries nothing of its own
    rmSync(whole, { force: true })
    closeSync(openSync(whole, 'wx', 0o600))
    keepToOwner(whole)
  }
  writeFlushed(whole, typeof data === 'string' ? data : JSON.stringify(data, null, 1))
  try {
    rename(whole, file)
  } catch (err) {
    rmSync(whole, { force: true })
    throw err
  }
  chmodSync(file, 0o600)
  // A system that does not let a folder be opened or flushed (Windows, and some disks that are
  // shared over a network) keeps its names in its own way, and says so in one of a few ways
  // that mean exactly that. Anything else is the disk failing as the name was made to last,
  // and is not passed over: whoever asked would go on as though the record were kept, and
  // throw away what it could have fallen back on.
  try {
    const folder = openSync(path.dirname(file), 'r')
    try {
      fsyncSync(folder)
    } finally {
      closeSync(folder)
    }
  } catch (err) {
    if (!['EISDIR', 'EPERM', 'EACCES', 'EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'EBADF'].includes((err as NodeJS.ErrnoException)?.code ?? '')) throw err
  }
}

/**
 * The connector keeps receipts while it also answers add-ons. Writing and flushing their
 * contents must let those requests run. As with writePrivate, publication is one rename;
 * the caller can cancel it if erasure or shutdown happened while the disk was being written.
 */
export async function writePrivateAsync(file: string, pieces: Iterable<string>, current: () => boolean): Promise<void> {
  const made = await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  if (made) await keepToOwnerAsync(made, true)
  const whole = `${file}.${process.pid}.tmp`
  try {
    if (process.platform === 'win32') await rm(whole, { force: true })
    const out = await open(whole, process.platform === 'win32' ? 'wx' : 'w', 0o600)
    try {
      // On Windows, kept to the person before anything is written into it, as writePrivate does
      await keepToOwnerAsync(whole)
      await out.writeFile(pieces)
      await out.chmod(0o600)
      await out.sync()
    } finally {
      await out.close()
    }
    if (!current()) throw new Error('the record was closed before it was saved')
    // There is no await between the last erasure check and publication. Unlike rename(),
    // a busy Windows file is retried by the connector's next pass, without blocking it.
    renameSync(whole, file)
  } catch (err) {
    await rm(whole, { force: true })
    throw err
  }
  // Some filesystems cannot flush a directory. This has the same guarantee as writePrivate.
  try {
    const folder = await open(path.dirname(file), 'r')
    try {
      await folder.sync()
    } finally {
      await folder.close()
    }
  } catch {}
}
// ---------- what may be written down ----------

/** Whether something is one plain word, as a code is and as the kind of an error is. A folder's name is not, and neither is what a person typed. */
export const plainWord = (said: unknown): said is string => typeof said === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(said)
/**
 * What went wrong, as it may be written down: a refusal's own code, the system's code for it,
 * or the kind of error, whichever comes first that is one plain word. An error's words are
 * never written, and neither is a code or a name that is more than a word: any of them can
 * repeat a folder's name or what a person typed.
 */
export function why(err: unknown): string {
  // A refusal from the backend carries its code in its data, as an object or as text
  const data = (err as { data?: unknown } | null)?.data
  const refused = typeof data === 'string' ? /"code":"([a-z_]+)"/.exec(data)?.[1] : (data as { code?: unknown } | undefined)?.code
  return [refused, (err as { code?: unknown } | null)?.code, (err as { name?: unknown } | null)?.name].find(plainWord) ?? 'error'
}

// ---------- what this program prints ----------

/** What has been written to this program's output and has not yet left the process. */
const leaving = new Set<Promise<void>>()
/**
 * Writes to standard output or standard error, and keeps hold of the write until it has left
 * the process. A write into a pipe is finished some time after it was asked for, and a process
 * that ends itself before then takes what it wrote with it. Everything a command prints is
 * written through here, and `left` is waited for wherever the process is about to end.
 */
export function written(stream: NodeJS.WriteStream, text: string): void {
  const gone = new Promise<void>((resolve) => {
    stream.write(text, () => resolve())
  })
  leaving.add(gone)
  void gone.then(() => leaving.delete(gone))
}
/**
 * Writes as `written` does, and says whether it was written, once it has left the process.
 * For what nothing may be made of until whoever reads it has it: a hook that tells the
 * connector an agent has a click does so only after the click's words are out of its hands.
 */
export function handed(stream: NodeJS.WriteStream, text: string): Promise<boolean> {
  let out = true
  const gone = new Promise<void>((resolve) => {
    stream.write(text, (err) => {
      out = !err
      resolve()
    })
  })
  leaving.add(gone)
  void gone.then(() => leaving.delete(gone))
  return gone.then(() => out)
}
/**
 * Resolves once everything written so far has left the process. Until then the process is kept
 * from ending by itself, which it could otherwise do with nothing else left for it to wait on.
 */
export async function left(): Promise<void> {
  const held = setInterval(() => {}, 1000)
  try {
    while (leaving.size) await Promise.all([...leaving])
  } finally {
    clearInterval(held)
  }
}
/** Ends the process, once everything it wrote has left it. */
export async function end(code: number): Promise<never> {
  await left()
  process.exit(code)
}

// ---------- which backend ----------

/** The backend's two addresses: one for function calls, one for HTTP. */
export interface Backend {
  api: string
  site: string
}
/** Where It's settings are kept, on the machine It runs on. */
export const settingsFile = () => inHome('service.json')
/** A port everything else can be counted from: a whole number with room above it for the backend's two. */
export const asPort = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value + PORTS.backendSite <= 65535 ? value : undefined
/**
 * The ports no browser opens a page on, whatever answers there: the list in the Fetch standard,
 * which every browser keeps. It would start on one of them and run, and its site could never
 * be opened.
 */
const BROWSERS_REFUSE = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049,
  3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])
/** The port a browser would refuse, of the two it has to open when It counts from `port`: the site's, or the pages' above it. */
export const browsersRefuse = (port: number): number | undefined => [port, port + PORTS.content].find((p) => BROWSERS_REFUSE.has(p))
/** The port IT_PORT names, when it is set. One that is no usable port is refused, and never passed over in silence. */
export function portAsked(): number | undefined {
  if (!process.env.IT_PORT) return undefined
  const port = asPort(Number(process.env.IT_PORT))
  if (port === undefined)
    throw new Problem(`IT_PORT is a port with room above it for ${PORTS.backendSite} more, and "${process.env.IT_PORT}" is not one.`, 'invalid')
  const shut = browsersRefuse(port)
  if (shut !== undefined)
    throw new Problem(
      `IT_PORT=${port} would put ${shut === port ? 'It’s site' : 'the pages agents make'} on port ${shut}, which browsers refuse to open.`,
      'invalid',
      'Choose another first port for It.',
    )
  return port
}
/** The port everything on this machine is counted from: what IT_PORT says, or else what It's settings say. Undefined where It has not been set up. */
export function basePort(): number | undefined {
  const settings = readJson<{ port?: unknown }>(settingsFile())
  return settings ? (portAsked() ?? asPort(settings.port)) : undefined
}
/** The backend's two addresses on this machine, counted from the base port. */
export const backendAt = (port: number): Backend => ({
  api: `http://127.0.0.1:${port + PORTS.backendApi}`,
  site: `http://127.0.0.1:${port + PORTS.backendSite}`,
})
/**
 * What every command but `it setup` says on a machine where It has not been set up. Records that
 * are there and could not be read are not It not being set up: a command run as another account
 * than the person's finds It's folder closed to it, and is told that instead.
 */
export const notSetUp = () => (keptFromHome() ? keptOut() : new Problem(NOT_SET_UP, 'not_set_up'))
export const NOT_SET_UP = 'It has not been set up on this machine, so run `it setup` first.'
/**
 * Where the backend is. On the machine It runs on, that is two ports of this machine. On a
 * machine that joined an It running on another, it is the address it joined at. IT_URL names
 * another address, and IT_SITE_URL the one for HTTP where the two are not the same.
 */
export function backend(): Backend {
  const plain = (address: string) => address.replace(/\/$/, '')
  if (process.env.IT_URL) return { api: plain(process.env.IT_URL), site: plain(process.env.IT_SITE_URL || process.env.IT_URL) }
  const port = basePort()
  if (port !== undefined) return backendAt(port)
  const joined = readJson<Machine>(machineFile())?.at
  if (joined) return { api: joined, site: joined }
  throw notSetUp()
}
/**
 * Whether `it setup` registered a background service for this folder, as `service` tells it.
 * That module reads this one, so it is told here by `main` rather than read from here, and is
 * not known where nothing has told it.
 */
let registeredHere: () => boolean | 'unknown' = () => 'unknown'
/** Whether anything on this machine could keep It running by itself, as `service` tells it, told here in the same way. */
let keptHere: () => boolean = () => true
export const askRegisteredWith = (ask: () => boolean | 'unknown', keeps?: () => boolean) => {
  registeredHere = ask
  if (keeps) keptHere = keeps
}
/** What `it serve` is, said beside every way to start It: an agent told to start It with it ran it in its own session. */
const SERVE_IS = '`it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.'
/**
 * What to do about It not running on the machine it runs on: start again the background service
 * that `it setup` registered, where it registered one, and run `it setup` where it did not.
 * Either keeps It running. An agent once told "Start it with `it serve`" ran that in its own
 * session, which never returns, and It then lived only as long as the session, with the
 * registered service left stopped.
 */
export function notRunningHint(registered: boolean | 'unknown' = registeredHere(), kept: () => boolean = keptHere): string {
  // Where nothing could keep It running by itself, as in a container, setup has said so already,
  // and sending the person back to it, or to `it service install`, which refuses there, leads
  // round in a circle. A service's definition can be on the disk there all the same, as in a
  // home that a container shares with the machine it runs on
  if (registered !== 'unknown' && !kept())
    return `Nothing can keep It running in the background on this machine, which has no systemd for your account that can be reached from here, as in a container. Run \`it serve\` in a terminal of your own and leave that terminal open, or under a supervisor of your own. ${SERVE_IS}`
  if (registered === true)
    return `It's background service is registered on this machine and is not running: \`it service install\` starts it again and keeps it running. ${SERVE_IS}`
  if (registered === false) return `Run \`it setup\`, which starts It and keeps it running in the background. ${SERVE_IS}`
  return `Where \`it setup\` registered It's background service on this machine, \`it service install\` starts it again; where it did not, run \`it setup\`. Either keeps It running in the background. ${SERVE_IS}`
}
/**
 * What is said when nothing answered at all. On the machine It runs on, that is It not running,
 * and the person is told how to start it: where its backend listens is nothing they can act on.
 * On a machine that joined an It on another computer, or was given an address, it is that
 * address that did not answer, and it is named with what to check there.
 */
export const unreachable = (where: string) =>
  !process.env.IT_URL && basePort() !== undefined
    ? new Problem('It is not running on this machine.', 'offline', notRunningHint())
    : new Problem(
        `It could not reach the It at ${where}.`,
        'offline',
        'Check that It is running on the machine it runs on, that its network is on, which `it network` says there, and that this machine can reach that address.',
      )

/**
 * What is said when It took the connection and then gave no answer in the time it had. That is
 * not It being stopped: on the machine It runs on, something listens where It does, and a
 * person told to start It would start a second one beside the first.
 */
export const silent = (where: string) =>
  !process.env.IT_URL && basePort() !== undefined
    ? new Problem(
        'It did not answer in time on this machine.',
        'timeout',
        'Something took the connection where It listens, so It is most likely running and busy: try again in a moment. If it goes on, `it service logs` says what It met.',
      )
    : new Problem(
        `The It at ${where} did not answer in time.`,
        'timeout',
        'Try again in a moment. If it goes on, check that It is running on the machine it runs on, and that this machine can reach that address.',
      )

/**
 * What is said when the system would not let this command open a connection at all. An agent
 * app that runs commands with the network closed to them does that, and the command then
 * cannot tell whether It is running: it is not said to be stopped, and nobody is told to start
 * it. What helps is running the command where it may reach It.
 */
export const shutIn = (e: NodeJS.ProcessEnv = process.env) =>
  new Problem(
    'It could not be asked from here: this command is run where it may not open a connection, as an agent app runs commands when it gives them no network. It may well be running.',
    'blocked',
    outOfTheSandbox(e, 'Run `it` outside that sandbox, or let commands use the network there. Do not start It again.'),
  )
/**
 * What is said when this command runs as an account that may not read It's folder, which is
 * kept to the person who runs It. Codex's sandbox on Windows runs a command that way: as an
 * account of its own, which the network takes no further. What helps is running `it` as the
 * person, outside that sandbox.
 */
export const keptOut = (e: NodeJS.ProcessEnv = process.env) =>
  new Problem(
    'It could not be asked from here: this command runs as an account that may not read It’s folder, as Codex’s sandbox on Windows runs commands. It may well be running.',
    'blocked',
    outOfTheSandbox(e, 'Run `it` outside that sandbox, as the account It runs as. Do not start It again.'),
  )
/**
 * What is said when this command may not write into It's folder, which a sandbox that keeps
 * every folder but the one being worked in read-only does. Codex's does, also where it gives
 * commands the network. Nothing was asked of It before the refusal, and nothing was published.
 */
export const readOnlyHere = (e: NodeJS.ProcessEnv = process.env) =>
  new Problem(
    'It could not be asked from here: this command runs where It’s folder may not be written, as an agent app’s sandbox keeps it. It may well be running.',
    'blocked',
    outOfTheSandbox(e, 'Run `it` outside that sandbox. Do not start It again.'),
  )
/**
 * Whether an error is the system refusing a write into It's folder. A read-only file system
 * refuses only writes, so EROFS under It's folder is one. EACCES and EPERM are said of reads as
 * well, and Node's recursive `mkdir` gives a folder that may not be made as missing (ENOENT), as
 * it gives a folder whose place holds a link that leads nowhere. So each of those is one only
 * where the nearest folder above it that is there may not be written into, which the system is
 * asked: a file that may not be read in a folder that may be written to is the command's own to
 * say, with its name, and so is a link that leads nowhere. A file outside It's folder is too.
 */
export function writeRefused(err: unknown): boolean {
  const e = err as { code?: unknown; path?: unknown } | null
  if (typeof e?.path !== 'string' || !['EROFS', 'EACCES', 'EPERM', 'ENOENT'].includes(String(e.code))) return false
  const at = path.resolve(e.path)
  const relative = path.relative(home(), at)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false
  if (e.code === 'EROFS') return true
  if (e.code === 'ENOENT' && (err as { syscall?: unknown }).syscall !== 'mkdir') return false
  // The nearest folder that is there, from the one the file is in up to It's folder
  let folder = path.dirname(at)
  while (folder !== home() && !existsSync(folder) && path.dirname(folder) !== folder) folder = path.dirname(folder)
  if (!existsSync(folder)) return false
  try {
    accessSync(folder, fsConstants.W_OK)
    return false
  } catch {
    return true
  }
}
/**
 * What an agent that is kept from It in a sandbox is told to do. Codex is the app that does
 * this as it comes, and the person is the one who can change it: the agent is given the line to
 * tell them, since nothing else can get word out of here. Codex runs a command outside its
 * sandbox when the agent gives it with `sandbox_permissions` set to `require_escalated`, after
 * asking the person once; an approval asked for any other way runs the command inside it.
 */
const outOfTheSandbox = (e: NodeJS.ProcessEnv, otherwise: string) =>
  e.CODEX_THREAD_ID
    ? // What is for the agent comes first and what it is to pass on comes last: an agent that is told "say this, in these words" says everything after it
      `It may well be running: this says nothing of that, so do not start It again, and do not change Codex’s settings yourself. ${CODEX_ESCALATE} If the asking is refused, or you may not ask, tell the user what follows, in these words and no others: ${CODEX_SHUT_SAID}`
    : otherwise
/** How an agent in Codex asks to run a command outside the sandbox, in the words of Codex's own tool. */
export const CODEX_ESCALATE =
  'Ask to run this same command outside the sandbox: give it again with `sandbox_permissions` set to `"require_escalated"` and a one-sentence `justification` that says why.'
/**
 * Whether It's folder, or a record It cannot do without, is there and this command may not read
 * it: the system refused it, which a record that is missing is not.
 */
export function keptFromHome(): boolean {
  const refused = (read: () => unknown) => {
    try {
      read()
      return false
    } catch (err) {
      return notLet(err)
    }
  }
  return refused(() => readdirSync(home())) || [settingsFile(), machineFile()].some((file) => existsSync(file) && refused(() => closeSync(openSync(file, 'r'))))
}
/** Whether an error says that the system refused the connecting itself, and not that nothing answered. */
export function notLet(err: unknown): boolean {
  const codes = [(err as { code?: unknown } | null)?.code, (err as { cause?: { code?: unknown } } | null)?.cause?.code]
  return codes.some((code) => code === 'EPERM' || code === 'EACCES')
}
/**
 * Whether the system keeps this command from the network altogether: it may not so much as
 * listen on this machine's own address. Bun gives a connection the system refused as one that
 * nothing answered, so where nothing seemed to answer, this is asked as well. Nothing is sent.
 */
export const closedToNetwork = (): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(true)).listen(0, '127.0.0.1', () => probe.close(() => resolve(false)))
  })
/**
 * Asks the part of It that hands clicks on whether it is there, at its socket in It's folder.
 * Whoever starts the command gives the way to ask, since that part is asked from another file.
 */
let connectorThere: (() => Promise<boolean>) | undefined
export const askConnectorWith = (ask: () => Promise<boolean>) => {
  connectorThere = ask
}
/**
 * Whether an error is the system keeping this command from It, said outright or found by
 * asking. A sandbox that gives a command a network of its own, with nothing on it, refuses
 * nothing and lets it listen: there the command finds nothing at It's port. So on the machine
 * It runs on, the part of It that hands clicks on is asked as well, at its socket, which such a
 * sandbox leaves open. Where that answers and It's port does not, It is running and this
 * command is shut in.
 */
export const keptFromIt = async (err: unknown): Promise<boolean> => {
  if (notLet(err)) return true
  if (!notReached(err)) return false
  return shutInByAsking()
}
/**
 * Whether It's door, asked again where it gave no answer that could be read, is kept from this
 * command as a sandbox keeps it. Only a connection that failed counts: an answer of any kind,
 * one that says the backend is busy among them, came through.
 */
export const doorKeptFrom = async (): Promise<boolean> => {
  let site: string
  try {
    site = backend().site
  } catch {
    // Where It is not set up here there is no door to ask, and nothing says that a sandbox is in the way
    return false
  }
  const failed = await direct(`${site}/cli/config`, { signal: within(15_000) }).then(
    () => undefined,
    (err: unknown) => err ?? new Error('failed'),
  )
  return failed !== undefined && keptFromIt(failed)
}
/**
 * The asking half of `keptFromIt`: whether the system keeps this command from the network, or
 * It's own socket answers while its port does not.
 */
const shutInByAsking = async (): Promise<boolean> => {
  if (await closedToNetwork()) return true
  if (process.env.IT_URL || basePort() === undefined || !connectorThere) return false
  return connectorThere().catch(() => false)
}

/**
 * What the door of an It answers when it will not take a request: one fixed word for why, or,
 * asked by a name it does not answer to, a sentence. A machine that joined from another
 * computer reaches the backend only through that door. This is what its commands say then: what
 * happened and what the person can do about it, never the door's own word by itself. Null for
 * anything that is not the door's refusal.
 */
export function doorRefusal(said: string, at: string): Problem | null {
  const text = said.trim()
  const word = text.startsWith('It does not answer to this name.') ? 'unknown_host' : /^\{"error":"([a-z_]{1,40})"\}$/.exec(text)?.[1]
  if (!word) return null
  if (word === 'unknown_host')
    return new Problem(
      `The It at ${at} does not answer to that address.`,
      'offline',
      'On the machine It runs on, `it network` lists the addresses it answers to. Join at one of those with `it login`, after `it logout` if this machine had joined at another.',
    )
  if (['backend_unreachable', 'fault', 'content_failed', 'too_slow'].includes(word))
    return new Problem(`The It at ${at} is running, and could not answer just now. Try again in a moment.`, 'unavailable')
  if (word === 'too_large') return new Problem('That is more than It takes in one request.', 'limit')
  if (word === 'too_many_wrong_codes')
    return new Problem(
      'Too many codes from this machine were refused in the last minute.',
      'rate_limited',
      'Wait a minute, then try again with a code made just now.',
    )
  return new Problem(
    `The It at ${at} does not take that from another machine (${word}).`,
    'unsupported',
    'The two may be different versions of It. `it version` says which this one is, and the older of the two is the one to update.',
  )
}

/**
 * The door of the It this machine asks, on a machine that has no It of its own: the address it
 * was given, which is IT_URL, or IT_SITE_URL where the address for HTTP is another, and failing
 * that the address it joined at. An address that was given is believed over the one the machine
 * joined at, since it is how the machine is told that its It has moved. Undefined on the machine
 * It runs on, whose door is its own, and where no door is known.
 */
function door(): string | undefined {
  if (basePort() !== undefined) return undefined
  const given = process.env.IT_URL ? process.env.IT_SITE_URL || process.env.IT_URL : undefined
  return given ? given.replace(/\/$/, '') : readJson<Machine>(machineFile())?.at
}

/**
 * An address at It's door, as this machine reaches the door. The backend names the door as the
 * machine it runs on reaches it, which names nothing on any other machine: there the same thing
 * is asked for at the door this machine asks, however it came to know it.
 */
export function throughDoor(address: string): string {
  const at = door()
  if (!at) return address
  try {
    const asked = new URL(address)
    return `${at}${asked.pathname}${asked.search}`
  } catch {
    return address
  }
}

/** The site's address, where a person opens It in a browser: on the machine It runs on, that machine's own, and on any other, the door it asks. Undefined where It has not been set up. */
export function siteAddress(): string | undefined {
  const port = basePort()
  return port !== undefined ? `http://localhost:${port}` : door()
}

// ---------- a request on a connection of this program's own ----------

// Both runtimes can send what `fetch` and `node:http` ask through a proxy named in the
// environment: Bun whenever HTTP_PROXY is set, whatever the request says, and Node when it is
// told to use the environment's proxy. Neither can be told otherwise for one request. What is
// asked of It carries a machine's proof of who it is, its tokens, the keys in It's settings and
// a person's pages, and It is on this machine or on the person's own network, so none of it may
// go by way of a proxy. A request to It's backend or to its door is therefore written on a
// connection this program opens itself, to the very address it is for, where nothing in the
// environment can stand in between. It speaks plain HTTP, which is all It speaks. What is
// fetched from the internet is not asked this way, since a person behind a proxy needs it there.

/** Where a request is sent: a port of a machine, or a socket in a folder. */
export type Where = { host: string; port: number } | { path: string }
/**
 * A body given in pieces, which is sent as the pieces come and never held whole. Whatever makes
 * the pieces is told when the request is over before it had given them all: the `return` of
 * what it is read through is called then, once.
 */
type Pieces = AsyncIterable<Uint8Array>
/** One request: what is asked for, and what is sent with it. */
export interface Sent {
  method?: string
  /** The path that is asked for, with whatever follows it. */
  path: string
  /**
   * What is said beside the request. Where the request ends is this program's to say and nobody
   * else's: a `content-length` may be given, and has to be the length of the body, and neither
   * `transfer-encoding` nor `upgrade` is taken.
   */
  headers?: HeadersInit
  /** Given whole, or in pieces. For a body in pieces the `content-length` header says how long it is, and it must be exactly that long. */
  body?: string | Uint8Array | Pieces
  /** Ends the request, and its connection, when it is aborted. What it was aborted with is what the request then fails with. */
  signal?: AbortSignal
  /** The most bytes of an answer's body that are read. */
  most?: number
}
export interface Answered {
  status: number
  headers: Headers
  body: Buffer
}

/** The most bytes of an answer's body that are read unless the request says otherwise: more than any of It's functions returns. */
const ANSWER_MOST = 32 * 1024 * 1024
/** The most bytes an answer's first lines may be, every answer that only said to go on among them, and the most the lines after a body sent in pieces may be. */
const HEAD_MOST = 64 * 1024
/** The most bytes of the line that says how long a piece of a body is. */
const LINE_MOST = 1024
/** What a header's name is made of. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
/** What a header's value is made of: what can be printed, and tabs. Nothing in it can end a line, and no other byte that says something to a terminal or a parser is in it either. */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/

/** A failure of the exchange itself, under the code the system has for the nearest thing. */
const fault = (code: 'EPROTO' | 'ECONNRESET' | 'EMSGSIZE', message: string, cause?: unknown) =>
  Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code })
const notHttp = () => fault('EPROTO', 'What answered did not answer as It does.')
const lost = (cause?: unknown) => fault('ECONNRESET', 'The connection was lost before the answer was whole.', cause)
const tooLong = () => fault('EMSGSIZE', 'The answer is longer than this program reads.')
const unsendable = (why: string) => new TypeError(`That is not a request that can be sent: ${why}.`)

/** A header as one line of an answer gives it, or a refusal where the line is not one. */
function headerIn(line: string): [name: string, value: string] {
  const colon = line.indexOf(':')
  const name = line.slice(0, Math.max(colon, 0))
  const value = line.slice(colon + 1).replace(/^[ \t]+|[ \t]+$/g, '')
  if (!HEADER_NAME.test(name) || !HEADER_VALUE.test(value)) throw notHttp()
  return [name, value]
}

/** An answer's first lines: its status and headers, where its body begins, and how the end of the body is known. */
export interface Head {
  status: number
  headers: Headers
  from: number
  /** A number of bytes, or `pieces` for a body sent in pieces that say their own lengths, `end` for one that lasts until the connection ends, and `none`. */
  length: number | 'pieces' | 'end' | 'none'
}
/**
 * The first lines of the answer in what has arrived so far, or null while they are not all
 * there. An answer that only says to go on is passed over for the one that follows it.
 *
 * Whatever is not as an answer is written is refused, and nothing is made of it by guessing:
 * a header that is not a name and a value, a length that is not one number, a way of sending
 * the body other than in pieces, and a length said beside that way, which leaves two places
 * where the body could end.
 */
export function headIn(got: Buffer, method: string): Head | null {
  let at = 0
  for (;;) {
    // What is no answer is known by how it begins, and is not waited for to its end
    if (!'HTTP/'.startsWith(got.subarray(at, at + 5).toString('latin1'))) throw notHttp()
    const end = got.indexOf('\r\n\r\n', at)
    if ((end === -1 ? got.length : end + 4) > HEAD_MOST) throw notHttp()
    const text = got.subarray(at, end === -1 ? got.length : end).toString('latin1')
    // A line ends with both of the bytes that end one. One that ends with the second alone would be waited for without end
    if (/(^|[^\r])\n/.test(text)) throw notHttp()
    if (end === -1) return null
    const [first = '', ...lines] = text.split('\r\n')
    const [, minor, digits, reason = ''] = /^HTTP\/1\.([01]) (\d{3})(?: (.*))?$/.exec(first) ?? []
    const status = Number(digits)
    if (!status || !HEADER_VALUE.test(reason)) throw notHttp()
    const headers = new Headers()
    try {
      for (const line of lines) headers.append(...headerIn(line))
    } catch {
      throw notHttp()
    }
    const from = end + 4
    if (status < 200) {
      at = from
      continue
    }
    const sending = headers.get('transfer-encoding')
    const length = headers.get('content-length')
    if (length !== null && !/^\d{1,15}$/.test(length)) throw notHttp()
    if (sending !== null && (sending.toLowerCase() !== 'chunked' || length !== null || minor === '0')) throw notHttp()
    if (method === 'HEAD' || status === 204 || status === 304) return { status, headers, from, length: 'none' }
    if (sending !== null) return { status, headers, from, length: 'pieces' }
    if (length === null) return { status, headers, from, length: 'end' }
    return { status, headers, from, length: Number(length) }
  }
}
/**
 * Something that reads the body of an answer whose first lines have been read, from its bytes
 * as they come. It is given each piece that arrives, once, and answers with the body as soon as
 * it is whole, and with null until then. Given null, which says that the other end has closed
 * the connection, it answers with the body if that is how the body ends, and otherwise fails:
 * a body that is not all there by then never will be.
 *
 * No more than `most` bytes of a body are kept, however the body is sent, and one that says
 * beforehand that it is longer is refused as soon as it has said so. Of a body sent in pieces
 * only the pieces are kept: the lines between them are read and let go of as they come.
 */
export function bodyOf(head: Head, most: number): (piece: Buffer | null) => Buffer | null {
  const kept: Buffer[] = []
  let size = 0
  const keep = (bytes: Buffer) => {
    size += bytes.length
    if (size > most) throw tooLong()
    if (bytes.length) kept.push(bytes)
  }
  const whole = () => Buffer.concat(kept, size)
  if (head.length === 'none') return () => Buffer.alloc(0)
  if (head.length === 'end')
    return (piece) => {
      if (piece === null) return whole()
      keep(piece)
      return null
    }
  if (typeof head.length === 'number') {
    const length = head.length
    if (length > most) throw tooLong()
    return (piece) => {
      // What comes after the body is no part of it
      if (piece !== null) keep(piece.subarray(0, length - size))
      if (size === length) return whole()
      if (piece === null) throw lost()
      return null
    }
  }
  /** What is read next: the line that says how long a piece is, the piece, the end of line after it, or the lines after the last piece. */
  let next: 'length' | 'piece' | 'end' | 'after' = 'length'
  /** How much of the piece being read is still to come, and how long the lines after the last piece have been so far. */
  let left = 0
  let after = 0
  /** What has arrived and cannot be read yet: the beginning of a line, and never more than a line may be. */
  let unread: Buffer = Buffer.alloc(0)
  return (piece) => {
    if (piece === null) throw lost()
    const got = unread.length ? Buffer.concat([unread, piece]) : piece
    let at = 0
    for (;;) {
      if (next === 'piece') {
        const have = Math.min(left, got.length - at)
        keep(got.subarray(at, at + have))
        at += have
        left -= have
        if (left > 0) break
        next = 'end'
      }
      if (next === 'end') {
        if (got.length - at < 2) break
        // A piece ends with the end of a line and with nothing else
        if (got[at] !== 0x0d || got[at + 1] !== 0x0a) throw notHttp()
        at += 2
        next = 'length'
      }
      // A line ends with both of the bytes that end one, and one that ends with the second alone is not waited for
      const ends = got.indexOf(0x0a, at)
      if ((ends === -1 ? got.length : ends) - at > (next === 'after' ? HEAD_MOST : LINE_MOST)) throw notHttp()
      if (ends === -1) break
      if (ends === at || got[ends - 1] !== 0x0d) throw notHttp()
      const line = got.subarray(at, ends - 1).toString('latin1')
      at = ends + 1
      if (next === 'length') {
        // A piece begins with its length in hexadecimal, and may say more after a semicolon, which is passed over
        const said = /^([0-9a-fA-F]{1,12})[ \t]*(;.*)?$/.exec(line)
        if (!said || !HEADER_VALUE.test(said[2] ?? '')) throw notHttp()
        left = Number.parseInt(said[1]!, 16)
        if (size + left > most) throw tooLong()
        next = left === 0 ? 'after' : 'piece'
      } else {
        // After the last piece come lines of the sender's own, if any, each written as a header is, and then an empty one
        if (line === '') return whole()
        after += line.length + 2
        if (after > HEAD_MOST) throw notHttp()
        headerIn(line)
      }
    }
    unread = at < got.length ? got.subarray(at) : Buffer.alloc(0)
    return null
  }
}

/**
 * Sends one request on a connection of this program's own, and gives the answer once it is all
 * there. The connection is used for the one request and then closed.
 *
 * A request that fails says why in a way a caller can tell apart. Where no connection could be
 * made it fails with the system's own error, whose `code` is `ECONNREFUSED` when nothing
 * listens there. Where the connection was made and then lost before the answer was whole, the
 * `code` is `ECONNRESET`. What answered otherwise than an answer is written fails with the
 * `code` `EPROTO`, and an answer longer than is read with `EMSGSIZE`. Where it was given up on,
 * it fails with what its signal was aborted with, which for a time limit is an error named
 * `TimeoutError`.
 *
 * Everything the request set going ends when the request does, however it ends: its
 * connection, what it listens to its signal with, and the reading of a body in pieces.
 */
export function ask(where: Where, sent: Sent): Promise<Answered> {
  const method = sent.method ?? 'GET'
  const most = sent.most ?? ANSWER_MOST
  return new Promise((resolve, reject) => {
    let headers: Headers
    try {
      headers = new Headers(sent.headers)
    } catch {
      return reject(unsendable('a header of it cannot be one'))
    }
    // A port that nothing can be asked at is no port, and is never made into another
    if (!('path' in where) && !(Number.isInteger(where.port) && where.port > 0 && where.port < 65536))
      return reject(unsendable('the port it is for is not one'))
    if (!/^[A-Z]{1,16}$/.test(method)) return reject(unsendable('its method is not one'))
    if (!/^\/[\x21-\x7e]*$/.test(sent.path)) return reject(unsendable('its path is not one'))
    const given = sent.body
    const whole =
      given === undefined || typeof given === 'string'
        ? Buffer.from(given ?? '')
        : given instanceof Uint8Array
          ? Buffer.from(given.buffer, given.byteOffset, given.byteLength)
          : null
    const pieces = whole === null ? (given as Pieces) : null
    // Where the request ends is said here and nowhere else, as the length of its body. A caller
    // may say that length too, and for a body in pieces has to, and what it says has to be so.
    // Whatever else could move the end of the request is not taken from a caller at all.
    if (headers.has('transfer-encoding') || headers.has('upgrade')) return reject(unsendable('how it is sent is not for a header of it to say'))
    const said = headers.get('content-length')
    if (said !== null && !/^\d{1,15}$/.test(said)) return reject(unsendable('the length it gives is not one'))
    if (pieces && said === null) return reject(unsendable('a body given in pieces has to say how long it is'))
    if (whole && said !== null && Number(said) !== whole.length) return reject(unsendable('the length it gives is not the length of its body'))
    const length = whole ? whole.length : Number(said)
    if (!headers.has('host')) headers.set('host', 'path' in where ? 'localhost' : `${where.host.includes(':') ? `[${where.host}]` : where.host}:${where.port}`)
    headers.set('connection', 'close')
    if (given !== undefined || (method !== 'GET' && method !== 'HEAD')) headers.set('content-length', String(length))
    else headers.delete('content-length')
    // Nothing that could end one line of a request and begin another is ever written into it,
    // and nothing that is written as one byte and is not one
    const lines: string[] = []
    let fit = true
    headers.forEach((value, name) => {
      if (!HEADER_NAME.test(name) || !HEADER_VALUE.test(value)) fit = false
      lines.push(`${name}: ${value}`)
    })
    if (!fit) return reject(unsendable('a header of it cannot be one'))
    const first = `${method} ${sent.path} HTTP/1.1\r\n${lines.map((line) => `${line}\r\n`).join('')}\r\n`

    const socket = 'path' in where ? net.connect({ path: where.path }) : net.connect({ host: where.host, port: where.port })
    let connected = false
    /** What has arrived while the answer's first lines are not all there. */
    let arrived: Buffer = Buffer.alloc(0)
    let head: Head | null = null
    let body: ((piece: Buffer | null) => Buffer | null) | null = null
    let settled = false
    /** Called when the request is over, by whatever of it is still waiting for something. */
    const over: (() => void)[] = []
    const settle = (err: unknown, answer?: Answered) => {
      if (settled) return
      settled = true
      sent.signal?.removeEventListener('abort', aborted)
      socket.destroy()
      for (const tell of over.splice(0)) tell()
      if (answer) resolve(answer)
      else reject(err)
    }
    const aborted = () => settle(sent.signal?.reason ?? new DOMException('The request was given up on.', 'AbortError'))
    /** Takes what has just arrived, or null for the other end having closed, and settles once the answer is whole or can never be. */
    const hear = (piece: Buffer | null) => {
      if (settled) return
      try {
        let fresh = piece
        if (!body) {
          if (piece) arrived = arrived.length ? Buffer.concat([arrived, piece]) : piece
          head = headIn(arrived, method)
          // Closed with its first lines not all there: what had begun as an answer was lost on its way
          if (!head && piece === null) throw lost()
          if (!head) return
          body = bodyOf(head, most)
          fresh = arrived.subarray(head.from)
          arrived = Buffer.alloc(0)
        }
        const all = (fresh && body(fresh)) ?? (piece === null ? body(null) : null)
        if (all) settle(null, { status: head!.status, headers: head!.headers, body: all })
      } catch (err) {
        settle(err)
      }
    }
    /** Writes the request. A body in pieces is written a piece at a time, each once the connection has taken the one before. */
    const send = async () => {
      socket.write(first, 'latin1')
      if (whole) {
        if (whole.length) socket.write(whole)
        return
      }
      const source = pieces![Symbol.asyncIterator]()
      /** Settles when the request is over, so that a piece that never comes is not waited for. */
      const ended = new Promise<null>((done) => over.push(() => done(null)))
      let written = 0
      let all = false
      try {
        while (!settled) {
          const coming = source.next()
          // Left waiting when the request ends first, it may yet fail, which is then nobody's to hear
          coming.catch(() => {})
          const next = await Promise.race([coming, ended])
          if (settled || next === null) break
          if (next.done) {
            all = true
            break
          }
          const piece = next.value
          written += piece.length
          if (written > length) throw unsendable('its body is longer than it said')
          if (!socket.write(piece))
            await new Promise<void>((taken) => {
              const go = () => {
                socket.off('drain', go)
                socket.off('close', go)
                taken()
              }
              socket.on('drain', go)
              socket.on('close', go)
            })
        }
      } finally {
        // Whatever makes the pieces is told that no more of them are wanted
        if (!all) void Promise.resolve(source.return?.()).catch(() => {})
      }
      if (!settled && written !== length) throw unsendable('its body is shorter than it said')
    }
    socket.once('connect', () => {
      connected = true
      send().catch((err) => settle(err))
    })
    socket.on('data', hear)
    socket.on('end', () => hear(null))
    socket.on('close', () => hear(null))
    socket.on('error', (err) => settle(connected ? lost(err) : err))
    if (sent.signal?.aborted) aborted()
    else sent.signal?.addEventListener('abort', aborted, { once: true })
  })
}

/**
 * The pieces of a stream as they come. The stream is taken hold of only when the first piece is
 * asked for, so one that was never sent from is left as it was given. Left off before its end,
 * it is cancelled, which ends a read of it that is still waiting: leaving off what a stream is
 * ordinarily read through waits for that read first, and a stream that has no more to give
 * would be held for ever.
 */
function piecesOf(stream: ReadableStream<Uint8Array>): Pieces {
  return {
    [Symbol.asyncIterator]: () => {
      const reader = stream.getReader()
      const letGo = () => {
        try {
          reader.releaseLock()
        } catch {}
      }
      return {
        async next() {
          const read = await reader.read()
          if (read.done) letGo()
          return read as IteratorResult<Uint8Array>
        },
        async return() {
          await reader.cancel().catch(() => {})
          letGo()
          return { done: true, value: undefined }
        },
      }
    },
  }
}

/** How many requests this program has sent by `direct` to each place, by its origin, that have not been answered yet. */
const unanswered = new Map<string, number>()
/** How many requests this program has sent by `direct` to the place an address is at that have not been answered yet. */
export const awaited = (address: string): number => unanswered.get(new URL(address).origin) ?? 0

/**
 * One request to It's backend or its door, taken and answered as `fetch` takes and answers one,
 * and sent as `ask` sends it: on a connection of this program's own, which no proxy named in
 * the environment is ever part of. It fails as `ask` fails.
 *
 * It is `fetch` as far as It is ever asked anything, and no further. The address is plain
 * `http`, given as text or as a URL. A body is text or bytes, or a stream of a length the
 * `content-length` header gives, which is sent as it comes. The answer is read whole. An answer
 * that points somewhere else is given back as it is, and nothing is ever sent on to wherever it
 * names. A time limit is a signal that ends it, as `AbortSignal.timeout` makes one.
 */
export async function direct(
  input: string | URL | Request,
  init: { method?: string; headers?: HeadersInit; body?: BodyInit | Uint8Array | Pieces | null; signal?: AbortSignal | null } = {},
): Promise<Response> {
  if (typeof input !== 'string' && !(input instanceof URL)) throw unsendable('its address is given as text')
  const url = new URL(input)
  if (url.protocol !== 'http:') throw unsendable('It is asked over plain http')
  const body = init.body ?? undefined
  const stream = body instanceof ReadableStream
  if (
    body !== undefined &&
    typeof body !== 'string' &&
    !(body instanceof Uint8Array) &&
    !(body instanceof ArrayBuffer) &&
    !stream &&
    !(Symbol.asyncIterator in body)
  )
    throw unsendable('its body is neither text, bytes nor a stream')
  let headers: Headers
  try {
    headers = new Headers(init.headers)
  } catch {
    throw unsendable('a header of it cannot be one')
  }
  headers.set('host', url.host)
  unanswered.set(url.origin, (unanswered.get(url.origin) ?? 0) + 1)
  let answered: Answered
  try {
    answered = await ask(
      // An address that names no port means the one plain http is asked at. One that names a port means that port and no other
      { host: url.hostname.replace(/^\[|\]$/g, ''), port: url.port === '' ? 80 : Number(url.port) },
      {
        method: init.method?.toUpperCase(),
        path: `${url.pathname}${url.search}`,
        headers,
        body:
          body instanceof ArrayBuffer
            ? new Uint8Array(body)
            : stream
              ? piecesOf(body as ReadableStream<Uint8Array>)
              : (body as string | Uint8Array | Pieces | undefined),
        signal: init.signal ?? undefined,
      },
    )
  } finally {
    const left = unanswered.get(url.origin)! - 1
    if (left) unanswered.set(url.origin, left)
    else unanswered.delete(url.origin)
  }
  if (answered.status > 599) throw notHttp()
  const empty = answered.status === 204 || answered.status === 205 || answered.status === 304
  return new Response(empty ? null : new Uint8Array(answered.body), { status: answered.status, headers: answered.headers })
}

/**
 * What the live connection to It is opened with, so that it too is direct. Bun opens one to the
 * address it is for, whatever proxy the environment names. Node, told to use the environment's
 * proxy, opens one through it, and takes the word of a dispatcher instead: so it is given one
 * of the kind it already uses, told to send nothing by way of a proxy. Node keeps the class of
 * that dispatcher to itself, and it is found on the one Node is using. Where Node has been told
 * to use a proxy and no such dispatcher can be made, the connection is refused, and never opened
 * through the proxy.
 */
export function directWebSocket(): typeof WebSocket {
  if ('Bun' in globalThis) return WebSocket
  const using = Object.getOwnPropertySymbols(globalThis)
    .filter((symbol) => symbol.description?.startsWith('undici.globalDispatcher.'))
    .map((symbol) => (globalThis as unknown as Record<symbol, { constructor?: new (options: { noProxy: string }) => unknown } | undefined>)[symbol])
    .find((dispatcher) => dispatcher?.constructor?.name === 'EnvHttpProxyAgent')
  if (!using?.constructor) {
    const options = `${process.execArgv.join(' ')} ${process.env.NODE_OPTIONS ?? ''}`
    const told = /(^|\s)--use-env-proxy(\s|$)/.test(options) || process.env.NODE_USE_ENV_PROXY === '1'
    const named = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy'].some((name) => process.env[name])
    if (told && named)
      throw new Problem(
        'This Node opens its connections through the proxy named in its environment, and It opens none of its own through a proxy.',
        'unsupported',
        'Run `it` without NODE_USE_ENV_PROXY and without --use-env-proxy, or install the standalone `it` program, which needs no Node at all.',
      )
    return WebSocket
  }
  const none = new using.constructor({ noProxy: '*' })
  return class extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      super(address, { protocols, dispatcher: none } as unknown as string[])
    }
  }
}

/**
 * Whether an error says that nothing could be reached at an address: no connection could be
 * made, or the one that was made was lost before an answer was whole, or what answered was not
 * It. It is told by the code the system gives it, and never by its words: the two runtimes word
 * the same failure differently. A request sent with `direct` carries that code under both. A
 * runtime's own `fetch` says the same thing in its own way, Node under the error's cause and
 * Bun under names of its own, and those are known here too.
 */
export function notReached(err: unknown): boolean {
  const codes = [(err as { code?: unknown } | null)?.code, (err as { cause?: { code?: unknown } } | null)?.cause?.code]
  return codes.some((code) => typeof code === 'string' && NOT_REACHED.has(code))
}
const NOT_REACHED = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'ENETDOWN',
  'EADDRNOTAVAIL',
  'EPIPE',
  'EPROTO',
  'ETIMEDOUT',
  'ConnectionRefused',
  'ConnectionClosed',
  'FailedToOpenSocket',
])

// ---------- this machine's identity ----------

export interface Machine {
  id: string
  name: string
  key: JWK
  /** On a machine that joined an It running on another: the address it joined at. */
  at?: string
  /** And the address that It's backend signs under, which is whom this machine's proofs are made out to. */
  issuer?: string
}
export const machineFile = () => inHome('machine.json')
export function machine(): Machine {
  return (
    readJson<Machine>(machineFile()) ??
    (() => {
      throw notSetUp()
    })()
  )
}
/** Whether this machine holds an identity: it is enrolled where It runs, or has joined an It on another computer. */
export const enrolledHere = () => existsSync(machineFile())
/** Whether this machine joined an It that runs on another computer. */
export const joinedAnother = () => Boolean(readJson<Machine>(machineFile())?.at)
/** Whether the backend is one this machine does not run itself: the one IT_URL names, or the one on the machine it joined. */
export const elsewhere = () => Boolean(process.env.IT_URL) || joinedAnother()
/**
 * The identity this machine had at each It it has left: the id it had there, and nothing else
 * of it. Joining the same It again names that identity, so that the pages its conversations
 * made, and what is waiting on them, come along to the new one. That It takes the word for it
 * only of an identity that is the same person's and was given up.
 */
const wasFile = () => inHome('was.json')
const wasAll = (): { at: string; id: string }[] => {
  const kept = readJson<unknown>(wasFile())
  return Array.isArray(kept) ? kept.filter((w): w is { at: string; id: string } => typeof w?.at === 'string' && typeof w?.id === 'string') : []
}
export const wasAt = (at: string): string | undefined => wasAll().find((w) => w.at === at)?.id
/**
 * Writes down which machine this one is at the It it joined, for when it joins that It again.
 * Leaving begins with this, before It is told and before anything is deleted, so that a machine
 * that cannot write it down has not left at all and can try again: one that deleted its
 * identity all the same would join again as a stranger, and the pages its conversations made
 * would not come along.
 */
export function noteWas(): void {
  const m = readJson<Machine>(machineFile())
  if (typeof m?.at !== 'string' || typeof m.id !== 'string' || wasAt(m.at) === m.id) return
  try {
    writePrivate(wasFile(), [...wasAll().filter((w) => w.at !== m.at), { at: m.at, id: m.id }].slice(-20))
  } catch (err) {
    throw new Problem(
      `Which machine this was at ${m.at} could not be written down in ${home()} (${(err as NodeJS.ErrnoException)?.code ?? 'an error'}), so this machine has not left, and nothing of it was deleted.`,
      'error',
      'Make room on the disk, or see that the folder can be written to, and run `it logout` again.',
    )
  }
}
export function forgetMachine(): void {
  noteWas()
  for (const f of ['machine.json', 'token.json']) rmSync(inHome(f), { force: true })
}
/**
 * The note that this folder is what a machine left behind: one that had joined an It and left
 * it, or one whose add-ons were all that was still here. `it setup --none` reads it, and begins
 * nothing in such a folder. It holds nothing of the machine, and goes when a machine is in the
 * folder again.
 */
const leftFile = () => inHome('left.json')
export const hasLeft = (): boolean => existsSync(leftFile())
export const noteLeft = (): void => writePrivate(leftFile(), { left: true })
/** Keeps this machine's identity, in a file of this person's alone. */
export function keepMachine(m: Machine): void {
  writePrivate(machineFile(), m)
  rmSync(leftFile(), { force: true })
}

/** A time limit for one request, which also ends with whatever the request is part of, when that is given. */
const within = (ms: number, ending?: AbortSignal) => (ending ? AbortSignal.any([ending, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))
/** A wait before something is tried again, which is over at once when whatever it is part of ends. */
export const waited = (ms: number, ending?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ending?.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      ending?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    ending?.addEventListener('abort', done, { once: true })
  })

/** The address an It's backend signs under, as it says at its door. Nothing when it could not be asked. */
async function issuerAt(door: string, ending?: AbortSignal): Promise<string | undefined> {
  const said = (await direct(`${door}/cli/config`, { signal: within(15_000, ending) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)) as { issuer?: unknown } | null
  return typeof said?.issuer === 'string' ? said.issuer : undefined
}

/**
 * What the It this machine asks says at its door: the later forms of a call it takes (of
 * `TAKES`), of which an It of an earlier version names none, and the time by its own clock as it
 * answered, where it says that. Nothing when it could not be asked.
 */
export async function backendDoor(): Promise<{ takes: string[]; now?: number } | undefined> {
  const said = (await direct(`${backend().site}/cli/config`, { signal: within(15_000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)) as { issuer?: unknown; takes?: unknown; now?: unknown } | null
  if (typeof said?.issuer !== 'string') return undefined
  const takes = Array.isArray(said.takes) ? said.takes.filter((t): t is string => typeof t === 'string') : []
  return { takes, ...(typeof said.now === 'number' && Number.isFinite(said.now) ? { now: said.now } : {}) }
}

/**
 * Whether the It this machine asks takes a later form of a call (one of `TAKES`), as it says at
 * its door. False only on its own word that it does not: an It of an earlier version names none
 * there. Nothing when it could not be asked.
 */
export async function backendTakes(form: string): Promise<boolean | undefined> {
  return (await backendDoor())?.takes.includes(form)
}

/** What a machine is told when It does not take it for one of the person's machines any more, with how it becomes one again. */
export const notKnown = (m: Pick<Machine, 'at'>) =>
  new Problem(
    'It does not know this machine any more: it was revoked on the site, or everything It held was erased there.',
    'unauthenticated',
    m.at ? 'Run `it logout`, then join again with `it login`.' : 'Run `it setup` to enrol it again.',
  )

/**
 * A token the backend believes for five minutes. The machine gets one by signing a statement
 * with its key: which machine, for which address, when, and a number used once. The address is
 * the one the backend signs under, which on the machine It runs on is where it is reached.
 * Tokens are kept until just before they run out, so a burst of commands shares one.
 *
 * A refusal is told by the reason It gives with it. Only `revoked` and `unknown` are It's word
 * that this machine is not one of its machines any more, and fail as `notKnown`, marked `gone`.
 * A proof that does not verify under the address It signs under now fails as unauthenticated
 * too, for the key, and is not marked. Every other refusal is trouble that says nothing of the
 * machine: a clock that is wrong, a proof that was unlucky, a door that could not be asked
 * which address It signs under, and a refusal with no reason this program knows.
 *
 * `ending` is a signal of whatever the token is for. Once it is aborted nothing more is asked
 * and nothing more is waited for, and this fails with what the signal was aborted with.
 */
export async function token(
  force = false,
  ending?: AbortSignal,
  /** What has been tried once already for this token, and how often the backend has had trouble answering. */
  tried: { proof?: boolean; issuer?: boolean; troubles?: number } = {},
): Promise<string> {
  ending?.throwIfAborted()
  const m = machine()
  const b = backend()
  const cached = readJson<{ token: string; exp: number; machine: string; site: string }>(inHome('token.json'))
  if (!force && cached && cached.machine === m.id && cached.site === b.site && cached.exp - Date.now() / 1000 > 45) return cached.token
  const proof = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256' })
    .setIssuer(m.id)
    .setAudience(`${m.issuer ?? b.site}/bridge/token`)
    .setIssuedAt()
    .setJti(crypto.randomUUID())
    .sign(await importJWK(m.key, 'ES256'))
  const r = await direct(`${b.site}/bridge/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ machine: m.id, proof }),
    signal: within(TOKEN_WAIT_MS, ending),
  }).catch(async (err) => {
    ending?.throwIfAborted()
    // Given up on after waiting, which a connection that was refused never is: something took it and did not answer
    if ((err as Error)?.name === 'TimeoutError') throw silent(b.site)
    throw (await keptFromIt(err)) ? shutIn() : unreachable(b.site)
  })
  if (r.status === 401) {
    const why = ((await r.json().catch(() => null)) ?? {}) as { reason?: unknown; now?: unknown }
    // A proof made at the wrong time looks like being revoked unless the two are told apart
    if (why.reason === 'clock') {
      const off = typeof why.now === 'number' ? Math.round(Date.now() / 1000 - why.now) : null
      throw new Problem(
        `This machine's clock is wrong${off === null ? '' : ` by about ${Math.abs(off)} seconds`}, so It cannot tell that its requests are fresh.`,
        'clock',
        'Set the clock, then try again.',
      )
    }
    // A proof that was merely unlucky (it took too long on its way, or its number was taken)
    // says nothing about the machine: another is made, once, and after that it is trouble, not
    // being turned away.
    if (why.reason === 'proof') {
      if (!tried.proof) return token(true, ending, { ...tried, proof: true })
      throw new Problem('It would not take this machine’s proof just now. Try again in a moment.', 'unavailable')
    }
    // A proof is made out to the address the backend signs under. A machine that joined keeps
    // that address from when it joined, and it has the backend's port in it: an It that has
    // since been given another port to count from signs under another address, and takes a
    // proof made out to the old one for no proof of this machine's. So the address is read
    // again at the door, and where it is another one, it is kept and the proof made again, once.
    if (why.reason === 'signature') {
      if (m.issuer !== undefined && !tried.issuer) {
        const signsUnder = await issuerAt(b.site, ending)
        ending?.throwIfAborted()
        // The door could not be asked, so whether It signs under another address now is not
        // known: the proof may only have been made out to the old one, which says nothing of
        // this machine's key. That is trouble to be asked about again, and no refusal of the machine.
        if (signsUnder === undefined)
          throw new Problem(
            'It did not take this machine’s proof of who it is, and could not be asked which address it signs under now. Try again in a moment.',
            'unavailable',
          )
        if (signsUnder !== m.issuer) {
          keepMachine({ ...m, issuer: signsUnder })
          return token(true, ending, { ...tried, issuer: true })
        }
      }
      throw new Problem(
        'It did not take this machine’s proof of who it is: the key this machine holds is not the one It has for it.',
        'unauthenticated',
        m.at ? 'Run `it logout --force`, then join again with `it login`.' : 'Run `it setup` to enrol it again.',
      )
    }
    // It's own word that this machine is not one of its machines: it was revoked, or It holds
    // no record of it, as after everything was erased. Only this is taken for that, and marked so.
    if (why.reason === 'revoked' || why.reason === 'unknown') {
      const gone = notKnown(m)
      gone.gone = true
      throw gone
    }
    // Refused with nothing that can be read, with no reason, or with one this program does not
    // know, as something between this machine and It may answer, or a later It: that says
    // nothing of whether the machine was revoked, and is not taken for it
    throw new Problem('It refused this machine’s proof of who it is, and did not say why in words this program knows. Try again in a moment.', 'refused')
  }
  if (r.status === 429) throw new Problem('Too many requests from this machine. Try again in a moment.', 'rate_limited')
  // Trouble on the backend's side, not a refusal: a burst of commands all asking for a token at
  // the same instant can trip over each other there. Asked again, a moment later, a few times,
  // and after that said as trouble that will pass, not as an error of the caller's.
  if (r.status >= 500) {
    const troubles = tried.troubles ?? 0
    if (troubles < 3) {
      await waited(150 + Math.random() * 400 * (troubles + 1), ending)
      return token(force, ending, { ...tried, troubles: troubles + 1 })
    }
    throw new Problem('It could not check this machine’s proof of who it is just now. Try again in a moment.', 'unavailable')
  }
  if (!r.ok)
    throw doorRefusal(await r.text().catch(() => ''), b.site) ?? new Problem(`It would not check this machine’s proof of who it is (${r.status}).`, 'error')
  const body = (await r.json().catch(() => null)) as { token?: unknown; expires_in?: unknown } | null
  if (typeof body?.token !== 'string' || typeof body.expires_in !== 'number')
    throw new Problem('It answered this machine’s proof with something that is no token.', 'error')
  // Kept so a burst of commands shares one token. Inside a harness's sandbox the folder may be
  // read-only, and then the token is simply used once.
  try {
    writePrivate(inHome('token.json'), { token: body.token, exp: Math.floor(Date.now() / 1000) + body.expires_in, machine: m.id, site: b.site })
  } catch {}
  return body.token
}

/** Turns a refusal from the backend into a Problem with its code. */
export async function translate(err: unknown): Promise<never> {
  if (err instanceof Problem) throw err
  if (err instanceof ConvexError) {
    const data = (typeof err.data === 'string' ? JSON.parse(err.data) : err.data) as {
      code?: string
      message?: string
      noSuchDisplay?: boolean
      anothers?: boolean
      notSent?: string
      sharedName?: boolean
      settled?: boolean
    }
    // A display that was named and takes nothing now is refused with why, which is the code: `not_paired`, `agents_off` or `nowhere`
    const why = typeof data.notSent === 'string' && /^[a-z_]{1,20}$/.test(data.notSent) ? data.notSent : undefined
    const refused = new Problem(
      data.message ?? 'Refused.',
      data.noSuchDisplay ? 'no_such_display' : data.anothers ? 'anothers' : data.sharedName ? 'shared_name' : (why ?? data.code ?? 'error'),
    )
    if (data.settled === true) refused.settled = true
    throw refused
  }
  const text = String((err as Error)?.message ?? err)
  if (clashed(err) || turnedAway(err)) throw new Problem('It is busy just now. Try again in a moment.', 'unavailable')
  let tried = 'the address it was given'
  try {
    tried = backend().api
  } catch {}
  // The door of the It this machine joined would not pass the call on
  const atDoor = doorRefusal(text, tried)
  if (atDoor) throw atDoor
  // Given up on after waiting: unlike a refusal, this does not say whether it went through
  if ((err as Error)?.name === 'TimeoutError' || (err as Error)?.name === 'AbortError')
    throw new Problem('It did not answer in time, so whether that went through is not known.', 'timeout', 'Check with `it list` before doing it again.')
  // The system would not let the connection be opened, which says nothing of whether It runs
  if (await keptFromIt(err)) throw shutIn()
  // Nothing answered at all, which is told by the system's code for it and not by the error's words
  if (notReached(err)) throw unreachable(tried)
  // What the backend says of a request it could not read is a sentence inside JSON: the sentence is what is said
  const first = text.split('\n')[0]!
  let sentence: unknown
  try {
    sentence = (JSON.parse(first) as { message?: unknown } | null)?.message
  } catch {}
  throw new Problem((typeof sentence === 'string' && sentence ? sentence : first).slice(0, 300), 'error')
}

/**
 * Whether It took the token this machine had kept for one of another time: not good yet, or good
 * no more. So it is where It's clock was set in the minutes the token was kept for. One that is
 * made now is good now.
 */
const outOfTime = (err: unknown): boolean => /Token (?:will be valid in|expired) \d/.test(String((err as Error)?.message ?? err))

// Two calls that touched the same record at the same instant (a burst of commands counted
// against one limit, say): the backend gives up on one of them, having done nothing for it. So
// it is simply asked again, a moment later, a few times.
export const clashed = (err: unknown): boolean => /changed while this mutation was being run/.test(String((err as Error)?.message ?? err))
/**
 * The backend is run so that it keeps from its callers why a call failed, unless its own code
 * refused it: it says "Server Error" and no more. A clash may arrive looking like that. For a
 * single transaction it is safe to ask again whatever the reason was: one that failed did nothing.
 */
export const unexplained = (err: unknown): boolean => !(err instanceof ConvexError) && /\] Server Error\s*$/.test(String((err as Error)?.message ?? err).trim())
export async function overClashes<T>(
  run: () => Promise<T>,
  pause: (n: number) => Promise<unknown> = (n) => new Promise((r) => setTimeout(r, 100 + Math.random() * 300 * n)),
): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await run()
    } catch (err) {
      if (!(clashed(err) || unexplained(err)) || n > 3) throw err
      await pause(n)
    }
  }
}

/**
 * The backend turned a call away because it had more to run, or more to write down, than it
 * could get to in time. Nothing of the call was done. The backend's functions know the same
 * sentences (convex/lib/clash.ts).
 */
export const turnedAway = (err: unknown): boolean =>
  /Too many concurrent (requests|commits) in a short period of time/.test(String((err as Error)?.message ?? err))
/** For how long a call that keeps being turned away is asked again. A machine that is busy may be so for some seconds, so this is a time and not a number of tries. */
const TURNED_AWAY_MS = 15_000
/** Makes one call, and makes it again while the backend turns it away, for as long as that. */
export async function overBusy<T>(
  run: () => Promise<T>,
  pause: (ms: number) => Promise<unknown> = waited,
  now: () => number = () => performance.now(),
): Promise<T> {
  const until = now() + TURNED_AWAY_MS
  for (let n = 1; ; n++) {
    try {
      return await run()
    } catch (err) {
      // A little longer each time, up to about a second, and never the same for two callers
      const wait = 100 + Math.random() * Math.min(200 * n, 1000)
      if (!turnedAway(err) || now() + wait >= until) throw err
      await pause(wait)
    }
  }
}

/** One call to the backend as this machine. A token that has just expired is replaced once. */
export async function call<T = any>(kind: 'query' | 'mutation' | 'action', fn: unknown, args: Record<string, unknown> = {}, ending?: AbortSignal): Promise<T> {
  const attempt = async (force: boolean): Promise<T> => {
    ending?.throwIfAborted()
    // No call may hang for ever: a laptop that woke on another network would otherwise wait
    // minutes. An action does more than a query does (checking a whole upload, say) and is given longer.
    const limit = kind === 'action' ? 90_000 : 20_000
    const client = new ConvexHttpClient(backend().api, {
      fetch: (input, init) => direct(input, { ...init, signal: within(limit, ending) }),
      // What the backend's functions write down is not this program's to print: a backend may
      // send it along with each answer, and printed it would land in what an agent reads
      logger: false,
    })
    client.setAuth(await token(force, ending))
    ending?.throwIfAborted()
    return (client as any)[kind](fn, args) as Promise<T>
  }
  // Only what is one transaction is asked again after a clash: nothing of it was done. An action
  // is several steps, some of which may have been, and it asks again for its own steps itself.
  // A query does nothing, and is asked again as well where the backend was too busy to run it.
  const once = (force: boolean) => {
    if (kind === 'action') return attempt(force)
    return overBusy(
      () => (kind === 'mutation' ? overClashes(() => attempt(force)) : attempt(force)),
      (ms) => waited(ms, ending),
    )
  }
  try {
    return await once(false)
  } catch (err) {
    const data = err instanceof ConvexError ? ((typeof err.data === 'string' ? JSON.parse(err.data) : err.data) as { code?: string }) : null
    // Refused before anything was run, so that asking again does nothing twice
    if (data?.code === 'unauthenticated' || outOfTime(err)) return once(true).catch(translate)
    return translate(err)
  }
}

/**
 * A live connection, for watching. The caller closes it. `onNotKnown` is called if It refuses
 * this machine as nobody, with the refusal, which says whether that was It's own word that the
 * machine is not one of its machines any more (`gone`); anything else that goes wrong fetching
 * a token (no network yet, a busy backend, a refusal that gives no reason) is waited out here,
 * because the connection gives up for good if it is ever told there is no token.
 *
 * Closing the connection ends all of that with it: a token that is being asked for is given up
 * on, a wait before the next try is over, and nothing is asked again.
 */
export function live(onNotKnown?: (why: Problem) => void, onTrouble?: (err: unknown) => void): ConvexClient {
  // What the backend's functions write down is theirs to keep: a backend may send it along
  // with each answer, and it is not printed here
  const client = new ConvexClient(backend().api, { logger: false, webSocketConstructor: directWebSocket() })
  const closed = new AbortController()
  client.setAuth(async ({ forceRefreshToken }) => {
    for (let attempt = 0; !closed.signal.aborted; attempt++) {
      try {
        return await token(forceRefreshToken, closed.signal)
      } catch (err) {
        if (closed.signal.aborted) break
        if (err instanceof Problem && err.code === 'unauthenticated') {
          onNotKnown?.(err)
          return null
        }
        onTrouble?.(err)
        await waited(Math.min(1000 * 2 ** attempt, 30_000), closed.signal)
      }
    }
    return null
  })
  const close = client.close.bind(client)
  client.close = () => {
    closed.abort()
    return close()
  }
  return client
}

/**
 * Where a person keeps each harness's settings, when it is not the usual place. These are kept
 * for every command run on a harness, and written into the background service's definition, so
 * that the connector looks in the same place as the shell that ran `it setup`.
 */
export const PROFILE_VARS = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'HERMES_HOME',
  'OPENCLAW_HOME',
  'OPENCLAW_STATE_DIR',
  'OPENCLAW_CONFIG_PATH',
  'PI_CODING_AGENT_DIR',
  'XDG_CONFIG_HOME',
] as const

/**
 * The environment a harness's own command is run with. This program may itself be running
 * inside an agent's session, and what marks that session must not leak into a command meant
 * for another. Where the person keeps a harness's settings is theirs to say, and is kept.
 */
/** What `it status` says where a proxy in its environment would keep Claude Code's add-on from asking anything. */
export const PROXIED =
  'Claude Code: this environment names a proxy (HTTP_PROXY, HTTPS_PROXY or ALL_PROXY), and NO_PROXY does not name 127.0.0.1. A Claude Code started with it gets no clicks by itself, since It’s add-on asks It nothing rather than ask through a proxy. Add 127.0.0.1 to NO_PROXY where Claude Code is started, and start it again.'
/**
 * Whether Claude Code, started with this environment, would send what It's add-on asks of a
 * port on this machine through a proxy, by the rule the add-on itself goes by (`proxied` in
 * `addons/claude-code/it-bridge/hooks/register.js`): a proxy is named in any of six variables, and
 * neither list of addresses to reach directly names `127.0.0.1` or `*`, where both are given.
 * The add-on then asks nothing, so as not to show a proxy which conversation is asked about.
 */
export function proxiedForClaude(env: NodeJS.ProcessEnv): boolean {
  const named = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'].some((name) => env[name])
  const direct = [env.NO_PROXY, env.no_proxy].filter((list): list is string => Boolean(list))
  const spared = direct.length > 0 && direct.every((list) => list.split(',').some((entry) => ['127.0.0.1', '*'].includes(entry.trim())))
  return named && !spared
}

export function harnessEnv(): NodeJS.ProcessEnv {
  const keep = new Set<string>(PROFILE_VARS)
  const own = Object.fromEntries(Object.entries(process.env).filter(([k]) => keep.has(k) || !/^(CLAUDE|CODEX_)/.test(k)))
  // And what the person's shell has that this program was not started with, where it was asked.
  // An app this program starts, as a conversation It reopens, runs `it` by its name alone. What
  // marks a conversation is taken out of both: a shell started from inside an agent's
  // conversation has that conversation's marks as well.
  return itFirst(withoutMarks({ ...own, ...fromShell }))
}

/**
 * What says, in a command's environment, which conversation the command runs in, or which run or
 * workspace of It's it belongs to: each agent app's own mark (`OWN_MARKS`), the pair It's add-ons
 * write, Pi's add-on's note, Hermes's word that it answers one question and ends, a reopened run's
 * name, and the three that bind a workspace It started (`WORKSPACE_VARS`). This program may itself
 * be running inside a conversation, or inside a run It started, and an app it starts is a
 * conversation of its own: with any of these in its environment, the `it` its agent runs would
 * act for the conversation this program was started from, or bind a workspace to the wrong one.
 * And Electron's switch that has a program of its run as Node, which T3 Code's server is started
 * with, and which would have any Electron app an agent starts do the same.
 */
export const SESSION_MARKS: readonly string[] = [
  'CODEX_THREAD_ID',
  'OPENCLAW_SESSION_ID',
  'HERMES_SESSION_ID',
  'HERMES_SINGLE_QUERY_SESSION',
  'OPENCODE_SESSION_ID',
  'PI_SESSION_ID',
  'CLAUDE_CODE_SESSION_ID',
  'IT_HARNESS',
  'IT_SESSION',
  'IT_PI_SESSION',
  'IT_RUN',
  'IT_WORKSPACE',
  'IT_WORKSPACE_FOR',
  'IT_WORKSPACE_SESSION',
  'ELECTRON_RUN_AS_NODE',
]
/** An environment without any of `SESSION_MARKS`, however its names are written on Windows, where a variable's name is the same in any capitals. */
export function withoutMarks(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const marks = new Set(SESSION_MARKS)
  return Object.fromEntries(Object.entries(env).filter(([k]) => !marks.has(platform === 'win32' ? k.toUpperCase() : k)))
}

/**
 * The same environment with It's own folder of programs first on its PATH, once. That folder
 * holds the installed program, or the launcher that setup writes for the program that set It
 * up, so the `it` an app started with this environment finds by name is the It that started
 * it. Nothing else is changed: the PATH keeps the name it is spelled with (Windows spells it
 * `Path`, and keeps both where both are given), and every other folder stays where it was.
 * Where this program was started from a shell that was opened before It was installed, as when
 * an agent installs It and sets it up in one conversation, that shell's PATH does not have the
 * folder, and neither does anything this program then starts unless it is put there here.
 */
export function itFirst(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, bin: string = inHome('bin')): NodeJS.ProcessEnv {
  const windows = platform === 'win32'
  const sep = windows ? ';' : ':'
  // One folder however its PATH spells it: with a separator after it, and on Windows with
  // either slash and in any capitals
  const plain = (dir: string) => (windows ? dir.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() : dir.replace(/\/+$/, ''))
  const ours = plain(bin)
  const names = Object.keys(env).filter((k) => (windows ? k.toUpperCase() === 'PATH' : k === 'PATH'))
  const out = { ...env }
  for (const name of names.length ? names : ['PATH']) {
    const now = out[name] ?? ''
    // An empty PATH gains no empty folder after It's, which a shell reads as wherever it stands
    out[name] = now === '' ? bin : [bin, ...now.split(sep).filter((dir) => dir === '' || plain(dir) !== ours)].join(sep)
  }
  return out
}

/** What the person's shell adds for the apps this program runs (see `shell-env`). Nothing until it has been asked. */
let fromShell: NodeJS.ProcessEnv = {}
let shellAskedAt = 0
let shellAsking: Promise<void> | null = null
let shellIsAsked = false
/**
 * Has the person's shell asked for what it gives a program, now and from time to time, for the
 * apps this program runs. Only the background service does this: started by the system, it has
 * none of what a person exports in their shell's files, and an app that takes its key from
 * there would fail when reopened. A program started from a terminal has it all already.
 */
export function askShell(said?: (line: string) => void): void {
  // Someone whose shell's files are not to be run by a service says so, and the apps then get what the service has
  if (/^(0|off|false|no)$/i.test((process.env.IT_SHELL_ENV ?? '').trim())) return
  shellIsAsked = true
  void shellLearned().then(() => {
    const n = Object.keys(fromShell).length
    said?.(
      shellAskedAt && n
        ? `agent apps that It reopens are given ${n} setting${n === 1 ? '' : 's'} of your shell that the background service was started without`
        : 'agent apps that It reopens are given the environment the background service was started with',
    )
  })
}
/**
 * An app that this program ran has ended badly, and what it lacked may be something the person
 * has since put in their shell's files: the shell is asked again before the next app is run.
 */
export function shellMayHaveChanged(): void {
  shellAskedAt = 0
}
/**
 * Resolves once the shell has been asked, where it is asked at all. What was learned more than
 * a few minutes ago is asked for again without being waited for, so that a key someone adds to
 * their shell's files is there the next time, and no reopening waits for a shell twice.
 */
export function shellLearned(maxAgeMs = 5 * 60_000): Promise<void> {
  if (!shellIsAsked) return Promise.resolve()
  if (!shellAsking && (!shellAskedAt || Date.now() - shellAskedAt > maxAgeMs))
    shellAsking = shellEnv()
      .then((found) => {
        if (found) fromShell = added(process.env, found)
        shellAskedAt = Date.now()
      })
      .catch(() => {
        shellAskedAt = Date.now()
      })
      .finally(() => {
        shellAsking = null
      })
  return shellAskedAt ? Promise.resolve() : (shellAsking ?? Promise.resolve())
}

// ---------- which conversation is asking ----------

// The variable each app sets, by itself, for the commands its agent runs. In the order they are
// guessed in when nothing better is known, which puts Claude Code last (see `sessionAsked`).
const OWN_MARKS: [string, Harness][] = [
  ['CODEX_THREAD_ID', 'codex'],
  ['OPENCLAW_SESSION_ID', 'openclaw'],
  ['HERMES_SESSION_ID', 'hermes'],
  ['OPENCODE_SESSION_ID', 'opencode'],
  ['PI_SESSION_ID', 'pi'],
  ['CLAUDE_CODE_SESSION_ID', 'claude-code'],
]
/** Each agent app's name as a person knows it. */
export const APP_NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  openclaw: 'OpenClaw',
  hermes: 'Hermes',
  opencode: 'OpenCode',
  pi: 'Pi',
}

/** The conversation a command is taken to be in, and how far that is known. */
export interface Asking {
  session: { harness: string; id: string }
  /**
   * The other apps whose marks were on the command too, when which of them ran it could not be
   * seen and the conversation is therefore a choice among them. Empty when it is known.
   */
  unsettled: string[]
}

/**
 * The agent session a command is running inside, if the harness tells us.
 *
 * Each app marks the commands its agent runs. Claude Code, Codex, Pi and Hermes set a variable
 * of their own. It's add-ons for Claude Code, OpenCode and OpenClaw set the pair IT_HARNESS and
 * IT_SESSION, and so may a person or a script that wants to say which conversation it is. A
 * command also inherits every mark that was already in the environment of the app that ran it.
 * So when one app is started from inside another, the command carries the marks of both, and
 * they are the same marks whichever of the two is the inner one. What is believed, in order:
 *
 *  1. Only one app's marks are there: that app. For Claude Code its own variable is believed
 *     over the pair, because after the person resumes another conversation the add-on's note is
 *     a moment behind, and a page made in that moment would belong to the conversation just
 *     left. For any other app the pair is believed over the app's variable: nothing writes such
 *     a pair but someone who means it.
 *  2. Two apps' marks are there: the app whose process is nearest above this command. The inner
 *     app is the one that ran the command, so its process stands between the command and the
 *     outer app's. Nothing else tells the two ways round apart, and it is looked up only now.
 *     One thing is believed over it: a pair that names an app other than Claude Code, when that
 *     app is nowhere above. Someone set it by hand, or its app runs under a name that is not
 *     known. Claude Code's pair gets no such standing, because it is inherited by every app
 *     that is started from inside a Claude Code conversation, however far from it.
 *  3. None of the marked apps can be seen above (it is not looked up on Windows, and a sandbox
 *     can hide the processes above): the pair, whichever app it names, because an add-on writes
 *     it afresh for each command its own agent runs and an app's own variable is only ever
 *     inherited. With no pair, another app's variable before Claude Code's. This is a choice
 *     and not knowledge. It is wrong for an app without such an add-on that was started from
 *     inside one that has it.
 *
 * Wherever the pair is believed over what was seen above, or nothing was seen, the answer says
 * which other apps' marks were there, so that whoever ran the command can be told.
 */
export function sessionAsked(
  e: NodeJS.ProcessEnv = process.env,
  /** The agent apps this command was started from, the nearest first: given by the tests. */
  above: () => readonly string[] = agentAppsAbove,
): Asking | undefined {
  // Every app whose mark is there, with the conversation it names, in the order of the guess
  const marked = new Map<string, string>()
  const pair = e.IT_HARNESS && e.IT_SESSION ? { harness: e.IT_HARNESS, id: e.IT_SESSION } : undefined
  if (pair && pair.harness !== 'claude-code') marked.set(pair.harness, pair.id)
  for (const [name, harness] of OWN_MARKS) if (e[name] && !marked.has(harness)) marked.set(harness, e[name])
  if (pair && !marked.has(pair.harness)) marked.set(pair.harness, pair.id)
  if (marked.size === 0) return undefined
  const as = (harness: string, known: boolean): Asking => ({
    session: { harness, id: marked.get(harness)! },
    unsettled: known ? [] : [...marked.keys()].filter((other) => other !== harness),
  })
  if (marked.size === 1) return as(marked.keys().next().value!, true)
  const apps = above()
  const nearest = apps.find((app) => marked.has(app))
  if (!nearest) return as(pair?.harness ?? marked.keys().next().value!, false)
  if (pair && pair.harness !== 'claude-code' && !apps.includes(pair.harness)) return as(pair.harness, false)
  return as(nearest, true)
}

/** The pattern of a workspace's id, as the backend makes one. */
export { WORKSPACE_ID }
/**
 * The variables an agent app that It starts for a workspace is given: the workspace's id, the app
 * It started, and, where It chose the conversation's id itself (Claude Code's), that id. The `it`
 * command the agent runs reads them (`workspaceAsked`), and binds the workspace to its own
 * conversation only where they say that this conversation is the one It started.
 */
export const WORKSPACE_VARS = { id: 'IT_WORKSPACE', app: 'IT_WORKSPACE_FOR', session: 'IT_WORKSPACE_SESSION' } as const

/** A workspace It started, and the conversation an `it` command runs in, which the command tells It is the workspace's. */
export interface Binding {
  workspace: string
  conversation: { harness: string; id: string }
}

/**
 * The workspace this command's conversation was started for, with the conversation, or nothing.
 * An app It starts for a workspace hands the variables It gave it to everything it starts, so
 * they reach commands of other conversations too: of a helper the agent starts, and of another
 * agent app started from inside this one, which runs a conversation of its own and must not take
 * the workspace. So the workspace is given with the conversation only where all of this holds:
 *
 * - its id has the shape a workspace's id has, and the app It started is named;
 * - the conversation the command runs in is known (`sessionAsked`), and is not a choice among
 *   the marks of several apps;
 * - it is a conversation of the app It started: a different app started from inside it is not;
 * - and where It chose the conversation's id itself, it is that very conversation: a second
 *   conversation of the same app, started from inside the first, has an id of its own.
 *
 * Where It could not choose the id (every app but Claude Code), a second conversation of the
 * same app started inside the first one can still be taken for it, if it runs `it` before the
 * first one ever does: the backend binds a workspace once, to the first conversation that says it
 * is the workspace's, and refuses every other.
 */
export function workspaceAsked(e: NodeJS.ProcessEnv = process.env, ...given: [asked?: Asking | undefined]): Binding | undefined {
  const workspace = e[WORKSPACE_VARS.id]
  const app = e[WORKSPACE_VARS.app]
  if (!workspace || !WORKSPACE_ID.test(workspace) || !app) return undefined
  // Which conversation this is, asked only of a command that names a workspace: every command asks this, and most name none
  const asked = given.length ? given[0] : sessionAsked(e)
  if (!asked || asked.unsettled.length > 0 || asked.session.harness !== app) return undefined
  const chosen = e[WORKSPACE_VARS.session]
  if (chosen && chosen !== asked.session.id) return undefined
  return { workspace, conversation: { harness: asked.session.harness, id: asked.session.id } }
}

/**
 * Whether Codex may be the agent app that ran this command: the app whose conversation it was
 * taken to be in, or one whose mark was on it too where which app ran it could not be told.
 * What is said to an agent in Codex alone is withheld only where another app is known to have
 * run the command, as one started from inside a Codex conversation, which carries Codex's mark.
 */
export function codexMayAsk(asked: Asking | undefined): boolean {
  return asked !== undefined && (asked.session.harness === 'codex' || asked.unsettled.includes('codex'))
}

/**
 * Whether It's add-on runs in the Claude Code conversation this command was started from.
 * Claude Code says which conversation a command is run in with CLAUDE_CODE_SESSION_ID, and
 * It's add-on, once it runs there, sets IT_HARNESS and IT_SESSION for the conversation's
 * commands, as the first thing it does when it asks the connector for clicks. Undefined where
 * the command was not started from a Claude Code conversation.
 */
export function claudeAddonHere(e: NodeJS.ProcessEnv = process.env): boolean | undefined {
  if (!e.CLAUDE_CODE_SESSION_ID) return undefined
  return e.IT_HARNESS === 'claude-code' && Boolean(e.IT_SESSION)
}

/**
 * Whether It's add-on runs in the Pi conversation this command was started from. Pi says which
 * conversation a command is run in with PI_SESSION_ID, and It's add-on, once it runs there,
 * names the same conversation in IT_PI_SESSION, which Pi passes on to the commands its agent
 * runs. A conversation that was open before the add-on was installed has not loaded it, and
 * names none. Undefined where the command was not started from a Pi conversation.
 */
export function piAddonHere(e: NodeJS.ProcessEnv = process.env): boolean | undefined {
  if (!e.PI_SESSION_ID) return undefined
  return e.IT_PI_SESSION === e.PI_SESSION_ID
}

/** Whether It's add-on runs in the conversation this command was started from, where its app lets that be told (`claudeAddonHere`, `piAddonHere`). */
export function addonHere(harness: string, e: NodeJS.ProcessEnv = process.env): boolean | undefined {
  return harness === 'claude-code' ? claudeAddonHere(e) : harness === 'pi' ? piAddonHere(e) : undefined
}

/** The agent session a command is running inside, as `sessionAsked` finds it. */
export function currentSession(
  e: NodeJS.ProcessEnv = process.env,
  above: () => readonly string[] = agentAppsAbove,
): { harness: string; id: string } | undefined {
  return sessionAsked(e, above)?.session
}

/**
 * What a command says beside its result when the conversation it acted for was a choice among
 * several: which one was chosen (`did` begins that sentence), which other apps had marked the
 * command, and what to do if the choice is wrong (`otherwise`). Nothing when the conversation
 * is known.
 */
export function sessionNote(asked: Asking | undefined, did: string, otherwise: string): string | undefined {
  if (!asked?.unsettled.length) return undefined
  const name = (harness: string) => (Object.hasOwn(APP_NAMES, harness) ? APP_NAMES[harness]! : harness)
  const others = asked.unsettled.map(name)
  const listed = others.length > 1 ? `${others.slice(0, -1).join(', ')} and ${others.at(-1)}` : others[0]
  return `${did} the ${name(asked.session.harness)} conversation ${asked.session.id}. This command also carried the marks of ${listed}, and which of them ran it could not be told. If that is not the conversation you are in, ${otherwise}`
}

/**
 * Takes whole tables out of a TOML file's text: each from its header to the next header, with
 * whatever settings, comments and blank lines stand in it. Taking a header alone would leave
 * its settings to fall into the table before it, which may then say one thing twice and be no
 * TOML at all. Comments and blank lines that stand directly before the next table are taken to
 * introduce that one, and stay with it where it stays.
 */
export function withoutTables(text: string, owned: (header: string) => boolean): string {
  const out: string[] = []
  let dropping = false
  let held: string[] = []
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) {
      dropping = owned(line.trim())
      if (!dropping) out.push(...held, line)
      held = []
    } else if (!dropping) out.push(line)
    else if (/^\s*(#.*)?\r?$/.test(line)) held.push(line)
    else held = []
  }
  // The file ended in a table that is going: it still ends with the end of a line, if it did
  if (dropping && text.endsWith('\n') && out.at(-1) !== '') out.push('')
  return out.join('\n')
}

/**
 * What a person pasted, read for the address of an It and the invite to join it with: the
 * line its site gives under Machines, "Add a machine", whole or in part, in whichever of its
 * forms. Nothing where either is not there.
 */
export function joinLine(pasted: string): { url: string; code: string } | undefined {
  // An address in quotation marks is one in brackets, which a shell would otherwise read as more than they are.
  // The address the install script comes from is never the address of an It, in the line It gives or in an older one
  const url =
    /--url[\s=]+["']?(https?:\/\/[^\s"']+)["']?/.exec(pasted)?.[1] ?? /(?:^|\s)["']?(https?:\/\/(?!itcan\.do|github\.com\/)[^\s"']+)["']?/.exec(pasted)?.[1]
  const code = /--code[\s=]+["']?([A-Za-z0-9_-]{6,64})["']?/.exec(pasted)?.[1] ?? /(?:^|\s)([A-Za-z0-9]{16,64})\s*$/.exec(pasted.trim())?.[1]
  return url && code ? { url, code } : undefined
}

/** How long a step of a start may take before it is written in the log, by its name and how many milliseconds it took. */
export const SLOW_MS = 3000
/**
 * Writes in the log how long a step took, where it took longer than `SLOW_MS`: its name and a
 * count of milliseconds, and nothing else. A machine whose start is slow then says where the
 * time went, as on a Windows runner, which nobody working on It can watch.
 */
export function tookSaid(say: (line: string) => void, name: string, since: number): void {
  const ms = Math.round(performance.now() - since)
  if (ms > SLOW_MS) say(`timing: ${name} ${ms}ms`)
}
/**
 * Writes in the log each time this program could do nothing for longer than `SLOW_MS`, as where
 * something it ran held it up without letting anything else run, with how many milliseconds:
 * nothing it answers, a connector's add-ons and `it status` among them, is answered meanwhile.
 * Stopped with what it returns.
 */
export function stallsSaid(say: (line: string) => void, name: string): () => void {
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    const late = Math.round(now - last - 1000)
    if (late > SLOW_MS) say(`timing: ${name}_held ${late}ms`)
    last = now
  }, 1000)
  timer.unref?.()
  return () => clearInterval(timer)
}
