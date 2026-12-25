// T3 Code runs agent apps' conversations inside threads of its own: it starts Claude Code or
// Codex for a thread, shows what the agent does there, and lets the program go again when the
// thread has been quiet, or when T3 Code itself is started anew. While T3 Code holds the
// program, Claude Code's add-on is alive inside it and hands a click over as it does in any
// open conversation, and T3 Code shows the turn. Codex's add-on runs only at moments inside a
// turn. For an idle thread of Codex there is Codex's own queue, and a message put there starts
// a turn inside the Codex that T3 Code holds, which T3 Code did not start and does not show.
// Once the program is gone, the conversation is closed as far as its agent app can tell, and
// reopening it with that app's own command runs the turn outside T3 Code. Either way the
// thread in T3 Code would show nothing.
//
// So a click for a conversation in a thread, which its add-on is not there to take, is handed
// to T3 Code itself, which starts a turn in the thread, in the mode the thread is held in, and
// shows it. This is everything It asks of T3 Code, and all of it is asked of the server on
// this machine, as the person who runs both:
//
// - which server is running, from the note T3 Code keeps of it in its own folder;
// - a session of its own, for reading threads and sending to them, from T3 Code's own command
//   for issuing one (`t3 auth session issue`). It is kept in memory and never written down. The
//   command is T3 Code's own program, found where T3 Code itself keeps it, and not whatever a
//   PATH happens to give: on Windows T3 Code puts no program on the PATH at all;
// - which thread a conversation is: T3 Code keeps, for each thread, the id the agent app gave
//   the conversation, and the thread whose conversation has this id is the one;
// - which conversation a thread runs now, and which it ran before: a thread can be switched to
//   another agent app, and runs another conversation from then on, under another id. When a
//   conversation is heard from that a thread runs now, the thread's earlier conversations carry
//   on as it, and their pages go to it;
// - and that a message be put to that thread, which is what a person typing into it does.
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { CONVERSATIONS_OWN, type StartModels, startModelsOf, WAKE_MODES } from '@it/protocol'
import { direct, directWebSocket, readJson } from './lib'
import { windowsProgram } from './wake'

/** The version of T3 Code's own protocol that this speaks. A server that speaks another refuses, and the click goes the way it went before. */
const PROTOCOL = '2'
/** How long T3 Code is given to answer anything. */
const ANSWER_MS = 20_000
/** How many threads are looked into in one pass, the likeliest first. */
const LOOKED_INTO = 24
/**
 * How many threads a search reads at once. Against the real server, with three thousand threads,
 * 96 reads took about a second one at a time and about 0.4 seconds four at a time, and more at
 * once gained little more, so a busy T3 Code is asked for no more than this.
 */
const READ_AT_ONCE = 4
/**
 * How many threads one search reads at most, failed reads included, so that one click does not
 * read every thread of a large workspace. The next search goes on over the threads it has not
 * read, so that one search after another reaches them all.
 */
const SEARCH_READS = 4 * LOOKED_INTO
/**
 * How many thread ids the searches of every conversation may hold together. A large workspace
 * has many hundreds of threads. A search part way through one of a thousand holds about a
 * thousand ids between its searches, and up to about three times as many while one is under
 * way, so this leaves room for several such searches at once.
 */
export const T3_HELD_MOST = 20_000
/** One pass includes issuing a session, listing threads and reading their details. */
const DISCOVERY_MS = 5_000

/**
 * A T3 Code server that is running on this machine: where it answers, the folder it keeps its
 * things in, and the words that start its own command, with what that command needs in its
 * environment beside the service's own. The command is null where it is nowhere on this machine.
 */
export interface T3 {
  origin: string
  home: string
  command: string[] | null
  env?: Record<string, string>
}

/** The program a process is, by the name the system has for it, or nothing where it does not say. */
function programOf(pid: number): string | undefined {
  try {
    if (process.platform === 'linux') {
      const exe = readlinkSync(`/proc/${pid}/exe`)
      // One that was replaced while it runs is named with a note that it is gone
      return exe.endsWith(' (deleted)') ? undefined : exe
    }
  } catch {}
  return undefined
}

/** A version as T3 Code writes one, and nothing else: it is made into the name of a folder. */
const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/
/** The line T3 Code's desktop app writes into the command it keeps in T3 Code's folder for a person, by which that command is known to be the app's. */
const DESKTOP_MARK = "Written by T3 Code: runs the desktop app's bundled t3 CLI."

/**
 * The words that start T3 Code's own command, found where T3 Code keeps it, and what the command
 * needs in its environment. In order:
 *
 * - The program T3 Code's own launcher runs, which it keeps by version under its folder, in
 *   `runtime/versions/<version>`, and marks as whole once it is installed. The version is the
 *   one T3 Code noted of the server that is running.
 * - The command that T3 Code's desktop app keeps in `bin` in T3 Code's folder for a person to
 *   run, where it carries the app's own line. On Windows that is a script that cmd.exe would
 *   read, so what it starts is read out of it and started without it: the app's own program,
 *   given the server's script, which is packed in the app's archive, with the settings the script
 *   makes, and told to run it as Node, as the script itself tells it. Elsewhere it is a program in
 *   its own right.
 * - Whatever the PATH gives: on Windows a program, or a package manager's script read the way
 *   It reads one to reopen a conversation (`windowsProgram`), and elsewhere the word `t3`.
 *
 * Null on Windows where none of them is there.
 */
export function t3Command(
  home: string,
  version: unknown,
  platform: string = process.platform,
  pathVar: string = process.env.PATH ?? process.env.Path ?? '',
  exists: (file: string) => boolean = existsSync,
  read: (file: string) => string = (file) => readFileSync(file, 'utf8'),
): { command: string[]; env?: Record<string, string> } | null {
  const windows = platform === 'win32'
  const p = windows ? path.win32 : path.posix
  if (typeof version === 'string' && VERSION.test(version)) {
    const folder = p.join(home, 'runtime', 'versions', version)
    const program = p.join(folder, windows ? 't3.exe' : 't3')
    if (exists(program) && exists(p.join(folder, '.install-complete'))) return { command: [program] }
  }
  const launcher = p.join(home, 'bin', windows ? 't3.cmd' : 't3')
  let text: string | undefined
  try {
    if (exists(launcher)) text = read(launcher)
  } catch {}
  if (text?.includes(DESKTOP_MARK)) {
    if (!windows) return { command: [launcher] }
    // The line that starts the app's program on the server's script, each in quotes, and with
    // every percent sign doubled, as cmd.exe would otherwise read one as the start of a variable
    const run = /^"([^"\r\n]+\.exe)" "([^"\r\n]+)" %\*\r?$/im.exec(text)
    const [program, script] = run ? [run[1]!, run[2]!].map((word) => word.replaceAll('%%', '%')) : []
    // The script is packed in the app's archive, which only the app itself reads into, so the
    // archive is what is on the disk
    const archive = script ? /^(.*?\.asar)[\\/]/i.exec(script)?.[1] : undefined
    if (
      program &&
      script &&
      p.isAbsolute(program) &&
      p.isAbsolute(script) &&
      exists(program) &&
      (exists(script) || (archive !== undefined && exists(archive)))
    ) {
      // What the command sets before it starts the program, each in so many words and every time:
      // not a setting that names another variable, which cmd.exe would fill in, nor one it makes
      // only if something is so
      const env: Record<string, string> = {}
      for (const [, name, value] of text.slice(0, run!.index).matchAll(/^set "([A-Za-z_][A-Za-z0-9_]*)=([^"\r\n]*)"\r?$/gim))
        if (!value!.replaceAll('%%', '').includes('%')) env[name!] = value!.replaceAll('%%', '%')
      return { command: [program, script], env: { ...env, ELECTRON_RUN_AS_NODE: '1', T3CODE_HOME: home } }
    }
  }
  if (!windows) return { command: ['t3'] }
  const found = windowsProgram('t3', pathVar, exists, read)
  return found ? { command: found } : null
}

/** How soon after the address a note names was last asked for a connection, and took one, it is asked for one again. */
const LISTENS_AGAIN_MS = 5_000
/** How soon after an address that refused a connection was asked for it, it is asked for one again. */
const REFUSED_AGAIN_MS = 2_000
/**
 * How long an address has to have refused every connection it was asked for before the note that
 * names it is taken to be left over. A server that is running can refuse one too, as Windows has
 * one do whose queue of connections is full, so a refusal or two say little. One that refuses
 * for this long could not have been asked anything in that time either.
 */
const REFUSED_FOR_MS = 10_000
/**
 * How long after the asking before it began a refusal may be heard and still count as one of the
 * same run. A refusal says only what the address did at some moment between the asking and the
 * hearing, so this is the longest that an address can have gone without being seen to refuse
 * inside a run. Where nothing runs late a refusal is heard two seconds after the asking before it
 * began, on Windows as well: from Windows 10's version 1709, Node and Bun have the system give up
 * at once on an address of this machine that refuses, where it would otherwise try again for two
 * seconds. The clock that counts a sleep is taken to say two seconds more than it reads
 * (`UP_GRAIN_MS`), so by it a refusal has to be heard within four seconds, which leaves two for a
 * timer or a program that is late, and by the other two within six. Past it this program was
 * held up, the machine slept or a timer ran late, and the address may have taken connections all
 * the while: the refusals before say nothing of that time, and the run begins again with this
 * one. A shorter stall, sleep or late asking does not end the run.
 */
const REFUSED_APART_MS = 6_000
/** How long an address is given to take a connection. One that has not by then has not refused one. */
const LISTENS_MS = 5_000
/** As many of T3 Code's folders as this is kept for, which is one where It runs, and more only where it is tried. */
const LISTENING_MOST = 64

/**
 * How much less than passed between them two readings of the clock that counts a sleep can say.
 * macOS gives it in whole seconds, as the calendar's second less the second the machine started
 * in, and Bun on Linux gives it rounded up to the second, so each reading can be up to a second
 * off, and what two of them say passed up to two seconds short.
 */
const UP_GRAIN_MS = 2_000

/**
 * A moment by three of the machine's clocks: the one that only goes forward, the calendar's, and
 * the one that counts from when the machine started, its sleeps among it. The first tells how
 * long something lasted, which the calendar's cannot, since it is set back and forward. Under
 * Node on Linux, and under Bun on macOS, it stands still while the machine sleeps, and the
 * calendar's then shows the sleep only where it was not set back by as much meanwhile. The third
 * counts a sleep however the calendar is set, and is the one that sees such a sleep: Linux reads
 * it from the clock its kernel keeps for that (`/proc/uptime` under Node, `sysinfo` under Bun),
 * Windows from the count of milliseconds since it started, sleeps included (`GetTickCount64`),
 * and macOS as the calendar less the moment it started, which it moves with the calendar whenever
 * the calendar is set. macOS reads those two one after the other, though, so a reading taken
 * just as the calendar is set can be off by as much as the calendar was moved, and `agree` is
 * what notices that. Where the third cannot be read, it is not a number.
 */
