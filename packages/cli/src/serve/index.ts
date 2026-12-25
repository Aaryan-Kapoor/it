// It's service: everything that runs on the machine It runs on, as one program. It starts the
// backend, then the door, then the connector, and stops them in the opposite order. On a machine
// whose backend is elsewhere it is the connector alone.
import { existsSync, rmSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { contentPort } from '@it/protocol'
import { connectorGone, connectorHeld, runConnector } from '../connector'
import { eraseDeliveryRecovery } from '../delivery-recovery'
import { beginRun, endRun, serviceCrashed, serviceNow, step, systemCodeOf } from '../failing'
import { direct, elsewhere, inHome, type Machine, machine, machineFile, notSetUp, Problem, readJson, stallsSaid, tookSaid, why, writePrivate } from '../lib'
import { atUsualPriority } from '../priority'
import { conversationsFile } from '../publish'
import { launcherLooked, RESTART_CODE, startsByItself, stopFile, supervised } from '../service'
import { standalone, sweepOldPrograms } from '../upgrade'
import {
  ageBand,
  begin,
  countBand,
  counting,
  exitOf,
  failureOf,
  firstOfBand,
  generation,
  record,
  recordNoted,
  sendOrLeave,
  sinceBegun,
  thisProgram,
  triesBand,
} from '../usage'
import { asAdmin, type Backend, endOf, hearAsAdmin, removeCopies, startBackend } from './backend'
import { backendFolder, noteNetwork, readConfig, type ServiceConfig } from './config'
import { makeContent, startDoor } from './door'
import { KEEP_MS, keepItsFolder } from './kept'
import { networkCards, onTheInternet, reachable } from './network'
import { startOffline } from './offline'
import { recoverStartup } from './startup'
import { funnelNow, tailnetAddresses, tailnetName } from './tailnet'
import { watchTask } from './task'
import { askTime, clockSet } from './time'

/** How often the file by which the service is asked to stop is looked for, which costs next to nothing. */
const STOP_LOOK_MS = 100

/**
 * Runs the service until it is asked to stop. A backend that ends by itself, and a newer It
 * installed on the machine, end it too, as a failure, so that whatever keeps it running starts
 * it again. On a machine whose backend is elsewhere, the connector is all of It there is to run,
 * and the service ends, and ends well, once that machine is not one of It's machines any more.
 */
export async function serve(say: (line: string) => void = (line) => void process.stderr.write(`${line}\n`)): Promise<void> {
  serviceBegan = performance.now()
  // Where this program is held up, doing nothing else, for seconds at a time, that is written down
  const unstall = stallsSaid(say, 'service')
  const asked = new AbortController()
  /** The signal that asked, which the connector is told in its turn. */
  let heard: NodeJS.Signals | undefined
  const hear = (signal: NodeJS.Signals) => {
    heard ??= signal
    asked.abort()
  }
  const told = () => heard ?? 'SIGTERM'
  process.on('SIGINT', hear)
  process.on('SIGTERM', hear)
  // Before anything is started, as whatever this program starts is given the priority it has at that moment
  if (supervised() && (await atUsualPriority())) say('runs at the usual priority of a program: Windows had started it as background work (priority_raised)')
  // Where the system has no signal to ask with, the service is asked to stop by a file in It's
  // folder, and stops as it does for a signal. One left from before this service began asks nothing.
  rmSync(stopFile(), { force: true })
  const asking = setInterval(() => {
    if (!existsSync(stopFile())) return
    // Another program may have it open for a moment, as one that looks into every new file does. The service stops all the same
    try {
      rmSync(stopFile(), { force: true })
    } catch {}
    if (!asked.signal.aborted) say('asked to stop')
    hear('SIGTERM')
  }, STOP_LOOK_MS)
  // On Windows, where Task Scheduler told to stop It's task ends only the console the launcher
  // runs in, the service stops by itself once that has gone, as it does when it is asked to, and
  // ends well, which ends its launcher with it: see `./task`
  let taskEnded = false
  const unwatch =
    process.platform === 'win32' && supervised()
      ? watchTask(
          (why) => {
            taskEnded = true
            say(`${why}; the service stops`)
            hear('SIGTERM')
          },
          say,
          { raise: (pid) => atUsualPriority(pid) },
        )
      : () => {}
  // On Windows, It's folder is kept to the person from the moment the service starts and for as
  // long as it runs, whatever another program opens it to meanwhile
  const said = new Set<string>()
  const keep = () => void keepItsFolder(say, said).catch(() => {})
  keep()
  const keeping = setInterval(keep, KEEP_MS)
  launcherLooked(say)
  // What updates left beside the program goes: on Windows the one that was moved aside, once it has ended, and everywhere one that was fetched by an update which was ended
  const program = standalone()
  if (program) sweepOldPrograms(path.dirname(program))
  let failed = false
  // Counting begins with the service where no command has begun it, so that a service that
  // cannot start is counted as one that could not
  begin()
  // The run before this one, where it ended without saying how: its note was left behind
  const lost = beginRun()
  if (lost) {
    const { os, arch } = thisProgram()
    record('service.lost', { ...lost, os, arch })
  }
  /** What a part of the service said had failed, as it happened: the backend program ending by itself, with how it ended, or the door. */
  let cause: Cause | undefined
  /** Whether this run's failure has been counted. A service ends with one failure, and it is counted once. */
  let counted = false
  /**
   * Counts that the service failed: by the one word of what went wrong, where It has a word
   * for it, and never by what was said of it, with the step it was at, how long it had run, how
   * the backend program ended where that is what happened, and how many starts in a row have
   * failed. A start that fails again and again is counted when the number of its tries first
   * falls in each band, and not for every try. An error that is no problem of It's own is
   * counted with where it was thrown as well.
   */
  const count = async (err: unknown, tries = 1) => {
    if (counted) return
    counted = true
    if (!firstOfBand(tries)) return
    // Both events of this failure go under the reporting id there was as it happened, or
    // neither: for a part that failed while the service ran, as that part said so, before the
    // service stopped what else ran
    const under = cause ? cause.under : generation()
    await sendOrLeave(
      'service.failed',
      {
        what: cause?.what ?? failureOf(err instanceof Problem ? err.code : undefined),
        code: err instanceof Problem ? 'none' : systemCodeOf(err),
        tries: triesBand(tries),
        ...serviceNow(),
        ...(cause ? { exit: cause.exit } : {}),
      },
      undefined,
      under,
    )
    if (err !== undefined && !(err instanceof Problem)) await serviceCrashed(err, under)
  }
  try {
    failed = await recoverStartup(
      async (ready) => {
        step('settings')
        const config = elsewhere() ? null : readConfig()
        if (!config && !elsewhere()) throw notSetUp()
        if (!config) {
          machine()
          step('connector')
          ready()
          // On Windows, where a service the launcher started takes over from another connector only as the program installed now (#353)
          // The connector is all this service runs, so it ends with a connector whose machine is not one of It's any more
          return connector(say, asked.signal, told, process.platform === 'win32' && supervised(), true)
        }
        return here(config, say, asked, told, ready, (failed) => {
          cause ??= failed
        })
      },
      { supervised: supervised(), signal: asked.signal, say, failure: (err, failures) => (taskEnded ? undefined : count(err, failures)) },
    )
    // Failed once it was running: the backend program ended by itself, or the door could not be kept
    if (failed && cause && !taskEnded) await count(undefined)
  } catch (err) {
    // Asked to stop while it was still starting, it has stopped, which is no failure. Nor is
    // anything that went wrong once its task had ended: nothing is to start it again then
    if (taskEnded) say(`stopping, it could not start: ${err instanceof Problem ? err.code : why(err)}`)
    else if (!(err instanceof Problem && err.code === 'stopped')) {
      await count(err)
      throw err
    }
  } finally {
    // The run has ended and has said how, so its note goes
    endRun()
    clearInterval(asking)
    unstall()
    clearInterval(keeping)
    unwatch()
    process.off('SIGINT', hear)
    process.off('SIGTERM', hear)
  }
  // Stopped to be started again as the program installed now, as after an update from the site,
  // it ends with the code that says so to its launcher, and with no other failure's
  // With its task ended, it ends well whatever else happened, so that its launcher ends too and
  // starts nothing again: the task, started again, starts a launcher of its own
  if (taskEnded) process.exitCode = 0
  const restart = process.exitCode === RESTART_CODE
  say(restart ? 'service stopped, to be started again by its launcher as the program installed now' : 'service stopped')
  if (failed && !taskEnded) process.exitCode = restart ? RESTART_CODE : 1
}

/** What a part of the service says of its own failure as it happens. */
interface Cause {
  what: 'backend_exited' | 'door'
  exit: ReturnType<typeof exitOf>
  /** The reporting id there was as it happened, or null where reporting was off: what is sent of it goes under that one alone. */
  under: string | null
}

/** The ports the door listens on: the site's, and the pages'. */
const doorPorts = (base: number): number[] => [base, contentPort(base)]

/**
 * Whether a port of this machine can be listened on, which is found out by listening on it for
 * a moment. Whatever connects in that moment is ended at once and answered nothing. The look is
 * over when the last connection it was given has ended, so one that was left open would hold
 * the service's start up for as long as whoever made it cared to wait for an answer.
 */
export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tried = net.createServer((given) => {
      given.on('error', () => {})
      given.destroy()
    })
    tried.once('error', (err) => resolve((err as NodeJS.ErrnoException).code !== 'EADDRINUSE'))
    tried.listen({ port, host: '127.0.0.1' }, () => tried.close(() => resolve(true)))
  })
}

