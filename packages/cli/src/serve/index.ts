// The whole program's part of It's service (`tend` in `FIRST_WORDS`), which the native one (`it serve`)
// starts beside the door it keeps. It starts the backend, then the connector, and stops them in the
// opposite order, and does what only this program can: it sends notifications, draws pictures, and
// asks Tailscale. On a machine whose backend is elsewhere it is the connector alone.
import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import { contentPort } from '@it/protocol'
import { type Channel, type Handle, openChannel } from '../channel'
import { connectorGone, connectorHeld, runConnector } from '../connector'
import { eraseDeliveryRecovery } from '../delivery-recovery'
import { beginRun, endRun, serviceCrashed, serviceNow, step, systemCodeOf } from '../failing'
import { direct, elsewhere, inHome, type Machine, machine, machineFile, notSetUp, Problem, readJson, stallsSaid, tookSaid, why, writePrivate } from '../lib'
import { conversationsFile } from '../notes'
import { atUsualPriority } from '../priority'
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
import { asAdmin, type Backend, endOf, removeCopies, startBackend } from './backend'
import { noteNetwork, noteTailnetName, readConfig, type ServiceConfig } from './config'
import { backed, doorNow, doorOpened, runs, startedBy } from './door'
import { KEEP_MS, keepItsFolder } from './kept'
import { networkCards, onTheInternet, reachable } from './network'
import { startOffline, storedFile } from './offline'
import { createPush } from './push'
import { recoverStartup } from './startup'
import { funnelNow, tailnetAddresses, tailnetName } from './tailnet'
import { watchTask } from './task'

/** How often the file by which the service is asked to stop is looked for, and whether the program with the door still runs, which costs next to nothing. */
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
  if (supervised()) void atUsualPriority(process.ppid)
  if (supervised() && (await atUsualPriority())) say('runs at the usual priority of a program: Windows had started it as background work (priority_raised)')
  // Where the system has no signal to ask with, the service is asked to stop by a file in It's
  // folder, and stops as it does for a signal. One left from before this service began asks nothing.
  rmSync(stopFile(), { force: true })
  let failed = false
  const asking = setInterval(() => {
    // The door is the program's that started this one, which ends as this one does. Where that one is gone all the same, this one stops as it does when it is asked to
    if ((process.ppid !== startedBy || !runs(startedBy)) && !asked.signal.aborted) {
      say('door: the program that has it is gone; stopping')
      failed = true
      hear('SIGTERM')
    }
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
  // On Windows the program an update moved aside is removed once it has ended, which it has where this is the program that update put in its place
  const program = process.platform === 'win32' ? standalone() : null
  if (program) sweepOldPrograms(path.dirname(program))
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

/** When this program began to serve, by the clock that only goes forward. */
let serviceBegan = performance.now()
/** The backend, then the connector, and when the connector has stopped, the backend. Whether it ended as a failure. */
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
  // Looked at before the backend program is started, so that a port that is taken is said at once,
  // and not after the backend has been started and its functions loaded for nothing
  await doorOpened(asked.signal)
  tookSaid(say, 'ports_free', since)
  since = performance.now()
  const backend = await startBackend(config, say, asked.signal)
  tookSaid(say, 'backend_start', since)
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
      backed(false)
      if (asked.signal.aborted || stopping) return
      say(`backend: ended by itself (${endOf(end)}); stopping`)
      failing({ what: 'backend_exited', exit: exitOf(end), under: generation() })
      failed = true
      asked.abort()
    })
    step('door')
    backed(true)
    const door = asked.signal.aborted
      ? null
      : await watchedDoor(config, backend, say, asked.signal, () => {
          failing({ what: 'door', exit: 'none', under: generation() })
          failed = true
          asked.abort()
        })
    try {
      if (door) {
        step('connector')
        ready()
        say(`service started (pid ${process.pid}); the site is on port ${config.port}`)
      }
      if (await connector(say, asked.signal, told, false, false, forTheDoor(backend, say))) failed = true
    } finally {
      await door?.stop()
    }
  } finally {
    stopping = true
    backed(false)
    await backend.stop()
  }
  return failed
}

/** How often the service looks at whether the network is to be on, and at which addresses this machine has. */
const LOOK_MS = 1000
/** How long the door is given to do as the settings say, once they have been changed for the site. */
const FOLLOWS_MS = 5_000
/** How often the service takes from the backend what it noted for the counts of how It is used. */
const COLLECT_MS = 20_000
/** How long the backend is given to say whether something was asked of the network on the site. It is asked again a second later. */
const ASKED_MS = 5_000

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
 * What the door asks of this program over the connector's channel (`channel.ts`), since only this
 * one can do it: sending a notification, and removing what else is kept here of a person whose
 * pages have all been deleted. Each is answered once it is done, and asked again where it failed.
 */
function forTheDoor(backend: Backend, say: (line: string) => void): Handle {
  const push = createPush({ backendSite: backend.site, refused: (code) => say(`a notification was refused (${code})`) })
  const erased = erasing(say)
  return async (req, text) => {
    const body = JSON.parse(text || '{}') as { method: string; path: string; authorization: string; body: string; person: string }
    if (req.method === 'POST' && req.url === '/erased') return [200, erased(body.person) ?? { ok: true }]
    if (req.method !== 'POST' || req.url !== '/push') return [404, { error: 'no such thing' }]
    const headers = { authorization: body.authorization, 'content-type': 'application/json' }
    const asked = new Request(new URL(body.path, backend.site), { method: body.method, headers, ...(body.method === 'POST' ? { body: body.body } : {}) })
    const answer = await push.answer(asked, { address: '127.0.0.1' })
    return [200, { status: answer.status, body: await answer.json() }]
  }
}