export interface Moment {
  ran: number
  day: number
  up: number
}
/** The clock that counts from when the machine started, in milliseconds, or not a number where it cannot be read: Node throws, and Bun says nought. */
const upNow = (): number => {
  try {
    const up = os.uptime()
    return Number.isFinite(up) && up > 0 ? up * 1000 : Number.NaN
  } catch {
    return Number.NaN
  }
}
const moment = (): Moment => ({ ran: performance.now(), day: Date.now(), up: upNow() })
/**
 * Whether two moments, the second taken after the first, can both have been read as they were.
 * The clock that only goes forward cannot read less at the second, and the clock that counts a
 * sleep counts all the time that one counts and the sleeps besides, so what it says passed cannot
 * fall short of what that one says by more than its grain of two seconds. Where the other reads
 * the same at both, it cannot go back by more than two seconds. The calendar can be set
 * to anything at any time, so no reading of it contradicts another. Where the clock that counts
 * a sleep cannot be read at either moment, the two are never taken to agree.
 */
const agree = (from: Moment, to: Moment): boolean => to.ran >= from.ran && to.up - from.up >= to.ran - from.ran - UP_GRAIN_MS
/**
 * How long passed between two moments at the most: the longest of what the three clocks say,
 * the one that counts a sleep given what its grain may have hidden, so that a sleep any of them
 * saw is counted. Where the two moments do not `agree`, one of them was misread, and a sleep
 * could be hidden behind it, so no time at all is said to be short enough.
 */
const passed = (from: Moment, to: Moment): number =>
  agree(from, to) ? Math.max(to.ran - from.ran, to.day - from.day, to.up - from.up + UP_GRAIN_MS) : Number.POSITIVE_INFINITY

/** A run of refusals: when its first was heard, and when the asking that its latest answered began. */
export interface Refusals {
  since: Moment
  asked: Moment
}
/** What an address said when it was asked for a connection. */
type Knocked = 'taken' | 'refused' | 'unsure'

/**
 * The run of refusals after one more answer, which was asked for at one moment and heard at
 * another. The whole rule is this. Anything but a refusal ends the run: a connection taken, one
 * neither taken nor refused in time, or any other error. So does a refusal whose own asking and
 * hearing do not `agree`, since one of the two was misread, and it is not counted either: the
 * asking is not kept to be compared with the next hearing, and the count begins again with the
 * next refusal. Any other refusal goes on with the run where its hearing agrees with the asking
 * before it began and was no more than `REFUSED_APART_MS` after it, by whichever clock says
 * longer (`passed`), and otherwise begins a run of its own.
 */
export function refusalsAfter(run: Refusals | undefined, how: Knocked, asked: Moment, heard: Moment): Refusals | undefined {
  if (how !== 'refused' || !agree(asked, heard)) return undefined
  return run && passed(run.asked, heard) <= REFUSED_APART_MS ? { since: run.since, asked } : { since: heard, asked }
}

/**
 * For how long a run of refusals shows its address to have refused: from when the first was
 * heard, which is no earlier than the address refused it, to when the asking for the latest
 * began, which is no later. It is told by the clock that only goes forward, which no correction
 * of the calendar's lengthens. A sleep longer than refusals of one run may be apart begins
 * another run, and a shorter one that this clock does not count makes the count shorter than
 * the time that passed, never longer.
 */
export function refusedFor(run: Refusals | undefined): number {
  return run ? run.asked.ran - run.since.ran : 0
}

/**
 * What is known of whether anything listens at the address a note names, for each of T3 Code's
 * folders: the process and the address the note named, the run of refusals its address is in,
 * whether that run was long enough that the note is taken to be left over, when the address was
 * last asked, whether it is being asked now, and the asking that is put off until a moment from now.
 */
interface Listening {
  noted: string
  refused: Refusals | undefined
  gone: boolean
  askedAt: number
  /** When it was asked for the latest connection that it took. */
  tookAt: number
  asking: boolean
  again: ReturnType<typeof setTimeout> | undefined
}
const listening = new Map<string, Listening>()
/** Where what the looking for T3 Code's server has to say is said: the connector's log, once the connector has named it. */
let tell: ((line: string, home: string) => void) | undefined
/**
 * Names where the looking for T3 Code's server says what it finds. The lines hold nothing of the
 * person's: no folder, no address. Which of T3 Code's folders a line is about is given beside
 * it, for whoever looks in more than one, and is not for the log.
 */
export function t3Tells(say: ((line: string, home: string) => void) | undefined): void {
  tell = say
}

/**
 * The machine's own address and the port that an origin in T3 Code's note names, as the origin
 * itself writes them: a port that plain http would leave unsaid is still the one written.
 * Nothing for a port no server can listen at.
 */
export function addressOf(origin: string): { host: string; port: number } | undefined {
  const named = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/.exec(origin)
  const port = Number(named?.[2])
  return named && port >= 1 && port <= 65535 ? { host: named[1]!.replace(/^\[|\]$/g, ''), port } : undefined
}

/** Whether an error is an address refusing a connection, at every address its name stands for. */
const refusedBy = (err: unknown): boolean => {
  const e = err as { code?: unknown; errors?: unknown } | null
  return Array.isArray(e?.errors) && e.errors.length > 0 ? e.errors.every(refusedBy) : e?.code === 'ECONNREFUSED'
}

/** As much of a connection as asking for one takes. */
type Asked = Pick<net.Socket, 'once' | 'unref' | 'destroy'>

/**
 * Asks an address on this machine for a connection, and sends nothing over it: `taken` where
 * something listens there and took it, `refused` where it was refused, and `unsure` where
 * neither was said in time, as where what listens is too busy to take one, or where anything
 * else went wrong. The connection is this program's own, to the address itself, as every one to
 * T3 Code is, whatever proxy the environment names. A test names how long the address is given,
 * and what stands in for the connection.
 */
export function knock(
  host: string,
  port: number,
  withinMs = LISTENS_MS,
  connect: (to: { host: string; port: number }) => Asked = (to) => net.connect(to),
): Promise<Knocked> {
  return new Promise((resolve) => {
    let socket: Asked | undefined
    const end = (how: Knocked) => {
      clearTimeout(timer)
      socket?.destroy()
      resolve(how)
    }
    const timer = setTimeout(() => end('unsure'), withinMs)
    // A program that has nothing else to do does not go on running for this
    timer.unref?.()
    try {
      socket = connect({ host, port })
      socket.unref()
      socket.once('connect', () => end('taken'))
      socket.once('error', (err) => end(refusedBy(err) ? 'refused' : 'unsure'))
    } catch {
      end('unsure')
    }
  })
}

/**
 * Whether the process a note names can be T3 Code's server, as far as is known at this moment.
 *
 * A note outlasts a T3 Code that ended without taking it away, as one that was killed or a
 * machine that lost its power leaves it, and the number of its process is later given to some
 * other program. That program is running, so the number alone would say that T3 Code is, and
 * every click for a closed conversation would wait for T3 Code's word on it, which never comes.
 * A server that is running listens at the address it noted, so that address is asked for a
 * connection, away from whoever asks here, and what it said is what the next look goes by.
 *
 * Only an address that has refused every connection for `forMs` says that T3 Code is gone, and
 * only refusals that were heard one soon after another add up to that (`refusalsAfter`,
 * `refusedFor`): a refusal heard too long after the asking before it began (`passed`, more than
 * six seconds by the clock that only goes forward or the calendar's, or four by the one that
 * counts a sleep) begins the count again, whether this program was held up, the machine slept or
 * an asking came late. A shorter while of any of those does not, and counts toward the ten
 * seconds as if the address had been asked all the while. Two readings of the clocks that cannot
 * both be true (`agree`) begin the count again as well, since a sleep could hide behind the one
 * that is wrong. A server that takes a
 * connection, or is too busy to take or refuse one in time, is running, however slowly it
 * answers, and so is one that has not been asked yet, or has refused for a shorter while: taken
 * for gone, a conversation one of its threads holds could be reopened beside the thread. A
 * T3 Code that refuses for that long while it is running is taken for gone until it takes a
 * connection: it could not have been asked which thread holds a conversation in that time
 * either, and a click waits no longer than that for its word as it is.
 *
 * While the address refuses and its note is still believed, it is asked again every two seconds
 * by itself, whether or not anything looks for T3 Code. Otherwise it is asked only as it is
 * looked for: no sooner than five seconds after the last asking while the note is believed, so
 * that a T3 Code that ends later is noticed, and no sooner than two once the note is taken to
 * be left over, so that one that listens again at the address it noted is found. A look goes by
 * what was last heard, so such a T3 Code is found by the look after the one that asked.
 */
function mayRun(home: string, pid: number, origin: string, forMs: number): boolean {
  const at = addressOf(origin)
  // Nothing can be asked of an address that is none: the note is taken at its word, as it was
  if (!at) return true
  const noted = `${pid} ${origin}`
  let known = listening.get(home)
  if (known?.noted !== noted) {
    // Another process or another address is another server, of which nothing is known yet
    clearTimeout(known?.again)
    if (listening.size >= LISTENING_MOST) {
      for (const dropped of listening.values()) clearTimeout(dropped.again)
      listening.clear()
    }
    known = { noted, refused: undefined, gone: false, askedAt: Number.NEGATIVE_INFINITY, tookAt: Number.NEGATIVE_INFINITY, asking: false, again: undefined }
    listening.set(home, known)
  }
  if (!known.asking && performance.now() - known.askedAt >= (known.gone ? REFUSED_AGAIN_MS : LISTENS_AGAIN_MS)) knockFor(home, known, at, forMs)
  return !known.gone
}

/**
 * Whether this server's address has taken a connection that was asked for after a moment, by the
 * clock that only goes forward. Nothing is asked for this: it goes by what the looking for the
 * server has heard (`mayRun`), so a T3 Code that is awaited is not asked more often than any.
 */
export function t3TookSince(t3: T3, moment: number): boolean {
  const known = listening.get(t3.home)
  if (!known?.noted.endsWith(` ${t3.origin}`)) return false
  return known.tookAt > moment
}