/**
 * Refuses to go on where another program has one of the door's ports on this machine. It is
 * looked at before the backend program is started, so that a port that is taken is said at
 * once, and not after the backend has been started and its functions loaded for nothing.
 */
async function portsFree(config: ServiceConfig): Promise<void> {
  // Where a service already holds this folder, the ports are its own, and that it is running is what there is to say
  const holder = readJson<{ pid?: unknown }>(path.join(backendFolder(), 'lock'))?.pid
  if (typeof holder === 'number' && holder !== process.pid) {
    try {
      process.kill(holder, 0)
      return
    } catch {}
  }
  for (const port of doorPorts(config.port)) {
    if (!(await portFree(port)))
      throw new Problem(
        `Port ${port} is already in use on this machine, so It cannot listen on it.`,
        'port_taken',
        'Stop whatever is using it, or choose another first port for It by setting IT_PORT.',
      )
  }
}

/** When this program began to serve, by the clock that only goes forward. */
let serviceBegan = performance.now()
/** The backend, then the door, then the connector, and when the connector has stopped, the door and then the backend. Whether it ended as a failure. */
async function here(
  config: ServiceConfig,
  say: (line: string) => void,
  asked: AbortController,
  told: () => NodeJS.Signals,
  ready: () => void,
  failing: (cause: Cause) => void,
): Promise<boolean> {
  let failed = false
  step('ports')
  // How long the service took to come this far, from its own start: what it reads and checks before the backend
  tookSaid(say, 'service_before_backend', serviceBegan)
  let since = performance.now()
  await portsFree(config)
  tookSaid(say, 'ports_free', since)
  since = performance.now()
  await clockSet(
    () => say('service: this computer has just started, and its clock is not set by the network yet; waiting for that up to 30 seconds (clock_not_set)'),
    asked.signal,
  )
  tookSaid(say, 'clock_set', since)
  since = performance.now()
  const backend = await startBackend(config, say, asked.signal)
  tookSaid(say, 'backend_start', since)
  if (backend.behind === undefined) void askTime(() => asAdmin(backend, 'bridge:time', {}), say)
  // How long the backend takes to answer its first question once it has started, which it is
  // asked through the door by everything that asks whether It is running: written down only
  // where that is long
  const asking = performance.now()
  void direct(`${backend.site}/health`, { signal: AbortSignal.any([asked.signal, AbortSignal.timeout(300_000)]) }).then(
    () => tookSaid(say, 'backend_first_answer', asking),
    () => tookSaid(say, 'backend_first_answer_failed', asking),
  )
  /** Set once the service itself is stopping the backend, which is then not a backend that ended by itself. */
  let stopping = false
  try {
    void backend.ended.then((end) => {
      if (asked.signal.aborted || stopping) return
      say(`backend: ended by itself (${endOf(end)}); stopping`)
      failing({ what: 'backend_exited', exit: exitOf(end), under: generation() })
      failed = true
      asked.abort()
    })
    step('door')
    since = performance.now()
    const door = asked.signal.aborted
      ? null
      : await keptDoor(config, backend, say, asked.signal, () => {
          failing({ what: 'door', exit: 'none', under: generation() })
          failed = true
          asked.abort()
        })
    tookSaid(say, 'door_open', since)
    try {
      if (door) {
        step('connector')
        ready()
        say(`service started (pid ${process.pid}); the site is on port ${config.port}`)
      }
      if (await connector(say, asked.signal, told)) failed = true
    } finally {
      await door?.stop()
    }
  } finally {
    stopping = true
    await backend.stop()
  }
  return failed
}