/**
 * The door, watched for as long as the service runs. `it network on` and `it network off` write the
 * settings, which the door follows by itself within a second. The backend is told how the door
 * stands, and at which addresses another device reaches it, when the service starts and whenever
 * either changes: a machine's addresses change as it moves between networks. It is told in the same
 * word whether It starts by itself here and whether usage counts are being sent, and told again
 * within a second or two of either changing.
 *
 * Where the door cannot listen on the network, it answers this machine alone, and that is said: the
 * site goes on working where the person is. `lost` is called where the program that has the door is
 * gone, which ends the service as a failure.
 */
async function watchedDoor(
  config: ServiceConfig,
  backend: Backend,
  say: (line: string) => void,
  signal: AbortSignal,
  lost: () => void,
): Promise<{ stop(): Promise<void> } | null> {
  let door = doorNow()
  if (!door) {
    lost()
    return null
  }
  const report = teller(
    (said) => asAdmin(backend, 'network:report', said),
    backend.behind !== undefined,
    Date.now,
    () => stopped,
    say,
  )
  const tell = () => report(standsAs(door!, door!.asked.network, config.port))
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
      if (to === 'tailscale' && tailnetAddresses(networkCards(0)).length === 0) {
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
  /** Whether the door has acted on what the settings say now. */
  const followed = () => {
    const [said, door] = [readConfig(), doorNow()]
    const [tailnet, internet] = [said?.network === true && said.tailnet === true, said?.network === true && said.tailnet !== true && said.internet === true]
    return !said || !door || (door.asked.network === said.network && door.asked.tailnet === tailnet && door.asked.internet === internet)
  }
  const look = async () => {
    if (looking || stopped) return
    looking = true
    try {
      const taken = await asked()
      for (const until = Date.now() + FOLLOWS_MS; taken && !stopped && !followed() && Date.now() < until; )
        await new Promise((resolve) => setTimeout(resolve, 100))
      if (stopped) return
      const was = door
      door = doorNow()
      // What is said of a door that was just opened in another way goes by the addresses the machine has at that moment
      if (JSON.stringify(door) !== JSON.stringify(was)) networkCards(0)
      // Not there just now, as while the door is opened anew at a port that something else has taken: it says so when it is
      if (!door?.open) return
      // The door answers to the name this machine has on its tailnet, which only Tailscale knows
      if (door.network && tailnetAddresses(networkCards()).length > 0) noteTailnetName(tailnetName())
      if (taken !== undefined) {
        // Asked to listen on the network, and it could not: the setting is put back, as `it network on`
        // puts it back, so that the same is not tried each time the service starts, and that is the answer
        const stands = taken.to === 'off' ? !door.network : door.network && door.tailnet === (taken.to === 'tailscale')
        if (!stands && taken.to !== 'off') noteNetwork(false)
        // Where the backend cannot be told, the asking stays with it as taken, and the next look goes on with it and says this again
        await fromBackend('network:answer', { asked: taken.at, to: taken.to, ok: stands, ...(stands ? {} : { why: 'cannot_listen' }) })
      }
      // Waited for only until the service stops, as everything else a look asks of the backend is: a
      // telling may take a minute to be given up, and the shorter one after it another
      await unless(telling(), halted)
    } catch {
      // Settings that cannot be read or written just now are looked at again a second later
    } finally {
      looking = false
    }
  }
  // The service may be asked to stop before this has returned.
  // How the door stands is told before the service says it has started, so that the site and
  // `it network` say how it really stands from then on: how long that took is written down where it is long
  const telling0 = performance.now()
  if (!stopped) await unless(telling(), halted)
  tookSaid(say, 'door_first_told', telling0)
  if (stopped) {
    signal.removeEventListener('abort', askedToStop)
    return null
  }
  const timer = setInterval(() => void look(), LOOK_MS)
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
          network: !door?.network ? 'off' : door.tailnet ? 'tailscale' : 'lan',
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
    read: storedFile,
    ask: (name, args) => asAdmin(backend, name, args, ASKED_MS),
    say,
  })
  return {
    async stop() {
      await offline.stop().catch(() => {})
      signal.removeEventListener('abort', askedToStop)
      askedToStop()
      clearInterval(timer)
      clearInterval(collector)
      while (looking) await new Promise((resolve) => setTimeout(resolve, 20))
    },
  }
}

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
 *
 * `also` answers what the door asks of this program, over the connector's channel, whether or not a
 * connector runs: the site and the notifications of an It go on where this machine is none of its own.
 */
export async function connector(
  say: (line: string) => void,
  asked: AbortSignal,
  heard: () => NodeJS.Signals,
  relaunchWhenFree = false,
  alone = false,
  also?: Handle,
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
  /** Where the door asks this program something, while no connector runs that answers it beside its own. */
  let meanwhile: Channel | undefined
  const rest = async (ms: number) => {
    if (also)
      meanwhile ??= await openChannel(
        also,
        () => {},
        () => {},
      ).catch(() => undefined)
    await pause(ms)
  }
  const noLonger = () => {
    meanwhile?.close()
    meanwhile = undefined
  }
  /** The identity the connector last ran as, and stopped by itself as. */
  let ended: string | undefined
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
      await rest(30_000)
      continue
    }
    const id = readJson<Machine>(machineFile())?.id
    if (!id || id === ended) {
      await rest(1000)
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
        noLonger()
        notOurs = await runConnector(say, undefined, also)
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
      await (err instanceof Problem && err.code === 'already_running' ? pause(30_000) : rest(30_000))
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
  noLonger()
  return false
}
