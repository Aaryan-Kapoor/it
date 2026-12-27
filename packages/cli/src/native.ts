// It is two programs, and every word it can be given is one of the two's to do:
//
//   it        the native one (packages/it), which is what everything outside It names
//   it-full   this one, beside it, for what looks after the installation and the agent apps
//
// What is released, installed and updated is one file for each system, this one, with the native
// one inside it. An install script or an update puts it at `it`, as it always was. So there is one
// rule, and it is all of the laying out there is: a program of this kind that finds itself at `it`
// gives that name to the one it carries, stays beside it as `it-full`, and starts over as `it` with
// the words it was given. Whatever is asked of it first does that, and nobody has to know.
//
// Where that cannot be, as in a folder that may not be written in or under any other name, this
// program does what is its own, and has the one it carries do the rest from where nobody else can
// change it (`written`). No word is in both, so neither ever hands back what the other gave it.
//
// Everything here is done before the rest of the program is loaded.
import { type ChildProcess, type SpawnOptions, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, linkSync, lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { FIRST_WORDS, NATIVE_COMMANDS } from '@it/protocol'
import { home } from './home'
import { address, FULL, IT, installationHome, itself, LOOKS_AFTER, placeOf, WHOLE_LEAST } from './installation-home'
import { NATIVE } from './native.generated'
import { keepToOwner } from './owner'
import { Problem } from './problem'
import type { Ffi } from './win32'
import { commandLineWords, ownCommandLine } from './windows-args'

const windows = process.platform === 'win32'
const native = () => gunzipSync(Buffer.from(NATIVE!, 'base64'))
const seen = (file: string) => lstatSync(file, { bigint: true, throwIfNoEntry: false })
const laidOut = (it: string): boolean => (seen(it)?.size ?? 0n) < WHOLE_LEAST

const AGAIN = 'Run the install line again, as https://itcan.do says.'

/**
 * Starts over as the native program where the command is its own, or where this program is at its
 * place. Comes back only where it is this one's to do. As a script it is at no place, and has no
 * file of its own that the other could start it by.
 */
export async function startOver(command = '', program = process.execPath, first = process.argv0): Promise<void> {
  let own = NATIVE === null ? undefined : placeOf(program)
  const named = () => own && path.basename(own).toLowerCase()
  // The other half of the service, which the native one starts: it goes on as it is, whatever its name
  if (first === FIRST_WORDS.tend) return void (own && named() === FULL && settle(own))
  if (first === FIRST_WORDS.handed) {
    if (own && named() === FULL && LOOKS_AFTER.includes(command)) settle(own)
    if (!(NATIVE_COMMANDS as readonly string[]).includes(command)) return
    // It would go round for ever
    throw new Problem(`The two programs of It on this computer do not agree on whose \`${command}\` is.`, 'upgrade_program', AGAIN)
  }
  // The name by itself says nothing of who started this: a Mac says `it-full` of a program that was started as
  // `it`, once another one has given it that second name and before `it` is the native one's
  if (own && named() === FULL && seen(address(own))?.ino === seen(own)?.ino) [own, program] = [address(own), address(program)]
  if (own && named() === IT && installationHome(own) !== undefined && layOut(own, native, command !== 'hook')) return become(program, program)
  if (!(NATIVE_COMMANDS as readonly string[]).includes(command)) return
  await alone(own).catch((err) => {
    if (err instanceof Problem) throw err
    throw new Problem(`It could not start the program that does this (${(err as NodeJS.ErrnoException).code ?? 'error'}).`, 'upgrade_program', AGAIN)
  })
}

/**
 * Gives `it` to the native program and stays beside it, each in one step, so that at every moment
 * both names, or the one, are a whole program that runs. Whether it is so, by this program or by
 * another that was asked something at the same moment. An agent app waits for its hooks after every
 * tool, so one of those does not wait for a name that Windows does not give yet: the next call has it.
 */
export function layOut(it: string, bytes: () => Buffer = native, patient = true): boolean {
  const bin = path.dirname(it)
  const full = path.join(bin, FULL)
  const second = part(full)
  try {
    const own = running(it)
    sweep(bin)
    let same = true
    try {
      linkSync(it, second)
      same = seen(second)?.ino === own.ino
    } catch {
      copyFileSync(it, second)
    }
    // Where another program of this kind was asked something at the same moment and is done, what is here is the native one by now
    if (!same || laidOut(second)) return laidOut(it)
    swap(second, full, patient)
    // An update may have put another program here since this one was started, and that one is not this one's to move
    give(it, bytes(), patient, () => seen(it)?.ino === own.ino)
  } catch {
    // It goes on as it is, and whatever is asked next tries again
  } finally {
    gone(second, patient)
  }
  return laidOut(it)
}
/**
 * Puts the native program this one carries beside it, where another version's is there. An install
 * or an update that is met by a program of the version before, or is taken back in the middle, can
 * leave the two so, and each would then go on saying another version than the other for ever.
 */
export function settle(full: string, bytes: () => Buffer = native): void {
  const it = path.join(path.dirname(full), IT)
  try {
    sweep(path.dirname(full))
    const own = bytes()
    if (seen(full)?.ino === running(full).ino && laidOut(it) && !readFileSync(it).equals(own)) give(it, own, true, () => laidOut(it))
  } catch {
    // The two go on as they are
  }
}
/** Puts the native program at `it`. It is started once before it gets the name: a system that will not run it says so while nothing is changed. */
function give(it: string, bytes: Buffer, patient: boolean, still: () => boolean): void {
  const first = part(it)
  try {
    writeFileSync(first, bytes, { mode: 0o755, flush: true })
    if (runs(first) === undefined) swap(first, it, patient, still)
  } finally {
    gone(first, patient)
  }
}
/** The file this program runs from, whatever has its name by now. Windows has no way to ask for it, and there it is what has the name. */
const running = (program: string) =>
  process.platform === 'linux' && program === placeOf(process.execPath) ? statSync('/proc/self/exe', { bigint: true }) : seen(program)!
/**
 * What a file is called until it is given its name: by the number of this program, and by another
 * name each time. A Mac can go on finding a file under a name that was one of its two after that
 * name was taken away, and what is written under it again would go into the file that has the other.
 */
const part = (file: string) => `${file}.${process.pid}.${randomBytes(8).toString('hex')}.part${path.extname(file)}`
/** What is in the folder under the number of a program that has ended was left by it in the middle of this. */
function abandoned(name: string): boolean {
  const by = /^(?:it(?:-full)?(?:\.exe)?\.(\d+)\.[0-9a-f]{16}\.part(?:\.exe)?|\.it-(\d+)-\w{6})$/.exec(name)
  if (!by) return false
  try {
    process.kill(Number(by[1] ?? by[2]), 0)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH'
  }
}
/** Takes away what such programs left in the folder. */
function sweep(bin: string): void {
  for (const left of readdirSync(bin)) if (abandoned(left)) gone(path.join(bin, left))
}
/** Takes a file away, or a folder, where it is there and may be: on a disk that may not be written in, a system says so of one that is not there either. */
function gone(at: string, patient = true): void {
  try {
    rmSync(at, { recursive: true, force: true, maxRetries: patient ? 10 : 0, retryDelay: 50 })
  } catch {}
}
/** What keeps a program of this kind from starting here, or nothing. It goes by the folder this one goes by, since it does not lie in one. */
function runs(file: string): string | undefined {
  const { status, signal, error } = spawnSync(file, ['--version'], {
    env: { ...process.env, IT_HOME: home() },
    stdio: 'ignore',
    windowsHide: true,
    timeout: 60_000,
  })
  return status === 0 ? undefined : ((error as NodeJS.ErrnoException | undefined)?.code ?? signal ?? `exit ${status}`)
}

/**
 * Puts a file at a place in one step, whatever runs from there, for as long as it is `still` to be put
 * there. Windows refuses that for the only name of a program that is running, and allows it for one of
 * two: so the program is given a second name first, by which every version sweeps it away once it has
 * ended (`sweepOldPrograms`). It refuses as well while anybody has the new file open, as whoever looks
 * into every new program there does, and the system itself just after it was tried. So whoever is `patient` tries again for two seconds.
 */
function swap(fresh: string, place: string, patient: boolean, still = () => true): void {
  let aside: string | undefined
  for (let n = 0; still(); n++) {
    try {
      renameSync(fresh, place)
      return
    } catch (err) {
      if (!windows || !seen(place) || !seen(fresh) || n > (patient ? 40 : 0)) {
        if (aside) gone(aside, patient)
        throw err
      }
    }
    // One that has a second name already, as `it` has beside `it-full`, needs no other, which would only be left there
    if (aside || seen(place)?.nlink !== 1n) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    else {
      aside = path.join(path.dirname(place), `it.old.${Date.now()}${process.pid}.exe`)
      linkSync(place, aside)
    }
  }
  if (aside) gone(aside)
}

/** Has the native program do what this one was asked, and ends as it does. */
async function alone(whole: string | undefined): Promise<void> {
  const at = nativeAt()
  if (at === placed) process.env.IT_HOME = home()
  // A script has no file that `it serve` could start by itself for its other part, so it is told how this one was started
  if (!whole) process.env.IT_FULL = `${process.execPath}\n${process.argv[1]}`
  // What is in memory needs nobody to take it away, and neither does what a script starts, so nothing has to wait for it
  if (!windows && 'execve' in process && (!whole || at.startsWith('/proc/'))) return become(at, whole ?? at)
  process.exit(await waitedFor(at, whole))
}

/**
 * The native program beside a whole one that is at its place. Beside one of any other name, as an
 * update has it that asks a new program what it is before it goes in, lies another version's.
 */
export const beside = (whole: string): string | undefined => {
  const it = path.join(path.dirname(whole), IT)
  return path.basename(whole).toLowerCase() === FULL && seen(it) && laidOut(it) ? it : undefined
}
let placed: string | undefined
/**
 * Where the native program is that this one starts: beside it. A program of this kind that has none
 * there writes the one it carries for this run alone. One that runs as a script carries none, and
 * starts the one `npm run generate` built, or the one IT_NATIVE names.
 */
export function nativeAt(): string {
  if (NATIVE === null) return process.env.IT_NATIVE || fileURLToPath(new URL(`../../it/dist/${IT}`, import.meta.url))
  const whole = placeOf(itself())
  const there = beside(whole)
  if (there) return there
  placed ??= written(whole)
  return placed
}

/**
 * Writes the native program where nobody else can change it before it has started. The system's
 * folder for temporary files is no such place: agent apps let the commands they shut in write
 * there, and on macOS and Linux those run as this same person, whom no mode keeps out.
 *
 * On Linux it goes into memory and is sealed, after which the system lets no one write in it, this
 * program included. Elsewhere it goes into a new folder beside the program that is running: whoever
 * may write there could as well change that one. Where neither can be, It says so and starts nothing.
 */
export function written(whole: string, bytes: () => Buffer = native): string {
  const program = bytes()
  let not = ''
  if (process.platform === 'linux') {
    const kept = sealed(program)
    if ('at' in kept) return kept.at
    not = `, and could not start the one it carries from memory (${kept.why})`
  }
  let folder: string
  try {
    folder = mkdtempSync(path.join(path.dirname(whole), `.it-${process.pid}-`))
  } catch (err) {
    throw new Problem(
      `This program of It’s is not yet in its place, and may not write in its own folder (${(err as NodeJS.ErrnoException).code ?? 'error'}), as in the sandbox of an agent app${not}.`,
      'blocked',
      'Run `it version` once outside that sandbox, which puts it in its place, and then this again.',
    )
  }
  process.once('exit', () => gone(folder))
  keepToOwner(folder, true)
  const at = path.join(folder, IT)
  writeFileSync(at, program, { mode: 0o700, flag: 'wx' })
  return at
}
/** Where a file in memory is that holds this, can be started, and can be written in by no one any more. Or why there is none: the step that did not go, and what the system said. */
function sealed(bytes: Buffer): { at: string } | { why: string } {
  try {
    const { dlopen, FFIType } = bun()
    const { memfd_create, fcntl } = dlopen('libc.so.6', {
      memfd_create: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    }).symbols
    const [CLOSED_TO_OTHERS, MAY_BE_SEALED, MAY_BE_STARTED] = [1, 2, 0x10]
    const name = Buffer.from('it\0')
    // A Linux from before 2023 does not know the last of the three, and lets every such file be started
    let file = memfd_create(name, CLOSED_TO_OTHERS | MAY_BE_SEALED | MAY_BE_STARTED)
    if (file < 0) file = memfd_create(name, CLOSED_TO_OTHERS | MAY_BE_SEALED)
    if (file < 0) return { why: 'memfd' }
    writeFileSync(file, bytes)
    const [ADD_SEALS, EVERY_SEAL] = [1033, 0xf]
    const at = `/proc/${process.pid}/fd/${file}`
    if (fcntl(file, ADD_SEALS, EVERY_SEAL) !== 0) return { why: 'seal' }
    // Looked at once nothing can change it: until then another program of this person's could have
    // come by it. And started once, since a computer can be told to start nothing from memory
    if (!readFileSync(at).equals(bytes)) return { why: 'changed' }
    const kept = runs(at)
    return kept === undefined ? { at } : { why: kept }
  } catch (err) {
    return { why: (err as NodeJS.ErrnoException).code ?? 'error' }
  }
}

/**
 * Starts It's native program with these words, as anybody would who runs `it`: the one way any part of this
 * program has one of its commands done. Or has it do what no command does, by the word for that (`FIRST_WORDS`).
 */
export function it(words: string[], options: SpawnOptions = {}, first?: keyof typeof FIRST_WORDS): ChildProcess {
  const at = nativeAt()
  // It finds It's folder by where it lies. One that was written for this run lies nowhere, and is told
  const env = at === placed ? { env: { ...(options.env ?? process.env), IT_HOME: home() } } : {}
  const argv0 = first ? FIRST_WORDS[first] : NATIVE === null ? undefined : itself()
  return spawn(at, words, { windowsHide: true, ...options, ...env, ...(argv0 ? { argv0 } : {}) })
}

/** This process goes on as another program, with the words, the input and the folder this one was given. On Windows, which has no such thing, this one waits for it. */
async function become(file: string, whole: string): Promise<void> {
  if (windows) process.exit(await waitedFor(file, whole))
  // Node says each time that this is new to it, which is nothing for whoever asked something of It
  process.emitWarning = () => {}
  process.execve!(file, [whole, ...process.argv.slice(2)], process.env)
}

async function waitedFor(file: string, whole: string | undefined): Promise<number> {
  let words = process.argv.slice(2)
  let hidden = false
  if (windows && whole) {
    // The line as it was given, from just after this program's own name: put together again from its words it could be read as other words
    const line = await ownCommandLine()
    if (!line) throw new Error('Windows did not say what this program was started with')
    words = [line.slice(commandLineWords(line)[0]?.end ?? 0)]
    const { dlopen, FFIType } = bun()
    // Where this program has no console, the other would be given one of its own, and a window would open in the person's face
    hidden = !dlopen('kernel32.dll', { GetConsoleCP: { args: [], returns: FFIType.u32 } }).symbols.GetConsoleCP()
  }
  // Both hear Ctrl-C, and what comes of it is the other's to say
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => signal !== 'SIGINT' && other.kill(signal))
  const other = spawn(file, words, {
    stdio: 'inherit',
    windowsHide: hidden,
    ...(whole ? { argv0: windows ? `"${whole}"` : whole, windowsVerbatimArguments: windows } : {}),
  })
  return new Promise((resolve, reject) => {
    other.once('error', reject)
    other.once('exit', (code, signal) => resolve(code ?? 128 + (signal ? os.constants.signals[signal] : 1)))
  })
}

/** Bun's own way to the system's calls, which only the standalone program has. */
const bun = () => process.getBuiltinModule('bun:ffi') as unknown as Ffi