/** Asks the address a note names for a connection, and keeps what it said for the next look. */
function knockFor(home: string, known: Listening, at: { host: string; port: number }, forMs: number): void {
  // This is the asking that was put off, or comes in its place
  clearTimeout(known.again)
  known.again = undefined
  known.asking = true
  const asked = moment()
  known.askedAt = asked.ran
  void knock(at.host, at.port).then((how) => {
    known.asking = false
    // The note names another server by now: what this one said is nobody's
    if (listening.get(home) !== known) return
    const heard = moment()
    known.refused = refusalsAfter(known.refused, how, asked, heard)
    if (how !== 'refused') {
      if (how === 'taken') known.tookAt = asked.ran
      known.gone = false
      return
    }
    // A note that was given up stays so for as long as its address refuses, however seldom it is asked: only what is not a refusal brings it back
    if (!known.gone && refusedFor(known.refused) < forMs) {
      // Not yet for long enough: asked again two seconds after this asking began, whether or not anything looks for T3 Code meanwhile
      known.again = setTimeout(
        () => {
          known.again = undefined
          if (listening.get(home) === known && !known.asking && !known.gone) knockFor(home, known, at, forMs)
        },
        Math.max(0, REFUSED_AGAIN_MS - (heard.ran - asked.ran)),
      )
      known.again.unref?.()
      return
    }
    known.gone = true
    tell?.(
      `T3 Code’s note of its server names a process that is running and an address that has refused every connection for ${Math.round(forMs / 1000)} seconds, so the note is taken to be left over from a T3 Code that has ended, and T3 Code as not running here (t3_note_stale)`,
      home,
    )
  })
}

/**
 * The T3 Code server running for this person on this machine, or nothing. T3 Code notes where
 * its server is in the folder it keeps its things in, which is `~/.t3` unless `T3CODE_HOME`
 * names another. Only a server that answers on this machine itself is ever asked anything, and
 * a note whose address has refused every connection for `refusedForMs` is of no server
 * (`mayRun`): `REFUSED_FOR_MS`, which only a test shortens.
 */
export function t3Server(home = process.env.T3CODE_HOME || path.join(os.homedir(), '.t3'), refusedForMs = REFUSED_FOR_MS): T3 | undefined {
  const noted = readJson<{ pid?: unknown; origin?: unknown; serverVersion?: unknown }>(path.join(home, 'userdata', 'server-runtime.json'))
  if (!noted || typeof noted.pid !== 'number' || typeof noted.origin !== 'string') return undefined
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/.test(noted.origin)) return undefined
  try {
    process.kill(noted.pid, 0)
  } catch {
    return undefined
  }
  // The number may be another program's by now
  if (!mayRun(home, noted.pid, noted.origin, refusedForMs)) return undefined
  // Its own program where the system names it and it is T3 Code's, and otherwise the one T3 Code keeps in its folder
  const program = programOf(noted.pid)
  if (program && /^t3(\.exe)?$/i.test(path.basename(program))) return { origin: noted.origin, home, command: [program] }
  const found = t3Command(home, noted.serverVersion)
  return { origin: noted.origin, home, command: found?.command ?? null, ...(found?.env ? { env: found.env } : {}) }
}

/** The session T3 Code issued to It, for as long as it lasts. Never written down. */
let session: { home: string; token: string; until: number } | undefined
/**
 * The asking for a session that is under way. Every pass that needs a session waits on this one,
 * and a pass that runs out of time stops waiting without ending it: T3 Code's own command can
 * take longer to start than a pass may last, which on Windows it was not known not to, and a
 * session it gives late is there for the next pass.
 */
let issuing: { home: string; answer: Promise<string | undefined> } | undefined
/** Why T3 Code gave It no session when it was last asked, in this program's own words, and nothing once it has given one. */
let refusal: string | undefined

/** Why T3 Code gave It no session when it was last asked, for the connector to say: nothing once it has given one. */
export const t3Refusal = (): string | undefined => refusal

/** Asks T3 Code's own command for a session that may read threads and send to them. Nothing where it gave none, or none before the signal. */
function issued(t3: T3, signal?: AbortSignal): Promise<string | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined)
  if (session && session.home === t3.home && Date.now() < session.until - 60_000) return Promise.resolve(session.token)
  const command = t3.command
  if (!command?.length) {
    refusal = 'its own command is not on this machine'
    return Promise.resolve(undefined)
  }
  if (!issuing || issuing.home !== t3.home) {
    const answer: Promise<string | undefined> = issue(t3, command).finally(() => {
      if (issuing?.answer === answer) issuing = undefined
    })
    issuing = { home: t3.home, answer }
  }
  const answer = issuing.answer
  if (!signal) return answer
  return new Promise((resolve) => {
    const giveUp = () => resolve(undefined)
    signal.addEventListener('abort', giveUp, { once: true })
    void answer.then((token) => {
      signal.removeEventListener('abort', giveUp)
      resolve(token)
    })
  })
}

/** Runs T3 Code's own command once for a session, and keeps what it gives. */
function issue(t3: T3, command: string[]): Promise<string | undefined> {
  const refused = (why: string) => {
    refusal = why
    return undefined
  }
  return new Promise((resolve) => {
    try {
      execFile(
        command[0]!,
        [
          ...command.slice(1),
          'auth',
          'session',
          'issue',
          '--base-dir',
          t3.home,
          '--scope',
          'orchestration:read',
          '--scope',
          'orchestration:operate',
          '--ttl',
          '12h',
          '--label',
          'It',
          '--json',
        ],
        { timeout: ANSWER_MS, windowsHide: true, maxBuffer: 1024 * 1024, ...(t3.env ? { env: { ...process.env, ...t3.env } } : {}) },
        (err, stdout) => {
          // Said in words of this program's own: the error's would name where the command is
          if (err) {
            const e = err as { code?: unknown; killed?: boolean }
            return resolve(
              refused(
                e.killed
                  ? 'its own command did not answer in twenty seconds'
                  : e.code === 'ENOENT'
                    ? 'its own command was not found'
                    : typeof e.code === 'number'
                      ? `its own command ended with code ${e.code}`
                      : 'its own command could not be started',
              ),
            )
          }
          try {
            const said = JSON.parse(String(stdout)) as { token?: unknown; expiresAt?: unknown }
            if (typeof said.token !== 'string' || !said.token) return resolve(refused('its own command gave no session'))
            const until = typeof said.expiresAt === 'string' ? Date.parse(said.expiresAt) : Number.NaN
            session = { home: t3.home, token: said.token, until: Number.isFinite(until) ? until : Date.now() + 3_600_000 }
            refusal = undefined
            resolve(said.token)
          } catch {
            resolve(refused('its own command gave no session'))
          }
        },
      )
    } catch {
      resolve(refused('its own command could not be started'))
    }
  })
}

/**
 * Asks the server one thing over HTTP, as It's session. Nothing where it could not be asked or
 * refused. Asked on a connection of this program's own, as It's own backend is: the server is
 * on this machine, and a proxy named in the environment would otherwise be handed the session
 * and everything said under it.
 */