/** How often the service looks at whether the network is to be on, and at which addresses this machine has. */
const LOOK_MS = 1000
/**
 * How long a door being opened anew for the network is tried for where one of its ports is
 * still held, and how long the door for this machine alone that it falls back to. Both together
 * come to well within the twenty seconds `it network` waits for the service to say how its door
 * stands, with room for the look that finds the setting and for the telling after it.
 */
const REOPEN_MS = { wanted: 3_000, fallback: 10_000 } as const

/**
 * Opens a door anew, trying again a moment later for as long as `ms` where it could not be
 * because one of its ports is still taken. The door that was closed a moment before may still
 * have its ports, or a program may still be holding a copy of them, and it lets go of them by
 * itself. Any other failure, one that is still there once the time is up, and one met after the
 * service was asked to stop, are given as they are.
 */
export async function reopening<T>(open: () => Promise<T>, ms: number, stopped: () => boolean, wait = 250): Promise<T> {
  const until = Date.now() + ms
  for (;;) {
    try {
      return await open()
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code !== 'port_taken' || stopped() || Date.now() + wait > until) throw err
    }
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}
/** How often the service takes from the backend what it noted for the counts of how It is used. */
const COLLECT_MS = 20_000
/** How long the backend is given to say whether something was asked of the network on the site. It is asked again a second later. */
const ASKED_MS = 5_000
/** How far the clock has to have gone on between two looks, which are a second apart, for the computer to have slept in between, or to have had its clock set on. */
const SLEPT_MS = 5_000
/** How often the backend is asked to go on after that, a second apart, where it cannot be asked. */
const SLEPT_TRIES = 30

/**
 * To be called at every look: notices that the computer slept since the last one, or that its
 * clock was set on, and asks for `goOn`. The backend program does not notice by itself, and runs
 * nothing it is given to run later until long after (see `convex/jobs.ts`). A computer too busy
 * for a look looks the same from here, and asking for it then does no harm.
 */
export function afterSleep(goOn: () => Promise<unknown>, clock: () => number = Date.now): () => Promise<void> {
  let last = clock()
  /** How many more times it may be asked for. */
  let left = 0
  let asking = false
  return async () => {
    const now = clock()
    if (now - last > SLEPT_MS) left = SLEPT_TRIES
    last = now
    if (asking || left === 0) return
    asking = true
    const then = --left
    try {
      await goOn()
      // Asked for before the computer slept once more, it may have been done before that too
      if (left === then) left = 0
    } catch {
      // Asked for again at the next look
    } finally {
      asking = false
    }
  }
}

/**
 * What the service says to the backend of how it stands, under the names the backend's
 * `network:report` takes: whether its door is open to the network (`on`), what its settings
 * asked for (`wanted`), the addresses another device reaches it at, and two things that only
 * the computer It runs on can know, which the owner's settings then say as they are: whether It
 * is registered with the system to start by itself from this folder (`background`), and whether
 * counts of its use are being sent at this moment (`usage`). With them, the machine's name on
 * its tailnet where the door answers to it (`tailnetName`), which the links agents give can be at,
 * and that name where the door answers it over https through Tailscale (`https`), whether or not
 * the network is on.
 */
export const standsAs = (
  door: { network: boolean; tailnet?: boolean; internet?: boolean; https?: string },
  wanted: boolean,
  port: number,
  named: () => string | undefined = tailnetName,
) => {
  const cards = networkCards()
  const onTailnet = tailnetAddresses(cards).length > 0
  const exposed = onTheInternet(cards)?.why
  const internet = door.network && door.tailnet !== true && door.internet === true
  // Nothing is said of a Funnel until Tailscale has first been heard
  const funnel = funnelNow([port, contentPort(port)])
  // The door answers to that name kept to the tailnet, and open to every network on a machine that is on one
  const name = door.network && (door.tailnet === true || onTailnet) ? named() : undefined
  return {
    ...(funnel ? { funnel } : {}),
    on: door.network,
    wanted,
    addresses: door.network ? reachable(port, cards, door.tailnet === true, tailnetName, internet) : [],
    background: startsByItself(),
    usage: counting(),
    // What the site needs to offer the network as a switch: whether the door answers the tailnet
    // alone, whether this machine is on one, whether it answers the internet too, and why the
    // internet reaches this machine where it does
    tailnet: door.network && door.tailnet === true,
    canTailnet: onTailnet,
    ...(internet ? { internet: true } : {}),
    ...(exposed ? { exposed } : {}),
    ...(name ? { tailnetName: name } : {}),
    ...(door.https ? { https: door.https } : {}),
  }
}
type Stands = Omit<ReturnType<typeof standsAs>, 'funnel'> & { funnel?: 'off' | 'public' | 'unknown' }
/** What the owner may ask of the network on the site: off, on for the network this machine is on, or on for the tailnet alone. Answering the internet too is asked only of the command. */
type Way = 'off' | 'on' | 'tailscale'
/**
 * What some work comes to, or nothing once `over` is: whichever is first, and nothing too where
 * the work fails. The work itself is not ended, only no longer waited for.
 */
