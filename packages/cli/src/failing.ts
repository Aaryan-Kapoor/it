// What It can say of a failure of its own, without saying anything of the person it happened
// to: which step the service was at, how long it had run, the kind of error, the system's code
// for it, and where in It's own published source it was thrown. An error's own words are never
// among these: they may quote a path, a title or whatever the error was given.
//
// The service also keeps one small note of the run it is in, `running.json` in It's folder, and
// takes it away as it ends. A service that finds one left by a program that is gone knows that
// the run before ended without saying how: the machine lost power, or the system ended the
// program, or the runtime itself failed. That is counted too, as `service.lost`.
import { readFileSync, rmSync, statSync, utimesSync } from 'node:fs'
import { inHome, Problem, VERSION, writePrivate } from './lib'
import { commandOf, exitOf, generation, type Phase, PLACE_SHAPE, record, sendOrLeave, thisProgram, three, timeBand } from './usage'

let phase: Phase = 'none'
const began = performance.now()
/** Says which step the service is at. A failure is counted with the step it happened in. */
export function step(to: Phase): void {
  phase = to
  note()
}
export const phaseNow = (): Phase => phase
let exit: ReturnType<typeof exitOf> = 'none'
/** Notes how the backend program ended, where it ended by itself, for the failure that is counted then. */
export function backendEnded(end: { code: number | null; signal: string | null }): void {
  exit = exitOf(end)
}
/** How long this program has run, as a band. */
export const uptime = () => timeBand(performance.now() - began)

/** The name of an error's class where that is one plain word, `Thrown` for something thrown that is no error, and `Other` for anything else. */
export function kindOf(err: unknown): string {
  if (!(err instanceof Error)) return 'Thrown'
  const name = err.name
  return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9]{2,39}$/.test(name) ? name : 'Other'
}
/** The system's or the runtime's code for what went wrong, where the error carries one, and `none` otherwise. */
export function systemCodeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^E[A-Z0-9_]{2,40}$/.test(code) ? code : 'none'
}

/** The file this program's own code is in where it runs as one file, as an error names it. */
const OWN = (() => {
  try {
    return fileOf(String(new Error('here').stack).split('\n')[1] ?? '')?.file
  } catch {
    return undefined
  }
})()
/** The file, line and column a line of an error's stack names, where it names them. A runtime leaves the column out of some. */
function fileOf(line: string): { file: string; line: string; column: string | undefined } | null {
  const said = line.trim().replace(/^at\s+/, '')
  // What stands in the last brackets where the line ends with them, and otherwise all of it
  const where = said.endsWith(')') ? said.slice(said.lastIndexOf('(') + 1, -1) : said
  const found = /^(.+?):(\d+)(?::(\d+))?$/.exec(where)
  return found ? { file: found[1]!, line: found[2]!, column: found[3] } : null
}
/**
 * Where an error was thrown and what had called that, nearest first, as `usage.ts` lets it be
 * sent: a file of It's own source with a line and a column, which is what the standalone
 * program's stack names, `own` and a position where the program runs as one file, and `ext` for
 * everything else, of which several in a row are said once. At most six places.
 */
export function framesOf(err: unknown): string {
  const stack = err instanceof Error && typeof err.stack === 'string' ? err.stack : ''
  const places: string[] = []
  for (const line of stack.split('\n')) {
    if (!/^\s*at\s/.test(line)) continue
    const found = fileOf(line)
    let place = 'ext'
    if (found) {
      // As the standalone program names a file of the source: from the top of the repository, with `/` whatever the system
      const file = found.file.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
      const named = `${file}:${found.line}${found.column ? `:${found.column}` : ''}`
      if (PLACE_SHAPE.test(named)) place = named
      else if (OWN && found.file === OWN && found.column) place = `own:${found.line}:${found.column}`
      if (!PLACE_SHAPE.test(place)) place = 'ext'
    }
    if (place === 'ext' && places.at(-1) === 'ext') continue
    places.push(place)
    if (places.length === 6) break
  }
  // Nothing after the last place of It's own says anything
  while (places.length > 1 && places.at(-1) === 'ext') places.pop()
  return places.length ? places.join(',') : 'none'
}

/** This program, in the words every failure is counted with. */
const program = () => {
  const { version, os, arch, installed } = thisProgram()
  return { version, os, arch, build: installed }
}

/**
 * Counts that the service was ended by an error nothing caught, or could not start for one that
 * is no problem of It's own, with its kind and where it was thrown.
 */
export function serviceCrashed(err: unknown, under: string | null = generation()): Promise<void> {
  return sendOrLeave(
    'service.crashed',
    { kind: kindOf(err), code: systemCodeOf(err), frames: framesOf(err), phase, uptime: uptime(), ...program() },
    undefined,
    under,
  )
}
/**
 * Counts that a command ended with an error that is no problem of It's own, or with a problem
 * It has no word for, with where it was thrown. Left as a line for the service to send, as a
 * command's other counts are, so that no command waits for it.
 */