async function ask<T>(t3: T3, method: 'GET' | 'POST', pathname: string, signal?: AbortSignal): Promise<T | undefined> {
  for (let tried = 0; tried < 2; tried++) {
    const token = await issued(t3, signal)
    if (!token) return undefined
    try {
      const answer = await direct(`${t3.origin}${pathname}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'x-t3-orchestration-protocol': PROTOCOL },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]) : AbortSignal.timeout(ANSWER_MS),
      })
      // A session the server no longer knows (it was started anew, or the session was revoked) is asked for afresh, once
      if (answer.status === 401 && tried === 0) {
        session = undefined
        continue
      }
      if (!answer.ok) return undefined
      return (await answer.json()) as T
    } catch {
      return undefined
    }
  }
  return undefined
}

/** The agent app's name for itself in T3 Code, where It knows it. Only how likely a thread is goes by this. */
const DRIVER: Record<string, string> = { 'claude-code': 'claudeAgent', codex: 'codex' }
/** The agent app It knows by each of those names, which T3 Code gives the program it runs a conversation with. */
const HARNESS = new Map(Object.entries(DRIVER).map(([harness, driver]) => [driver, harness]))
/** How lately a thread that is not in the middle of a run has to have changed to be looked into for a conversation that is heard from. */
const LIVELY_MS = 10 * 60_000
/** How many threads are looked into, at most, for a conversation that is heard from. */
const LOOKED_INTO_HEARD = 8

interface ShellThread {
  id?: unknown
  projectId?: unknown
  providerInstanceId?: unknown
  worktreePath?: unknown
  updatedAt?: unknown
  deletedAt?: unknown
  archivedAt?: unknown
}

/**
 * The threads of a list that a conversation may be, the likeliest first: those of a project
 * the conversation's folder is in, then those run by the same agent app, and among equals the
 * one that changed last. A thread that was archived or deleted is none of them.
 */
export function likeliest(
  shell: { threads?: unknown; projects?: unknown },
  of: { harness: string; cwd?: string },
  most = LOOKED_INTO,
  platform: string = process.platform,
): string[] {
  const inFolder = folderTest(shell, of, platform)
  return openThreads(shell)
    .map((t) => ({
      id: t.id,
      score: (inFolder(t) ? 2 : 0) + (DRIVER[of.harness] !== undefined && t.providerInstanceId === DRIVER[of.harness] ? 1 : 0),
      at: typeof t.updatedAt === 'string' ? Date.parse(t.updatedAt) || 0 : 0,
    }))
    .sort((a, b) => b.score - a.score || b.at - a.at)
    .slice(0, most)
    .map((t) => t.id)
}

/** The threads of a list that are neither archived nor deleted. */
const openThreads = (shell: { threads?: unknown }): (ShellThread & { id: string })[] =>
  (Array.isArray(shell.threads) ? (shell.threads as ShellThread[]) : []).filter(
    (t): t is ShellThread & { id: string } => typeof t?.id === 'string' && !t.deletedAt && !t.archivedAt,
  )

/**
 * The threads of a list that work in a conversation's folder: those whose worktree, or the folder
 * of whose project, is that folder or holds it. T3 Code runs a thread's agent app in the thread's
 * worktree, or in its project's folder where it has none, and Claude Code and Codex each keep a
 * conversation under the folder it was begun in, so a thread that holds a conversation is one of
 * these. Nothing where the conversation's folder is not known: then any thread may be the one.
 */
export function nearby(shell: { threads?: unknown; projects?: unknown }, of: { cwd?: string }, platform: string = process.platform): string[] | undefined {
  if (of.cwd === undefined) return undefined
  const inFolder = folderTest(shell, of, platform)
  return openThreads(shell)
    .filter(inFolder)
    .map((t) => t.id)
}

/**
 * Each folder as the system named it when last asked, and when that was, by the folder and the
 * system it is named for. A workspace names thousands of worktrees, many of them removed since,
 * and every listing of every search asks of them all: asked of the disk at most once in ten
 * minutes each, and no more than so many kept, the oldest let go of first.
 */
const realNames = new Map<string, { to: string | undefined; at: number }>()
const REAL_NAMES_MS = 10 * 60_000
const REAL_NAMES_MOST = 20_000

/** Whether a thread of a list works in a conversation's folder, as `nearby` says. */
function folderTest(shell: { projects?: unknown }, of: { cwd?: string }, platform: string): (t: ShellThread) => boolean {
  const roots = new Map<string, string>()
  for (const p of Array.isArray(shell.projects) ? (shell.projects as { id?: unknown; workspaceRoot?: unknown }[]) : [])
    if (typeof p?.id === 'string' && typeof p.workspaceRoot === 'string') roots.set(p.id, p.workspaceRoot)
  // Windows takes either stroke between the parts of a folder's name, and a letter in either
  // case, and T3 Code and an agent app need not write the same: each is written one way before
  // the two are compared
  const windows = platform === 'win32'
  // The stroke of the system the folders are named for, which a test may name apart from the one it runs on
  const stroke = windows ? '\\' : '/'
  const plain = (folder: string) => (windows ? folder.replaceAll('/', '\\').toLowerCase() : folder)
  // A folder may also be named by a link to it, which T3 Code may keep and the agent app, which
  // was started in it, does not: on a Mac a folder in /tmp is /private/tmp to the app. So each is
  // also taken as the system names it, where it is on this machine, once for each folder
  const real = new Map<string, string | undefined>()
  /** The folder as the system names it, by the nearest folder of it that is there, where any is. */
  const realOf = (folder: string): string | undefined => {
    const p = windows ? path.win32 : path.posix
    for (let at = folder, rest = ''; ; ) {
      try {
        return p.join(realpathSync.native(at), rest)
      } catch {}
      const up = p.dirname(at)
      if (up === at) return undefined
      rest = p.join(p.basename(at), rest)
      at = up
    }
  }
  const named = (folder: string): string[] => {
    if (!real.has(folder)) {
      let to: string | undefined
      if (platform === process.platform) {
        const now = Date.now()
        const kept = realNames.get(folder)
        if (kept && now - kept.at >= 0 && now - kept.at < REAL_NAMES_MS) to = kept.to
        else {
          to = realOf(folder)
          realNames.delete(folder)
          realNames.set(folder, { to, at: now })
          while (realNames.size > REAL_NAMES_MOST) realNames.delete(realNames.keys().next().value!)
        }
      }
      real.set(folder, to !== undefined && plain(to) !== plain(folder) ? plain(to) : undefined)
    }
    const to = real.get(folder)
    return to === undefined ? [plain(folder)] : [plain(folder), to]
  }
  const cwds = of.cwd === undefined ? [] : named(of.cwd)
  const within = (root: unknown) => {
    if (typeof root !== 'string' || !root) return false
    return named(root).some((under) => cwds.some((cwd) => cwd === under || (cwd.startsWith(under) && (under.endsWith(stroke) || cwd[under.length] === stroke))))
  }
  return (t) => within(t.worktreePath) || within(roots.get(String(t.projectId)))
}

/**
 * The thread that holds the conversation, where what T3 Code says of a thread names one of these
 * ids as the id its agent app gave it: the conversation's own thread, which is the thread asked
 * about unless the snapshot says it is another's. A thread's snapshot can also list the
 * conversations of other threads, as a Codex thread lists those of the threads forked from it,
 * each of which is a thread of its own and holds its own conversation, even where T3 Code no
 * longer lists it among the threads it has open. A server that does not say which thread a
 * conversation is of is taken at its word. Nothing where the snapshot names none of the ids.
 */
export function holderIn(snapshot: unknown, thread: string, ids: readonly string[]): string | undefined {
  const threads = (snapshot as { projection?: { providerThreads?: unknown } } | null)?.projection?.providerThreads
  if (!Array.isArray(threads)) return undefined
  for (const p of threads) {
    const of = p as { appThreadId?: unknown; nativeThreadRef?: { nativeId?: unknown } } | null
    const id = of?.nativeThreadRef?.nativeId
    if (typeof id === 'string' && ids.includes(id)) return typeof of?.appThreadId === 'string' && of.appThreadId ? of.appThreadId : thread
  }
  return undefined
}

/** A conversation as It names it: the agent app, and the id the app gave it. */
export interface Conversation {
  harness: string
  id: string
}

/**
 * The conversations a thread has run, as T3 Code's snapshot of the thread says: the one it runs
 * now, and those it ran before it was switched to another agent app. Only the thread's own
 * count: one that a helper runs for one of its turns is the helper's, and one of another thread
 * is that thread's. Nor does one of an agent app It does not know, or one whose id T3 Code has
 * not had from the app itself.
 */
export function conversationsOf(snapshot: unknown, thread: string): { now: Conversation | null; before: Conversation[] } {
  const projection = (snapshot as { projection?: { thread?: { id?: unknown; activeProviderThreadId?: unknown }; providerThreads?: unknown } } | null)
    ?.projection
  if (projection?.thread?.id !== thread || !Array.isArray(projection.providerThreads)) return { now: null, before: [] }
  const own: { provider: unknown; conversation: Conversation }[] = []
  for (const p of projection.providerThreads as {
    id?: unknown
    driver?: unknown
    appThreadId?: unknown
    ownerNodeId?: unknown
    nativeThreadRef?: { nativeId?: unknown; strength?: unknown } | null
  }[]) {
    if (p?.appThreadId !== thread || p.ownerNodeId !== null) continue
    const harness = typeof p.driver === 'string' ? HARNESS.get(p.driver) : undefined
    const id = p.nativeThreadRef?.nativeId
    if (harness && typeof id === 'string' && id && p.nativeThreadRef?.strength === 'strong') own.push({ provider: p.id, conversation: { harness, id } })
  }
  const active = projection.thread.activeProviderThreadId
  const now = (typeof active === 'string' && own.find((o) => o.provider === active)?.conversation) || null
  const before = new Map<string, Conversation>()
  for (const { conversation: c } of own) if (c.harness !== now?.harness || c.id !== now.id) before.set(JSON.stringify([c.harness, c.id]), c)
  return { now, before: [...before.values()] }
}

/** What the listing of the threads says of one that is running or has changed lately. */
type LivelyThread = ShellThread & { activeRunId?: unknown }
/** What was read of one thread, and when. */
interface ThreadSaid {
  at: number
  /** When the listing says the thread changed last, where what was read of it holds until it changes again. */
  changed: string | undefined
  said: Promise<ReturnType<typeof conversationsOf> | undefined>
}
/**
 * What T3 Code has said of its threads, kept from one look for a conversation that is heard from
 * to the next (`t3Running`). A machine has dozens of conversations open, and each of them is
 * looked for by itself, most of them in vain, at about the same moment. Everything they ask is
 * the same: the listing of all the threads, which is megabytes in a large workspace, and then
 * the same few threads, each with all it holds. Only what a look goes by is kept of either.
 *
 * What each T3 Code said is kept apart. Where another one runs here by the next look, a look that
 * still waits for the earlier one goes on with what that one says, and the others never hear it.
 */
export interface T3Said {
  of?: SaidBy
}
interface SaidBy {
  scope: string
  listing?: { at: number; said: Promise<{ threads: LivelyThread[]; projects: unknown } | undefined> }
  threads: Map<string, ThreadSaid>
}
export const t3Said = (): T3Said => ({})
/** How long an answer of T3 Code's is taken for what it would say now: about as long as it takes every open conversation to be heard from once. */
const SAID_MS = 2_000
/** How many threads' conversations are kept, the ones read longest ago forgotten first. */
const SAID_MOST = 1000

/**
 * What T3 Code says, waited for only as long as this look has time, and nothing past that. What
 * several looks share is asked for with a limit of its own (`DISCOVERY_MS`) and goes on being
 * asked: ended with the time of the look that happened to ask first, it would tell the others
 * nothing, and each would pass over its own thread.
 */
function inTime<A>(said: Promise<A | undefined>, signal: AbortSignal): Promise<A | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const over = () => resolve(undefined)
    signal.addEventListener('abort', over, { once: true })
    const heard = (answer?: A) => {
      signal.removeEventListener('abort', over)
      resolve(answer)
    }
    said.then(heard, () => heard())
  })
}

/** The threads that are running or changed in the last few minutes, as T3 Code lists them now or did a moment ago. */
function livelyThreads(t3: T3, said: SaidBy) {
  if (said.listing && performance.now() - said.listing.at < SAID_MS) return said.listing.said
  const listing = {
    at: performance.now(),
    said: ask<{ threads?: unknown; projects?: unknown }>(t3, 'GET', '/api/orchestration/shell', AbortSignal.timeout(DISCOVERY_MS)).then((shell) => {
      // An answer that did not come is no answer for the next look either
      if (!shell || !Array.isArray(shell.threads)) {
        if (said.listing === listing) said.listing = undefined
        return undefined
      }
      const lately = Date.now() - LIVELY_MS
      const lively = (t: LivelyThread | null) => typeof t?.activeRunId === 'string' || (typeof t?.updatedAt === 'string' && Date.parse(t.updatedAt) > lately)
      return { threads: (shell.threads as LivelyThread[]).filter(lively), projects: shell.projects }
    }),
  }
  said.listing = listing
  return listing.said
}

/**
 * The conversations of a thread, as T3 Code says now or said a moment ago. Where the listing says
 * of the thread that nothing of it runs and that it has not changed since it was read, what was
 * read of it then holds, as it does for a search (`t3ThreadOf`), once it names a conversation: one
 * that has none yet is read again.
 */
function conversationsIn(t3: T3, thread: string, listed: LivelyThread | undefined, said: SaidBy) {
  const changed = typeof listed?.updatedAt === 'string' && typeof listed.activeRunId !== 'string' ? listed.updatedAt : undefined
  const kept = said.threads.get(thread)
  if (kept && (performance.now() - kept.at < SAID_MS || (changed !== undefined && kept.changed === changed))) return kept.said
  const reading: ThreadSaid = {
    at: performance.now(),
    changed,
    said: ask(t3, 'GET', `/api/orchestration/threads/${encodeURIComponent(thread)}/bounded`, AbortSignal.timeout(DISCOVERY_MS)).then((snapshot) => {
      if (snapshot !== undefined) {
        const its = conversationsOf(snapshot, thread)
        if (!its.now) reading.changed = undefined
        return its
      }
      if (said.threads.get(thread) === reading) said.threads.delete(thread)
      return undefined
    }),
  }
  said.threads.delete(thread)
  said.threads.set(thread, reading)
  while (said.threads.size > SAID_MOST) said.threads.delete(said.threads.keys().next().value!)
  return reading.said
}

/**
 * The thread that runs a conversation at this moment, and the conversations that thread ran
 * before, as asked when the conversation is heard from. Most conversations that are heard from
 * are in no thread at all, so few threads are read for this: the one It knows the conversation
 * to be in, where it knows one, and otherwise those in the middle of a run or changed in the last
 * few minutes, the likeliest first, and no more than eight of them. Nothing where none of them
 * runs this very conversation now, by any of the ids it is known by, or T3 Code could not say.
 * What T3 Code said to the looks for other conversations a moment ago is `lately`.
 */
export async function t3Running(
  t3: T3,
  of: { harness: string; ids: readonly string[]; cwd?: string },
  known?: string,
  signal: AbortSignal = AbortSignal.timeout(DISCOVERY_MS),
  lately: T3Said = t3Said(),
): Promise<{ thread: string; before: Conversation[] } | undefined> {
  const scope = JSON.stringify([t3.home, t3.origin])
  if (lately.of?.scope !== scope) lately.of = { scope, threads: new Map() }
  const said = lately.of
  let candidates = known === undefined ? [] : [known]
  const listed = new Map<string, LivelyThread>()
  if (known === undefined) {
    const lively = await inTime(livelyThreads(t3, said), signal)
    if (!lively) return undefined
    for (const t of lively.threads) if (typeof t.id === 'string') listed.set(t.id, t)
    candidates = likeliest(lively, of, LOOKED_INTO_HEARD)
  }
  for (const thread of candidates) {
    if (signal.aborted) return undefined
    const its = await inTime(conversationsIn(t3, thread, listed.get(thread), said), signal)
    if (its?.now?.harness === of.harness && of.ids.includes(its.now.id)) return { thread, before: its.before }
  }
  return undefined
}

/** How many of the threads that are running or changed lately are read at most to say whether one of them runs a conversation now, and how many of them at once. */
const NOW_MOST = 24
const NOW_AT_ONCE = 4

/** Whether a thread runs a conversation now: the thread, none at all, or not known. */
export type T3Now = { status: 'found'; thread: string } | { status: 'none' } | { status: 'unknown' }

/**
 * Whether a thread of T3 Code runs a conversation at this moment, as asked by a command that the
 * conversation runs at this moment. A thread that runs such a conversation is in the middle of a
 * run, or changed in the last few minutes, so only those are read, which in a workspace of many
 * hundreds of threads are a few: every one of them, the likeliest first and a few at a time. It is
 * `none` only where every one of them was read and none runs the conversation now, by any of the
 * ids it is known by. It is `unknown` where T3 Code could not be asked, a thread could not be
 * read, there were more of them than are read, or the time ran out first.
 */
export async function t3RunsNow(
  t3: T3,
  of: { harness: string; ids: readonly string[]; cwd?: string },
  signal: AbortSignal = AbortSignal.timeout(DISCOVERY_MS),
): Promise<T3Now> {
  const shell = await ask<{ threads?: unknown; projects?: unknown }>(t3, 'GET', '/api/orchestration/shell', signal)
  if (!shell || !Array.isArray(shell.threads)) return { status: 'unknown' }
  const lately = Date.now() - LIVELY_MS
  const lively = (shell.threads as { activeRunId?: unknown; updatedAt?: unknown }[]).filter(
    (t) => typeof t?.activeRunId === 'string' || (typeof t?.updatedAt === 'string' && Date.parse(t.updatedAt) > lately),
  )
  const candidates = likeliest({ threads: lively, projects: shell.projects }, of, Number.POSITIVE_INFINITY)
  let sure = candidates.length <= NOW_MOST
  for (let at = 0; at < Math.min(candidates.length, NOW_MOST); at += NOW_AT_ONCE) {
    if (signal.aborted) return { status: 'unknown' }
    const batch = candidates.slice(at, Math.min(at + NOW_AT_ONCE, NOW_MOST))
    const snapshots = await Promise.all(batch.map((thread) => ask(t3, 'GET', `/api/orchestration/threads/${encodeURIComponent(thread)}/bounded`, signal)))
    for (const [i, thread] of batch.entries()) {
      const { now } = conversationsOf(snapshots[i], thread)
      if (now?.harness === of.harness && of.ids.includes(now.id)) return { status: 'found', thread }
      // A thread that could not be read may be the one
      if (snapshots[i] === undefined) sure = false
    }
  }
  return sure && !signal.aborted ? { status: 'none' } : { status: 'unknown' }
}

/**
 * Whether one thread of T3 Code runs a conversation at this moment, as T3 Code's own snapshot of
 * that very thread says, in the way `t3Running` reads it: the thread's own conversation, the one
 * it runs now, by the agent app and by any of the ids it is known by. A thread that T3 Code says is
 * archived or deleted runs none. Asked of the thread that a command's environment names
 * (`T3CODE_THREAD_ID`), which is the command's word and nothing more: only T3 Code's answer
 * counts, so it is false where the thread runs another conversation, ran this one before, is
 * not there, or could not be read.
 */
export async function t3RunsIn(
  t3: T3,
  thread: string,
  of: { harness: string; ids: readonly string[] },
  signal: AbortSignal = AbortSignal.timeout(DISCOVERY_MS),
): Promise<boolean> {
  if (!thread || signal.aborted) return false
  const snapshot = await ask<{ projection?: { thread?: { deletedAt?: unknown; archivedAt?: unknown } } }>(
    t3,
    'GET',
    `/api/orchestration/threads/${encodeURIComponent(thread)}/bounded`,
    signal,
  )
  const own = snapshot?.projection?.thread
  if (!own || own.deletedAt || own.archivedAt) return false
  const { now } = conversationsOf(snapshot, thread)
  return now?.harness === of.harness && of.ids.includes(now.id)
}

/** How a run of a thread ends, as T3 Code names it: a run in any other state is not over. */
const RUN_OVER = new Set(['completed', 'interrupted', 'failed', 'cancelled', 'rolled_back'])

/**
 * Whether a thread of T3 Code is running a turn, as T3 Code's own snapshot of that very thread
 * says: true where any of its runs is not over, which is so of a run that waits for the person
 * as well, and false where every one of them is. Nothing where the snapshot is not of that
 * thread or says nothing of its runs. A run in a state It does not know is taken not to be over.
 */
export function turnRunningIn(snapshot: unknown, thread: string): boolean | undefined {
  const projection = (snapshot as { projection?: { thread?: { id?: unknown }; runs?: unknown } } | null)?.projection
  if (projection?.thread?.id !== thread || !Array.isArray(projection.runs)) return undefined
  return projection.runs.some((run: { status?: unknown } | null) => typeof run?.status !== 'string' || !RUN_OVER.has(run.status))
}

/**
 * Whether a thread of T3 Code is running a turn at this moment (`turnRunningIn`). Nothing where
 * the thread could not be read.
 */
export async function t3TurnRunning(t3: T3, thread: string, signal: AbortSignal = AbortSignal.timeout(DISCOVERY_MS)): Promise<boolean | undefined> {
  if (!thread || signal.aborted) return undefined
  return turnRunningIn(await ask(t3, 'GET', `/api/orchestration/threads/${encodeURIComponent(thread)}/bounded`, signal), thread)
}

/**
 * How far the looking for one conversation's thread has come. It is done in searches, each of
 * which lists the threads once and reads at most so many of them, and what is kept from one
 * search to the next is which threads were read and do not hold the conversation, and which
 * could not be read. It belongs to one server and one set of the conversation's ids.
 */
export interface T3Search {
  scope?: string
  /** What the listing of the search under way says of when each active thread last changed. Nothing before that search has listed them. */
  listed?: Map<string, string | undefined>
  /** The threads the search under way has still to read, in the order it reads them. */
  pending: string[]
  /** The threads the search under way has asked for, those that could not be read included. */
  read: number
  /** The threads the search under way has tried, so that trying one again is not counted as progress. */
  attempted: Set<string>
  /** The threads read that do not hold the conversation, by when the listing said each last changed. */
  cleared: Map<string, string | undefined>
  /** The threads that could not be read when last asked for, and how many times in a row they could not. */
  unread: Map<string, number>
  /**
   * The threads that work in the conversation's folder (`nearby`), as the last listing said, which
   * a search reads first: nothing where the folder is not known, or before anything was listed.
   */
  near?: Set<string>
  /** How many threads the last listing named, archived and deleted ones left out. */
  listedCount?: number
}

/** The looking for a conversation's thread before it has begun. */
export function t3Search(): T3Search {
  return { pending: [], read: 0, attempted: new Set(), cleared: new Map(), unread: new Map() }
}

/** How many thread ids a search holds, in everything it keeps. */
export function t3Held(search: T3Search): number {
  return (search.listed?.size ?? 0) + search.pending.length + search.attempted.size + search.cleared.size + search.unread.size
}

/**
 * What a search said. `near`, where a search goes on, is whether every thread that works in the
 * conversation's folder has been read and none holds it, as the last listing named them.
 */
export type T3ThreadResult =
  | { status: 'found'; thread: string }
  | { status: 'absent' }
  | { status: 'limited'; near: boolean }
  | { status: 'incomplete'; progressed: boolean; near: boolean }

/** How many threads a search has read and found not to hold its conversation, and how many the last listing named. */
export function t3Counted(search: T3Search): { read: number; listed: number } {
  return { read: search.cleared.size, listed: search.listedCount ?? 0 }
}

/**
 * Whether every thread that works in the conversation's folder has been read, and none holds it,
 * as the search stands at this moment: a listing that finds one of them changed, or a search
 * for other ids, makes it untrue at once, before the pass that listed them is over.
 */
export const t3NearRead = (search: T3Search): boolean => search.near !== undefined && [...search.near].every((id) => search.cleared.has(id))

/**
 * Reads another batch of the active threads that may hold a conversation, the likeliest first.
 * A search that has read as many as one search may, with threads still to read, says
 * `limited`, and the next call begins the next search, over a new listing: it reads the threads
 * that no search has read, and a thread read before only where the listing says it has changed
 * since. A thread that cannot be read goes behind the others of its search. The next search
 * tries it again in its place, and once it could not be read twice in a row, behind every thread
 * not yet read, so that threads that cannot be read never keep a search from the rest. Only
 * where every thread of the listing has been read, and none holds the conversation, does a
 * search say that it is absent. The threads that work in the conversation's folder come first,
 * a few are read at once, and a search that goes on says whether every one of those has been
 * read and found not to hold it, which a large workspace reaches long before the rest.
 */
export async function t3ThreadOf(
  t3: T3,
  of: { harness: string; ids: readonly string[]; cwd?: string },
  search: T3Search = t3Search(),
  signal: AbortSignal = AbortSignal.timeout(DISCOVERY_MS),
): Promise<T3ThreadResult> {
  const scope = JSON.stringify([t3.home, t3.origin, of.harness, [...of.ids].sort(), of.cwd])
  if (search.scope !== scope) {
    search.scope = scope
    search.listed = undefined
    search.near = undefined
    search.listedCount = undefined
    search.cleared.clear()
    search.unread.clear()
  }
  if (!search.listed) {
    const shell = await ask<{ threads?: unknown; projects?: unknown }>(t3, 'GET', '/api/orchestration/shell', signal)
    if (!shell || !Array.isArray(shell.threads)) return { status: 'incomplete', progressed: false, near: t3NearRead(search) }
    const changed = new Map<string, string | undefined>()
    for (const t of shell.threads as ShellThread[]) if (typeof t?.id === 'string') changed.set(t.id, typeof t.updatedAt === 'string' ? t.updatedAt : undefined)
    const listed = new Map(likeliest(shell, of, Number.POSITIVE_INFINITY).map((id) => [id, changed.get(id)]))
    // What was read of a thread holds for as long as it is listed and has not changed
    for (const [id, at] of search.cleared) if (!listed.has(id) || listed.get(id) !== at) search.cleared.delete(id)
    for (const id of search.unread.keys()) if (!listed.has(id)) search.unread.delete(id)
    const left = [...listed.keys()].filter((id) => !search.cleared.has(id))
    const behind = (id: string) => (search.unread.get(id) ?? 0) >= 2
    search.listed = listed
    search.listedCount = listed.size
    const near = nearby(shell, of)
    search.near = near === undefined ? undefined : new Set(near)
    search.pending = [...left.filter((id) => !behind(id)), ...left.filter(behind)]
    search.read = 0
    search.attempted.clear()
  }
  let progressed = false
  let left = Math.min(LOOKED_INTO, search.pending.length, SEARCH_READS - search.read)
  while (left > 0 && !signal.aborted) {
    // A few at a time, in the order of the search
    const batch = search.pending.splice(0, Math.min(READ_AT_ONCE, left))
    left -= batch.length
    for (const id of batch) {
      if (!search.attempted.has(id)) progressed = true
      search.attempted.add(id)
      search.read++
    }
    // One thread holds a conversation, so the first answer that names it ends the batch, and the
    // others are not waited for. What they say after that is not taken into the search
    const holder = await new Promise<string | undefined>((resolve) => {
      let over = false
      let answering = batch.length
      for (const id of batch)
        void ask<{ projection?: { providerThreads?: unknown } }>(t3, 'GET', `/api/orchestration/threads/${encodeURIComponent(id)}/bounded`, signal).then(
          (snapshot) => {
            if (over) return
            if (!Array.isArray(snapshot?.projection?.providerThreads)) {
              search.unread.set(id, (search.unread.get(id) ?? 0) + 1)
              search.pending.push(id)
            } else {
              // Found in a thread's snapshot, it is the thread the snapshot says holds it, which may be another one
              const holder = holderIn(snapshot, id, of.ids)
              if (holder) {
                over = true
                return resolve(holder)
              }
              progressed = true
              search.unread.delete(id)
              search.cleared.set(id, search.listed!.get(id))
            }
            if (--answering === 0) resolve(undefined)
          },
        )
    })
    if (holder) return { status: 'found', thread: holder }
  }
  if (!search.pending.length) return { status: 'absent' }
  if (search.read >= SEARCH_READS) {
    // Until the next search lists the threads again, it holds only what was read
    search.listed = undefined
    search.pending = []
    search.attempted.clear()
    return { status: 'limited', near: t3NearRead(search) }
  }
  return { status: 'incomplete', progressed, near: t3NearRead(search) }
}

/** How many times T3 Code has refused each message It is putting to a thread, by what the message is (see `t3Send`). */
const refusedSends = new Map<string, number>()
/** As many messages as are remembered as refused, the oldest forgotten first. */
const REFUSED_SENDS_MOST = 1000
/** The messages whose last sending went unanswered, so that T3 Code may have them. */
const unansweredSends = new Set<string>()
/** How many times T3 Code has refused this message, as far as this program has heard. */
export const timesRefused = (what: string): number => refusedSends.get(what) ?? 0
/** Notes how many times T3 Code had refused this message before this program began, so that it is sent under the number it had. */
export const refusedBefore = (what: string, times: number): void => {
  if (times > timesRefused(what)) refusedSends.set(what, times)
}
/** Whether this message's last sending went unanswered, so that it may be in the thread already and is to be sent again as it was. */
export const wentUnanswered = (what: string): boolean => unansweredSends.has(what)
/**
 * Notes how a message's sending ended: taken, nothing more is owed for it; refused by T3 Code,
 * the next sending is a new command; unanswered, the next sending is the same command again.
 */
export function sendEnded(what: string, ended: 'taken' | 'refused' | 'unanswered'): void {
  if (ended === 'unanswered') {
    unansweredSends.delete(what)
    unansweredSends.add(what)
    for (const old of unansweredSends) {
      if (unansweredSends.size <= REFUSED_SENDS_MOST) break
      unansweredSends.delete(old)
    }
    return
  }
  unansweredSends.delete(what)
  const times = timesRefused(what)
  refusedSends.delete(what)
  if (ended === 'taken') return
  refusedSends.set(what, times + 1)
  for (const old of refusedSends.keys()) {
    if (refusedSends.size <= REFUSED_SENDS_MOST) break
    refusedSends.delete(old)
  }
}

/** An id made from these words, shaped as a UUID, as the ids T3 Code makes itself are: the same words always make the same id. */
function idOf(words: unknown[]): string {
  const hex = createHash('sha256').update(JSON.stringify(words)).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((Number.parseInt(hex[16]!, 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * The ids a message is put to a thread under. T3 Code takes a command once by its id, and answers
 * the same command sent again as it answered it the first time. So a message whose answer was
 * never heard, as where T3 Code took longer than It waits or the connection closed first, is sent
 * again under the same ids, and lands in the thread once however often it is sent. One that T3
 * Code refused is sent again under new ones, since T3 Code would only refuse those ids again.
 */
export function sendIds(thread: string, what: string, refused: number): { commandId: string; messageId: string } {
  return { commandId: idOf(['it', 'command', thread, what, refused]), messageId: idOf(['it', 'message', thread, what, refused]) }
}

const NOT_IN_TIME = 'T3 Code did not answer in time'
/**
 * What T3 Code answered one request over its socket: what it gave back, or why it gave nothing,
 * whether that is T3 Code's own refusal, and whether nothing of what was asked had left this
 * program by then, as where the connection to ask it over never opened.
 */
type Answer = { value: unknown } | { why: string; refused: boolean; unsent?: boolean }

/** What It asks the server to be let in by before it sends anything: a ticket for one connection. Nothing where there was none. */
const ticketOf = async (t3: T3): Promise<string | undefined> => {
  const got = await ask<{ ticket?: unknown }>(t3, 'POST', '/api/auth/websocket-ticket')
  return typeof got?.ticket === 'string' ? got.ticket : undefined
}

/**
 * Asks T3 Code's server one thing over its socket, as It's session, in its orchestration protocol,
 * and waits for its answer. The socket is opened to the server itself, whatever proxy the
 * environment names, since what is asked carries what a person wrote. Its answer, or why there
 * was none, in words that hold nothing of what was asked.
 */
async function overSocket(t3: T3, tag: string, payload: unknown): Promise<Answer> {
  const ticket = await ticketOf(t3)
  if (ticket === undefined) return { why: 'T3 Code did not let It in', refused: false, unsent: true }
  const at = new URL(`${t3.origin.replace(/^http/, 'ws')}/ws`)
  at.searchParams.set('wsTicket', ticket)
  at.searchParams.set('orchestrationProtocol', PROTOCOL)
  return new Promise((resolve) => {
    let socket: WebSocket
    let done = false
    /** Whether the connection has opened, from when on what is asked may be with T3 Code, whatever becomes of the connection. */
    let opened = false
    const end = (answer: Answer) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {}
      resolve('why' in answer && !opened ? { ...answer, unsent: true } : answer)
    }
    const timer = setTimeout(() => end({ why: NOT_IN_TIME, refused: false }), ANSWER_MS)
    try {
      socket = new (directWebSocket())(at)
    } catch {
      return end({ why: 'T3 Code could not be reached', refused: false })
    }
    socket.onopen = () => {
      // Given up on before it opened, it was said that nothing was sent
      if (done) return
      opened = true
      socket.send(JSON.stringify({ _tag: 'Request', id: '1', tag, payload, headers: [] }))
    }
    socket.onerror = () => end({ why: 'T3 Code could not be reached', refused: false })
    socket.onclose = () => end({ why: 'T3 Code closed the connection before it answered', refused: false })
    socket.onmessage = (message) => {
      let frames: unknown[]
      try {
        frames = [JSON.parse(String(message.data))].flat()
      } catch {
        return
      }
      for (const frame of frames as { _tag?: string; requestId?: string; exit?: { _tag?: string; value?: unknown } }[]) {
        if (frame?._tag === 'Ping') socket.send(JSON.stringify({ _tag: 'Pong' }))
        // A server that failed at the request may or may not have done it, so it is asked again under the same ids
        else if (frame?._tag === 'Defect') end({ why: 'T3 Code failed at what It asked', refused: false })
        else if (frame?._tag === 'Exit' && frame.requestId === '1')
          end(frame.exit?._tag === 'Success' ? { value: frame.exit.value } : { why: 'T3 Code refused what It asked', refused: true })
      }
    }
  })
}

/** Why a message was not taken, where T3 Code cannot have it: nothing of it was sent, and T3 Code's address refuses connections, as that of one that has ended does. */
export const T3_ENDED = 'T3 Code had ended, so nothing was sent to it'
/** The same where T3 Code runs and has not let It in, as while it starts. */
export const T3_NOT_YET = 'T3 Code did not let It in yet, so nothing was sent to it'

/** Which of the two it is, where nothing was sent: asked of the address itself. */
async function whyUnsent(t3: T3): Promise<typeof T3_ENDED | typeof T3_NOT_YET> {
  const at = addressOf(t3.origin)
  return at && (await knock(at.host, at.port)) === 'refused' ? T3_ENDED : T3_NOT_YET
}

/** Whether T3 Code lets It in now, asked by itself, with nothing of what waits: null where it does, and otherwise why not. */
export async function t3LetsIn(t3: T3): Promise<null | typeof T3_ENDED | typeof T3_NOT_YET> {
  return (await ticketOf(t3)) === undefined ? whyUnsent(t3) : null
}

/**
 * Puts a message to a thread, as a person typing into it does: T3 Code starts a turn there, or
 * keeps the message for when the turn that is running is over. Null once T3 Code has taken it,
 * and otherwise why it did not, in words that hold nothing of the message. `what` names the
 * message, by the clicks it carries and its form, so that the same message sent again after no
 * answer is the same command to T3 Code (see `sendIds`); without it, each send is a new one.
 * Where T3 Code cannot have it, that is said by `T3_ENDED` or `T3_NOT_YET` alone, and nothing is noted of the message: whether an earlier sending of it went unanswered stays as it was.
 */
export async function t3Send(t3: T3, thread: string, text: string, what?: string): Promise<string | null> {
  const ids = what === undefined ? { commandId: randomUUID(), messageId: randomUUID() } : sendIds(thread, what, timesRefused(what))
  const answer = await overSocket(t3, 'orchestration.dispatchCommand', {
    type: 'message.dispatch',
    createdBy: 'agent',
    creationSource: 'mcp',
    commandId: ids.commandId,
    threadId: thread,
    messageId: ids.messageId,
    text,
    attachments: [],
    deliveryIntent: 'auto',
    dispatchMode: { type: 'start_immediately' },
  })
  if ('why' in answer && answer.unsent) return whyUnsent(t3)
  const why = 'value' in answer ? null : answer.why.replace('what It asked', 'the message')
  if (what !== undefined) sendEnded(what, why === null ? 'taken' : 'refused' in answer && answer.refused ? 'refused' : 'unanswered')
  return why
}

/**
 * Whether a message put to a thread stands there, by the id it was sent under, which its name and
 * the times it was refused make (`sendIds`). Not known where T3 Code cannot be asked, or shows
 * only the latest of a long thread and not this one.
 */
export async function t3HasMessage(
  t3: T3,
  thread: string,
  what: string,
  refused: number,
  signal: AbortSignal = AbortSignal.timeout(DISCOVERY_MS),
): Promise<boolean | undefined> {
  const { messageId } = sendIds(thread, what, refused)
  const snapshot = await ask<{ projection?: { messages?: unknown }; hasMoreHistory?: unknown }>(
    t3,
    'GET',
    `/api/orchestration/threads/${encodeURIComponent(thread)}/bounded`,
    signal,
  )
  const messages = snapshot?.projection?.messages
  if (!Array.isArray(messages)) return undefined
  if (messages.some((m: { id?: unknown } | null) => m?.id === messageId)) return true
  return snapshot!.hasMoreHistory ? undefined : false
}

/**
 * The project of T3 Code's that a folder is, and how a thread is to work in it: the project whose
 * folder it is (`root`), or the project one of whose threads works in it as its own worktree
 * (`existing_worktree`). A folder inside a project's that is neither is no project's: T3 Code
 * would run the thread in the project's own folder, which is not the one the person chose.
 * Archived projects and threads are none. Folders are compared as `nearby` compares them.
 */
export function t3ProjectFor(
  shell: { projects?: unknown; threads?: unknown },
  folder: string,
  platform: string = process.platform,
): { projectId: string; workspaceStrategy: { type: 'root' } | { type: 'existing_worktree'; worktreePath: string } } | undefined {
  const windows = platform === 'win32'
  const p = windows ? path.win32 : path.posix
  const plain = (f: string) => {
    const trimmed = f.length > 1 ? f.replace(windows ? /[\\/]+$/ : /\/+$/, '') || f : f
    return windows ? trimmed.replaceAll('/', '\\').toLowerCase() : trimmed
  }
  const real = (f: string): string | undefined => {
    if (platform !== process.platform) return undefined
    try {
      return plain(realpathSync.native(f))
    } catch {
      return undefined
    }
  }
  const want = new Set([plain(folder), real(folder)].filter((f): f is string => f !== undefined))
  const same = (f: unknown) => typeof f === 'string' && p.isAbsolute(f) && (want.has(plain(f)) || want.has(real(f) ?? '\0'))
  const projects = (Array.isArray(shell.projects) ? shell.projects : []) as {
    id?: unknown
    workspaceRoot?: unknown
    archivedAt?: unknown
    deletedAt?: unknown
  }[]
  const open = projects.filter((pr): pr is { id: string; workspaceRoot: unknown } => typeof pr?.id === 'string' && !pr.archivedAt && !pr.deletedAt)
  const root = open.find((pr) => same(pr.workspaceRoot))
  if (root) return { projectId: root.id, workspaceStrategy: { type: 'root' } }
  const ids = new Set(open.map((pr) => pr.id))
  const thread = openThreads(shell).find((t) => typeof t.projectId === 'string' && ids.has(t.projectId) && same(t.worktreePath))
  if (thread) return { projectId: thread.projectId as string, workspaceStrategy: { type: 'existing_worktree', worktreePath: thread.worktreePath as string } }
  return undefined
}

/** A model T3 Code runs a thread with, as its own shell lists one: the instance of the agent app, the model's name, and its options as T3 Code keeps them. */
interface ModelSelection {
  instanceId: string
  model: string
  options?: unknown
}
const selectionOf = (said: unknown): ModelSelection | undefined => {
  const s = said as { instanceId?: unknown; provider?: unknown; model?: unknown; options?: unknown } | null | undefined
  const instanceId = typeof s?.instanceId === 'string' ? s.instanceId : typeof s?.provider === 'string' ? s.provider : undefined
  if (!instanceId || typeof s?.model !== 'string' || !s.model.trim()) return undefined
  return { instanceId, model: s.model, ...(s.options !== undefined ? { options: s.options } : {}) }
}

/**
 * The model a new thread of an agent app is launched with in a project, as the person last chose
 * one in T3 Code: the project's own default where it is for this app, and otherwise that of the
 * thread of this app that changed last, in the project and then anywhere, and then another
 * project's own default for this app. Nothing where T3 Code
 * has none for this app: It does not guess a model's name, which T3 Code would refuse or, worse,
 * run.
 */
export function t3ModelFor(shell: { projects?: unknown; threads?: unknown }, harness: string, projectId: string): ModelSelection | undefined {
  const driver = DRIVER[harness]
  if (!driver) return undefined
  const project = ((Array.isArray(shell.projects) ? shell.projects : []) as { id?: unknown; defaultModelSelection?: unknown }[]).find(
    (pr) => pr?.id === projectId,
  )
  const own = selectionOf(project?.defaultModelSelection)
  if (own?.instanceId === driver) return own
  const threads = openThreads(shell)
    .map((t) => ({
      t,
      model: selectionOf((t as { modelSelection?: unknown }).modelSelection),
      at: typeof t.updatedAt === 'string' ? Date.parse(t.updatedAt) || 0 : 0,
    }))
    .filter((t) => t.model?.instanceId === driver)
    .sort((a, b) => b.at - a.at)
  const elsewhere = ((Array.isArray(shell.projects) ? shell.projects : []) as { defaultModelSelection?: unknown }[])
    .map((pr) => selectionOf(pr?.defaultModelSelection))
    .find((m) => m?.instanceId === driver)
  return (threads.find((t) => t.t.projectId === projectId) ?? threads[0])?.model ?? elsewhere
}

/** The option of a model in which T3 Code takes its effort, for each app. */
const EFFORT_OPTION: Record<string, string> = { 'claude-code': 'effort', codex: 'reasoningEffort' }

/**
 * The model a workspace's thread is launched with: the one chosen for the start where one was,
 * with the effort chosen in T3 Code's own option for it, and otherwise the one the person last
 * used (`last`), with its effort replaced where one was chosen and its other options as they
 * were. Nothing where neither is there: an effort alone names no model.
 */
export function t3Selection(last: ModelSelection | undefined, harness: string, model?: string | null, effort?: string | null): ModelSelection | undefined {
  const driver = DRIVER[harness]
  const option = EFFORT_OPTION[harness]
  if (!driver || !option) return undefined
  if (model) return { instanceId: driver, model, ...(effort ? { options: [{ id: option, value: effort }] } : {}) }
  if (!last || !effort) return last
  const had = last.options
  const options = Array.isArray(had)
    ? [...had.filter((o) => (o as { id?: unknown } | null)?.id !== option), { id: option, value: effort }]
    : had && typeof had === 'object'
      ? { ...(had as Record<string, unknown>), [option]: effort }
      : [{ id: option, value: effort }]
  return { ...last, options }
}

/**
 * What T3 Code offers to choose for a thread of each app, from its server's own account of its
 * providers (`server.getConfig`): the models of the provider It launches each app's threads with
 * (the one named for the app's driver, and turned on), each with the efforts it takes, and every
 * effort any of them takes. Nothing for an app it offers no model for, and nothing at all from an
 * answer that is not as T3 Code gives it.
 */
export function t3OffersOf(config: unknown): StartModels {
  const providers = (config as { providers?: unknown } | null)?.providers
  if (!Array.isArray(providers)) return {}
  const out: Record<string, unknown> = {}
  for (const [harness, driver] of Object.entries(DRIVER)) {
    const p = (providers as Record<string, unknown>[]).find((x) => x && typeof x === 'object' && x.instanceId === driver)
    if (!p || p.enabled === false || !Array.isArray(p.models)) continue
    const models = (p.models as Record<string, unknown>[]).map((m) => {
      const descriptors = (m?.capabilities as { optionDescriptors?: unknown } | null)?.optionDescriptors
      const effort = (Array.isArray(descriptors) ? descriptors : []).find(
        (d) => (d as { id?: unknown })?.id === EFFORT_OPTION[harness] && (d as { type?: unknown }).type === 'select',
      ) as { options?: unknown } | undefined
      const efforts = Array.isArray(effort?.options) ? effort.options.map((o) => (o as { id?: unknown } | null)?.id) : []
      return { id: m?.slug, label: m?.name, efforts }
    })
    out[harness] = { models, efforts: models.flatMap((m) => m.efforts) }
  }
  return startModelsOf(out)
}

/** What T3 Code offers to choose for a thread of each app (`t3OffersOf`), asked of its server, or why it did not say. */
export async function t3Offers(t3: T3): Promise<{ offers: StartModels } | { why: 'late' | 'failed' }> {
  const answer = await overSocket(t3, 'server.getConfig', {})
  // One that has not loaded what it runs its threads with has no list yet, and has not said that there is none
  const loaded = 'value' in answer && ((answer.value as { providers?: unknown[] } | null)?.providers?.length ?? 0) > 0
  if (loaded) return { offers: t3OffersOf(answer.value) }
  if ('value' in answer) return { why: 'failed' }
  return { why: answer.why === NOT_IN_TIME ? 'late' : 'failed' }
}

/**
 * The mode T3 Code runs a launched thread in, for the mode chosen for a start (as `starting`
 * reads it: the one chosen, or else the one for the app's reopened conversations, or else the
 * app's default). Each is the one of T3 Code's that allows no more than it: Claude Code's Bypass
 * Permissions is Full access, Auto is Auto, Accept edits is Accept edits, and Manual and Don't
 * Ask are Approval required, where T3 Code asks the person in the thread. Codex's Full Access is
 * Full access, Approve for me is Auto, and Ask for approval is Approval required. Codex's Read Only
 * has nothing in T3 Code that allows as little, and nothing is launched for it.
 */
export function t3RuntimeMode(harness: string, mode: string | null | undefined, wakeMode?: string): string | undefined {
  const list = WAKE_MODES[harness as keyof typeof WAKE_MODES]
  if (!list) return undefined
  let chosen = mode ?? wakeMode ?? list.default
  if (chosen === CONVERSATIONS_OWN) chosen = list.default
  const known = list.choices.some((c) => c.id === chosen) ? chosen : list.choices.filter((c) => c.id !== CONVERSATIONS_OWN).at(-1)!.id
  const runtime: Record<string, string> =
    harness === 'claude-code'
      ? { bypassPermissions: 'full-access', auto: 'auto', acceptEdits: 'auto-accept-edits', default: 'approval-required', dontAsk: 'approval-required' }
      : { 'full-access': 'full-access', 'approve-for-me': 'auto', ask: 'approval-required' }
  return runtime[known]
}

/**
 * Why T3 Code launched no thread for a workspace:
 * - `t3_unreachable`: T3 Code could not be asked, as where it speaks another version of its protocol than It does;
 * - `t3_no_project`: the folder is no project of T3 Code's, nor a thread's worktree in one, and T3 Code would not make it one;
 * - `t3_no_model`: T3 Code has no model chosen for the app yet;
 * - `t3_mode`: T3 Code has no mode that allows as little as the one chosen;
 * - `t3_refused`: T3 Code refused the launch;
 * - `t3_unanswered`: T3 Code did not answer, so it may have launched it, and asking again under the same ids launches it once;
 * - `folder_gone`: the folder was not there and could not be made.
 */
export const T3_LAUNCH_FAILURES = ['t3_unreachable', 't3_no_project', 't3_no_model', 't3_mode', 't3_refused', 't3_unanswered', 'folder_gone'] as const
export type T3LaunchFailure = (typeof T3_LAUNCH_FAILURES)[number]

/**
 * The ids a workspace's thread is launched under, made from the workspace's own id, as `sendIds`
 * makes a message's: asked again after no answer, the same launch is the same command to T3 Code,
 * which answers it with the thread it launched the first time, its first message once, and never
 * a second thread. After T3 Code refused one, the next is a new command.
 */
export function launchIds(workspace: string, refused: number): { commandId: string; messageId: string } {
  return { commandId: idOf(['it', 'launch', workspace, refused]), messageId: idOf(['it', 'launch-message', workspace, refused]) }
}

/**
 * Asks T3 Code to make a folder one of its projects, as its own window does when a person adds a
 * folder: named for the folder's last part, with no model of its own, and with the folder made
 * where it is missing. The project's id and the command's are made from the folder, so that the
 * same folder asked again after no answer is the same project and the same command to T3 Code,
 * which makes it once. The project made, or why none was, in words that hold nothing of the folder.
 */
async function t3MakeProject(t3: T3, folder: string, platform: string): Promise<{ projectId: string } | { failure: T3LaunchFailure; why: string }> {
  const projectId = idOf(['it', 'project', folder])
  const answer = await overSocket(t3, 'projects.mutate', {
    type: 'project.create',
    commandId: idOf(['it', 'project-command', folder]),
    projectId,
    title: (platform === 'win32' ? path.win32 : path.posix).basename(folder) || folder,
    workspaceRoot: folder,
    createWorkspaceRootIfMissing: true,
    defaultModelSelection: null,
  })
  if ('value' in answer) return { projectId }
  if (!answer.refused) return { failure: 't3_unanswered', why: answer.why.replace('what It asked', 'the project') }
  return { failure: 't3_no_project', why: 'T3 Code would not make a project of the folder' }
}

/**
 * Asks T3 Code to launch a thread of Claude Code or Codex for a workspace, in the project that is
 * the folder chosen, with what the agent is asked as the thread's first message, as a person who
 * starts a thread in T3 Code's window does: T3 Code then runs the agent app itself, shows the
 * thread, and keeps it. The thread is launched in the mode `t3RuntimeMode` gives, and with the
 * model chosen for the start, or else the one the person last chose for the app in T3 Code
 * (`t3ModelFor`), with the effort chosen, as `t3Selection` makes it. A folder that is no project of
 * T3 Code's yet is made one first (`t3MakeProject`), once T3 Code has a model and a mode for the
 * thread, and never where it has not. `folderReady` makes the folder where it is missing, and is
 * asked at the same point, so that a launch refused for another reason first leaves no folder.
 * Its title is the one given,
 * cut to eighty characters, as T3 Code's own command cuts one.
 *
 * It is asked of T3 Code's server on this machine, under the session T3 Code's own command issued,
 * in T3 Code's orchestration protocol, version 2, as a message is put to a thread (`t3Send`). A T3
 * Code that speaks another version refuses It's requests, and nothing is launched there.
 *
 * The thread launched, or why none was, in words that hold nothing of the folder or the message.
 * The conversation T3 Code begins in it is learned afterwards from the thread (`t3ThreadConversation`).
 */
export async function t3Launch(
  t3: T3,
  start: {
    harness: string
    folder: string
    text: string
    title: string
    workspace: string
    mode?: string | null
    wakeMode?: string
    /** The model and the effort chosen for the start, as T3 Code names them, or none for the one last used. */
    model?: string | null
    effort?: string | null
    folderReady?: () => boolean
  },
  platform: string = process.platform,
): Promise<{ thread: string; resumed: boolean } | { failure: T3LaunchFailure; why: string }> {
  if (!DRIVER[start.harness]) return { failure: 't3_refused', why: 'T3 Code runs no conversation of that app' }
  const runtimeMode = t3RuntimeMode(start.harness, start.mode, start.wakeMode)
  if (!runtimeMode) return { failure: 't3_mode', why: 'T3 Code has no mode that allows as little as the one chosen' }
  const shell = await ask<{ projects?: unknown; threads?: unknown }>(t3, 'GET', '/api/orchestration/shell')
  if (!shell || !Array.isArray(shell.threads)) return { failure: 't3_unreachable', why: 'T3 Code could not be asked' }
  let project = t3ProjectFor(shell, start.folder, platform)
  const modelSelection = t3Selection(
    start.model ? undefined : t3ModelFor(shell, start.harness, project?.projectId ?? ''),
    start.harness,
    start.model,
    start.effort,
  )
  if (!modelSelection) return { failure: 't3_no_model', why: 'T3 Code has no model chosen for that app yet' }
  if (start.folderReady && !start.folderReady()) return { failure: 'folder_gone', why: 'the folder is not there, and could not be made' }
  if (!project) {
    const made = await t3MakeProject(t3, start.folder, platform)
    if (!('projectId' in made)) return made
    project = { projectId: made.projectId, workspaceStrategy: { type: 'root' } }
  }
  const what = `launch:${start.workspace}`
  const ids = launchIds(start.workspace, timesRefused(what))
  const titled = start.title.trim().split('\n')[0]!.trim()
  const title = (titled.length > 80 ? `${titled.slice(0, 79).trimEnd()}…` : titled) || 'It'
  const answer = await overSocket(t3, 'orchestration.launchThread', {
    commandId: ids.commandId,
    creationSource: 'mcp',
    projectId: project.projectId,
    title,
    modelSelection,
    runtimeMode,
    interactionMode: 'default',
    workspaceStrategy: project.workspaceStrategy,
    initialMessage: { messageId: ids.messageId, text: start.text, attachments: [] },
  })
  if (!('value' in answer)) {
    sendEnded(what, answer.refused ? 'refused' : 'unanswered')
    return { failure: answer.refused ? 't3_refused' : 't3_unanswered', why: answer.why.replace('what It asked', 'the launch') }
  }
  const value = answer.value as { threadId?: unknown; resumed?: unknown; projection?: { thread?: { id?: unknown } } } | null
  const thread = typeof value?.threadId === 'string' ? value.threadId : value?.projection?.thread?.id
  if (typeof thread !== 'string' || !thread) {
    sendEnded(what, 'unanswered')
    return { failure: 't3_unanswered', why: 'T3 Code did not say which thread it launched' }
  }
  sendEnded(what, 'taken')
  return { thread, resumed: value?.resumed === true }
}

/**
 * The conversation T3 Code runs in a thread now, as the thread's snapshot says, once T3 Code has
 * begun it and had its id from the agent app: what a workspace whose thread It launched is bound
 * to. Nothing before then, or where T3 Code could not be asked.
 */
export async function t3ThreadConversation(t3: T3, thread: string, signal: AbortSignal = AbortSignal.timeout(DISCOVERY_MS)): Promise<Conversation | undefined> {
  const snapshot = await ask(t3, 'GET', `/api/orchestration/threads/${encodeURIComponent(thread)}/bounded`, signal)
  return conversationsOf(snapshot, thread).now ?? undefined
}

/**
 * Asks T3 Code to stop a thread, as its own Stop does: the turn that runs in it is interrupted,
 * and what it was doing for the thread ends. It is what the person asks for when they stop, on
 * It's site, a workspace whose conversation a thread of T3 Code holds. Null once T3 Code has taken
 * it, and otherwise why it did not, in words that hold nothing of the thread. `what` names the
 * stop, so that one asked again after no answer is the same command to T3 Code.
 */
export async function t3Stop(t3: T3, thread: string, what: string): Promise<string | null> {
  const answer = await overSocket(t3, 'orchestration.dispatchCommand', {
    type: 'thread.stop',
    commandId: idOf(['it', 'stop', thread, what]),
    threadId: thread,
    reason: 'Stopped from It',
  })
  return 'value' in answer ? null : answer.why.replace('what It asked', 'the stop')
}