export const unless = <T>(work: Promise<T>, over: Promise<unknown>): Promise<T | undefined> =>
  Promise.race([work.catch(() => undefined), over.then(() => undefined)])

/**
 * Whether the settings are acted on at this look: when they say something other than what was
 * last tried, and when something was asked for on the site, whatever was last tried. A service
 * that was to listen on the network when it started, and could not, has "on" as what was last
 * tried and a door that answers this machine alone, and does not try the same again every
 * second. Someone who then chooses "on" on the site, with whatever stood in the way gone, is
 * asking for it to be tried: left to the settings, which say what they said before, the door
 * stayed shut and the answer was that it could not listen.
 */
export const opensAnew = (
  settings: { network: boolean; tailnet: boolean; internet?: boolean },
  tried: { network: boolean; tailnet: boolean; internet?: boolean },
  asked: boolean,
): boolean => asked || settings.network !== tried.network || settings.tailnet !== tried.tailnet || (settings.internet === true) !== (tried.internet === true)
/** How long a backend that goes on refusing everything said is told only how the door stands, before it is told everything again. */
const SHORT_MS = 600_000
/** How many times in a row a backend has to refuse everything said before that is taken for how it is, and not for a moment in which it was busy. */
const REFUSED_TIMES = 3
/**
 * Something that tells the backend how the service stands, whenever that is not what the
 * backend was last told. A backend that serves the functions of an earlier version of It, kept
 * because this version's could not be put onto the data, takes only how the door stands. It is
 * told that much, so that the site and `it network` go on working, and the rest is left unsaid.
 * So is a backend that refuses everything said and then takes that much: it is told everything
 * again at the next look, since it may only have been busy, and only a while later once it has
 * refused it a few times in a row. Once the door is being stopped, which `over` says, a telling
 * that failed is not followed by the shorter one: the backend is about to be asked to stop, and
 * is asked nothing more first. Each time the shorter one follows a telling that failed, `say`
 * is told so, with the code of what failed and how many times that has happened since the
 * service started.
 */
export function teller(
  tell: (said: Partial<Stands>) => Promise<unknown>,
  behind: boolean,
  clock: () => number = Date.now,
  over: () => boolean = () => false,
  say: (line: string) => void = () => {},
): (stands: Stands) => Promise<void> {
  let told = ''
  let failed = 0
  let inARow = 0
  let shortUntil = behind ? Number.POSITIVE_INFINITY : 0
  const short = ({ on, wanted, addresses }: Stands) => ({ on, wanted, addresses })
  return async (stands) => {
    const said = clock() < shortUntil ? short(stands) : stands
    if (JSON.stringify(said) === told) return
    try {
      await tell(said)
      told = JSON.stringify(said)
      if (said === stands) inARow = 0
    } catch (err) {
      if (said !== stands || over()) throw err
      failed += 1
      inARow += 1
      say(
        `door: the backend did not take all of how the service stands (${why(err)}), and is told only how the door stands (${failed} ${failed === 1 ? 'time' : 'times'} since the service started)`,
      )
      // Whatever it was that failed is what is said of it, should the shorter word fail as well
      await tell(short(stands)).catch(() => {
        throw err
      })
      told = JSON.stringify(short(stands))
      if (inARow >= REFUSED_TIMES) shortUntil = clock() + SHORT_MS
    }
  }
}

/**
 * What It notes in its folder of the person's conversations on this machine, beside the
 * database: the folder each was held in, which of them an add-on has been heard from in, which
 * T3 Code holds in a thread of its own and which carried on under another id, the clicks handed
 * to each, and which are owed the word that a turn of theirs was cut off or stopped. The first
 * is written by the command that publishes or brings up a page, once It has accepted that, and
 * by the connector as Codex's hooks say where a conversation is held; the rest by the connector
 * alone. With them goes the note of the pages made in an OpenCode that had not loaded It's
 * add-on, which the command that publishes writes and which names no conversation.
 *
 * The note of the turns It has reopened that are running now (`runs.json`) is not among them.
 * It is what keeps a conversation from being reopened a second time while a process of its
 * last turn may still live, and it empties by itself as those turns end.
 */
const NOTES = [
  conversationsFile,
  ...[
    'heard.json',
    'aliases.json',
    't3-threads.json',
    't3-asked.json',
    't3-unanswered.json',
    't3-launched.json',
    'opencode-unclaimed.json',
    'tour-pictures.json',
    'cut-off.json',
    'stopped.json',
    'claude-runs.json',
    'journal.jsonl',
  ].map((name) => () => inHome(name)),
]
/** Removes those notes. Whether there was any of them to remove. */
function removeNotes(): boolean {
  let any = false
  for (const file of NOTES) {
    any ||= existsSync(file())
    rmSync(file(), { force: true })
  }
  const publications = inHome('publication-pending')
  any ||= existsSync(publications)
  rmSync(publications, { recursive: true, force: true })
  return any
}
/** Its presence means conversation notes still need removing after the connector has stopped. It names nobody. */
const pendingNotes = () => inHome('conversation-notes-erasing')
/** Completes a pending erasure only while no connector can write its old notes back. A failure leaves the mark for the next try or service start. */
function finishErasingNotes(): void {
  if (!existsSync(pendingNotes())) return
  removeNotes()
  rmSync(pendingNotes())
}