export function commandCrashed(command: string | undefined, err: unknown): void {
  const { version, os, arch, build } = program()
  record('command.crashed', {
    command: commandOf(command),
    kind: err instanceof Problem ? 'Problem' : kindOf(err),
    code: systemCodeOf(err),
    frames: framesOf(err),
    version,
    build,
    os,
    arch,
  })
}
/** The words a failed service is counted with, beside what failed. */
export const serviceNow = () => {
  const { version, os, arch } = program()
  return { phase, exit, uptime: uptime(), version, os, arch }
}

// ---------- the note of the run ----------

const noteFile = () => inHome('running.json')
/** How often the note is written again while the service runs. */
const BEAT_MS = 60_000
let noting = false
let beat: ReturnType<typeof setInterval> | undefined
interface Run {
  pid: number
  version: string
  phase: Phase
  started: number
  /** The tag of the id reporting was on under when the run began: a run is reported lost under that id alone. */
  under: string
}
/** Whether the note on the disk is this program's own, and not one a later run wrote. */
function ours(): boolean {
  try {
    return (JSON.parse(readFileSync(noteFile(), 'utf8')) as Partial<Run> | null)?.pid === process.pid
  } catch {
    return false
  }
}
/**
 * Stops noting this run: its note is taken away where it is still this program's own, and is
 * not written or kept fresh again.
 */
function stopNoting(): void {
  noting = false
  if (beat) clearInterval(beat)
  beat = undefined
  try {
    if (ours()) rmSync(noteFile(), { force: true })
  } catch {}
}
/**
 * Whether this run is still reported under the id it began under, as It's folder says this
 * moment, whichever program changed it. Where reporting has been turned off since, or off and
 * on again, the run stops noting itself.
 */
function stillReported(): boolean {
  if (generation() === under) return true
  stopNoting()
  return false
}
/** Writes the note of this run as it stands. Nothing goes by it but a count, so a note that cannot be written is done without. */
function note(): void {
  if (!noting || !stillReported()) return
  try {
    writePrivate(noteFile(), { pid: process.pid, version: three(VERSION), phase, started: startedAt, under } satisfies Run)
  } catch {}
  // Another program may have turned reporting off while this was being written, and taken the
  // note away before it was given its name, which then put it back. Turning reporting off makes
  // its file before it takes the note away, so a second look once the note has its name finds it
  // off, and takes the note away again.
  stillReported()
}
let startedAt = Date.now()
let under = ''
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}
const PHASE_WORDS: readonly string[] = ['settings', 'ports', 'lock', 'program', 'database', 'backend', 'functions', 'door', 'connector', 'running', 'none']

/**
 * Begins the note of this run, and says what the note of the run before shows, if one was left:
 * the step that run was at and how long it had run when it was last known to, for a run that
 * ended without taking its note away. A note left by a program that is still running is another
 * service's, and is left alone: nothing is begun then. A note is kept only while reporting is on,
 * and a run is said to be lost only under the id it began under: where reporting was off then,
 * or has been turned off or off and on again since, nothing is said of it.
 */
export function beginRun(): { phase: Phase; uptime: ReturnType<typeof timeBand>; version: string } | null {
  let lost: { phase: Phase; uptime: ReturnType<typeof timeBand>; version: string } | null = null
  try {
    const was = JSON.parse(readFileSync(noteFile(), 'utf8')) as Partial<Run> | null
    const pid = was?.pid
    // Still running where its program is, and the note was written within the last few minutes: a number alone may by now be another program's
    const last = statSync(noteFile()).mtimeMs
    if (typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && alive(pid) && Date.now() - last < 3 * BEAT_MS) return null
    if (
      was &&
      typeof was.under === 'string' &&
      was.under === generation() &&
      typeof was.started === 'number' &&
      typeof was.version === 'string' &&
      /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(was.version) &&
      typeof was.phase === 'string' &&
      PHASE_WORDS.includes(was.phase)
    ) {
      // The note is written again every minute while the service runs, so when it was last written is when the run was last known to be going
      lost = { phase: was.phase as Phase, uptime: timeBand(Math.max(0, last - was.started)), version: was.version }
    }
  } catch {}
  const now = generation()
  if (!now) {
    // Reporting is off, or has not begun: no note is kept, and one from before is not kept either
    try {
      rmSync(noteFile(), { force: true })
    } catch {}
    return null
  }
  under = now
  noting = true
  startedAt = Date.now()
  note()
  beat = setInterval(() => {
    try {
      if (!stillReported() || !ours()) return
      const now = new Date()
      utimesSync(noteFile(), now, now)
    } catch {}
  }, BEAT_MS)
  beat.unref()
  return lost
}
/** Takes the note of this run away: the run is ending, and has said how. */
export function endRun(): void {
  if (!noting) return
  stopNoting()
}