/**
 * What the service does when it is told that a person has erased everything. What It had noted
 * on this machine of that person's conversations goes, a folder's name among it. And the copies
 * of the database from before an update go too, since each holds what was erased as it was
 * when the copy was made. Where either cannot be removed, that is said with the code of what
 * stopped it, and the telling fails: the backend's deleting is then not done, and it asks again.
 */
export function erasing(say: (line: string) => void): (person: string) => void {
  return (person) => {
    try {
      // Keep the retry on disk before removing anything. The running connector may write its
      // old notes again as it stops, even after the backend has accepted this answer.
      writePrivate(pendingNotes(), '')
      if (removeNotes()) say('backend: everything was erased, and what It had noted here of conversations went with it')
    } catch (err) {
      say(
        `backend: everything was erased, and what It had noted here of conversations could not be removed (${why(err)}); it will be tried when the backend asks again`,
      )
      throw err
    }
    let copies: number
    try {
      copies = removeCopies(person)
      eraseDeliveryRecovery(person)
    } catch (err) {
      say(
        `backend: everything was erased, and the copies of the database from before an update could not be removed (${why(err)}); it will be tried when the backend asks again`,
      )
      throw err
    }
    if (copies) say(`backend: everything was erased, and the copies of the database from before an update went with it (${copies})`)
  }
}

/** Something the backend noted for the counts of how It is used: a name, and its properties as JSON text. */
type Noted = { name: string; properties: string }
/**
 * Something that takes from the backend what it noted for the counts, a few askings at a time,
 * and hands on what is to be counted. The backend removes what it gives, and with `keep` false
 * removes it and gives nothing.
 *
 * A note is counted under the id that reporting has when the note is taken, and turning
 * reporting off and on again gives another id, so that nothing from before is sent after. What
 * the backend noted before that is from before too, and it does not know: so nothing is kept
 * that waited there when this service started, since reporting may have been turned off and on
 * while it was stopped, and nothing that waited when the id was found to be another than at
 * the last taking. Such notes are asked to be thrown away, and are not counted if the backend
 * gives them all the same, as one would that did not know `keep`.
 */
export function taker(
  take: (keep: boolean) => Promise<{ notes?: Noted[]; more?: boolean }>,
  sentAs: () => unknown,
  counted: (note: Noted) => void,
): (on: boolean) => Promise<void> {
  /** The id under which what waits at the backend was noted. Nothing until all that waited at the start has been thrown away, and while reporting is off. */
  let notedAs: unknown
  return async (on) => {
    for (let pass = 0; pass < 5; pass++) {
      const as = on ? sentAs() : undefined
      const keep = as !== undefined && as === notedAs
      const got = await take(keep)
      if ((on ? sentAs() : undefined) !== as) {
        // The reply was made before the reset. Even its word that nothing more waited is
        // from before, so another taking must drain what arrived while it was on its way.
        notedAs = undefined
        continue
      }
      // Recording is synchronous, so the sender cannot refresh its identity between this
      // check and the notes being given to it.
      if (keep) for (const note of got.notes ?? []) counted(note)
      // Only once nothing more waits is what is noted next known to be this id's
      if (got.more !== true) {
        notedAs = as
        return
      }
    }
  }
}

/**
 * The door, kept as the settings say it should be for as long as the service runs. `it network
 * on` and `it network off` write the settings, and the service looks there every second: when
 * what they say has changed, the door is closed and opened anew, on every address this machine
 * has or on this machine alone, with nothing else of the service stopped. The backend is told
 * how the door stands, and at which addresses another device reaches it, when the door opens
 * and whenever either changes: a machine's addresses change as it moves between networks. It
 * is told in the same word whether It starts by itself here and whether usage counts are being
 * sent, and told again within a second or two of either changing.
 *
 * Where the door cannot listen on the network, it is opened for this machine alone, and that is
 * said: the site goes on working where the person is. `lost` is called if it cannot be opened
 * at all, which ends the service as a failure.
 *
 * The content package is made once, here, and given to every door that is opened. It is what
 * remembers each page that is being shown, so a page that is open stays shown, at the address
 * it has, when the door is closed and opened anew. It is closed when the service ends: after
 * the last door, through which it was asked, and before the backend program is stopped.
 */
async function keptDoor(
  config: ServiceConfig,
  backend: Backend,
  say: (line: string) => void,
  signal: AbortSignal,
  lost: () => void,
): Promise<{ stop(): Promise<void> } | null> {
  const erased = erasing(say)
  const content = makeContent(config, backend, say, erased)
  /** The name the door answers at over https through Tailscale, as the settings last said it, or none. */
  let https = config.https
  /**
   * Opens the door as asked, or for this machine alone where it cannot listen on the network.
   * Opened anew (`again`), where the door before it was just closed, a port that is still held
   * is waited for a moment before that is taken as the answer.
   */
  const open = async (network: boolean, tailnet: boolean, internet: boolean, again = false) => {
    // What is said of a door that was just opened goes by the addresses the machine has at that moment
    networkCards(0)
    const only = network && tailnet
    const wide = network && !only && internet
    const secure = https === undefined ? { https: undefined } : { https }
    const opened = (asked: ServiceConfig, ms: number) =>
      again
        ? reopening(
            () => startDoor(asked, backend, say, { content, erased }),
            ms,
            () => stopped,
          )
        : startDoor(asked, backend, say, { content, erased })
    try {
      return {
        door: await opened({ ...config, network, tailnet: only, internet: wide, ...secure }, network ? REOPEN_MS.wanted : REOPEN_MS.fallback),
        network,
        tailnet: only,
        internet: wide,
        ...secure,
      }
    } catch (err) {
      if (!network) throw err
      say(`door: could not listen on the network (${why(err)}); it answers this machine only`)
      return {
        door: await opened({ ...config, network: false, tailnet: false, internet: false, ...secure }, REOPEN_MS.fallback),
        network: false,
        tailnet: false,
        internet: false,
        ...secure,
      }
    }
  }
  let now: Awaited<ReturnType<typeof open>>
  try {
    now = await open(config.network, config.tailnet === true, config.internet === true)
  } catch (err) {
    // No door was opened to ask anything of it
    await content.close().catch(() => {})
    throw err
  }
  /** What the settings last said, which is what was last tried. */
  let wanted = config.network
  let wantedTailnet = config.network && config.tailnet === true
  let wantedInternet = config.network && !wantedTailnet && config.internet === true
  const report = teller(
    (said) => asAdmin(backend, 'network:report', said),
    backend.behind !== undefined,
    Date.now,
    () => stopped,
    say,
  )
  const tell = () => report(standsAs(now, wanted, config.port))
  /** Whether it has been said that the backend could not be told. Said once, until it has been told again. */
  let untold = false
  const telling = () =>
    tell().then(
      () => {
        untold = false
      },
      (err) => {
        // A door that is being stopped tries nothing again, and says nothing of what it gave up
        if (stopped) return
        // Tried again at the next look. Until it works, the site and `it network` go by what was said last
        if (!untold) say(`door: the backend could not be told how the door stands (${why(err)}); trying again`)
        untold = true
      },
    )
  let looking = false
  let stopped = false
  /**
   * Resolved when the door is being stopped. What a look asks of the backend is waited for only
   * until then: the service stops its door before its backend, and a backend that is slow to
   * answer at that moment, as one is that has much to do, would otherwise hold the stopping up
   * for as long as an asking of it may take.
   */
  let halt: () => void = () => {}
  const halted = new Promise<undefined>((resolve) => {
    halt = () => resolve(undefined)
  })
  const askedToStop = () => {
    stopped = true
    halt()
  }
  signal.addEventListener('abort', askedToStop, { once: true })
  if (signal.aborted) askedToStop()
  /** What the backend answers, or nothing where it has not answered by the time the door is stopped, or cannot be asked. */
  const fromBackend = (name: string, args: Record<string, unknown>): Promise<unknown> => unless(asAdmin(backend, name, args, ASKED_MS), halted)
  /** The asking last written into the log, by its name: one that is gone on with at a later look is written there once. */
  let saidOf = 0
  /**
   * What the owner asked of the network on the site, where something waits: it is written into
   * the settings as `it network` writes it, so that the look that follows opens the door anew,
   * and what became of it is said to the backend once the door stands. The backend keeps the
   * asking, as taken, until it has been answered: one that was taken up at an earlier look and
   * could not be answered for then, the backend being out of reach at that moment, is found
   * here again and gone on with. Asked for the tailnet on a machine that is on none, it is
   * answered as that and nothing is changed. A backend that serves the functions of an earlier
   * It has no such asking, and is not asked for one.
   */
  const asked = async (): Promise<{ to: Way; at: number } | undefined> => {
    if (backend.behind !== undefined) return undefined
    try {
      const waits = (await fromBackend('network:waiting', {})) as { to?: Way; at?: number; taken?: boolean } | null | undefined
      if (!waits || stopped) return undefined
      const mine = waits.taken ? waits : ((await fromBackend('network:taken', {})) as { to?: Way; at?: number } | null | undefined)
      const to = mine?.to
      const at = mine?.at
      // A door that is being stopped changes nothing more: what was taken stays with the backend, as taken, for the service that starts next
      if (stopped || (to !== 'off' && to !== 'on' && to !== 'tailscale') || typeof at !== 'number') return undefined
      if (to === 'tailscale' && tailnetAddresses().length === 0) {
        await fromBackend('network:answer', { asked: at, to, ok: false, why: 'no_tailnet' })
        return undefined
      }
      if (saidOf !== at) say(`door: asked on the site for the network to be ${to === 'off' ? 'off' : to === 'on' ? 'on' : 'on for the tailnet alone'}`)
      saidOf = at
      noteNetwork(to !== 'off', to === 'tailscale')
      return { to, at }
    } catch {
      // A backend that cannot be asked just now, or settings that cannot be written, are tried again at the next look: the asking is still there
      return undefined
    }
  }
  const look = async () => {
    if (looking || stopped) return
    looking = true
    try {
      const taken = await asked()
      if (stopped) return
      // Settings that cannot be read just now say nothing, and the door stays as it is
      let said: boolean | undefined
      let saidTailnet = false
      let saidInternet = false
      let saidHttps = https
      try {
        const kept = readConfig()
        said = kept?.network
        saidTailnet = kept?.network === true && kept.tailnet === true
        saidInternet = kept?.network === true && !saidTailnet && kept.internet === true
        if (kept) saidHttps = kept.https
      } catch {}
      // The name It answers at over https is part of how the door was opened, and it is opened anew for that alone
      if (saidHttps !== https) {
        https = saidHttps
        say(https ? 'door: answers its tailnet over https too, through Tailscale' : 'door: answers over https no more')
        await now.door.stop()
        now = await open(now.network, now.tailnet, now.internet, true)
      }
      if (
        said !== undefined &&
        opensAnew(
          { network: said, tailnet: saidTailnet, internet: saidInternet },
          { network: wanted, tailnet: wantedTailnet, internet: wantedInternet },
          taken !== undefined,
        )
      ) {
        wanted = said
        wantedTailnet = saidTailnet
        wantedInternet = saidInternet
        // Whom the door answers is part of how it was opened, so it is opened anew for that too
        if (said !== now.network || saidTailnet !== now.tailnet || saidInternet !== now.internet) {
          await now.door.stop()
          now = await open(said, saidTailnet, saidInternet, true)
        }
      }
      // On for the network the machine is on, the door listens where the machine's private addresses are now
      await now.door.refresh()
      if (taken !== undefined) {
        // Asked to listen on the network, and it could not: the setting is put back, as `it network on`
        // puts it back, so that the same is not tried each time the service starts, and that is the answer
        const stands = taken.to === 'off' ? !now.network : now.network && now.tailnet === (taken.to === 'tailscale')
        if (!stands && taken.to !== 'off') {
          noteNetwork(false)
          wanted = false
          wantedTailnet = false
          wantedInternet = false
        }
        // Where the backend cannot be told, the asking stays with it as taken, and the next look goes on with it and says this again
        await fromBackend('network:answer', { asked: taken.at, to: taken.to, ok: stands, ...(stands ? {} : { why: 'cannot_listen' }) })
      }
      // Waited for only until the door is stopped, as everything else a look asks of the
      // backend is: a telling may take a minute to be given up, and the shorter one after it
      // another, and the door would stay open for all of that
      await unless(telling(), halted)
    } catch (err) {
      // A door that the service was asked to stop while it was being opened anew is no failure of the service's
      if (!stopped) {
        say(`door: could not be opened again (${why(err)}); stopping`)
        lost()
      }
      stopped = true
    } finally {
      looking = false
    }
  }
  // The service may be asked to stop before startup has returned this door's stop method.
  // How the door stands is told before the service says it has started, so that the site and
  // `it network` say how it really stands from then on: how long that took is written down where it is long
  const telling0 = performance.now()
  if (!stopped) await unless(telling(), halted)
  tookSaid(say, 'door_first_told', telling0)
  if (stopped) {
    signal.removeEventListener('abort', askedToStop)
    await now.door.stop().catch(() => {})
    await content.close().catch(() => {})
    return null
  }
  // A backend that serves the functions of an earlier It cannot be asked to go on after a sleep, and does so later by itself
  const slept = backend.behind === undefined ? afterSleep(() => asAdmin(backend, 'jobs:goOn', {}, ASKED_MS)) : undefined
  const timer = setInterval(() => {
    void slept?.()
    void look()
  }, LOOK_MS)
  // What happened between a screen and the backend is noted there, and taken from it here a few
  // times a minute, where what is sent is sent from (see `convex/lib/counted.ts`). Once a day
  // the backend is also asked how much this It holds, which is counted in bands. A backend that
  // serves the functions of an earlier It keeps no notes and is asked for none. Whatever goes
  // wrong in this stops nothing, and is tried again at the next pass.
  let collecting = false
  let picturedAt = 0
  const take = taker(
    (keep) => asAdmin(backend, 'counted:take', { keep }) as Promise<{ notes?: Noted[]; more?: boolean }>,
    // The id counts are sent under, as usage reporting keeps it in It's folder
    () => (counting() ? readJson<{ installation?: unknown }>(inHome('telemetry.json'))?.installation : undefined),
    (note) => recordNoted(note.name, note.properties),
  )
  const collect = async () => {
    if (collecting || stopped || backend.behind !== undefined) return
    collecting = true
    try {
      const on = counting()
      await take(on)
      if (on && Date.now() - picturedAt > 86_400_000) {
        const holds = (await asAdmin(backend, 'counted:picture', {})) as {
          pages: number
          displays: number
          machines: number
          conversations: number
          push: boolean
        }
        picturedAt = Date.now()
        record('installation.seen', {
          pages: countBand(holds.pages),
          displays: countBand(holds.displays),
          machines: countBand(holds.machines),
          conversations: countBand(holds.conversations),
          network: !now.network ? 'off' : now.tailnet ? 'tailscale' : 'lan',
          background: startsByItself(),
          push: holds.push === true,
          age: ageBand(sinceBegun() ?? 0),
        })
      }
    } catch {
    } finally {
      collecting = false
    }
  }
  const collector = setInterval(() => void collect(), COLLECT_MS)
  collector.unref()
  void collect()
  // The pictures of pages a still copy cannot draw, drawn on this machine with no network (offline.ts)
  const offline = startOffline({
    read: (prefix, file, most) => content.read(prefix, file, most),
    ask: (name, args) => asAdmin(backend, name, args, ASKED_MS),
    hear: (name, told, refused) => hearAsAdmin(backend, name, told, refused),
    say,
  })
  return {
    async stop() {
      await offline.stop().catch(() => {})
      signal.removeEventListener('abort', askedToStop)
      askedToStop()
      clearInterval(timer)
      clearInterval(collector)
      // A door that is being opened anew at this moment is waited for, and then closed
      while (looking) await new Promise((resolve) => setTimeout(resolve, 20))
      await now.door.stop().catch(() => {})
      // With the last door closed, nothing more is asked of the content package
      await content.close().catch(() => {})
    },
  }
}

/**
 * How often the service looks for this machine's identity while there is none. A first setup
 * starts the service, then has the identity made, and then waits for the connector, which starts
 * only once it is there: so for the first minute the service looks ten times a second. After that
 * the machine is one that was never enrolled, or is not any more, and a second is soon enough.
 */
const UNENROLLED = { soonMs: 100, looks: 600, everyMs: 1000 } as const
/**
 * How often a service the launcher started looks at whether another connector still holds this
 * folder. Most often the other is one that is stopping, as when an update started both, and It
 * runs again only once this one has seen it go: so for the first two minutes it looks every
 * second, by what costs nothing (`connectorGone`), and at every thirtieth look in full.
 */
const HELD_SOON = { everyMs: 1000, looks: 120, inFull: 30 } as const
/** And after that, for an other that stays: longer each time, up to the last. */
const HELD_WAITS = [60_000, 120_000, 300_000] as const
const heldWait = (looks: number) => (looks <= HELD_SOON.looks ? HELD_SOON.everyMs : HELD_WAITS[Math.min(looks - HELD_SOON.looks, HELD_WAITS.length) - 1]!)
/** And how often it says in its log that it is still waiting. */
const HELD_SAID_MS = 30 * 60_000

/**
 * Runs the connector for as long as the service runs and this machine is one of It's machines.
 * On a first run the service is started a moment before the machine is enrolled, so the
 * connector starts when it has been. A machine that It has stopped knowing has no use for a
 * connector until it is enrolled anew, and the site goes on being served meanwhile. Whether
 * the connector ended as a failure, which it does to make way for a newer It.
 *
 * `relaunchWhenFree` is for a service that is the connector alone and was started by the
 * Windows launcher. Where another connector already holds this folder, as one started by hand
 * or a launcher that a replaced task left running (#353) does, it waits, and looks again every
 * second at first and then at longer and longer intervals up to HELD_WAITS's last, saying so in
 * its log when it begins and then only every HELD_SAID_MS. The other has gone when the
 * connector's lock is held by no running process (`connectorHeld`): the note a connector writes
 * of where it listens is missing while one is starting and stopping, and names an old process
 * where one was left behind, so it says nothing either way. Once the other has gone it does not
 * take the connector itself: it ends with RESTART_CODE, and its launcher starts the program that
 * is installed now. A service that had waited for days would otherwise take over as the program
 * it was started as, which after an update from the site is the one the update moved aside. It
 * never ends well for this, which would end its launcher too: a service that cannot tell whether
 * the other is an orphan or a person's would be left with nothing to start it again until the
 * next logon.
 *
 * `alone` is for a service that is the connector alone, on a machine that joined an It on
 * another. Its connector stops by itself once that It no longer knows the machine, which was
 * revoked on the site or went when everything was erased, and nothing is left for the service
 * to run: no site is served there, and the machine is enrolled anew only by leaving with `it
 * logout` and joining again, which sets a service up of its own. The connector says that this
 * is why it stopped only on that It's own word for it, and only once every run it had started
 * is ended (`runConnector`): a connector that stopped by itself for anything else leaves the
 * service waiting as it is. So the service ends with its connector, and ends well, which
 * every system that keeps it running takes for a service that was stopped on purpose, and does
 * not start again until the machine next starts or the person next signs in (`../service`).
 * Ended as a failure, it would be started again every few seconds, to find the same each time,
 * for as long as the machine was on.
 */
export async function connector(
  say: (line: string) => void,
  asked: AbortSignal,
  heard: () => NodeJS.Signals,
  relaunchWhenFree = false,
  alone = false,
): Promise<boolean> {
  // A stop asked for before the pause began, while a failure was being reported say, ends it at once
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      if (asked.aborted) return resolve()
      const done = () => {
        clearTimeout(timer)
        asked.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      asked.addEventListener('abort', done)
    })
  /** The identity the connector last ran as, and stopped by itself as. */
  let ended: string | undefined
  /** How many times it was looked for this machine's identity and there was none. */
  let unenrolled = 0
  /** How many times in a row it was looked whether another connector holds this folder, and when that one does was last said. */
  let heldTimes = 0
  let heldSaidAt = 0
  /** How many times in a row the connector could not start, or ended with an error. */
  let notStarted = 0
  while (!asked.aborted) {
    try {
      // A previous connector or service may have stopped with cleanup still pending. Do this
      // before checking the machine too: erasure may have removed that identity already.
      finishErasingNotes()
    } catch (err) {
      say(`connector: erased conversation notes could not be removed (${why(err)}); trying again`)
      await pause(30_000)
      continue
    }
    const id = readJson<Machine>(machineFile())?.id
    if (!id || id === ended) {
      await pause(!id && ++unenrolled <= UNENROLLED.looks ? UNENROLLED.soonMs : UNENROLLED.everyMs)
      continue
    }
    if (heldTimes > 0) {
      const soon = heldTimes <= HELD_SOON.looks && heldTimes % HELD_SOON.inFull !== 0
      if ((!soon || connectorGone()) && !connectorHeld()) {
        say('the connector that held this folder has stopped; this service ends to be started again as the program installed now')
        process.exitCode = RESTART_CODE
        return true
      }
      if (Date.now() - heldSaidAt >= HELD_SAID_MS) {
        heldSaidAt = Date.now()
        say('another It still runs the connector for this folder; this service goes on waiting for it to stop')
      }
      heldTimes++
      await pause(heldWait(heldTimes))
      continue
    }
    // The connector listens for a signal only once it has started. One that came before then
    // is said to it again until it has heard.
    let running = true
    /** Whether the connector stopped because this machine is not one of It's machines any more. */
    let notOurs = false
    const again = setInterval(() => {
      if (asked.aborted && running) process.emit(heard())
    }, 250)
    try {
      try {
        notOurs = await runConnector(say)
      } finally {
        // A connector can write its old notes as it stops, whether it returns or throws.
        // Keep cleanup pending until every note is gone, before another connector starts.
        finishErasingNotes()
      }
    } catch (err) {
      say(`connector: could not start: ${why(err)}`)
      if (relaunchWhenFree && err instanceof Problem && err.code === 'already_running') {
        say('another It already runs the connector for this folder; this service waits for it to stop, and then starts again')
        heldTimes = 1
        heldSaidAt = Date.now()
        await pause(heldWait(heldTimes))
        continue
      }
      // Counted as a failure of the service at the step it is at, which is the connector's start
      // or its running: when the number of tries first falls in each band, and not for every try.
      // It is sent at once, since a connector that cannot start has no sender running to send it.
      notStarted++
      if (firstOfBand(notStarted)) {
        // Both events of this failure go under the reporting id there was as it happened, or neither
        const under = generation()
        await sendOrLeave(
          'service.failed',
          {
            what: failureOf(err instanceof Problem ? err.code : undefined),
            code: err instanceof Problem ? 'none' : systemCodeOf(err),
            tries: triesBand(notStarted),
            ...serviceNow(),
          },
          undefined,
          under,
        )
        if (!(err instanceof Problem)) await serviceCrashed(err, under)
      }
      await pause(30_000)
      continue
    } finally {
      running = false
      clearInterval(again)
    }
    // Stopped to make way for a newer It, or to be started again as one, which its launcher does
    if (process.exitCode === 1 || process.exitCode === RESTART_CODE) return true
    notStarted = 0
    // Nothing is left for a service that is the connector alone to run: it ends, and ends well
    if (alone && notOurs) return false
    ended = id
  }
  return false
}
