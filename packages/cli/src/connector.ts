// The connector: one background program on each machine where agents run. It holds a live
// connection to It, hears about clicks on pages this machine's agents made, and gets each one
// into the conversation that owns the page, by the best route that harness offers:
//
//   1. the add-on inside that conversation, which asks this program for its clicks
//   2. the harness's own queue (Codex), which delivers when the conversation is next idle
//   3. otherwise the click waits, visibly, until something listens (`it wait`, or the site)
//
// A click is leased before anything is done with it, so a connector that dies mid-delivery
// loses nothing: the lease runs out and the click is offered again. Delivery is at least once.
// Every click carries its own id in the text the agent reads, so a repeat can be told apart.
import { execFile, spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {
  ALIVE,
  briefClick,
  CLAUDE_STOPPED,
  type Click,
  CODEX_INTERRUPTED,
  CONVERSATIONS_OWN,
  describeClick,
  describeStart,
  isWorkspaceId,
  LEASE_MS,
  LISTENING_MOST,
  MARK,
  MODEL_CHOOSERS_BEFORE,
  newer,
  parseJson,
  QUEUES,
  RETENTION,
  START,
  START_VIAS,
  STARTS_AT_ONCE,
  type StartFailure,
  type StartModelOffer,
  type StartModels,
  type StartPayload,
  startModelsBefore,
  startModelsOf,
  startModes,
  startPayloadOf,
  startRoute,
  T3_CHECKING,
  TAKES,
  TURN_ON_MS,
  TURNS_ON,
  UPGRADE_MS,
  WAKE_MODES,
  WAKE_MOST,
  WAKES,
  wakeModeBelow,
  wakeModeOf,
  wakesOn,
} from '@it/protocol'
import { ADDON_API, type AddonRuntime, AddonRuntimes, GONE_MS } from './addon-runtime'
import { ADDONS } from './addons.generated'
import { asking, type ConnectorInfo, infoFile, textOfBytes } from './asking'
import { backendBeforehand } from './beforehand'
import { ClaudeDiscovery, claudeClosed, KEPT_FOR_NOTICE_MS, type OpenClaude, openClaude } from './claude-open'
import {
  DeliveryRecovery,
  eraseDeliveryRecovery,
  type Given,
  MARK_AGAIN_MS,
  type MarkCopy,
  type MarkFallback,
  type Offered,
  RECEIPTS_MOST,
} from './delivery-recovery'
import { step as stepTo } from './failing'
import {
  APP_NAMES,
  api,
  ask,
  backend,
  backendDoor,
  call,
  direct,
  elsewhere,
  enrolledHere,
  harnessEnv,
  home,
  inHome,
  live,
  Problem,
  readJson,
  shellLearned,
  shellMayHaveChanged,
  stallsSaid,
  tookSaid,
  VERSION,
  WORKSPACE_VARS,
  why,
  writePrivate,
} from './lib'
import { incompatible } from './login'
import { ASKED, askModels, isAsked, ModelLists, standing } from './models'
import { opencodePlugins, opencodeRefusedAt, unchangedSince } from './opencode-refused'
import { claudeFolder, profileEnvironment, profileOf, readProfile } from './profiles'
import { addonMarks, conversationFolder, conversationProfile, forgetAddonMark, noteConversation, publishedWithoutAddon } from './publish'
import { alone, lockHeld } from './serve/backend'
import { clockBehind } from './serve/time'
import * as service from './service'
import { claudeFolders, codexHooksPending, detectAll, type HarnessStatus, KNOWN, newerProgramSeen, reconcile, turnBackOn } from './setup'
import {
  claudeSessionFor,
  codexModelOffer,
  codexModelsFile,
  FOLDER_PATH_MOST,
  fromHome,
  machineFolders,
  makeFolder,
  STARTED_BY_COMMAND,
  type Starting,
  startedPatience,
  starting,
  wholePath,
} from './start'
import {
  refusedBefore,
  type T3,
  T3_ENDED,
  T3_HELD_MOST,
  T3_NOT_YET,
  type T3LaunchFailure,
  type T3Now,
  type T3Search,
  t3Counted,
  t3HasMessage,
  t3Held,
  t3Launch,
  t3LetsIn,
  t3NearRead,
  t3Offers,
  t3Refusal,
  t3Running,
  t3RunsIn,
  t3RunsNow,
  t3Said,
  t3Search,
  t3Send,
  t3Server,
  t3Stop,
  t3Tells,
  t3ThreadConversation,
  t3ThreadOf,
  t3TookSince,
  t3TurnRunning,
  timesRefused,
  wentUnanswered,
} from './t3'
import { keepPictureFor } from './tour-answer'
import { fetchNewer, LOOKS_EVERY_MS, latest, watching as looksForNewer } from './upgrade'
import { agentOf, begin, generation, record, recordUnder, startSender, thisMachine, thisProgram, three, timeBand, upgradeFailureOf } from './usage'
import {
  AT_ONCE,
  Budget,
  bootId,
  type Carrying,
  CLAUDE_AUTO_UNCHECKED,
  CLAUDE_REFUSED_ROOT,
  type ClaudeRuns,
  CODEX_CHANGED_SAID,
  CODEX_MODE_REFUSED,
  CODEX_REVIEW_ENDED,
  carrying,
  carryOn,
  claudeModeOf,
  claudeRefusesRoot,
  claudeRunMode,
  claudeWindowClosed,
  claudeWroteAt,
  codexHolder,
  codexInterruptedAt,
  codexMode,
  endTree,
  fromAnotherStart,
  LEFT_ENDED,
  LEFT_MAY_RUN,
  listsProcesses,
  mayWake,
  NO_PS,
  PROGRAM,
  processes,
  SINCE_TOLD,
  STOPPED,
  signedOut,
  WAS_CUT_OFF,
  WAS_CUT_OFF_BRIEF,
  WAS_STOPPED,
  windowsProgram,
  windowsPrograms,
  wokenNote,
} from './wake'
import { wakeWhy } from './wake-why'

export { type ConnectorInfo, infoFile } from './asking'

/** What a start carries, with a folder typed from the home folder (`~/code`) named whole from this machine's home, as its app is started there. */
const startHere = (payload: unknown): StartPayload | null => {
  const start = startPayloadOf(payload)
  return start && { ...start, folder: fromHome(start.folder) }
}

/** A click as an add-on receives it: its data as a value, the one wording agents read, and the few words a person is shown where an app has another place for the rest. */
export interface Delivered extends Click {
  text: string
  brief: string
}
/**
 * One taking of a click by this connector, and the receipt it is known by. Everything this
 * machine says of the taking it says by that receipt: to It, where It takes receipts (`told`),
 * and to the add-on or the waiter it gives the click to, which says by it that it has the
 * click. A word about an earlier taking of the same click, come late, is then told from a word
 * about this one, also where both are this machine's. A receipt is written nowhere but in the
 * recovery record: never in the log or the journal, which carry ids.
 */
interface Taking {
  receipt: string
  /** Whether It was asked for the taking under the receipt, and is told everything of it by it. An It from before receipts is told by the click's id alone, as before. */
  told: boolean
}
interface Held {
  click: Offered
  key: string
  /** The taking it is held by. */
  taking?: Taking
  /**
   * Given, in this taking, to an add-on that asked for no receipts: one loaded from a build
   * before add-ons said by a receipt that they have a click. Only such a click is taken as
   * received on its id alone.
   */
  plain?: boolean
  claimedAt: number
  /** Until when the backend has confirmed this machine holds the click. Nothing is served past it. */
  leaseUntil: number
  /** Held for a running Codex turn's next hook, not for an add-on that is asking. */
  forHook: boolean
  /** An add-on has been given it and may be handing it to its agent this moment. */
  served: boolean
  /** Whether it was given with the word that an earlier turn was cut off, which is told once. */
  toldCut?: boolean
  /** The add-on that was last told that it is here, or last given it, when, and since when it has been with that one, and since when that one is told of it and has not come: see `withAnother`. */
  with?: { instance: unknown; at: number; since: number; told?: number }
}
const LIVE_MS = 5_000 // an add-on that asked this recently is listening
/** How often the log says again that an app has It’s add-on turned off, while it stays so. */
const OFF_SAID_MS = 6 * 3_600_000
const KNOWN_MS = 90_000 // and one that asked this recently is still worth watching clicks for
const HOLD_MS = 6_000 // how long a claimed click waits for an add-on that has stopped asking: one that is there asks every second
/** What an add-on says of its being in a conversation: for how long, by a clock that only goes forward, since when by the clock of the day, and which run of It's own it is, empty in a window. */
interface There {
  ms: number
  at: number
  run: string
}
const thereOf = (value: unknown): There | undefined => {
  const v = value as Partial<There> | null | undefined
  return typeof v?.ms === 'number' && v.ms >= 0 && typeof v.at === 'number' && v.at > 0 && typeof v.run === 'string' && v.run.length <= 100
    ? { ms: v.ms, at: v.at, run: v.run }
    : undefined
}
/** How long nobody is given a click of a conversation whose run gave way, where what the run had is not offered again: a stop of the person's may have taken it. */
const YIELD_MS = 5_000
const RENEW_MS = 10_000 // how often the lease on a held click is extended
const FRESH_MS = 8_000 // a click this new, in a running Codex turn, is held for the turn's next hook
const HOOK_HOLD_MS = 60_000 // and this is how long it is held before Codex's queue gets it instead
const TURN_QUIET_MS = 30 * 60_000 // a turn that has run no hook for this long is taken to be over
const TURN_SAID_MS = 20_000 // an add-on that says whether a turn is running, and has not said so for this long, is no longer known to have one
const TURN_BEGINS_MS = 30_000 // how long a conversation that was handed a click, and is to begin a turn for it, is watched for that turn to begin
const TURN_IDS_MOST = 5 // and how many at most where pages made under more of them were handed something
const TURN_RECORDS_MOST = 200 // how many ids It is told turns under at once, in all: as many records as the backend keeps for a machine (TURNS_MOST), so that none that is running is pushed out
const TURN_NAMES_MOST = 3 // how many of a conversation's ids It is told its turn under, where nothing was handed to it: its own and its latest earlier ones (TURNS_MOST in the backend leaves room for this many of each conversation listened for)
const WAIT_MS = 5_000 // an `it wait` that said so this recently is still waiting
const WAIT_AGAIN_MS = 120_000 // how long after an `it wait` ended its conversation, where it is one never heard from, is taken to be coming to wait again
const T3_TURN_SETTLE_MS = 3_000 // how long after such a wait ended T3 Code is first taken at its word that the conversation's thread runs no turn
const T3_TURN_AGAIN_MS = 1_500 // how often T3 Code is asked that, for as long as a click waits for the answer
const T3_TURN_FRESH_MS = 2_000 // and for how long what it said holds, from when it was asked, and only until something is next put to the thread
const QUEUE_WAITS = [0, 10_000, 60_000, 600_000] // how long before each try at a harness's own queue; after the last, the click is left waiting
const QUEUE_AT_ONCE = 3 // how many of a harness's queue commands run at the same time
const RUNS_AT_ONCE = 3 // and how many conversations are reopened and running at the same time
// How often one conversation is reopened: so many at once, then one more for each while that
// passes. What a page sent with nobody at it is held to much less, so that a page that sends by
// itself cannot keep an agent running. And all of a machine's conversations together.
const WAKE_RATE = { most: 10, everyMs: 20_000 }
const WAKE_RATE_UNATTENDED = { most: 3, everyMs: 5 * 60_000 }
const WAKE_RATE_MACHINE = { most: 30, everyMs: 10_000 }
/** How long Claude Code must have written nothing of a conversation that is not listening before it is taken to be closed and not at work in a window It cannot see into. */
const CLAUDE_QUIET_MS = 20_000
/**
 * How long a click for a conversation that is not listening waits before the conversation is
 * reopened: a moment, so that a few things done in quick succession go in the one message. No
 * longer than that. A conversation that is open asks for its clicks every second, and one that
 * has not asked for five is not listening, which is known the instant the click arrives: there
 * is nothing more to wait for. Except just after this connector began to listen (`ADDONS_HEARD_MS`).
 */
const SETTLE_MS = 300
/**
 * How long after this connector began to listen nothing is reopened, except a Codex
 * conversation. Until then a conversation that has not asked has not been silent: it may be
 * open, with an add-on that has yet to find this connector. Every add-on of an app whose
 * conversations are taken to be open by their add-on's asking (Claude Code, Pi, OpenCode and
 * Hermes) reads the connector's note again at most every three seconds while none answers it,
 * asks once a second, and gives up on a question after three seconds: so the add-on of every
 * open conversation has asked within seven seconds of the note being written. That holds where
 * the connector an add-on last found is gone, or refuses its word, as one at the same socket
 * does. Where the add-on found it at a port, as on Windows, and something else has taken that
 * port since and answers there with anything but a refusal, the add-on goes on asking there for
 * up to half a minute, and is not waited for that long. Reopened before
 * that, an open conversation would run a second copy of itself beside the person's own, with
 * the click. Codex says by its own lock whether a conversation is open, which is known at once.
 */
export const ADDONS_HEARD_MS = 7_000
/** How far ahead of It's clock this machine's may be and still be let in: a proof made further ahead is refused at `/bridge/token`. */
const CLOCK_SLACK_MS = 60_000
const SERVE_MOST = 8 // how many clicks one answer to an add-on carries
const SERVE_BYTES = 200_000 // and how large that answer may be: an add-on reads no more than a quarter of a megabyte
/**
 * How long an add-on's request that is held open (`/ring`) stays open at the most before it is
 * answered that nothing came: what is asked anew then is compared afresh, so a word that was
 * missed is missed for no longer than this. It is also how long an app that was stopped where
 * it stands (Ctrl-Z in a terminal) is still said to be listening while nothing is pressed. A
 * click for it finds that out within `HOLD_MS`: the add-on is told, and asks for nothing.
 */
const RING_MS = 25_000
/** How long a click is left to the add-on that was told of it or given it, which asks every second until it has it, before it is another's with the same conversation. */
const TOLD_MS = 3_000
/** And how long at the most, however often that one asks: it may be waiting for the person, as at a question of its app's, and hand over nothing until they answer. */
const KEPT_FOR_ONE_MS = 10_000
const RINGERS_MOST = 500 // how many such requests are held open at once: past that an add-on asks every second, as before
const RING_TALKS = 100 // how many conversations one such request asks for at the most
const WAITER_BYTES = 700_000 // and how large the clicks in one answer to a waiter may be together: `it wait` reads no more than a megabyte
const keyOf = (harness: string, id: string) => `${harness}:${id}`
/** What is known of one conversation that was heard from. */
interface Talk {
  seen: number
  /** When it was last asked about by itself, which it is not while a request is held open for it, or had its turn among those (`watch`). */
  asked: number
  busy: boolean
  busyAt: number
  begunAt?: number
}
/** Everything an add-on or a command asks the connector for. */
const ROUTES = ['/health', '/addon', '/session', '/clicks', '/ring', '/waiting', '/ack', '/runs', '/route', '/heard']
/** What was asked for, as it may be written down: one of the connector's own routes, or one fixed word for anything else. */
const routeOf = (asked: string | undefined): string => {
  const route = (asked ?? '').split('?')[0]!
  return ROUTES.includes(route) ? route : 'unknown_route'
}
const socketFile = () => inHome('connector.sock')
/** Where the socket is opened, before it is given the name add-ons ask at. No longer than that name, since a socket's path can only be so long. */
const openingFile = () => inHome('connector.new')
const journalFile = () => inHome('journal.jsonl')
const aliasFile = () => inHome('aliases.json')
/**
 * The ids a conversation is known by, as keys: the one it carries on under now, and the latest
 * few it had before it was cleared, under which the pages it made then are still recorded, or
 * as many of those as `most` says. `aliases` leads each earlier id to the one that came after it.
 */
export function knownAs(aliases: ReadonlyMap<string, string>, key: string, most = 5): string[] {
  const follow = (k: string) => {
    for (let hops = 0; hops < 10 && aliases.has(k); hops++) k = aliases.get(k)!
    return k
  }
  const now = follow(key)
  return [
    now,
    ...[...aliases]
      .filter(([, to]) => follow(to) === now)
      .map(([from]) => from)
      .slice(-most),
  ]
}
/** The conversations a conversation on this machine is known by, as the connector has written them down: itself, where nothing is written. */
export function conversationIds(s: { harness: string; id: string }): { harness: string; id: string }[] {
  const written = readJson<Record<string, unknown>>(aliasFile())
  const aliases = new Map<string, string>()
  if (written && typeof written === 'object' && !Array.isArray(written))
    for (const [from, to] of Object.entries(written)) if (typeof to === 'string') aliases.set(from, to)
  return knownAs(aliases, keyOf(s.harness, s.id)).map((k) => ({ harness: k.slice(0, k.indexOf(':')), id: k.slice(k.indexOf(':') + 1) }))
}
/** The conversations whose hooks have been heard from, so that it is known across a restart where a hook of It's runs. */
const heardFile = () => inHome('heard.json')
/** The conversations T3 Code has said it holds in a thread, each with the thread: a click for one goes to that thread and nowhere else. */
const t3ThreadsFile = () => inHome('t3-threads.json')
/** Since when the clicks of each of those conversations have been asked for whether or not its add-on is there: only what was done after is asked for that way. */
const t3AskedFile = () => inHome('t3-asked.json')
/** The messages put to threads of T3 Code that it has not been heard to answer, each by the ids of the clicks in it. */
const t3UnansweredFile = () => inHome('t3-unanswered.json')
/** Where a connector that is stopping writes down which conversations it cut off in the middle of a turn. */
const cutOffFile = () => inHome('cut-off.json')
/** The conversations this connector has reopened and that are running now, each with the process that is it: read by the connector that starts next, if this one dies. */
const runsFile = () => inHome('runs.json')
/** Where the conversations whose last reopened turn a person stopped are kept until each has been told so. */
const stoppedFile = () => inHome('stopped.json')
/** When It began and ended each of its last runs of each Claude Code conversation: see `claudeModeOf`. */
const claudeRunsFile = () => inHome('claude-runs.json')
/**
 * Keeps the note of It's runs of each Claude Code conversation small without ever letting a turn
 * that one of them began count as anyone's choice of mode (see `claudeModeOf`). A conversation
 * with more than `most` runs has its oldest two kept as one, from the first one's beginning to the
 * second one's end. Beyond `conversations`, a conversation all of whose runs have ended is let go
 * of, and leaves its last end behind under `*`, before which every turn begun without a window is
 * taken for one that may be It's, in every conversation. One that may still be running is kept.
 */
export function trimClaudeRuns(runs: Map<string, [number, number | null][]>, most = 20, conversations = 300): void {
  for (const [id, list] of runs)
    while (id !== '*' && list.length > most) {
      const [first, second] = list.splice(0, 2) as [[number, number | null], [number, number | null]]
      list.unshift([first[0], second[1]])
    }
  for (let over = [...runs.keys()].filter((id) => id !== '*').length - conversations; over > 0; over--) {
    const id = [...runs.keys()].find((k) => k !== '*' && runs.get(k)!.every(([, to]) => to !== null))
    if (id === undefined) break
    const ends = runs.get(id)!.map(([, to]) => to as number)
    runs.delete(id)
    const before = runs.get('*')?.[0]?.[1] ?? 0
    runs.set('*', [[0, Math.max(before, ...ends)]])
  }
}
/** A word with the article it takes: "an opencode conversation", "a codex conversation". */
const a = (word: string) => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`
const lockFile = () => inHome('connector.lock')

function journalWrite(event: string, id: string, more?: Record<string, string>): void {
  try {
    // Cut down to its last records once it is large, into a file beside it that then takes its
    // place: cut down where it lies, a disk that filled in the middle left it with nothing
    if (existsSync(journalFile()) && statSync(journalFile()).size > 1_000_000) {
      const fewer = `${journalFile()}.${process.pid}.tmp`
      writeFileSync(fewer, `${readFileSync(journalFile(), 'utf8').split('\n').filter(Boolean).slice(-500).join('\n')}\n`, { mode: 0o600 })
      renameSync(fewer, journalFile())
    }
    // Begun on a line of its own, whatever the record before it ended with: one that was cut
    // short, by a crash or a full disk, would otherwise take this one with it
    appendFileSync(journalFile(), `\n${JSON.stringify({ t: Date.now(), event, id, ...more })}\n`, { mode: 0o600 })
  } catch {}
}
/** What the journal holds, in the order it was written. A line that cannot be read, as one cut short is, is passed over and says nothing of the lines after it. */
function journalled(): { event: string; id: string; more: Record<string, string> }[] {
  let text = ''
  try {
    text = readFileSync(journalFile(), 'utf8')
  } catch {}
  const out: { event: string; id: string; more: Record<string, string> }[] = []
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const e = JSON.parse(line) as Record<string, unknown> | null
      if (typeof e?.event !== 'string' || typeof e.id !== 'string') continue
      // What else a record says, as text: what a workspace's start was, and how its run ended
      const more = Object.fromEntries(
        Object.entries(e).filter((kv): kv is [string, string] => !['t', 'event', 'id'].includes(kv[0]) && typeof kv[1] === 'string'),
      )
      out.push({ event: e.event, id: e.id, more })
    } catch {}
  }
  return out
}
/**
 * The workspaces' starts whose run the journal says ended, with how, and whose ending It was never
 * told of: a connector that stopped between the two leaves It saying that the run goes on.
 */
/**
 * The workspaces' starts that the journal says were handed over and never ran: begun with It and
 * handed over, and then nothing, as where a connector stopped after the hand-over and before it
 * wrote the run down. Each with what its beginning noted: the workspace, the run's name, the app,
 * and whether T3 Code was to hold it. A start whose run was written down, or whose ending was,
 * has a later event, and is not among them.
 */
function startsHandedNotRun(): { click: string; key: string; run: string; harness: string | null; via: 't3' | null }[] {
  const began = new Map<string, Record<string, string>>()
  const last = new Map<string, string>()
  for (const e of journalled()) {
    if (!e.event.startsWith('start-')) continue
    last.set(e.id, e.event)
    if (e.event === 'start-began') began.set(e.id, e.more)
  }
  const out: { click: string; key: string; run: string; harness: string | null; via: 't3' | null }[] = []
  for (const [click, event] of last) {
    const b = began.get(click)
    if (event !== 'start-handed' || !b?.workspace || !b.run) continue
    out.push({ click, key: b.workspace, run: b.run, harness: b.harness ?? null, via: b.via === 't3' ? 't3' : null })
  }
  return out
}
type Untold = { click: string; key: string; run: string; outcome: 'ok' | 'failed' | 'stopped'; failure?: string; code?: number }
function startsUntold(): Untold[] {
  const ran = new Map<string, Untold>()
  for (const e of journalled()) {
    if (e.event === 'start-ended') ran.delete(e.id)
    else if (e.event === 'start-ran') {
      const { workspace: key, run, outcome, failure, code } = e.more
      if (key && run && (outcome === 'ok' || outcome === 'failed' || outcome === 'stopped'))
        ran.set(e.id, { click: e.id, key, run, outcome, ...(failure ? { failure } : {}), ...(code && /^\d+$/.test(code) ? { code: Number(code) } : {}) })
    }
  }
  return [...ran.values()]
}
/** Clicks the journal says a harness's queue accepted, but which were never confirmed to It. */
function queuedButUnconfirmed(): Set<string> {
  const out = new Set<string>()
  for (const e of journalled()) {
    // "queueing" is only the intent. If nothing follows it, the command may never have run,
    // so the click is sent again: a repeat can be told apart by its id, a loss cannot be undone.
    if (e.event === 'queued') out.add(e.id)
    if (e.event === 'confirmed') out.delete(e.id)
  }
  return out
}

/**
 * Clicks the journal says this machine claimed, with nothing after to say what became of them.
 * A connector that ended in the middle left them leased, which is to say out of what It offers
 * until the lease runs out, while what was done after them is offered at once.
 */
function claimedAndLeft(): string[] {
  const out = new Set<string>()
  for (const e of journalled()) {
    if (e.event === 'claimed' || e.event === 'queueing' || e.event === 'served') out.add(e.id)
    else out.delete(e.id)
  }
  return [...out]
}

/** The agent apps whose modes this It knows, and reopens in the mode chosen for them: said to It in reports and as each run begins. */
const MODES_KNOWN = Object.keys(WAKE_MODES)

/**
 * What a machine tells It of itself in a report, fullest first, each to be made in turn where It
 * refuses the one before, as an It older than this program does. The fullest says as well that
 * this It reopens a conversation in the mode chosen for its app (`modes`, see `runBegan`), and on
 * Windows that the machine reopens closed conversations there (see `wakesOn`). Where It refused the
 * fuller report lately (`plain`), it is given the plainest alone, and where it refused those words
 * lately (`unsaid`), it is given the rest.
 */
export function reports<T extends object, U extends object>(
  platform: string,
  full: T,
  plainest: U,
  lately: { plain: boolean; unsaid: boolean; unmoded?: boolean },
): (T | U)[] {
  if (lately.plain) return [plainest]
  // Each word is let go of by itself: an It that takes the word from Windows and is older than the choice of mode is still told the first
  const windows = platform === 'win32' && !lately.unsaid
  return [
    ...(lately.unmoded ? [] : [{ ...full, ...(windows ? { reopens: true } : {}), modes: MODES_KNOWN }]),
    ...(windows ? [{ ...full, reopens: true }] : []),
    full,
    plainest,
  ]
}
/** Whether It refused a call for what it said, as an It that is older than this program refuses a field it does not know, and not because the call did not reach it or was not answered. */
export const refusedFor = (err: unknown): boolean => ['error', 'invalid'].includes((err as { code?: string })?.code ?? '')

/** What a machine says of an upgrade asked for on the site, as `machines.upgrading` takes it. */
type UpgradeSaid = { state: 'working' | 'restarting' | 'failed' | 'installed'; why?: string; version?: string }
/** How long the site is given to hear that this machine is starting again, before it starts again unheard. */
const RESTART_TOLD_MS = 10_000

/**
 * What follows an upgrade asked for on the site, once the new program is in place: It comes
 * back as that program in the way `restartWay` gives.
 *
 * On Linux and macOS the new program's own setup is started, which writes the service's
 * definition as its version has it and starts the service again, ending this connector on its
 * way. Where this connector is still here to see that setup end badly, or not start at all,
 * the person is told: left unsaid, the site went on saying it was updating.
 *
 * On Windows the site is told that the machine is starting again, and the service is stopped
 * with RESTART_CODE: the backend, the door and this connector, as when it is asked to stop. Its
 * launcher starts the new program five seconds later in the same task, and nothing is started
 * outside it. The launcher itself is left as it is (see `restartWay`). The new program reports
 * its version as it starts, which ends the upgrade on the site. One that never does is said on
 * the site to have not been heard from once an upgrade has had as long as one takes.
 *
 * Where a person started It by hand, the program is in place and they are told to start It again.
 */
export async function afterUpgrade(
  done: { to: string; program: string },
  way: 'setup' | 'launcher' | 'by hand',
  {
    say,
    tell,
    stop,
    run = spawn,
  }: {
    say: (line: string) => void
    tell: (said: UpgradeSaid) => Promise<unknown>
    stop: (code: number) => void
    run?: typeof spawn
  },
): Promise<void> {
  if (way === 'setup') {
    say(`upgrade: starting again as ${done.to}`)
    const setup = run(done.program, ['setup'], { detached: true, stdio: 'ignore', env: process.env, windowsHide: true })
    const failed = (how: string) => {
      say(`upgrade: ${done.to} is in place, and It could not be started again as it (${how})`)
      void tell({ state: 'failed', why: `It ${done.to} is in place on that machine, and It could not be started again as it. Run \`it setup\` there.` }).catch(
        () => {},
      )
    }
    setup.once('error', () => failed('its setup could not be run'))
    setup.once('exit', (code, signal) => {
      if (code !== 0) failed(`its setup ended with ${signal ?? code ?? 'an error'}`)
    })
    setup.unref()
    return
  }
  if (way === 'launcher') {
    say(`upgrade: starting again as ${done.to}`)
    // An It from before this state was named refuses it, and is told that the machine is still at work on it
    const told = tell({ state: 'restarting', version: done.to }).catch(() => tell({ state: 'working', version: done.to }))
    await Promise.race([told.catch(() => {}), new Promise((r) => setTimeout(r, RESTART_TOLD_MS).unref())])
    stop(service.RESTART_CODE)
    return
  }
  say(`upgrade: ${done.to} is in place, and runs once It is started again`)
  await tell({ state: 'installed', version: done.to }).catch(() => {})
}
/**
 * What setup tells It it chose, in the same way: the fullest says what system the machine runs,
 * and on Windows that it reopens closed conversations there, and the plainest says the choice alone.
 */
export const choices = (platform: string, harnesses: string[]) => [
  ...(platform === 'win32' ? [{ harnesses, system: platform, reopens: true }] : []),
  { harnesses, system: platform },
  { harnesses },
]

/**
 * The words that start Codex with no shell in between. Elsewhere that is just `codex`. On
 * Windows, Codex installed through npm or pnpm is a .cmd file, which only a shell can start, and
 * a shell would read a page's title as part of the command. So Codex is found as every agent app
 * is there (see `windowsPrograms`): in the PATH's order, as Windows itself would take it, Codex's
 * own .exe or a command script, of which what it starts is read out and started directly. A
 * script that cannot be read so, as an old one whose package is gone, is passed over for the
 * next Codex on the PATH, which is how Codex was found before. Null when nothing is found that
 * can be started so; the click then waits where the person can see it.
 */
export function codexCommand(platform: string, pathVar: string, exists: (file: string) => boolean, read: (file: string) => string): string[] | null {
  if (platform !== 'win32') return ['codex']
  for (const found of windowsPrograms('codex', pathVar, exists, read)) if (found) return found
  return null
}
/** The permission mode chosen for each app's reopened conversations on this machine, as It last said (`wakeModes`). */
let wakeModesNow: readonly { harness: string; mode: string }[] = []
/**
 * The permission mode a conversation of `harness` that this machine reopens is to run in, as the
 * person chose it under Machines (`WAKE_MODES`): the mode's name, the app's default where nothing
 * was chosen or It has not said yet, or null for an app that has no choice. A connector is one
 * machine, so this is this machine's. The run itself asks It again as it begins (`runBegan`).
 */
export function wakeModeFor(harness: string): string | null {
  return wakeModeOf(wakeModesNow, harness)
}
/** The words that start Codex with the environment it is given, for a click queued in an open Codex and for a closed conversation reopened alike. */
export const codexIn = (env: NodeJS.ProcessEnv): string[] | null =>
  codexCommand(process.platform, env.PATH ?? env.Path ?? '', existsSync, (f) => readFileSync(f, 'utf8'))

/**
 * The way a click goes when no add-on is there to take it, of the three that start a turn for
 * it. The order is the point of this, and each is asked only where the one before said no:
 *
 * - `t3`: the conversation is held in a thread of T3 Code, which starts the turn and shows it.
 *   It comes before Codex's queue, because a message put in that queue starts its turn inside
 *   the very Codex that T3 Code holds for the thread, and T3 Code shows the turns it started
 *   itself: the agent did the work, the page changed, and the thread showed nothing.
 * - `queue`: some Codex has the conversation open, and takes a message from its own queue.
 * - `reopen`: the conversation is closed, and reopening is switched on for its agent app. Never
 *   a Claude Code or Pi conversation that is open without It's add-on (`OPEN_WITHOUT_ADDON`).
 *
 * Nothing where none of them holds: the click waits, and the site shows it.
 */
export function wayOf(of: { inT3: () => boolean; codexOpen: () => boolean; reopens: () => boolean }): 't3' | 'queue' | 'reopen' | undefined {
  if (of.inT3()) return 't3'
  if (of.codexOpen()) return 'queue'
  if (of.reopens()) return 'reopen'
  return undefined
}

/** Null when Codex took the message. Otherwise why it did not, for the log: never what Codex printed, which may repeat the message. */
export function codexQueue(thread: string, text: string, env: NodeJS.ProcessEnv = harnessEnv()): Promise<string | null> {
  // A thread id is letters, digits and dashes. Anything else is not one, and is never put on a command line.
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(thread)) return Promise.resolve('its conversation id is not one Codex would have made')
  const codex = codexIn(env)
  if (!codex) return Promise.resolve('Codex was not found')
  // No shell, ever: the text holds a page's title and what a person typed into it
  return new Promise((resolve) => {
    try {
      execFile(codex[0]!, [...codex.slice(1), 'queue', `--thread=${thread}`, `--message=${text}`], { env, timeout: 30_000, windowsHide: true }, (err) => {
        if (!err) return resolve(null)
        const e = err as { code?: unknown; signal?: unknown; killed?: boolean }
        resolve(
          e.killed
            ? 'Codex did not answer in thirty seconds'
            : e.code === 'ENOENT'
              ? 'Codex was not found'
              : `Codex exited with ${e.signal ?? e.code ?? 'an error'}`,
        )
      })
    } catch {
      // Refused before it started: a message that cannot be an argument at all, which a title
      // with a character no command line can carry makes it. Said in words of this program's
      // own, since the error's words repeat the message, and counted like any other refusal.
      resolve('Codex could not be started with that message')
    }
  })
}

const asClick = (c: Offered): Click => ({
  id: c.id,
  artifact: c.artifact,
  title: c.title,
  name: c.name,
  payload: parseJson(c.payload) ?? null,
  at: c.at,
  ...(c.attended === null ? {} : { attended: c.attended }),
  ...(c.version === undefined ? {} : { version: c.version }),
  ...(c.stateRevision === undefined ? {} : { stateRevision: c.stateRevision }),
  ...(c.nowVersion === undefined ? {} : { nowVersion: c.nowVersion }),
  ...(c.nowStateRevision === undefined ? {} : { nowStateRevision: c.nowStateRevision }),
  ...(c.files?.length ? { files: c.files } : {}),
  // Done in It and not on a page, which the agent is told in the words for that
  ...(c.workspace ? { workspace: c.workspace } : {}),
  // Sent by the small page of a call the agent made, which the agent is told in the words for that
  ...(c.call ? { call: { sentence: c.call.sentence } } : {}),
  // Of the agent's calls: one the person put away unanswered before this, and one still open as they typed this
  ...(c.callPutAway ? { callPutAway: { sentence: c.callPutAway.sentence } } : {}),
  ...(c.callOpen ? { callOpen: { sentence: c.callOpen.sentence, ...(c.callOpen.id ? { id: c.callOpen.id } : {}) } } : {}),
})
const asDelivered = (c: Offered): Delivered => ({ ...asClick(c), text: describeClick(asClick(c)), brief: briefClick(asClick(c)) })

/** Whether a connector is already answering for this folder. */
async function alreadyRunning(): Promise<number | null> {
  const existing = readJson<ConnectorInfo>(infoFile())
  if (!existing || existing.pid === process.pid) return null
  return (await local<{ ok: boolean }>('/health'))?.ok ? existing.pid : null
}

// A connector that cannot start says why as a Problem. Its code is one of a few fixed words, and
// is all that is written to the connector's log; its message is for the person who ran the
// command, and may name their folders.
const alreadyThere = (pid?: number) => new Problem(`A connector is already running for this folder${pid ? ` (pid ${pid})` : ''}.`, 'already_running')
/** Whom the lock names at this moment, where there is one that says. */
const lockHolder = (): number | undefined => {
  const pid = readJson<{ pid?: unknown }>(lockFile())?.pid
  return typeof pid === 'number' ? pid : undefined
}
/**
 * Whether a connector holds this folder's lock at this moment, by the lock and the process it
 * names: what a service waiting for another connector to go looks at. The note a connector
 * writes of where it listens says nothing of this, since the lock is taken before it is written
 * and kept until after it has been taken away.
 */
export const connectorHeld = (): boolean => lockHeld(lockFile())
/**
 * Whether the connector that had this folder has plainly gone: there is no lock, or nothing has
 * the process number it names. It starts no program to find out, as `connectorHeld` may, so it
 * can be asked every second. A number that another process has come to have is not told apart.
 */
export function connectorGone(): boolean {
  const pid = lockHolder()
  if (pid === undefined) return true
  try {
    process.kill(pid, 0)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'EPERM'
  }
}
/** Whether the lock is this program's at this moment. */
const holdsLock = () => lockHolder() === process.pid
/** What a connector stops with when the lock it took has come to be another's: it does nothing more as the folder's connector. */
const lockLost = () => new Problem('Another connector has taken this folder’s lock, so this one goes no further.', 'lock_lost')

/**
 * One connector for a folder, for as long as it runs. The lock is a file in It's folder, taken
 * as the backend's is, by the one exclusion there is for a lock that is free and for one that
 * was left behind: of however many programs come for it at the same moment, one has it.
 *
 * A lock is taken from its holder only when the holder is shown to be gone. One whose holder
 * lives is that holder's, however long it takes to begin answering, and a connector that finds
 * it so gives up and says that one is already running. And the lock is looked at again before
 * anything is done as the folder's connector that another could not undo: before it listens,
 * and before it writes down where it listens.
 *
 * It runs until it is asked to stop or stops by itself, and says whether it stopped because
 * this machine is not one of It's machines any more: it was revoked on the site, or everything
 * It held was erased. It says so only on It's own word for it, which `token` marks (`gone`),
 * and never for a refusal that does not say that. A service that is the connector alone has
 * nothing left to run then, and ends, so it is said only once every run this connector started
 * has been ended and answered for: see where it stops.
 */
export async function runConnector(
  say: (line: string) => void,
  /** How long after it begins to listen it reopens nothing: `ADDONS_HEARD_MS`, which only a test that is about something else shortens. */
  addonsHeardMs = ADDONS_HEARD_MS,
): Promise<boolean> {
  const began = performance.now()
  // Where this program is held up, doing nothing else, for seconds at a time, that is written down
  const unstall = stallsSaid(say, 'connector')
  const other = await alreadyRunning().catch((err) => {
    unstall()
    throw err
  })
  tookSaid(say, 'connector_asked_before', began)
  if (other) {
    unstall()
    throw alreadyThere(other)
  }
  const left = lockHolder()
  let mine = false
  const discovery = new ClaudeDiscovery()
  try {
    return await alone(
      'connector',
      () => {
        mine = true
        tookSaid(say, 'connector_lock', began)
        if (left !== undefined && left !== process.pid) say(`took over from a connector that is gone and left its lock behind (pid ${left})`)
        return connecting(say, discovery, addonsHeardMs)
      },
      0,
      true,
    )
  } catch (err) {
    // Another has the lock, and lives
    if (!mine && err instanceof Problem && err.code === 'busy') throw alreadyThere(lockHolder())
    throw err
  } finally {
    unstall()
    await discovery.stop()
  }
}

/**
 * On a machine that joined an It: what is wrong where that It and this program speak different
 * versions of the way machines talk to It, as that It says at its door. Null where they speak
 * the same, or where this machine runs It itself. Undefined where the door could not be asked:
 * that says nothing either way, and whoever asked goes on as they were.
 */
async function unfit(): Promise<Problem | null | undefined> {
  if (!joined()) return null
  // Asked where everything else this machine says to that It goes: the address it joined at,
  // or the one it has been told to use since (IT_URL), where that It has moved
  let door: string
  try {
    door = backend().site
  } catch {
    return undefined
  }
  return direct(`${door}/cli/config`, { signal: AbortSignal.timeout(10_000) })
    .then(async (answer) => (answer.ok ? incompatible(((await answer.json()) as { protocol?: unknown } | null)?.protocol) : undefined))
    .catch(() => undefined)
}
/**
 * What `carry` answers where the conversation was not reopened after all, for a reason that is
 * nobody's fault and no failure of its app: this connector is stopping, the machine does not
 * fit the It it joined, the hold on what it was to be reopened for was lost, or the person
 * switched reopening off, all while the run was being got ready. Nothing was started, so
 * nothing is said to have been stopped or cut off, and what it was for is given back as it was.
 */
const NOT_STARTED = '\u0000 not started'
/**
 * How what is done on a conversation's pages would reach it, as the connector answers at
 * `/route`: whether its app is connected here, whether the person chose the app here, whatever has
 * become of its add-on, whether its add-on is listening, how the add-on last spoke for that app,
 * and whether a thread of T3 Code holds it.
 */
export interface Route {
  connected: boolean
  chosen: boolean
  listening: boolean
  runtime: AddonRuntime['state']
  thread: 'held' | 'none' | 'unknown'
}
/**
 * What can be the id of a thread of T3 Code, as a command passes on the one its environment names
 * (`T3CODE_THREAD_ID`): a word of printable characters, and not too long. Anything else is taken
 * for no claim at all.
 */
export const T3_THREAD_CLAIM = /^[^\s\p{C}]{1,1000}$/u
/**
 * What the page says after why a Claude Code conversation could not be reopened, where that
 * conversation has not loaded It's add-on either: what lets it hear the page, where it is still
 * open. The backend keeps 300 characters of what the page says, so the reason before it is cut
 * short where the two would not fit together (`notLoadedToo`).
 */
export const NOT_LOADED =
  'Its conversation has not loaded It’s add-on either, as when it was open before It was installed: if it is still open, type /reload-plugins in it, and what you did reaches it'
/**
 * What the page says of a click that was not reopened for, because its Claude Code conversation
 * is open without It's add-on: reopened, it would run as a second copy of what the person has
 * open, so It leaves it, and says what lets the open one hear the page. Shown after "Couldn't
 * wake Claude Code:", well within the 300 characters the backend keeps.
 */
export const OPEN_WITHOUT_ADDON =
  'its conversation is open without It’s add-on, as when it was open before It was installed, so It did not start a second copy of it: type /reload-plugins in it, or open it again if you closed it, and what you did reaches it'
/**
 * The same of a Pi conversation, whose add-on Pi loads with `/reload`. Shown after "Couldn't
 * reopen Pi:", well within the 300 characters the backend keeps.
 */
export const PI_OPEN_WITHOUT_ADDON =
  'its conversation is open without It’s add-on, as when it was open before It was installed, so It did not start a second copy of it: type /reload in it, or open it again if you closed it, and what you did reaches it'
/**
 * What the page says of why a conversation could not be reopened, where its app's last words
 * show that the app is signed out on this machine (`signedOut`): in It's words, and not the
 * app's, which for Codex are a status code and a request's id. Shown after "Couldn't reopen <app>:".
 */
export const signedOutWhy = (app: string): string => `${app} is signed out on this machine, so it could not run: open ${app} and sign in`
/** What the page says of a click for a conversation of Claude Code or of Codex that is open and whose last turn the person stopped (`CLAUDE_STOPPED` and `CODEX_INTERRUPTED` in the protocol). */
export { CLAUDE_STOPPED, CODEX_INTERRUPTED }
/** What the page says after why a Pi conversation could not be reopened, where it has not loaded It's add-on either (`notLoadedToo`). */
export const PI_NOT_LOADED =
  'Its conversation has not loaded It’s add-on either, as when it was open before It was installed: if it is still open, type /reload in it, and what you did reaches it'
/** What a conversation of an app is told to have typed in it to load It's add-on, where it was open before the add-on was installed. */
const reloadIn = (harness: string) => (harness === 'pi' ? '/reload' : '/reload-plugins')
/** What the page says of a click that an app takes from nobody for now, by the word its add-on says it with (`refuses`). */
const REFUSES: Record<string, string> = { stopped: CLAUDE_STOPPED }
/** How long what was given back since is waited for to be offered again, before the clicks after it are handed over. */
const OFFERED_AGAIN_MS = 5_000
/** How many held-back clicks one call tells It of, which takes no more (`delivery.holdBack`). */
const HOLD_AT_ONCE = 50
/** The longest a connector waits before it tries again to tell It why a click is held back. */
const TELL_AGAIN_MOST_MS = 5 * 60_000
/** How long a held-back click waits for It's door to say how it is told, before it is told the way every It takes. */
const DOOR_WAIT_MS = 2 * 60_000
/** How a held-back click is told: kept with the click (`delivery.holdBack`), or as why its conversation could not be woken (`machines.wakeFailed`). */
type TellWay = 'kept' | 'woken'
/** Why a conversation could not be reopened, and then that it has not loaded It's add-on, together in what the backend keeps, in the words for its app. */
export const notLoadedToo = (why: string, harness = 'claude-code'): string => {
  const advice = harness === 'pi' ? PI_NOT_LOADED : NOT_LOADED
  const room = 300 - advice.length - 2
  return `${why.length > room ? `${why.slice(0, room - 1)}…` : why}. ${advice}`
}
/** Whether this machine joined an It that runs on another computer. */
const joined = (): boolean => typeof readJson<{ at?: unknown }>(inHome('machine.json'))?.at === 'string'
/** What stands in the way of handing anything over before a machine that joined has first asked whether the two fit: nothing is known yet. */
const NOT_ASKED = new Problem('Whether this machine and the It it joined fit has not been asked yet.', 'invalid')
/** How often a run that is held, since what was left of it could not be checked on or ended, is looked at again. */
const HELD_LOOKED_AT_MS = 60_000
/** How often a machine that does not fit the It it joined asks again whether it does, and one that fits whether it still does. */
const FITS_EVERY_MS = 60_000
// How often OpenCode's log is read for a refusal of It's add-on: often enough that a click made just after OpenCode refused it is not reopened for, since Auto-wake waits twenty seconds and more
const REFUSED_EVERY_MS = 5_000

/** Everything the connector does once the folder's lock is its own. */
async function connecting(say: (line: string) => void, discovery: ClaudeDiscovery, addonsHeardMs: number): Promise<boolean> {
  /** When this connector began, by the clock that only goes forward: how long each step of its start took is written down where it is long (`tookSaid`). */
  const connectingSince = performance.now()
  // Something that goes wrong again and again (the backend cannot be reached, say) is said once
  // every ten minutes for each thing it is about, however many other lines come in between
  const saidAt = new Map<string, number>()
  const seldom = (about: string, line: string) => {
    if (Date.now() - (saidAt.get(about) ?? 0) < 600_000) return
    if (saidAt.size > 500) saidAt.clear()
    saidAt.set(about, Date.now())
    say(line)
  }
  // A note of T3 Code's server that is left over from a T3 Code that has ended is said here, now and then
  t3Tells((line) => seldom('t3-note', line))
  /** A conversation's id as it is written down: a short hash of it, enough to tell two apart in this log and to say nothing else, since some harnesses put a chat's own name in the id. */
  const short = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 8)

  // Which agent apps the person has connected on this machine, as It says, and what was found
  // of each app the last time the machine was looked at. Nothing has been heard yet, and until
  // It has said, no app is taken to be connected.
  let wantedNow: string[] | null = null
  let found: HarnessStatus[] = []
  const runtimes = new AddonRuntimes()
  /**
   * What has been said in the log of the add-on an app has loaded, by the app, why and the build:
   * an app that runs a build that is not this It's own, or one that cannot take clicks from it,
   * is said once for each, and not with every report it makes, which is every second.
   */
  const toldOfAddon = new Set<string>()
  const heardAddon = (harness: string, instance: unknown, value: unknown) => {
    const runtime = runtimes.hear(harness, instance, value)
    if (!runtime || (runtime.state !== 'incompatible' && !runtime.outdated)) return runtime
    const label = APP_NAMES[harness] ?? agentOf(harness)
    const why = runtime.state !== 'incompatible' ? 'build' : (value as { api?: unknown }).api !== ADDON_API ? 'api' : 'delivery'
    const told = `${harness}:${why}:${runtime.version}`
    if (toldOfAddon.has(told)) return runtime
    if (toldOfAddon.size > 200) toldOfAddon.clear()
    toldOfAddon.add(told)
    say(
      why === 'build'
        ? `${label} is running an earlier build of its add-on (${runtime.version}) than this It carries (${ADDONS[harness]!.build}); it still takes clicks, and restarting ${label} loads the build installed`
        : `${label} has loaded an add-on (${runtime.version}) that cannot take clicks from this It (${why}); its clicks wait, and \`it status\` says what to do`,
    )
    return runtime
  }
  // When an add-on's speaking last had the machine looked at again, and what does the looking, once the connector has begun to report
  let lookedAgainAt = 0
  let lookAgain: () => Promise<void> = async () => {}
  /** How many looks at the machine have begun: by this a look that was asked for is told from one passed over for a look already under way. */
  let looksBegun = 0
  /** How often at most a conversation new to the connector has the machine looked at again for an app whose add-on the last look found turned off. */
  const OFF_LOOK_MS = 15_000
  /** When that last had the machine looked at, and the look it is owed, where one came within that time. */
  let offLookedAt = 0
  let offLookOwed: ReturnType<typeof setTimeout> | undefined
  /**
   * Has the machine looked at again because a conversation that this connector had not been
   * hearing from speaks through the add-on of an app that the last look found turned off: the
   * person has most likely turned it on again in the app, and until a look says so, the
   * connector, `it status` and the site go on saying that the app is not connected. No oftener
   * than every `OFF_LOOK_MS`, since a look runs every app's own command, and none is lost to
   * that: one that comes within the time is owed, and had once the time allows. Nor to a look
   * that was under way, which may have begun before the add-on was on again: it is asked for
   * anew once that one is over.
   */
  const lookForOn = (): void => {
    if (offLookOwed || closing) return
    const wait = offLookedAt + OFF_LOOK_MS - Date.now()
    if (wait > 0) {
      offLookOwed = setTimeout(() => {
        offLookOwed = undefined
        lookForOn()
      }, wait)
      offLookOwed.unref?.()
      return
    }
    offLookedAt = Date.now()
    const begun = looksBegun
    void lookAgain().then(() => {
      if (looksBegun !== begun || closing || !found.some((h) => h.addon === 'disabled' && chosen(h.id))) return
      offLookedAt = 0
      offLookOwed = setTimeout(() => {
        offLookOwed = undefined
        lookForOn()
      }, 1000)
      offLookOwed.unref?.()
    })
  }
  /**
   * Whether the person has chosen this agent app, in `it setup` or on the site. The connector
   * does nothing for an app that was not chosen: its conversations are not listened for, its
   * add-on is given no click, and no command of its own is ever run. A click on a page such an
   * app made waits, where the person sees it and `it wait` takes it.
   */
  const chosen = (harness: string) => wantedNow?.includes(harness) === true
  /**
   * Whether the app is connected as `it status` says it: chosen, and with It's add-on in it
   * when it was last looked at. That is what running the app's own command rests on. An add-on
   * that asks for its clicks has shown that it is there, and is answered once its app is chosen.
   */
  const connected = (harness: string) => chosen(harness) && found.some((h) => h.id === harness && (h.addon === 'connected' || h.addon === 'needs_approval'))
  /**
   * Whether a conversation of this app that a thread of T3 Code holds may be handed a click
   * through T3 Code's own server: once the app is chosen, whatever its add-on is. That way runs
   * no command of the app's and asks nothing of its add-on, so an add-on that the app has turned
   * off, or that is not there yet, keeps nothing from a thread. Every other way is still
   * `connected`'s.
   */
  const throughT3 = chosen
  // The agent apps the person has switched reopening on for on this machine, and since when, as
  // It says. Until It has said, none is.
  let wakesNow = new Map<string, number>()
  // And never on a system It does not reopen conversations on, whatever It says is switched on
  const wakes = (harness: string, at: number) => wakesOn(process.platform, true) && mayWake(wakesNow, harness, at)
  /**
   * Whether a click may reopen its conversation: where Auto-wake is on for its app, or where it is
   * what the person typed to a workspace begun on this machine, answered in one of its calls, or
   * did on one of its pages, whose conversation is reopened for that whether or not Auto-wake is
   * on, since they started it from It and are working in it there. What the small page of a call
   * sent with no sign of anyone at it is held to Auto-wake, as what a page sent so is.
   */
  const reopenable = (c: Offered) =>
    (c.workspace !== undefined && c.attended === true) || c.inWorkspace !== undefined ? wakesOn(process.platform, true) : wakes(c.session?.harness ?? '', c.at)

  const sessions = new Map<string, Talk>()
  // A conversation that was cleared carries on under a new id; its pages follow it
  const aliases = new Map<string, string>(Object.entries(readJson<Record<string, string>>(aliasFile()) ?? {}))
  const follow = (key: string) => {
    for (let hops = 0; hops < 10 && aliases.has(key); hops++) key = aliases.get(key)!
    return key
  }
  // `it wait` on this machine: the agent is blocked on the click, so it goes there and nowhere
  // else. A waiter names a page, or, naming none, waits for its own conversation's clicks only.
  // The ids a waiter watches are the ones it was told (its own and its latest few earlier ones),
  // and only clicks recorded under exactly those are left for it.
  //
  // A waiter that has ended is kept a while longer, with when it ended. An agent in a
  // conversation this connector has never heard from waits for each thing in turn, with a
  // command of its own each time, and thinks in between: such a conversation was open before
  // It's add-on was there, or its app has not yet been let run the add-on, and says nothing
  // of its turns. What is done on a page between two of its waits is the next wait's. Taken
  // for a conversation with nothing to do, it went into Codex's own queue, which hands it
  // over only when the turn is done, behind the very turn that then waited for it for ever.
  // A conversation that is heard from needs none of this: what it is told by its add-on is
  // not held up for a waiter that has gone. Nor is one held in a thread of T3 Code that T3 Code
  // says runs no turn (`t3Waited`).
  const waiters = new Map<string, { slug: string | null; sessions: Set<string>; seen: number; endedAt?: number }>()
  const waitedFor = (w: { slug: string | null; sessions: Set<string> }, click: Offered) =>
    w.slug === null ? click.session !== null && w.sessions.has(keyOf(click.session.harness, click.session.id)) : w.slug === click.artifact
  /** Whether this connector has heard, from its add-on, of the conversation a click is for. */
  const heardFrom = (click: Offered) => click.session !== null && sessions.has(follow(keyOf(click.session.harness, click.session.id)))
  /**
   * What T3 Code said last of whether a thread is running a turn, by the thread, with when it was
   * asked (`t3Waited`), and the threads it is being asked of this moment.
   */
  const t3Turns = new Map<string, { asked: number; running: boolean | undefined }>()
  const t3TurnsAsking = new Set<string>()
  /**
   * Whether T3 Code said a moment ago that a thread runs no turn, having been asked a few seconds
   * at least after `since`. A turn that T3 Code begins by itself as a wait ends, as it does to
   * tell its agent that a command it left running has ended, has begun by then. What it said is
   * forgotten once something is put to the thread (`put`), which may start a turn there.
   */
  const t3Idle = (thread: string, since: number, now: number) => {
    const said = t3Turns.get(thread)
    return said?.running === false && said.asked >= since + T3_TURN_SETTLE_MS && now - said.asked < T3_TURN_FRESH_MS
  }
  /** Whether an `it wait` of the click's conversation, or of its page, is waiting this moment. */
  const waitingNow = (click: Offered, now: number) => [...waiters.values()].some((w) => waitedFor(w, click) && now - w.seen < WAIT_MS)
  /**
   * Whether a click is left for an `it wait`: one that is waiting now, or, where the conversation
   * is one never heard from, one that ended or went quiet a little while ago, whose agent may be
   * about to wait again. That last is not so where the click is about to go to a thread of T3
   * Code (`thread`) that T3 Code said, since the wait ended, runs no turn (`t3Idle`), and the wait
   * was the conversation's own: no agent is then about to wait again there, and T3 Code starts a
   * turn for the click. A wait for one page (`it wait --id`) does not say which conversation is
   * waiting, so it keeps its two minutes, whatever that thread is doing. A wait that goes on
   * after its turn, as one left running in the background does, is still asking, and is given the
   * click first.
   */
  const awaited = (click: Offered, now: number, thread?: string) =>
    [...waiters.values()].some((w) => {
      if (!waitedFor(w, click)) return false
      if (now - w.seen < WAIT_MS) return true
      const last = w.endedAt ?? w.seen
      return now - last < WAIT_AGAIN_MS && !heardFrom(click) && !(thread !== undefined && w.slug === null && t3Idle(thread, last, now))
    })
  const held = new Map<string, Held>()
  /**
   * The add-ons that hold a request open (`/ring`), each for the conversations it was last given
   * nothing for, until there is something for one of them. An add-on that asks this way asks a
   * few times a minute, however many conversations it has, and hears of a click as it is taken
   * for it, where one that asks every second hears of it at its next asking. The clicks
   * themselves are still asked for with `/clicks`, and are given, leased and said to be received
   * as they always were: what is held open carries none, so an app that was stopped with one
   * open has been given nothing.
   */
  interface Ringer {
    harness: string
    /** The add-on as it runs in one app program. */
    instance: unknown
    /** What the add-on said of itself. */
    addon: unknown
    /** By the conversation: its id, whether a turn of it runs, where the add-on says so, and what is known of it where it counts as listening. */
    talks: Map<string, { id: string; turn: boolean | undefined; heard: Talk | undefined }>
    /** Ends the request: with the conversations there is something for, or with nothing where this connector holds none open any more. */
    answer: (rang: string[] | null) => void
  }
  const ringers = new Set<Ringer>()
  /**
   * The add-ons that were told of a click so, and did not come for it. Whatever the reason is,
   * holding a request open does not do its work there: none is held for them again, and each
   * asks every second for as long as its app runs.
   */
  const deaf = new Set<unknown>()
  /** Handed to an agent, and not yet confirmed to It: confirmed again and again until it is. */
  const toConfirm = new Map<string, string>()
  const confirmed = new Set<string>()
  /**
   * For usage reporting, which counts a delivery once It has confirmed it: when the click was
   * made, which harness it was for, and whether it joined a running turn or started one.
   */
  const counting = new Map<string, { at: number; harness: string | undefined; path: 'heard' | 'woke' }>()
  /**
   * Given up on by this machine, and It has not yet been told to set it aside. Told again until
   * it has. Each is kept with the last time the person asked for it to be tried again, as It
   * said when it was given up on: see `retried`.
   */
  /**
   * The clicks this machine holds under a receipt and gave to a waiter from before receipts,
   * each with that waiter and the taking it was given the click under: once the waiter says it
   * has printed one, this machine tells It of the hand-over by that taking's receipt, since It
   * refuses what such a waiter tells it with none. Only while that taking is still the one this
   * machine holds the click by: a waiter that says so after the click was taken again says
   * nothing of the later taking, which may be for another conversation and has handed nothing over.
   */
  const toldFor = new Map<string, { who: string; taking: Taking }>()
  /** Given up on, and It still to be told: each with the taking that gave up on it, where it is held by one of this connector's. */
  const toPark = new Map<string, { for: { harness: string; id: string } | null; tag: string; retry: number; attempt?: Taking }>()
  /** Set aside, and It has confirmed it. Should one come back on offer, it is left alone, unless the person has asked since for it to be tried again. */
  const parked = new Map<string, number>()
  /** Being put in a harness's queue right now; how often that has been tried, and when last. */
  const queueing = new Set<string>()
  /**
   * Claimed, and given to the harness's own command, which has not yet said whether it took it.
   * An agent that begins to wait for such a click is given it as well (see `/waiting`), and
   * that is noted here, so that a refusal by the command is then no failure.
   */
  const submitting = new Map<string, { click: Offered; toWaiter: boolean; given?: Given; printed?: boolean }>()
  /**
   * Taken by Codex's queue, or by T3 Code for a thread of Codex, while the conversation's turn
   * was running. Either hands such a click over only when that turn is done, so an agent that
   * begins to wait for it in the same turn would wait for a message that stands behind its own
   * turn. It is given the click as well (see `/waiting`). Kept, by the conversation it is for,
   * until the conversation is heard to end the turn or begin another, which is when the click
   * is handed over.
   *
   * One that was given to a waiter is kept until that waiter says it has printed it. It has
   * been reported to It as handed over, so nothing else would bring it back: were it let go of
   * as it is given, an answer that never reached the waiter would leave the turn waiting for a
   * message that stands behind it.
   */
  const recovery = new DeliveryRecovery(say)
  // Removing old copies is bookkeeping, so a failed save must not prevent delivery.
  // The unchanged saved record remains available for the next cleanup to retry.
  const cleanupFailed = (err: unknown) => seldom('waiter-cleanup', `could not save waiter cleanup (${why(err)}); trying again`)
  await recovery.pruneWaiters().catch(cleanupFailed)
  for (const id of recovery.accepted) toConfirm.set(id, 'queue')
  /**
   * For how long a click given to one waiter is not given to another. The first is printing it
   * and says so in a moment. One that has not said so by then never had it, or is gone.
   */
  const GIVEN_MS = 10_000
  /** Outstanding queue acceptance receipts, independent of waiter copies. */
  const ACCEPTED_MOST = RECEIPTS_MOST
  const waiterRoom = (key: string) => {
    const pending = new Map<string, string>()
    for (const [id, sent] of submitting) {
      const session = sent.click.session
      if (session) pending.set(id, keyOf(session.harness, session.id))
    }
    // Reserve space even while another queue command is waiting for its claim to answer.
    for (const [id, target] of queueReceipts) pending.set(id, target)
    return recovery.waiterRoom(key, pending, follow)
  }
  const turnRunning = (key: string, now: number) => {
    const s = sessions.get(key)
    if (!(s?.busy === true && now - s.busyAt < TURN_QUIET_MS)) return false
    // A Codex turn that was interrupted, or whose Codex was closed in the middle of it, ends
    // with no hook to say so. No Codex holds its conversation from then on, so no turn is
    // running there. Taken for running, each click of the next half hour was kept a minute
    // for a hook that could not come, while the page said the agent was busy.
    if (key.startsWith('codex:') && codexHold(key) === false) {
      s.busy = false
      return false
    }
    return true
  }
  /**
   * What an add-on said of its conversation's turn in as many words, as Claude Code's does with
   * everything it asks: whether one is running, and when that was last said.
   */
  const turnsSaid = new Map<string, { on: boolean; at: number }>()
  /**
   * Whether a turn of a conversation is running, as far as this connector is told. What its
   * add-on said of it in as many words counts first, for as long as that was said lately: an
   * add-on that says so says it every second, and one that has stopped saying it is closed, or
   * its machine asleep. Otherwise it is what `turnRunning` makes of an add-on that says when its
   * conversation is busy. Where neither was ever said it is not known: an agent that takes its
   * clicks with `it wait` alone, an app whose add-on says nothing of turns, and an add-on from
   * before they said it, still loaded in a conversation that is open.
   */
  const turnKnown = (key: string, now: number): boolean | null => {
    const said = turnsSaid.get(key)
    if (said) return now - said.at < TURN_SAID_MS ? said.on : null
    const s = sessions.get(key)
    if (s === undefined || s.busyAt === 0) return null
    // A turn that has run no hook for a long while may be running a command still. Delivery takes
    // it to be over, so that a click is not kept for a hook that may never come. Nothing is said
    // of it here: that no hook ran is not the turn saying that it ended
    if (s.busy && now - s.busyAt >= TURN_QUIET_MS) return null
    // A Codex turn the person interrupted runs no hook to say that it ended, and Codex stays open
    // with the conversation: its own file of the conversation says so, and the turn is over. A hook
    // of that turn may still run after it, which says nothing of a turn begun since: only the hook
    // that runs as a turn begins does
    if (s.busy && key.startsWith('codex:') && codexStoppedSinceBegun(key, s.begunAt ?? 0)) return false
    return turnRunning(key, now)
  }
  /**
   * A conversation that was handed something done on a page, or that is heard to be running a
   * turn, watched until the turn that deals with it is over: It is told when a turn of it is
   * running and when that turn has ended, and its pages show its agent at work for exactly that
   * long. What is written is two records' worth for each turn.
   *
   * `names` are the ids its pages know the conversation by, which are the ones It is told under,
   * and `told` those of them It has been told a running turn of. `owed` says that what was
   * handed over is to begin a turn of its own, which has not been seen to begin: a click that
   * started a turn in a conversation that was not working, or one that Codex's queue took behind
   * the turn that was running (`behind`), whose own turn comes when that one is done. A turn
   * that is owed is waited for, for `TURN_BEGINS_MS` from when the conversation was last seen
   * not to be working, before the conversation is let go of. `finished` says that the turn a
   * click began was over before its receipt came, so that It is told of an ending though it
   * was never told of the turn.
   */
  interface Watched {
    names: Set<string>
    told: Set<string>
    /** Those of them It is being told this moment are running, and has not answered. */
    telling: Set<string>
    /** Those of them It was told are running without its answer coming back: It may have taken it, so they are taken back as told ones are, and told again while the turn runs. */
    maybe: Set<string>
    owed: boolean
    behind: boolean
    finished: boolean
    /** Changes whenever a hand-over arrives, a watch merges in or the turn changes, so an older reply cannot end a newer watch. */
    generation: number
    idleAt: number | null
    want: 'running' | 'ended' | 'unknown' | 'wait'
    /** The watch this one was merged into, where the conversation came to be heard under an id that was watched already. */
    into?: Watched
  }
  /**
   * The watch that is kept for a conversation, where the one given was merged into another, and
   * that one into another in its turn. It may be in the middle of being told of a watch when
   * that watch is merged away, and what It answers is then noted for the one that is kept.
   */
  const kept = (w: Watched): Watched => {
    let now = w
    while (now.into) now = now.into
    return now
  }
  const watchedTurns = new Map<string, Watched>()
  /**
   * How many ids It may be told turns under now, in all: those each watch may tell, and those it
   * has told, or is telling, and not taken back, which a watch that was merged into it while It
   * was being told may have added without the id being one of its own. A merge never adds to the count.
   */
  const idsWatched = (): number => {
    let n = 0
    for (const w of watchedTurns.values()) n += new Set([...w.names, ...w.told, ...w.telling, ...w.maybe]).size
    return n
  }
  /** The conversation each click was handed to, for as long as It has yet to confirm the hand-over. */
  const handedTo = new Map<string, string>()
  /** Whether It has been told, since this connector started, that none of this machine's turns is known any more. */
  let turnsForgotten = false
  /** Whether the It this machine joined is one from before it took any of this: nothing is told to it then. */
  let turnsTaken: boolean | undefined
  /** Looks at how a watched conversation's turn stands now, and so what It is to be told of it. */
  const lookAtTurn = (key: string, w: Watched): void => {
    const running = turnKnown(key, Date.now())
    if (running) {
      // Behind a turn that is running, its own is still to come
      if (!w.behind) w.owed = false
      w.idleAt = null
      w.want = 'running'
      return
    }
    // The turn it stood behind is over, and its own is waited for
    if (running === false) w.behind = false
    // Its own turn was over before its receipt came: that is known, and nothing is waited for
    if (w.finished && running === false) {
      w.owed = false
      w.want = 'ended'
      return
    }
    // What It was told is taken back at once where it is no longer known
    if (w.owed && !(running === null && (w.told.size || w.maybe.size))) {
      w.idleAt ??= steady()
      if (steady() - w.idleAt < TURN_BEGINS_MS) {
        w.want = 'wait'
        return
      }
    }
    w.owed = false
    w.want = running === null ? 'unknown' : 'ended'
  }
  /**
   * A click was handed to a conversation: its turn is watched from here. `starts` says that the
   * click begins a turn of its own, as one does that was put into a conversation that was not
   * working, and as one does that Codex's queue holds until the running turn is done.
   * `finished` says that this turn has begun and ended already, as a short one can before the
   * add-on hears that its prompt was taken.
   */
  const handedOver = (click: Offered, key: string, starts: boolean, finished = false): void => {
    if (!click.session || turnsTaken === false) return
    // No more conversations than are listened for, and no more ids of one than It has room for:
    // past that its turn goes untold, and its page says what it says where nothing is known of one
    if (!watchedTurns.has(key) && watchedTurns.size >= LISTENING_MOST) return
    const known = watchedTurns.get(key)
    if (known && !known.names.has(click.session.id) && known.names.size >= TURN_IDS_MOST) return
    if (!known?.names.has(click.session.id) && idsWatched() >= TURN_RECORDS_MOST) return
    handedTo.set(click.id, key)
    const w = watchedTurns.get(key) ?? {
      names: new Set<string>(),
      told: new Set<string>(),
      telling: new Set<string>(),
      maybe: new Set<string>(),
      owed: false,
      behind: false,
      finished: false,
      generation: 0,
      idleAt: null,
      want: 'wait' as const,
    }
    w.generation++
    w.names.add(click.session.id)
    if (finished) w.finished = true
    else if (starts) {
      w.owed = true
      // Codex hands over what its queue took only once the turn that is running is done. Claude
      // Code takes what is put into a running turn in that turn
      w.behind = key.startsWith('codex:') && turnKnown(key, Date.now()) === true
      w.idleAt = null
    }
    // Kept until its turn is over, is known no more, or did not begin in its time, and never let go of sooner: It would go on saying that it runs
    watchedTurns.set(key, w)
    lookAtTurn(key, w)
    void tellTurns()
  }
  /**
   * A conversation carries on under another id, as one does after /clear: what is watched of
   * its turn is watched under the id it is heard from now. It is still told under the ids its
   * pages know it by.
   */
  const turnMoved = (was: string, key: string): void => {
    const said = turnsSaid.get(was)
    if (said && !turnsSaid.has(key)) turnsSaid.set(key, said)
    turnsSaid.delete(was)
    for (const [id, to] of handedTo) if (to === was) handedTo.set(id, key)
    const w = watchedTurns.get(was)
    if (!w) return
    watchedTurns.delete(was)
    const there = watchedTurns.get(key)
    if (there) {
      // Merged names and endings still need reporting, even when both watches already want ended.
      there.generation++
      for (const name of w.names) if (there.names.size < TURN_IDS_MOST || w.told.has(name) || w.telling.has(name) || w.maybe.has(name)) there.names.add(name)
      for (const name of w.told) there.told.add(name)
      for (const name of w.telling) there.telling.add(name)
      for (const name of w.maybe) there.maybe.add(name)
      there.owed ||= w.owed
      there.behind ||= w.behind
      there.finished ||= w.finished
      // It may be in the middle of being told of the one that is let go of here: what it is
      // told from now on is noted for the one that is kept, so that its ending is told as well
      w.into = there
    } else watchedTurns.set(key, w)
    turnSeen(key)
  }
  /**
   * A conversation said how its turn stands: looked at the moment it is said, so that a turn that
   * ends and another that begins at once are seen as two. One that is not watched is watched from
   * the moment a turn of it is running, whether or not it was handed anything, so that every page
   * of it shows its agent at work for as long as that turn runs. It is told under its own id and
   * under the ids it had before it was cleared, which pages made then still know it by.
   */
  const turnSeen = (key: string): void => {
    let w = watchedTurns.get(key)
    // No more conversations than are listened for, so that It has room for every one that is said to be running
    if (!w && turnsTaken !== false && watchedTurns.size < LISTENING_MOST && idsWatched() < TURN_RECORDS_MOST && turnKnown(key, Date.now()) === true) {
      const names = new Set([key.slice(key.indexOf(':') + 1)])
      // The latest few, since a conversation cleared many times is told of under each, as many as there is room for
      const room = Math.min(TURN_NAMES_MOST, TURN_RECORDS_MOST - idsWatched())
      for (const [from] of [...aliases].reverse()) if (names.size < room && follow(from) === key) names.add(from.slice(from.indexOf(':') + 1))
      w = {
        names,
        told: new Set(),
        telling: new Set(),
        maybe: new Set(),
        owed: false,
        behind: false,
        finished: false,
        generation: 0,
        idleAt: null,
        want: 'wait',
      }
      watchedTurns.set(key, w)
    }
    if (!w) return
    const before = w.want
    lookAtTurn(key, w)
    if (w.want !== before) w.generation++
    void tellTurns()
  }
  /** Whether It takes the word that a run was cut off (`TAKES.turnCut`), as it says at its door. */
  let cutTaken: boolean | undefined
  /**
   * Tells It of each conversation whose run was cut off as It stopped here, so that its workspace
   * says so also where its app tells nothing of its turns. Told as this connector stops, where
   * there is time, and otherwise by the one that starts next.
   */
  const tellCut = async (): Promise<void> => {
    if (over || cutTaken === undefined || !cutUntold.size) return
    for (const key of [...cutUntold]) {
      // An It that does not take it is not told later either, when it may long have run again
      if (cutTaken) {
        const [harness, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)]
        for (const s of conversationIds({ harness, id })) await call('mutation', api.turns.say, { for: s, cut: true })
      }
      cutUntold.delete(key)
    }
    keepCutOff()
  }
  let tellingTurns = false
  /** Whether a pass has come round since It was last told: what waits for a turn to begin is taken back with a pass, and not the moment its last turn ends, since the next one mostly begins at once. */
  let turnsSettle = false
  /** Whether something changed while It was being told, so that it is looked at again as soon as that is over and not with the next pass. */
  let tellTurnsAgain = false
  /**
   * Tells It how the turn of each watched conversation stands, where that is not what It was
   * last told, and lets go of a conversation once its turn is over. That a turn ended is not
   * told while a hand-over to that conversation has yet to be confirmed to It: It notes both
   * with its own clock, and the page takes a turn that ended before the hand-over for one that
   * had nothing to do with it. Tried again with the next pass where It could not be told.
   */
  async function tellTurns(): Promise<void> {
    if (over || turnsTaken !== true) return
    if (tellingTurns) {
      tellTurnsAgain = true
      return
    }
    tellingTurns = true
    tellTurnsAgain = false
    const settle = turnsSettle
    turnsSettle = false
    try {
      if (!turnsForgotten) {
        await call('mutation', api.turns.say, {})
        turnsForgotten = true
      }
      // Kept for the next pass where it could not be told, and holds back no other word
      await tellCut().catch(() => {})
      for (const id of handedTo.keys()) if (!toConfirm.has(id)) handedTo.delete(id)
      // What is no longer running is told first: where It takes only so much at once, a turn that
      // ended is not left said to be running behind turns that have begun
      for (const [key, w] of watchedTurns) lookAtTurn(key, w)
      // Each conversation is told apart from the others, so that what It refuses of one keeps nothing back of the rest
      const tellOne = async (key: string, w: Watched): Promise<void> => {
        lookAtTurn(key, w)
        const harness = key.slice(0, key.indexOf(':'))
        if (w.want === 'running') {
          for (const id of [...w.names]) {
            // Not one that a merge meanwhile left out of the watch it was merged into, which has no room for it
            if (kept(w).told.has(id) || !kept(w).names.has(id)) continue
            kept(w).telling.add(id)
            try {
              await call('mutation', api.turns.say, { for: { harness, id }, running: true })
              kept(w).told.add(id)
              kept(w).maybe.delete(id)
            } catch (err) {
              kept(w).maybe.add(id)
              throw err
            } finally {
              kept(w).telling.delete(id)
            }
          }
          return
        }
        if (w.want === 'wait') {
          // The turn It was told of is over, and the one that is owed has not begun by the next
          // pass: nothing is known to be running, so what It was told is taken back, and the
          // conversation is watched on
          if (!settle) return
          for (const id of new Set([...w.told, ...w.maybe])) {
            await call('mutation', api.turns.say, { for: { harness, id } })
            kept(w).told.delete(id)
            kept(w).maybe.delete(id)
          }
          return
        }
        // An ending that It was never told the turn of is told all the same, under every id its pages know it by
        const generation = w.generation
        const ended = w.want === 'ended' && w.finished
        if (w.want === 'ended' && (w.told.size || w.maybe.size || ended) && [...handedTo.values()].includes(key)) return
        for (const id of new Set(ended ? [...w.names, ...w.maybe] : [...w.told, ...w.maybe])) {
          await call('mutation', api.turns.say, {
            for: { harness, id },
            ...(w.want === 'ended' ? { running: false } : {}),
            ...(ended && !w.told.has(id) ? { untold: true } : {}),
          })
          kept(w).told.delete(id)
          kept(w).maybe.delete(id)
        }
        // A newer hand-over or turn change still needs its own ending told.
        if (w.generation !== generation) return
        // Only this watch's own: one it was merged into meanwhile may have an ending of its own still to tell
        if (ended) w.finished = false
        // Something may have been handed to it while It was being told
        lookAtTurn(key, w)
        if (watchedTurns.get(key) === w && (w.want === 'ended' || w.want === 'unknown') && !w.told.size && !w.maybe.size) watchedTurns.delete(key)
      }
      let failed: unknown = null
      for (const [key, w] of [...watchedTurns].sort(([, a], [, b]) => Number(a.want === 'running') - Number(b.want === 'running'))) {
        if (watchedTurns.get(key) !== w) continue
        try {
          await tellOne(key, w)
        } catch (err) {
          failed ??= err
        }
      }
      if (failed) throw failed
    } catch (err) {
      // Tried again with the next pass, and not at once
      tellTurnsAgain = false
      seldom('turns', `could not tell It how a conversation’s turn stands (${why(err)}); trying again`)
    } finally {
      tellingTurns = false
    }
    if (tellTurnsAgain) void tellTurns()
  }
  /** How often a click has been tried and has come to nothing, when last, which way, and the last time the person had asked for it to be tried again then. */
  const queueTries = new Map<string, { n: number; at: number; reopening: boolean; retry: number }>()
  /**
   * What is known of the thread in T3 Code that a conversation is held in: the thread, that T3
   * Code has none of it (asked again after a while, since a conversation may be brought into
   * T3 Code later), or that it is being asked for at this moment. A conversation T3 Code could
   * not take a message for is not offered to it again for a while: `t3Refused`.
   */
  const t3Known = new Map<string, { thread: string | null; at: number } | 'asking'>()
  /**
   * When each click first asked which thread holds its conversation, by the clock that only goes
   * forward. A click waits for T3 Code from then, however many passes and searches follow one
   * another meanwhile, and it is forgotten once the click is no longer offered here.
   */
  const t3Waits = new Map<string, number>()
  const t3Searches = new Map<string, T3Search>()
  const t3Pending = new Map<string, { harness: string; id: string }>()
  /**
   * The conversations that a command of theirs is asking the way to at this moment (`wayFor`), how
   * many do, and since when, by It's clock and by this connector's, one or another has without a
   * pause. Such a command may have a page shown meanwhile, so what is done on it at once is kept
   * from going another way until T3 Code has said, or could not, whether a thread runs the
   * conversation, and never longer than `T3_WAY_MS`, however many commands ask or what becomes
   * of them: past that it goes the way it always would.
   */
  const t3WayAsked = new Map<string, { commands: number; from: number; since: number }>()
  const T3_WAY_MS = 10_000
  const t3Retries = new Map<string, { at: number; delay: number }>()
  const t3Refused = new Map<string, number>()
  /**
   * Of those, the ones whose message was not sent at all: with when T3 Code was found to have
   * ended (`T3_ENDED`), by the clock its looking for T3 Code goes by, or with nothing where it
   * ran and did not let It in yet (`T3_NOT_YET`). T3 Code cannot have such a message, so the
   * conversation need not wait the whole of `T3_REFUSED_MS`: it goes once T3 Code has been seen
   * to take connections again, or to let It in. This only ever ends that wait sooner. Whatever is
   * made of T3 Code here, rightly or not, each try the wait by itself allows is made at its time.
   */
  const t3Unsent = new Map<string, { ended?: number }>()
  /**
   * T3 Code runs and does not let It in, as while it starts, or while it brings its own database
   * up to date: at which address, how often in a row it was seen, when it is asked again, whether
   * it is being asked, and whether it has said yes since. It is asked by itself (`t3LetsIn`), once
   * for all the conversations that wait for that (`t3Unsent`) and only while one does, a little
   * later each time (`T3_SHUT_MS`).
   */
  let t3Shut: { origin: string; tries: number; next: number; asking: boolean; letIn: boolean } | undefined
  /**
   * A message put to a thread that T3 Code has not been heard to answer, by each click it carried:
   * those clicks, the name it was sent under, and how many times T3 Code had refused that name,
   * which its number is made from (`sendIds`). T3 Code may have it, so it is sent again under that
   * name, with those clicks and no others, and T3 Code takes it for the same message; a click that
   * came meanwhile goes in a message of its own. Where some of its clicks can no longer go with it,
   * after `T3_WHOLE_MS`, its thread is read for it (`t3HasMessage`). Where it stands there, all its
   * clicks are done with, those too that come on offer again only later (`had`), and none is sent.
   * Where that cannot be said, the rest still go under that name, and once T3 Code has taken it, the
   * ones that could not go are sent under names of their own: T3 Code may not have had them, and
   * never loses one that way.
   *
   * Written down before the message is sent, so that a connector that starts after this one was
   * ended with it in hand, or before T3 Code was asked again, still knows: under another name the
   * clicks would stand in the thread twice, and be done twice. Taken away once T3 Code has taken
   * the message and that is written down too (`recovery.accept`), or has refused it, or where
   * nothing of it was ever sent. It holds ids and no more.
   */
  type Unanswered = { ids: string[]; name: string; refused: number; at: number; had?: boolean }
  const t3Unanswered = new Map<string, Unanswered>()
  /** How long a click that is not on offer yet is waited for, where the message it was in is to be sent again: as long as a connector that was ended without a word holds its clicks, and some. */
  const T3_WHOLE_MS = LEASE_MS + 15_000
  const T3_UNANSWERED_KEPT_MS = 30 * 24 * 3_600_000
  /** When this connector began: a hold of the one before it is over so long after. */
  const t3Began = Date.now()
  {
    const read = readJson<Record<string, { ids?: unknown; name?: unknown; refused?: unknown; at?: unknown; had?: unknown } | null>>(t3UnansweredFile())
    if (read && typeof read === 'object' && !Array.isArray(read))
      for (const [id, u] of Object.entries(read))
        if (
          u &&
          Array.isArray(u.ids) &&
          u.ids.every((i) => typeof i === 'string') &&
          u.ids.includes(id) &&
          typeof u.name === 'string' &&
          Number.isInteger(u.refused) &&
          typeof u.at === 'number' &&
          Math.abs(Date.now() - u.at) < T3_UNANSWERED_KEPT_MS
        ) {
          t3Unanswered.set(id, { ids: u.ids as string[], name: u.name, refused: u.refused as number, at: u.at, ...(u.had === true ? { had: true } : {}) })
          refusedBefore(u.name, u.refused as number)
        }
  }
  const keepUnanswered = () => {
    if (over || recovery.erased) return
    try {
      if (t3Unanswered.size) writePrivate(t3UnansweredFile(), Object.fromEntries(t3Unanswered))
      else rmSync(t3UnansweredFile(), { force: true })
    } catch (err) {
      seldom('t3-unanswered', `the note of the messages T3 Code has not answered could not be written (${why(err)})`)
    }
  }
  /** Notes a message as one T3 Code may have, before it is sent. */
  const t3MayHave = (ids: string[], name: string) => {
    const message = { ids, name, refused: timesRefused(name), at: Date.now() }
    for (const id of ids) t3Unanswered.set(id, message)
    while (t3Unanswered.size > 1000) t3Unanswered.delete(t3Unanswered.keys().next().value!)
    keepUnanswered()
  }
  /** Lets go of that: T3 Code has it for certain, or cannot have it. */
  const t3Has = (ids: string[]) => {
    let changed = false
    for (const id of ids) {
      if (t3Unanswered.delete(id)) changed = true
    }
    if (changed) keepUnanswered()
  }
  /** Whether all the clicks of such a message are among these. */
  const t3Whole = (message: Unanswered, clicks: { id: string }[]) => message.ids.every((id) => clicks.some((c) => c.id === id))
  /** Whether the rest of it may still come on offer again: a hold that was not given back runs out. */
  const t3RestComes = (message: Unanswered) => {
    const since = Date.now() - Math.max(message.at, t3Began)
    // Less than none: the clock was put back since, which is no reason to wait until it is there again
    return since >= 0 && since < T3_WHOLE_MS
  }
  let t3Seen: { at: number; server: T3 | undefined } | undefined
  /** How long before another search, after one that read every thread found none that holds the conversation. */
  const T3_AGAIN_MS = 6 * 3_600_000
  /** How long a conversation is kept from T3 Code after it could not take a message for it. */
  const T3_REFUSED_MS = 10 * 60_000
  /** How long after each asking that T3 Code has not let It in at it is asked again, the last for all that follow. */
  const T3_SHUT_MS = [5_000, 15_000, 30_000, 60_000]
  /** Notes that T3 Code did not let It in, and when it is asked again. The log says so as it begins, and as it is over, and not with each asking. */
  const shutOut = (origin: string, asked = false) => {
    const was = t3Shut?.origin === origin ? t3Shut : undefined
    // Several were on their way when it was first noted: they are one asking, and what is being asked by itself meanwhile is still heard
    if (was && !was.letIn && !asked) return
    const tries = (was?.tries ?? 0) + 1
    t3Shut = { origin, tries, next: steady() + T3_SHUT_MS[Math.min(tries, T3_SHUT_MS.length) - 1]!, asking: false, letIn: false }
    if (!was)
      say(
        'T3 Code is running here and has not let It in: what is done on the pages of its threads waits, and T3 Code is asked again, a little later each time (t3_not_yet)',
      )
  }
  /** T3 Code has let It in, or is gone, so that whatever is there next is another matter. */
  const shutOver = (letIn: boolean) => {
    if (t3Shut && letIn) say('T3 Code lets It in again (t3_let_in)')
    t3Shut = undefined
  }
  /** Whether this T3 Code is known not to let It in. It is asked where that is due. */
  const isShut = (server: T3): boolean => {
    if (t3Shut && t3Shut.origin !== server.origin) shutOver(false)
    const shut = t3Shut
    if (!shut || shut.letIn) return false
    if (!shut.asking && steady() >= shut.next) {
      shut.asking = true
      void t3LetsIn(server)
        .catch(() => T3_NOT_YET)
        .then((why) => {
          if (t3Shut !== shut || closing || over) return
          if (why === T3_NOT_YET) return shutOut(server.origin, true)
          if (why === T3_ENDED) shutOver(false)
          else Object.assign(shut, { letIn: true, asking: false })
          soon(10)
        })
    }
    return true
  }
  /** The wait of a conversation (`t3Refused`) is over: its time is, or T3 Code took a message for it. */
  const t3Taken = (key: string) => {
    t3Refused.delete(key)
    t3Unsent.delete(key)
  }
  /** Whether a conversation is kept from T3 Code for `T3_REFUSED_MS`, since it did not take the last message for it. */
  const t3KeptBack = (key: string): boolean => {
    const refused = t3Refused.get(key)
    if (refused === undefined) return false
    if (Date.now() - refused < T3_REFUSED_MS) return true
    t3Taken(key)
    return false
  }
  /** Whether one that waits so may go before the time is over: nothing of its last message was sent, and T3 Code is there again, or lets It in. */
  const t3Sooner = (key: string, server: T3): boolean => {
    const unsent = t3Unsent.get(key)
    if (!unsent) return false
    try {
      return unsent.ended === undefined ? !isShut(server) : t3TookSince(server, unsent.ended)
    } catch {
      return false
    }
  }
  /**
   * How long a click waits, from when it first asks, for T3 Code to say which thread holds its
   * conversation, before it goes the way it would without T3 Code. T3 Code says so in a fifth of
   * a second to two seconds where it is well. Neither later batches nor later searches restart
   * a click's wait, and what T3 Code says in the end is kept for the clicks that come after.
   */
  const T3_ASKED_MS = 5_000
  /**
   * How long, from when a click's wait begins (`t3HoldFrom`), which is when it first asked where
   * it could be reopened from then on, a Claude Code or Codex conversation is kept from
   * being reopened while T3 Code has yet to say whether one of its threads holds it, and every
   * thread that works in the conversation's folder has not yet been read. Past that the click
   * goes the way it would without T3 Code. T3 Code's real server listed three thousand threads in
   * two thirds of a second and read them four at a time in a few milliseconds each, and gave It a
   * session in a second or two; a thread that holds a conversation works in its folder, and those
   * threads are read first. So a T3 Code that is well has said what matters within a few seconds,
   * and this leaves room for one that is slow, or is asked for It's session for the first time,
   * without leaving a person's click to wait for one that never answers, or for a search over
   * every thread of a large workspace, which took a minute and more.
   */
  const T3_UNDECIDED_MS = 15_000
  /**
   * Whether the search under way for a conversation has read every thread that works in the
   * conversation's folder, as T3 Code last listed them, and found that none holds it. A thread
   * that holds a conversation is one of those, so a click for it goes the way it would without
   * T3 Code, while the search goes on over the rest for the clicks that come after. Read from
   * the search as it stands, so that a listing that finds one of those threads changed makes it
   * untrue at once; a search that has ended or been dropped says nothing.
   */
  const t3NearCleared = (key: string): boolean => {
    const search = t3Searches.get(key)
    return search !== undefined && t3NearRead(search)
  }
  /**
   * When each click's wait for T3 Code before a reopening began (`from`), and when it was last
   * offered here (`seen`), by the clock that only goes forward. The wait begins when the click
   * could first be reopened, counted back to when it first asked T3 Code, but by no more than
   * the time a click waits for T3 Code to name a thread (`T3_ASKED_MS`): a click that waited for
   * another reason, as with Auto-wake off, is still given T3 Code's time once it could be
   * reopened. Unlike `t3Waits` it is kept while the click is away from this machine, as while it
   * is claimed for a reopening, or a reopening for it runs and fails, so that a click that comes
   * back is not given the wait again: it is let go of a while after the click was last offered.
   */
  const t3HoldFrom = new Map<string, { from: number; seen: number }>()
  /** How long after it was last offered here a click's wait is let go of. */
  const T3_HOLD_KEPT_MS = 30 * 60_000
  /** When a click's wait for T3 Code before a reopening began, which is now where it has not begun. */
  const t3HoldStart = (click: Offered): number => {
    const now = steady()
    const asked = t3Waits.get(click.id)
    if (!t3HoldFrom.has(click.id)) t3HoldFrom.set(click.id, { from: Math.max(asked ?? now, now - T3_ASKED_MS), seen: now })
    return t3HoldFrom.get(click.id)!.from
  }
  /** The clicks whose reopening has been said to wait for T3 Code, and those whose wait for it has been said to be over. */
  const t3HeldSaid = new Set<string>()
  const t3OverSaid = new Set<string>()
  /**
   * The conversations T3 Code has said it holds in a thread, each with that thread, as written
   * down in It's folder: a click for one goes to its thread and nowhere else. It is not reopened
   * outside T3 Code, and not put into Codex's queue, where its turn would run where the thread
   * does not show it. Where T3 Code is not running, cannot be asked, or does not take the click,
   * the click waits, and is put to the thread once T3 Code takes it. T3 Code starts the thread's
   * agent app again itself, where it had let it go. Kept across a restart of the connector, so
   * that a conversation is known to be T3 Code's while T3 Code itself is not there to say so.
   */
  const t3Threads = new Map<string, string>()
  /** How many conversations are kept in that note, the ones found last. */
  const T3_THREADS_MOST = 1000
  /**
   * The note could not be read. It is left as it is, and never written over: which conversations
   * T3 Code holds is then not known, so every Claude Code and Codex conversation is taken to be
   * one of them until the person takes the file away.
   */
  let t3ThreadsUnread = false
  const T3_THREADS_UNREAD =
    'it could not read its own note of which conversations are held in threads of T3 Code (t3-threads.json in It’s folder, record_unread), so a click for a Claude Code or Codex conversation goes only to a thread T3 Code finds for it, and otherwise waits: take that file away to let them go the other ways again'
  if (existsSync(t3ThreadsFile()))
    try {
      const read: unknown = JSON.parse(readFileSync(t3ThreadsFile(), 'utf8'))
      // All of it, or none: a note with one line that cannot be read says nothing sure about the others
      if (!read || typeof read !== 'object' || Array.isArray(read)) throw new Error('not a note of threads')
      for (const [key, thread] of Object.entries(read as Record<string, unknown>)) {
        if (!/^(claude-code|codex):./.test(key) || typeof thread !== 'string' || !thread) throw new Error('not a note of threads')
        t3Threads.set(key, thread)
      }
    } catch {
      t3Threads.clear()
      t3ThreadsUnread = true
      say(T3_THREADS_UNREAD)
    }
  /** Whether the note could not be read and is still there: one the person has taken away is read as empty from then on. */
  const t3ThreadsHeld = () => {
    if (t3ThreadsUnread && !existsSync(t3ThreadsFile())) t3ThreadsUnread = false
    return t3ThreadsUnread
  }
  /**
   * The thread a conversation is held in, as noted, under any id the conversation had: every
   * earlier id that is kept, and not only the latest few, since a note written under an id the
   * conversation had long ago still says where its clicks go. Its clicks are asked for under
   * the same ids (`heldInThreads`).
   */
  const notedThread = (key: string): string | undefined => {
    for (const k of knownAs(aliases, key, Number.POSITIVE_INFINITY)) {
      const thread = t3Threads.get(k)
      if (thread) return thread
    }
    return undefined
  }
  /**
   * How far It's clock is ahead of this machine's, as it last said at its door (`askHeld`), where
   * it has said: It reads a conversation's clicks from a moment by its own clock, the one it
   * receives each click by, and a moment by this machine's would leave out what came just after
   * it on a machine whose clock is fast.
   */
  let itAhead: number | undefined
  /**
   * The time by It's clock, as near as this machine can tell, and never later than It's own: It
   * said its time before its answer came, and where it has not said, this machine's clock may be
   * as much as `CLOCK_SLACK_MS` ahead of it.
   */
  const itsNow = () => Date.now() + (itAhead ?? -CLOCK_SLACK_MS)
  /**
   * Since when the clicks of each id of a conversation held in a thread of T3 Code have been
   * asked for whatever its add-on and Auto-wake say (`heldInThreads`), by It's clock (`itsNow`),
   * so that a click It received after that is never taken for one from before on a machine whose
   * clock is off: from when this connector, or one before it, first counted the id among those it
   * asks for that way, once It took that. It asks for that way only what was done after, and a
   * click that waited for the conversation from before, as one that had waited weeks when It was
   * brought up to date, stays where it is, for `it wait` and the site: it does not start a turn
   * in the thread by itself. Counted while the
   * conversation is here too, so that a click it was offered while it listened is still asked
   * for once its add-on has gone quiet. Kept across a restart, and kept to the ids that are
   * noted: one that is noted again is counted afresh. A note that cannot be read or written
   * only makes these later, which leaves more where it is and starts nothing.
   *
   * Where a command that the conversation ran found the thread (`wayFor`), it is counted from
   * when the command asked, or the first of several that asked at once (`countFrom`): the page
   * it published may have been shown while T3 Code was being asked, and what was done on it at
   * once is no click from before.
   */
  const t3Asked = new Map<string, number>()
  const t3FoundFrom = new Map<string, number>()
  {
    const read = readJson<Record<string, unknown>>(t3AskedFile())
    if (read && typeof read === 'object' && !Array.isArray(read))
      for (const [key, at] of Object.entries(read))
        if (/^(claude-code|codex):./.test(key) && typeof at === 'number' && Number.isFinite(at) && at > 0) t3Asked.set(key, at)
  }
  /** Counts these ids from now where they are not counted yet, forgets the ones no conversation that is noted has any more, and writes that down where it changed. */
  const countAsked = (ids: Iterable<string>, noted: ReadonlySet<string>) => {
    const now = itsNow()
    let changed = false
    for (const k of ids)
      if (!t3Asked.has(k)) {
        t3Asked.set(k, Math.min(now, t3FoundFrom.get(follow(k)) ?? now))
        changed = true
      }
    t3FoundFrom.clear()
    for (const k of t3Asked.keys())
      if (!noted.has(k)) {
        t3Asked.delete(k)
        changed = true
      }
    if (changed) keepAsked()
  }
  /** Counts a conversation from this moment, but from no more than half a minute back, where it is not counted yet or was counted from a later one: it is asked for with the next pass. */
  const countFrom = (key: string, moment: number) => {
    const from = Math.max(moment, itsNow() - 30_000)
    const at = t3Asked.get(key)
    if (at === undefined) t3FoundFrom.set(key, Math.min(from, t3FoundFrom.get(key) ?? from))
    else if (from < at) {
      t3Asked.set(key, from)
      keepAsked()
    }
  }
  const keepAsked = () => {
    if (over || recovery.erased || t3ThreadsHeld()) return
    try {
      writePrivate(t3AskedFile(), Object.fromEntries(t3Asked))
    } catch (err) {
      // Kept in memory meanwhile, and written down with the next change
      seldom('t3-asked', `the note of since when the clicks of conversations held in threads of T3 Code are asked for could not be written (${why(err)})`)
    }
  }
  /** Notes that T3 Code holds a conversation in this thread, and writes the note down. */
  const noteThread = (key: string, thread: string) => {
    if (!key.startsWith('claude-code:') && !key.startsWith('codex:')) return
    if (t3Threads.get(key) === thread) return
    t3Threads.delete(key)
    t3Threads.set(key, thread)
    while (t3Threads.size > T3_THREADS_MOST) t3Threads.delete(t3Threads.keys().next().value!)
    if (over || recovery.erased || t3ThreadsHeld()) return
    try {
      writePrivate(t3ThreadsFile(), Object.fromEntries(t3Threads))
    } catch (err) {
      // Kept in memory meanwhile: it is written down with the next thread that is found
      seldom('t3-threads', `the note of which conversations are held in threads of T3 Code could not be written (${why(err)})`)
    }
  }
  /**
   * Whether a conversation's clicks go to a thread of T3 Code and nowhere else: one T3 Code has
   * said it holds, or any Claude Code or Codex conversation while the note of those cannot be read.
   */
  const t3Only = (key: string) => (key.startsWith('claude-code:') || key.startsWith('codex:')) && (notedThread(key) !== undefined || t3ThreadsHeld())
  /**
   * Whether T3 Code is running here and has yet to say that none of its threads holds a Claude
   * Code or Codex conversation. Until it has, the conversation is not reopened outside T3 Code:
   * a turn begun there for a conversation that a thread holds would run where the thread does
   * not show it, beside the thread that does. Codex's queue is not held back by this: a Codex
   * that has the conversation open takes the click into the conversation as it is.
   */
  const t3Undecided = (key: string): boolean => {
    if (!key.startsWith('claude-code:') && !key.startsWith('codex:')) return false
    if (t3Only(key)) return true
    if (!t3Seen?.server) return false
    if (t3NearCleared(key)) return false
    const known = t3Known.get(key)
    return !(known !== undefined && known !== 'asking' && known.thread === null && Date.now() - known.at < T3_AGAIN_MS)
  }
  /** How many threads the conversation's search has read and found not to hold it, of how many T3 Code listed, for the log. */
  const t3Count = (key: string): string => {
    const search = t3Searches.get(key)
    const { read, listed } = search ? t3Counted(search) : { read: 0, listed: 0 }
    return `${read} of ${listed} threads read`
  }
  /**
   * Whether a click would be kept from reopening its conversation at this moment for want of
   * T3 Code's word, as `t3HoldsBack` decides, without telling or logging anything: asked again of
   * a reopening that waited for its turn, since a thread may have been found to hold the
   * conversation meanwhile, or a listing may have found a thread of its folder changed.
   */
  const t3Unsure = (click: Offered, key: string): boolean => {
    const from = t3HoldStart(click)
    if (!t3Undecided(key)) return false
    if (t3Only(key)) return true
    return steady() - from < T3_UNDECIDED_MS
  }
  /**
   * Whether a click is kept from reopening its conversation for now, because T3 Code has yet to
   * say whether one of its threads holds it (`t3Undecided`). One whose clicks go to a thread and
   * nowhere else always is. Any other is kept for `T3_UNDECIDED_MS` from when its wait began
   * (`t3HoldFrom`), which is when it first asked where it could be reopened from then on, and its
   * page says meanwhile that It is checking: past that it is reopened as it would be without T3
   * Code. Each is said once in the log, by code and count.
   */
  const t3HoldsBack = (click: Offered, key: string): boolean => {
    // Begun the first time it could be reopened, whatever T3 Code has said by then
    const from = t3HoldStart(click)
    if (!t3Undecided(key)) return false
    if (t3Only(key)) return true
    const waited = steady() - from
    if (waited >= T3_UNDECIDED_MS) {
      if (!t3OverSaid.has(click.id)) {
        t3OverSaid.add(click.id)
        say(
          `T3 Code did not say in ${T3_UNDECIDED_MS / 1000} seconds whether one of its threads holds a conversation, so its click goes the way it would without T3 Code (t3_wait_over, ${t3Count(key)})`,
        )
      }
      return false
    }
    if (!t3HeldSaid.has(click.id)) {
      t3HeldSaid.add(click.id)
      say(`a reopening waits while T3 Code says whether one of its threads holds the conversation (t3_undecided, ${t3Count(key)})`)
    }
    // Told only where It keeps it with the click: told as why the conversation could not be woken, it would say that something failed
    if (tellWay() === 'kept') tellHeld(click, T3_CHECKING)
    soon(T3_UNDECIDED_MS - waited + 10)
    return true
  }
  /**
   * Keeps the thread ids that the searches of every conversation hold together to
   * `T3_HELD_MOST`, by dropping first the searches that went on longest ago. The search that
   * has just gone on is not dropped, since it needs what it holds to go on. A search that is
   * dropped decides nothing: the next time its conversation is asked for, a search begins again
   * from nothing. A click waits no longer for that, since its wait is its own.
   */
  function t3Bound(going: string): void {
    let held = 0
    for (const search of t3Searches.values()) held += t3Held(search)
    for (const [key, search] of t3Searches) {
      if (held <= T3_HELD_MOST) return
      if (key === going) continue
      held -= t3Held(search)
      t3Searches.delete(key)
      if (t3Known.get(key) === 'asking') t3Known.delete(key)
      t3Pending.delete(key)
      t3Retries.delete(key)
    }
  }
  /**
   * The thread of T3 Code that a conversation is held in, with the server to send to:
   * `asking` while that is being found out for the click that asks, and nothing where it is in
   * none, where T3 Code is not running here, where it has just failed to take something for it,
   * and where the click has waited as long as it is given. Then the click goes the way it would
   * without T3 Code, but for being reopened while T3 Code has yet to say (`t3Undecided`). A
   * conversation whose clicks go to a thread of T3 Code and nowhere else (`t3Only`) is `held`
   * instead of any of those: its click waits, and is looked at again with the next pass. Asked
   * with no click, it only lets a search that is under way go on.
   */
  function t3For(key: string, session: { harness: string; id: string }, click?: string): { server: T3; thread: string } | 'asking' | 'held' | undefined {
    const now = Date.now()
    const only = t3Only(key)
    /** Nothing, for a conversation that may go other ways, once no command of its own is finding out about it. One that may not waits, and why is said now and then. */
    const otherwise = (why: string): 'held' | 'asking' | undefined => {
      if (!only) return steady() - (t3WayAsked.get(key)?.since ?? Number.NEGATIVE_INFINITY) < T3_WAY_MS ? 'asking' : undefined
      seldom(`t3-held:${why}`, `a click for a conversation held in a thread of T3 Code waits, since ${why}`)
      return 'held'
    }
    const keptBack = t3KeptBack(key)
    if (keptBack && !t3Unsent.has(key)) return otherwise('T3 Code did not take the last one')
    // Whether it is running is asked of a small file and of the system, and no oftener than every few seconds
    if (!t3Seen || now - t3Seen.at > 5000) t3Seen = { at: now, server: t3Server() }
    const server = t3Seen.server
    if (!server) {
      shutOver(false)
      return otherwise('T3 Code is not running here')
    }
    if (keptBack && !t3Sooner(key, server)) return otherwise('T3 Code had ended, or did not let It in, as the last one was to be put to it')
    const known = t3Known.get(key)
    if (known !== undefined && known !== 'asking' && known.thread) return { server, thread: known.thread }
    const absent = known !== undefined && known !== 'asking' && known.thread === null && now - known.at < T3_AGAIN_MS
    // Noted before, by this connector or one before it: no search is needed for it
    const noted = notedThread(key)
    if (noted && !absent) return { server, thread: noted }
    if (absent) return otherwise('its thread is not among the threads T3 Code has open')
    let until = 0
    if (click !== undefined) {
      if (!t3Waits.has(click)) t3Waits.set(click, steady())
      until = t3Waits.get(click)! + T3_ASKED_MS
    }
    // Not once every thread in the conversation's folder has been read and none holds it
    const waiting = steady() < until && !t3NearCleared(key)
    const stillAsking = () => (waiting ? 'asking' : otherwise('T3 Code has not yet said which thread holds it'))
    if (known === 'asking') return stillAsking()
    // A click waits for a search that is to go on only where it goes on before the click's wait is over
    const retry = t3Retries.get(key)
    if (retry && steady() < retry.at) return waiting && retry.at < until ? 'asking' : otherwise('T3 Code has not yet said which thread holds it')
    if (t3Known.size + t3Searches.size > 2000) {
      t3Known.clear()
      t3Searches.clear()
      t3Pending.clear()
      t3Retries.clear()
    }
    t3Known.set(key, 'asking')
    const search = t3Searches.get(key) ?? t3Search()
    t3Searches.set(key, search)
    t3Pending.set(key, session)
    // By the id its pages name and by the one it has now: T3 Code keeps the one it resumes from
    const ids = [...new Set([session.id, threadOf(key)])]
    void t3ThreadOf(server, { harness: session.harness, ids, cwd: conversationFolder(session) }, search)
      .catch(() => ({ status: 'incomplete' as const, progressed: false }))
      .then((result) => {
        if (t3Searches.get(key) !== search) return
        let again = 10
        if (result.status === 'incomplete') {
          // More candidates, unread answers and expired budgets are not evidence of absence.
          // A click's wait is its own, and later batches do not restart it.
          t3Known.delete(key)
          // New batches keep moving. Repeated failures wait longer, up to a minute, until
          // another candidate is reached or read successfully. A later failure starts afresh.
          const delay = result.progressed ? 0 : Math.min((t3Retries.get(key)?.delay || 150) * 2, 60_000)
          t3Retries.set(key, { at: steady() + (delay || 300), delay })
          again = (delay || 300) + 10
          // T3 Code would not give It a session: said now and then, with why, in this program's own words
          const why = result.progressed ? undefined : t3Refusal()
          if (why)
            seldom(
              't3-session',
              `T3 Code is running here and gave It no session (${why}): what is done on the pages of its threads waits until it does, and meanwhile a closed Claude Code or Codex conversation is reopened outside it only after a wait of ${T3_UNDECIDED_MS / 1000} seconds`,
            )
        } else if (result.status === 'limited') {
          // What the search has read is kept, and it goes on no further by itself. The next
          // search begins when a click asks for the thread: at once, where a click that is still
          // within its wait asks on the pass after this one, and otherwise with the next click
          t3Known.delete(key)
          t3Pending.delete(key)
          t3Retries.delete(key)
        } else {
          t3Searches.delete(key)
          t3Pending.delete(key)
          t3Retries.delete(key)
          const thread = result.status === 'found' ? result.thread : null
          t3Known.set(key, { thread, at: Date.now() })
          if (thread) {
            noteThread(key, thread)
            say(`${a(session.harness)} conversation (${short(session.id)}) is held in a thread of T3 Code`)
          }
        }
        if (result.status === 'incomplete' || result.status === 'limited') {
          // The search that went on last is the last to be dropped
          t3Searches.delete(key)
          t3Searches.set(key, search)
          t3Bound(key)
        }
        soon(again)
      })
    return stillAsking()
  }
  /**
   * The thread of T3 Code that a click left for an `it wait` that has ended goes to after all: the
   * thread its conversation is held in, once T3 Code has said, since that wait ended, that the
   * thread runs no turn (`awaited`). Until then T3 Code is asked, every second and a half for as
   * long as the click is left for the wait, and the click stays where it is. Nothing either where
   * a wait is waiting this moment, where the conversation is held in no thread It knows of, or
   * where its clicks do not go through T3 Code.
   */
  const t3Waited = (click: Offered, now: number): string | undefined => {
    if (!click.session || waitingNow(click, now) || !throughT3(click.session.harness) || t3ThreadsHeld()) return undefined
    const key = follow(keyOf(click.session.harness, click.session.id))
    const known = t3Known.get(key)
    const thread = known !== undefined && known !== 'asking' && known.thread ? known.thread : notedThread(key)
    if (thread === undefined) return undefined
    if (!awaited(click, now, thread)) return thread
    askTurn(thread)
    return undefined
  }
  /** Asks T3 Code whether a thread runs a turn, unless it is being asked or was asked a moment ago, and looks at the clicks again once it has said. */
  const askTurn = (thread: string) => {
    const asked = Date.now()
    const said = t3Turns.get(thread)
    if (t3TurnsAsking.has(thread) || (said && asked - said.asked < T3_TURN_AGAIN_MS)) return
    if (!t3Seen || asked - t3Seen.at > 5000) t3Seen = { at: asked, server: t3Server() }
    const server = t3Seen.server
    if (!server) return
    t3TurnsAsking.add(thread)
    if (t3Turns.size > 1000) t3Turns.clear()
    void t3TurnRunning(server, thread)
      .catch(() => undefined)
      .then((running) => {
        t3TurnsAsking.delete(thread)
        // Not over what was noted since it was asked, as that something was put to the thread
        if ((t3Turns.get(thread)?.asked ?? 0) <= asked) t3Turns.set(thread, { asked, running })
        soon(10)
      })
  }
  /**
   * How long a question about a conversation's way waits for T3 Code to say whether one of its
   * threads runs it. The first asking since this connector started includes T3 Code's own command
   * issuing It a session, which takes a couple of seconds on its own; later ones are quicker.
   */
  const ROUTE_T3_MS = 8_000
  /**
   * How what is done on a conversation's pages would reach it now, as far as this connector can
   * tell, for `it create`, `it update` and `it status` to say to the agent: whether the
   * conversation's add-on is listening, and whether a thread of T3 Code holds it, which T3 Code
   * then takes the click to whatever the add-on does. `thread` is `unknown` where T3 Code is
   * running and could not say within a few seconds whether one of its threads runs the
   * conversation, where it would not take a message for it a moment ago, and where the note of
   * the threads cannot be read.
   *
   * It is asked by a command that the conversation runs at this moment, so a thread that holds the
   * conversation runs it now, and only the threads in the middle of a run or changed lately are
   * read (`t3RunsNow`), never every thread of a large workspace. A thread found to run it is
   * noted as a click's look notes it. Found in none, that is said for now and noted nowhere: a
   * click for the conversation once it has been closed asks T3 Code afresh, of every thread.
   *
   * `claimed` is the thread the command's environment names (`T3CODE_THREAD_ID`, which T3 Code
   * sets for the commands of the Claude Code and Codex it runs). It is the command's word, so it
   * only says which thread to read as well: that thread is noted only where T3 Code's own snapshot
   * of it says it runs this very conversation now (`t3RunsIn`), as a thread the running threads
   * are read for would be. Where it does not, or cannot be read, the claim counts for nothing and
   * the running threads are read as they are without one. It notes nothing else, takes no note
   * away, and holds nothing back.
   */
  const wayFor = async (harness: string, id: string, claimed?: string, ago = 0): Promise<Route> => {
    const key = follow(keyOf(harness, id))
    const now = Date.now()
    const from = itsNow() - ago
    const listening = [keyOf(harness, id), key].some((k) => {
      const s = sessions.get(k)
      return (s !== undefined && now - s.seen < LIVE_MS) || (harness === 'codex' && (turnRunning(k, now) || codexOpen(k) === true))
    })
    const answer = { connected: connected(harness), chosen: chosen(harness), listening, runtime: runtimes.status(harness).state }
    if (harness !== 'claude-code' && harness !== 'codex') return { ...answer, thread: 'none' }
    if (notedThread(key) !== undefined) {
      countFrom(key, from)
      return { ...answer, thread: 'held' }
    }
    if (t3ThreadsHeld()) return { ...answer, thread: 'unknown' }
    if (!t3Seen || now - t3Seen.at > 5000) t3Seen = { at: now, server: t3Server() }
    const server = t3Seen.server
    if (!server) return { ...answer, thread: 'none' }
    const refused = t3Refused.get(key)
    if (refused !== undefined && now - refused < T3_REFUSED_MS) return { ...answer, thread: 'unknown' }
    const known = t3Known.get(key)
    if (known !== undefined && known !== 'asking' && known.thread) return { ...answer, thread: 'held' }
    const ids = [...new Set([id, threadOf(key)])]
    const of = { harness, ids, cwd: conversationFolder({ harness, id }) }
    // The thread the command says it runs in is read beside the running threads, each in eight seconds of its own, so that a
    // claim that is slow to be answered, or is not borne out, leaves the running threads all the time they have without one.
    // Whichever finds the thread first is the answer: a claim borne out lets go of the reading of the running threads, and
    // running threads that find it do not wait for the claim. Only where they find none is the claim waited for
    const enough = new AbortController()
    const asked = t3WayAsked.get(key) ?? { commands: 0, from, since: steady() }
    t3WayAsked.set(key, asked)
    asked.commands++
    const running = t3RunsNow(server, of, AbortSignal.any([AbortSignal.timeout(ROUTE_T3_MS), enough.signal])).catch((): T3Now => ({ status: 'unknown' }))
    const borne =
      claimed === undefined
        ? Promise.resolve(false)
        : t3RunsIn(server, claimed, of, AbortSignal.timeout(ROUTE_T3_MS))
            .catch(() => false)
            .then((yes) => {
              if (yes) say(`a command named the thread of T3 Code that runs its conversation, and T3 Code bore that out (t3_claim_borne)`)
              else
                seldom(
                  't3-claim',
                  'a command named a thread of T3 Code that T3 Code does not show running its conversation, or could not be asked about, so the thread it named counts for nothing (t3_claim_unborne)',
                )
              return yes
            })
    const runs = await new Promise<T3Now>((resolve) => {
      let claim: boolean | undefined
      let read: T3Now | undefined
      const settle = () => {
        if (claim === true && claimed !== undefined) {
          enough.abort()
          resolve({ status: 'found', thread: claimed })
        } else if (read?.status === 'found' || (read !== undefined && claim !== undefined)) resolve(read)
      }
      void borne.then((yes) => {
        claim = yes
        settle()
      })
      void running.then((answer) => {
        read = answer
        settle()
      })
    })
    if (!--asked.commands) t3WayAsked.delete(key)
    if (runs.status !== 'found') return { ...answer, thread: runs.status === 'none' ? 'none' : 'unknown' }
    if (notedThread(key) === undefined) say(`${a(harness)} conversation (${short(id)}) is held in a thread of T3 Code`)
    // A search for its thread that a click began is over, whether one is under way or only what
    // one read is kept, and what it would say in the end counts for nothing, as when the
    // conversation is heard from (`followThread`): one that read the thread before T3 Code had the
    // conversation's id would otherwise end in none and keep its clicks from the thread
    const knownNow = t3Known.get(key)
    if (knownNow === undefined || knownNow === 'asking' || !knownNow.thread) {
      t3Known.set(key, { thread: runs.thread, at: Date.now() })
      t3Searches.delete(key)
      t3Pending.delete(key)
      t3Retries.delete(key)
    }
    // What is written down is the thread its clicks go to, which is the one a search found first where it did
    const holding = t3Known.get(key)
    if (holding !== undefined && holding !== 'asking' && holding.thread) noteThread(key, holding.thread)
    countFrom(key, asked.from)
    // A workspace whose thread this is, and whose conversation is still looked for, is looked at now
    for (const [workspace, launched] of t3Launched) if (launched.thread === runs.thread) bindSooner.get(workspace)?.()
    return { ...answer, thread: 'held' }
  }
  /**
   * A person can switch a thread of T3 Code to another agent app, and the thread then runs
   * another conversation, under another id, and lets go of the one it ran before. What the
   * person does on that one's pages is for the thread, which is to say for the conversation the
   * thread runs now. So when a conversation is heard from that T3 Code says a thread runs now,
   * each conversation the thread ran before carries on as it: its pages on this machine go to
   * this one in It, with the clicks waiting on them, and what is kept here for it is kept for
   * this one. Only the thread's own conversations are, by what T3 Code says of that thread, and
   * never one of another thread, however alike their folders. One that is listening or in the
   * middle of a turn at that moment is in use, and keeps what it has until it is not.
   *
   * Asked when a conversation is heard from: no oftener than every minute while a thread runs
   * it, and where none was found to, again a few times at first, since T3 Code may not yet have
   * the conversation's id from its agent app, and then every ten minutes. Where T3 Code is not
   * running nothing is asked, and what was handed over stays where it went.
   *
   * A conversation is heard from only while its add-on speaks, and Codex's speaks only at
   * moments in a turn. The first turn after a switch may be over before T3 Code has the new
   * conversation's id, or before the one it replaced has gone quiet, and then nothing more is
   * heard until the person's next message. So a look that is to be had again soon is had by
   * this connector itself, on a timer of its own, whether or not anything is heard meanwhile:
   * no more than three times in a row, and not once the conversation has been followed, has
   * been looked for in vain that often, or the connector stops.
   */
  const t3Follows = new Map<string, { at: number; misses: number; retries: number }>()
  /** What T3 Code said to the last of those looks, which the next goes by as well. */
  const t3SaidLately = t3Said()
  /** The look this connector is to have again by itself, by the conversation. */
  const followTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** The conversation each one carries on as, since It was told so by this connector. */
  const carriedOn = new Map<string, string>()
  const FOLLOW_AGAIN_MS = 60_000
  const FOLLOW_SOON_MS = 20_000
  const FOLLOW_SELDOM_MS = 10 * 60_000
  /** How many looks in a row this connector has by itself for one conversation. */
  const FOLLOW_RETRIES = 3
  const unfollowed = (key: string) => {
    const timer = followTimers.get(key)
    if (timer !== undefined) clearTimeout(timer)
    followTimers.delete(key)
  }
  function followThread(key: string, session: { harness: string; id: string }, retrying = false): void {
    if (session.harness !== 'codex' && session.harness !== 'claude-code') return
    if (unfitting || closing || over || recovery.erased || !chosen(session.harness)) return
    const last = t3Follows.get(key)
    // One look at a time for each conversation, and none before the last one said, unless it is the look this connector put off until now
    if (last && (last.at === Number.POSITIVE_INFINITY || (!retrying && steady() < last.at))) return
    if (!t3Seen || Date.now() - t3Seen.at > 5000) t3Seen = { at: Date.now(), server: t3Server() }
    const server = t3Seen.server
    if (!server) return
    // A look that comes before the one put off is that look
    unfollowed(key)
    if (t3Follows.size > 2000) {
      for (const timer of followTimers.values()) clearTimeout(timer)
      followTimers.clear()
      t3Follows.clear()
    }
    const misses = last?.misses ?? 0
    const retries = last?.retries ?? 0
    t3Follows.set(key, { at: Number.POSITIVE_INFINITY, misses, retries })
    /** When the next look is to be. One that is to be soon is had by this connector itself, so many times in a row and no more. */
    const next = (ms: number, missed: number) => {
      const itself = ms === FOLLOW_SOON_MS && retries < FOLLOW_RETRIES && !closing && !over
      t3Follows.set(key, { at: steady() + ms, misses: missed, retries: itself ? retries + 1 : 0 })
      if (!itself) return
      const timer = setTimeout(() => {
        if (followTimers.get(key) !== timer) return
        followTimers.delete(key)
        followThread(key, session, true)
      }, ms)
      followTimers.set(key, timer)
    }
    const known = t3Known.get(key)
    const thread = known !== undefined && known !== 'asking' ? (known.thread ?? undefined) : undefined
    // By the id it has now and by those it had before, which T3 Code may still know it by
    const ids = [session.id, ...[...aliases].filter(([, to]) => follow(to) === key).map(([from]) => threadOf(from))]
    const live = (k: string) => {
      const s = sessions.get(k)
      return (s !== undefined && Date.now() - s.seen < LIVE_MS) || turnRunning(k, Date.now())
    }
    void t3Running(server, { harness: session.harness, ids, cwd: conversationFolder(session) }, thread, undefined, t3SaidLately)
      .catch(() => undefined)
      .then(async (found) => {
        if (!found) return next(misses < 3 ? FOLLOW_SOON_MS : FOLLOW_SELDOM_MS, misses + 1)
        // A click for it goes to that thread wherever its add-on is not there to take it. A search
        // for its thread is over, whether one is under way or only what one read is kept, and
        // what it would say in the end counts for nothing. A thread already known stays known
        const knownNow = t3Known.get(key)
        if (knownNow === undefined || knownNow === 'asking' || !knownNow.thread) {
          t3Known.set(key, { thread: found.thread, at: Date.now() })
          t3Searches.delete(key)
          t3Pending.delete(key)
          t3Retries.delete(key)
        }
        // And it is written down, so that its clicks go nowhere but to its thread, also once this connector has stopped
        const holding = t3Known.get(key)
        if (holding !== undefined && holding !== 'asking' && holding.thread) noteThread(key, holding.thread)
        // It is the thread's own conversation now, and carries on as nothing else
        carriedOn.delete(key)
        let again = FOLLOW_AGAIN_MS
        for (const was of found.before) {
          const latest = follow(keyOf(was.harness, was.id))
          // Under any id it had: a conversation whose app gave it a new id made its later pages under that one
          const under = new Set([keyOf(was.harness, was.id), latest, ...[...aliases].filter(([, to]) => follow(to) === latest).map(([from]) => from)])
          under.delete(key)
          const due = [...under].filter((k) => carriedOn.get(k) !== key)
          if (!due.length) continue
          if ([...under].some(live)) {
            again = FOLLOW_SOON_MS
            continue
          }
          let moved = 0
          for (const k of due) {
            const from = { harness: k.slice(0, k.indexOf(':')), id: threadOf(k) }
            const done = await call<{ moved: number }>('mutation', api.artifacts.carryOn, { from, to: session }).catch(() => null)
            if (done === null || over) {
              again = FOLLOW_SOON_MS
              continue
            }
            moved += done.moved
            carriedOn.set(k, key)
            // What was last found for that one no longer holds: should the thread be switched
            // back to it, its next hook looks again at once, however lately it was looked for
            if (t3Follows.get(k)?.at !== Number.POSITIVE_INFINITY) {
              t3Follows.delete(k)
              unfollowed(k)
            }
            // What waits here for it, a mark's words and a waiter's copy of a click, waits for this one
            await recovery.session(key, k).catch(() => {})
          }
          if (moved)
            say(
              `${a(agentOf(was.harness))} conversation (${short(was.id)}) carries on as ${a(agentOf(session.harness))} conversation (${short(session.id)}) in their thread of T3 Code; ${moved} page${moved === 1 ? '' : 's'} went with it`,
            )
        }
        next(again, 0)
        if (carriedOn.size > 500) carriedOn.delete(carriedOn.keys().next().value!)
      })
  }
  /**
   * What each mark that was put into a conversation stands for, by the conversation: the
   * words for its clicks in full, kept until one of the conversation's own hooks asks for
   * them, which it does as the turn begins that the mark started, or at the next moment one
   * of them runs. A mark nobody asks about in time was put where no hook of It's runs.
   */
  /** The conversations a mark went unasked about: they are given the short line from then on, for as long as this connector runs. */
  const unmarked = new Set<string>()
  /** How long a conversation's hooks are given to ask what a mark stands for, and to say that they have it. An agent app that has to be started first takes ten seconds or so. */
  const MARK_ASKED_MS = 20_000
  const markTimers = new Set<ReturnType<typeof setTimeout>>()
  /**
   * The conversations whose add-on has been heard from on this machine, kept across a restart
   * of the connector: those are the ones a hook of It's is known to run in. Only so many.
   */
  const heardBefore = new Set<string>(Object.keys(readJson<Record<string, number>>(heardFile()) ?? {}))
  const HEARD_MOST = 300
  const noteHeard = (key: string) => {
    if (heardBefore.has(key)) return
    heardBefore.add(key)
    while (heardBefore.size > HEARD_MOST) heardBefore.delete(heardBefore.values().next().value!)
    try {
      if (!over) writePrivate(heardFile(), Object.fromEntries([...heardBefore].map((k) => [k, 1])))
    } catch {
      // Not kept: it is heard from again soon enough
    }
  }
  /**
   * The Claude Code conversations open at a person's keyboard on this machine, as Claude Code
   * keeps note of them, whose add-on this connector does not hear. It's add-on asks the
   * connector for clicks every second for as long as its conversation is open, so one that is
   * open and has not been heard from for a while has not loaded it: it was already open when the
   * add-on was installed, or when an It whose add-on that Claude Code does not load was replaced.
   * Typing /reload-plugins in it loads the add-on. A conversation that has just begun, or that
   * this connector has only just started beside, is given time to be heard first, and one that a
   * thread of T3 Code holds is not counted: what is done on its pages reaches it through T3 Code.
   * It goes to It whenever it changes, for the site to say so.
   */
  const NOT_HEARD_MS = 30_000
  const NOT_LOADED_MOST = 40
  const connectorBegan = Date.now()
  let notLoadedSaid: string | undefined
  let notLoadedAsking = false
  let notLoadedTaken: boolean | undefined
  // Process discovery may start PowerShell on Windows. Share it with the banner and nearby
  // routing passes, but filter current add-on contact and T3 ownership on every use.
  const OPEN_CACHE_MS = 2000
  let openChecked = -Infinity
  let openFound: OpenClaude[] = []
  let openAsking: Promise<OpenClaude[]> | undefined
  const openNow = (): Promise<OpenClaude[]> => {
    if (discovery.stopped) return Promise.resolve([])
    if (openAsking) return openAsking
    if (performance.now() - openChecked < OPEN_CACHE_MS) return Promise.resolve(openFound)
    openAsking = openClaude(claudeFolders(), undefined, undefined, discovery)
      .catch(() => [])
      .then((found) => {
        openFound = found
        openChecked = performance.now()
        openAsking = undefined
        return found
      })
    return openAsking
  }
  // The notice alone may go by a look at Windows' or a Mac's processes that is a few minutes old,
  // since it decides nothing about a click. A routing pass's scan, under way or a moment old, is used as it is.
  const openForNotice = (): Promise<OpenClaude[]> => {
    if (discovery.stopped) return Promise.resolve([])
    if (openAsking || performance.now() - openChecked < OPEN_CACHE_MS) return openNow()
    return openClaude(claudeFolders(), undefined, undefined, discovery, KEPT_FOR_NOTICE_MS).catch(() => [])
  }
  const notLoadedNow = (open: readonly OpenClaude[]): { harness: string; sessionId: string; since: number }[] => {
    const now = Date.now()
    if (!connected('claude-code') || now - connectorBegan < NOT_HEARD_MS) return []
    return open
      .filter((c) => now - c.startedAt >= NOT_HEARD_MS)
      .filter((c) => {
        const key = keyOf('claude-code', c.id)
        const heard = [key, follow(key)].some((k) => {
          const s = sessions.get(k)
          return s !== undefined && now - s.seen < NOT_HEARD_MS
        })
        return !heard && notedThread(key) === undefined
      })
      .sort((x, y) => y.startedAt - x.startedAt)
      .slice(0, NOT_LOADED_MOST)
      .map((c) => ({ harness: 'claude-code', sessionId: c.id, since: c.startedAt }))
  }
  const reportNotLoaded = async (): Promise<void> => {
    if (over || notLoadedAsking || notLoadedTaken !== true) return
    notLoadedAsking = true
    try {
      const open = connected('claude-code') && Date.now() - connectorBegan >= NOT_HEARD_MS ? await openForNotice() : []
      if (over || closing) return
      const list = notLoadedNow(open)
      const said = JSON.stringify(list)
      if (said === notLoadedSaid) return
      await call('mutation', api.machines.notLoaded, { conversations: list })
      notLoadedSaid = said
      say(`${list.length} open Claude Code conversation${list.length === 1 ? ' has' : 's have'} not loaded It’s add-on`)
    } catch {
      // Said again at the next look
    } finally {
      notLoadedAsking = false
    }
  }
  /**
   * Whether a conversation is given the mark alone. Its agent app has to have a hook of It's
   * that runs as a turn begins (Codex and Claude Code have). The conversation's add-on has to
   * have been heard from, so that its hooks are known to run there. No turn of it may be
   * running, since a mark put into a running turn starts none, and no hook runs for it as one
   * begins. And it must not have left a mark unasked about before.
   */
  const marks = (key: string, harness: string) =>
    (harness === 'codex' || harness === 'claude-code') && (sessions.has(key) || heardBefore.has(key)) && !unmarked.has(key) && !turnRunning(key, Date.now())
  /**
   * Notes what a mark stands for, before the mark is sent. Given back: how to take the note
   * away again, where the mark was not taken, and how to start the wait for a hook to say that
   * it has what the mark stood for.
   *
   * A note is kept until a hook says it has it, and not only until one has asked: an answer
   * that is lost on its way, or a hook that dies with it unread, would otherwise have used up
   * what the click was, when It has long been told that the click was handed over. Should no
   * hook say so in time, the short line is sent after the mark, so that the agent is told
   * after all, and the conversation is given no mark again. Where the app does not take the
   * line either, it is tried again a few times, and the note stays for the conversation's
   * next hook whatever becomes of that.
   */
  const markReceipt = (key: string, entry: MarkCopy) => {
    const harness = key.slice(0, key.indexOf(':'))
    // Looked for wherever it is kept by now: a conversation that carries on under a new id takes its marks along
    const where = () => [...recovery.marks].find(([, kept]) => kept.some((m) => m.id === entry.id))?.[0]
    const kept = () => where() !== undefined
    // Entries are replaced only after a durable save. Look up the current retry progress.
    const current = () => recovery.marks.get(where() ?? key)?.find((m) => m.id === entry.id)
    const takeAway = async () => {
      if (recovery.erased || over) return
      const under = where()
      if (under === undefined) return
      await recovery.removeMark(entry.id)
    }
    const who = `${a(agentOf(harness))} conversation (${short(threadOf(key))})`
    // Its short line goes the way the mark says: to a thread of T3 Code once the app is chosen, as any click does, and into Codex's queue only while Codex is connected
    const open = () => (current()?.fallback?.via === 't3' ? throughT3(harness) : connected(harness))
    const after = (ms: number, what: () => void) => {
      const timer = setTimeout(() => {
        markTimers.delete(timer)
        if (!closing && !recovery.stopped && kept()) what()
      }, ms)
      markTimers.add(timer)
    }
    const line = async () => {
      const copy = current()
      if (!copy || copy.retry?.nextAt === null) return
      // Not into an app the person has disconnected since: what the mark stood for stays as it is, for a hook of the app once it is connected again
      if (!chosen(harness)) return
      // Recovery and the current machine settings must have answered before a restored mark can send anything.
      if (unfitting || givingBack !== 'done' || !open()) return after(MARK_ASKED_MS, line)
      const fallback = copy.fallback
      if (!fallback) return
      const keyNow = follow(where() ?? key)
      // A fallback never reopens a closed Codex conversation. Its next hook can still read the note.
      if (fallback.via === 'codex' && !codexOpen(keyNow)) return
      const server = fallback.via === 't3' ? t3Server() : undefined
      const tried = copy.retry?.attempts ?? 0
      const next = MARK_AGAIN_MS[tried]
      try {
        // Reserve the attempt before sending, so even an interrupted send cannot reset its budget.
        await recovery.retryMark(entry.id, { attempts: tried + 1, nextAt: next === undefined ? null : Date.now() + next })
      } catch (err) {
        seldom('mark-receipt', `could not keep the mark retry (${why(err)}); trying again`)
        return after(MARK_ASKED_MS, line)
      }
      // The disk may have taken time. A hook, disconnection or shutdown that arrived
      // meanwhile takes precedence over sending the fallback whose attempt was reserved.
      if (closing || unfitting || recovery.stopped || !kept() || !chosen(harness) || !open()) return
      if (fallback.via === 'codex' && !codexOpen(follow(where() ?? key))) return
      void (
        fallback.via === 't3'
          ? server
            ? t3Send(server, fallback.thread, fallback.text, `line ${fallback.text}`)
            : Promise.resolve('T3 Code could not be reached')
          : codexPut(threadOf(follow(where() ?? key)), fallback.text)
      )
        .catch(() => 'it could not be sent')
        .then(async (refused) => {
          if (closing || recovery.stopped || !kept()) return
          // Taken: the agent has it in the line, and the note is done with
          if (refused === null) return takeAway()
          if (next === undefined) {
            say(`${who} did not take the short line either, ${tried + 1} times; what its mark stood for is kept for the next of its hooks that runs`)
            return
          }
          try {
            // Measure the next delay from the refusal, including time spent awaiting the app.
            await recovery.retryMark(entry.id, { attempts: tried + 1, nextAt: Date.now() + next })
          } catch (err) {
            seldom('mark-receipt', `could not keep the next mark retry (${why(err)}); the reserved attempt remains`)
          }
          after(next, line)
        })
        .catch((err) => seldom('mark-receipt', `could not keep the mark receipt (${why(err)}); its text remains available`))
    }
    const wait = (ms = MARK_ASKED_MS): void => {
      if (current()?.retry?.attempts) unmarked.add(where() ?? key)
      if (current()?.retry?.nextAt === null) return
      after(ms, () => {
        if (!chosen(harness)) return
        if (unfitting || givingBack !== 'done' || !open()) return wait()
        unmarked.add(where() ?? key)
        say(`${who} was given a mark and none of its hooks said it had what the mark stood for; it is given the short line now, and from here on`)
        line()
      })
    }
    return { takeAway, wait }
  }
  const noteMark = async (key: string, texts: string[], fallback: MarkFallback) => {
    // Exhausted marks still belong to their hooks. Keep them and use the normal short line
    // for this click when no durable slot is free, rather than holding up another conversation.
    const entry = { id: randomBytes(8).toString('hex'), texts, at: Date.now(), fallback }
    if (!(await recovery.addMark(key, entry))) return undefined
    return markReceipt(key, entry)
  }
  // Old records without routing data remain available to hooks. Never guess a command line from their full text.
  const restoredMarks = new Set(
    [...recovery.marks.values()]
      .flat()
      .filter((m) => m.fallback)
      .map((m) => m.id),
  )
  const restoreMarks = () => {
    for (const [key, entries] of recovery.marks) {
      if (!chosen(key.slice(0, key.indexOf(':')))) continue
      for (const entry of entries) {
        if (!restoredMarks.delete(entry.id)) continue
        markReceipt(key, entry).wait(Math.max(0, (entry.retry?.nextAt ?? entry.at + MARK_ASKED_MS) - Date.now()))
      }
    }
  }
  /** One at a time for each conversation, oldest first, so that clicks arrive in the order they were made. */
  const queues = new Map<string, Promise<void>>()
  /** Room for the durable receipt is reserved before an app is asked to accept a click. */
  const queueReceipts = new Map<string, string>()
  const unconfirmed = new Set([...queuedButUnconfirmed(), ...recovery.accepted])
  /**
   * What the connector before this one left claimed is given back before anything is taken,
   * and nothing is taken until It has offered it again: taken first, a click made after one of
   * those would reach its conversation before it. It is asked for all that this machine holds,
   * since a claim may have been made that this machine never heard the answer to. An It from
   * before it could be asked that is asked for each click the journal names instead.
   */
  let givingBack: 'due' | 'asked' | 'done' = 'due'
  /** Returned claims are reconciled by id, independently of subscription visibility. */
  const comingBack = new Set(recovery.returning)
  const recoveredClicks = new Map<string, Offered>()
  let legacyGiveBack = false
  let legacyRecover = false
  let legacyLeft: Set<string> | undefined
  // The backend accepts at most 32 recovery ids. Older backends need one call per id;
  // use the same batch there so recovery cannot flood the backend with requests.
  const RECOVERY_BATCH = 32
  async function recoverBatch(): Promise<{
    back: string[]
    done: boolean
    person?: string
    routes?: { id: string; session: { harness: string; id: string } | null }[]
  } | null> {
    const missing = (err: unknown) => /could not find/i.test(String((err as Error)?.message ?? err))
    if (!legacyGiveBack) {
      try {
        const result = await call<{
          back: string[]
          done: boolean
          person?: string
          routes?: { id: string; session: { harness: string; id: string } | null }[]
        }>('mutation', api.delivery.giveBackBatch, {})
        if (!result || !Array.isArray(result.back) || !result.back.every((id) => typeof id === 'string') || typeof result.done !== 'boolean') return null
        return result
      } catch (err) {
        if (!missing(err)) return null
        legacyGiveBack = true
      }
    }
    // Older backends are asked about every locally recorded claim, a bounded batch at a time.
    legacyLeft ??= new Set([...claimedAndLeft(), ...recovery.returning])
    const gone = await Promise.all(
      [...legacyLeft].slice(0, RECOVERY_BATCH).map((id) =>
        call('mutation', api.delivery.release, { id }).then(
          () => id,
          (err) => ((err as { code?: string }).code === 'not_found' ? id : null),
        ),
      ),
    )
    const back = gone.filter((id): id is string => id !== null)
    for (const id of back) legacyLeft.delete(id)
    return { back, done: legacyLeft.size === 0 }
  }
  /** Whether It takes receipts (`TAKES.receipts`), as it says at its door. Until it has said so, and where it does not, it is told as before. */
  let receiptsTaken: boolean | undefined
  // A late answer about a previous hold must not erase the receipt for a newer claim of the same click.
  // What the connector before this one took, and kept the receipt of, is said by that receipt until the click is taken again
  const claimAttempts = new Map<string, Taking>([...recovery.receipts].map(([id, receipt]) => [id, { receipt, told: true }]))
  /** The receipt It is told of a taking by, where it is told by one. */
  const byReceipt = (attempt: Taking | undefined) => (attempt?.told ? { receipt: attempt.receipt } : {})
  /** The same for several clicks at once, each named beside its receipt. */
  const byReceipts = (ids: readonly string[]) => {
    const named = ids.flatMap((id) => {
      const attempt = claimAttempts.get(id)
      return attempt?.told ? [{ id, receipt: attempt.receipt }] : []
    })
    return named.length ? { receipts: named } : {}
  }
  const retireClaim = async (id: string, attempt: Taking | undefined) => {
    if (recovery.stopped || claimAttempts.get(id) !== attempt) return
    await recovery.retire([id], () => claimAttempts.get(id) === attempt)
    if (claimAttempts.get(id) === attempt) claimAttempts.delete(id)
  }
  /** Confirmed lease losses whose durable cleanup may still need a successful write. */
  const lostClaims = new Map<string, Taking | undefined>()
  const retireLostClaims = async () => {
    for (const [id, attempt] of lostClaims) {
      try {
        await retireClaim(id, attempt)
        lostClaims.delete(id)
      } catch (err) {
        seldom('recovery-lost', `could not retire the lost claim (${why(err)}); trying again`)
      }
    }
  }
  const release = async (id: string) => {
    const attempt = claimAttempts.get(id)
    try {
      await call('mutation', api.delivery.release, { id, ...byReceipt(attempt) })
    } catch (err) {
      if ((err as { code?: string }).code !== 'not_found') throw err
    }
    await retireClaim(id, attempt)
  }
  const claim = async (ids: string[], session: { harness: string; id: string }) => {
    const attempt: Taking = { receipt: randomBytes(18).toString('base64url'), told: receiptsTaken === true }
    await recovery.claim(ids, keyOf(session.harness, session.id), attempt.told ? attempt.receipt : undefined)
    for (const id of ids) claimAttempts.set(id, attempt)
    const ask = () => call<string[]>('mutation', api.delivery.claim, { ids, for: session, ...byReceipt(attempt) })
    // An asking that It did not answer in time may have gone through. Asked once more under the
    // same receipt, it is the same taking: held still where it was made, and made now where it
    // was not. Asked without one, it would be told that the click is held, by nobody it knows.
    const got = await ask().catch((err) => {
      if (!attempt.told || (err as { code?: string }).code !== 'timeout') throw err
      return ask()
    })
    const refused = ids.filter((id) => !got.includes(id))
    for (const id of refused) {
      // A recovered row is only a snapshot. A waiter or another machine may have taken
      // it since; only a fresh inbox offer can make it eligible for another claim.
      recoveredClicks.delete(id)
      lostClaims.set(id, attempt)
    }
    if (refused.length) await retireLostClaims()
    return got
  }
  let inbox: Offered[] = []
  let routing = false
  let stopping: ((code: number) => void) | null = null
  /**
   * A stop asked for before this connector is ready to stop, with its code. An update asked for
   * on the site can finish while the connector is still starting: the site is watched before
   * the first report has been made, and the stopping is made ready only after it. Left to
   * `stopping`, which is nothing until then, the stop was lost, and the old program ran on with
   * the new one in its place and the site told that it was starting again as it.
   */
  let stopAsked: number | undefined
  const stopWith = (code: number) => {
    if (stopping) stopping(code)
    else stopAsked ??= code
  }

  let confirming = false
  async function confirmAll(): Promise<void> {
    if (confirming) return
    confirming = true
    try {
      await confirmEach()
    } finally {
      confirming = false
    }
    // That a turn ended is told only once the hand-over to its conversation is confirmed, which it may be now
    if (watchedTurns.size) void tellTurns()
  }
  async function confirmEach(): Promise<void> {
    for (const [id, route] of toConfirm) {
      const attempt = claimAttempts.get(id)
      try {
        const done = await call<{ already: boolean } | null>('mutation', api.delivery.handedOff, { id, route, ...byReceipt(attempt) })
        if (recovery.accepted.has(id) || recovery.returning.has(id) || recovery.receipts.has(id))
          await recovery.confirm(id, () => claimAttempts.get(id) === attempt)
        if (claimAttempts.get(id) === attempt) claimAttempts.delete(id)
        if (done) {
          confirmed.add(id)
          if (confirmed.size > 5000) confirmed.delete(confirmed.values().next().value!)
        }
        journal('confirmed', id)
        toConfirm.delete(id)
        hookSeen.delete(id)
        const how = counting.get(id)
        counting.delete(id)
        // Counted once: not when It already had it down as handed over
        if (how && done && !done.already) record('answer.delivered', { path: how.path, after: timeBand(Date.now() - how.at), agent: agentOf(how.harness) })
      } catch (err) {
        // Another machine took it over, or it is gone: either way it is not this one's to confirm
        if (/conflict|not_found/.test(String((err as { code?: string }).code))) {
          try {
            await recovery.confirm(id, () => claimAttempts.get(id) === attempt)
            if (claimAttempts.get(id) === attempt) claimAttempts.delete(id)
          } catch (error) {
            seldom('recovery', `could not keep the delivery receipt (${why(error)}); trying again`)
            continue
          }
          toConfirm.delete(id)
          counting.delete(id)
        }
        // Otherwise it is tried again a second from now, for as long as it takes
        else seldom('confirm', `could not tell It that click ${id} was handed over (${why(err)}); trying again`)
      }
    }
  }
  // What this machine remembers about a click (how often it was tried, that it was set aside)
  // is about the click for one conversation. If its page changes hands, even to another
  // conversation on this machine, it is a fresh click for the new one.
  const tag = (click: Offered) => `${click.id}|${click.session ? keyOf(click.session.harness, click.session.id) : ''}`
  const taken = (click: Offered) =>
    confirmed.has(click.id) || held.has(click.id) || toConfirm.has(click.id) || queueing.has(click.id) || toPark.has(click.id) || parked.has(tag(click))
  /** Tells It to set aside the clicks this machine has given up on, until It has heard. */
  let parking = false
  async function parkAll(): Promise<void> {
    if (parking) return
    parking = true
    try {
      for (const [id, pending] of toPark) {
        const { for: tried, tag: which } = pending
        // A click that is on offer again with its tries used up is held by no taking of this
        // connector's. Where It goes by receipts it is taken first, so that it is set aside by
        // a taking It knows: what is said with no receipt of a click taken with one sets nothing
        // aside. One that cannot be taken is another's by now, or gone, and is not set aside from here.
        if (!pending.attempt && tried && receiptsTaken === true) {
          const got = await claim([id], tried).catch(() => null)
          if (toPark.get(id) !== pending) {
            if (got?.length) await release(id).catch(() => {})
            continue
          }
          if (got === null) continue
          if (!got.length) {
            toPark.delete(id)
            continue
          }
          pending.attempt = claimAttempts.get(id)
        }
        const attempt = pending.attempt ?? claimAttempts.get(id)
        // The backend says whether it is set aside. While another machine holds the click it is
        // not, and it is asked about again. A conversation that took nothing in all its tries
        // has everything else that is waiting for it set aside with this click. Where its
        // conversation was heard from again since the taking that gave up was made, or the
        // click was taken again since, It sets nothing aside and says `again`.
        const done = await call<boolean | 'again'>('mutation', api.delivery.park, {
          id,
          ...byReceipt(attempt),
          ...(tried ? { for: tried, all: true } : {}),
        }).then(
          (set) => (set === 'again' ? ('again' as const) : set !== false),
          (err) => {
            if (/not_found/.test(String((err as { code?: string }).code))) return true
            seldom('park', `could not tell It that click ${id} was set aside (${why(err)}); trying again`)
            return false
          },
        )
        if (!done) continue
        try {
          await retireClaim(id, attempt)
        } catch (err) {
          seldom('recovery', `could not keep the parked delivery receipt (${why(err)}); trying again`)
          continue
        }
        // The conversation was heard from again while It was being told, and what was to be set
        // aside for it is let go of here (`revive`): whatever It answered, the click is not
        // marked as set aside on this machine, and is tried as it is offered
        if (toPark.get(id) !== pending) continue
        toPark.delete(id)
        if (done === 'again') {
          // Not set aside: it waits to be tried afresh, with none of its tries counted against it
          queueTries.delete(which)
          for (const [line, clickId] of [...stalled]) if (clickId === id) stalled.delete(line)
          stalledAt.delete(id)
          journal('released', id)
          continue
        }
        parked.set(which, pending.retry)
        journal('parked', id)
        if (parked.size > 2000) parked.delete(parked.keys().next().value!)
      }
    } finally {
      parking = false
    }
  }

  /** For each conversation, the click that failed and is waiting to be tried again: nothing behind it goes first. */
  const stalled = new Map<string, string>()
  const stalledAt = new Map<string, number>()
  /**
   * A conversation is heard from again: its app is open and its add-on is asking, or a hook of
   * its turn has run. Whatever kept its clicks from being delivered before may well be over,
   * so what this machine remembers of having given up on them is forgotten, and It is asked to
   * give back what was set aside for it. They are then tried like any click that has just come.
   */
  function revive(harness: string, id: string): void {
    const here = follow(keyOf(harness, id))
    const its = (tagged: string) => follow(tagged.slice(tagged.indexOf('|') + 1)) === here
    for (const t of [...parked.keys()]) if (its(t)) parked.delete(t)
    for (const t of [...queueTries.keys()]) if (its(t)) queueTries.delete(t)
    for (const [line, clickId] of [...stalled]) {
      if (follow(keyOf(harness, line)) !== here) continue
      stalled.delete(line)
      stalledAt.delete(clickId)
    }
    // And what this machine had given up on and has not yet told It, or is telling It this
    // moment: the giving up was before the conversation came back. Told to It all the same, it
    // would have the click set aside just as its conversation is there to take it. An asking
    // that is on its way is answered `again` by an It that goes by receipts, and whatever it
    // answers, the click is not marked as set aside here (`parkAll`).
    for (const [clickId, { for: tried }] of [...toPark]) if (tried && follow(keyOf(tried.harness, tried.id)) === here) toPark.delete(clickId)
    // Under its own id, and under each earlier id its pages were made under
    const ids = [id, ...[...aliases].filter(([, to]) => follow(to) === here).map(([from]) => from.slice(from.indexOf(':') + 1))]
    for (const one of new Set(ids)) {
      // Asked anew, in the place of an asking for the same conversation that is still to be made or answered
      toUnpark.delete(keyOf(harness, one))
      toUnpark.set(keyOf(harness, one), { harness, id: one, shown: id, tries: 0, nextAt: 0 })
    }
    while (toUnpark.size > 500) toUnpark.delete(toUnpark.keys().next().value!)
    void unparkAll()
  }
  /**
   * The conversations that are back and that It has yet to be told of, each under one of the ids
   * it is known by. It is told until it has answered: an asking that failed, as one made while
   * It could not be reached, is made again, a second later at first and at most a minute
   * apart, so that what was set aside for the conversation is given back once It is there.
   */
  const toUnpark = new Map<string, { harness: string; id: string; shown: string; tries: number; nextAt: number }>()
  let unparking = false
  async function unparkAll(): Promise<void> {
    if (unparking) return
    unparking = true
    try {
      for (const [key, asked] of toUnpark) {
        if (steady() < asked.nextAt) continue
        const answer = await call<number>('mutation', api.delivery.unpark, { for: { harness: asked.harness, id: asked.id } }).then(
          (given) => ({ given }),
          () => null,
        )
        if (answer === null) {
          asked.tries++
          asked.nextAt = steady() + Math.min(60_000, 1000 * 2 ** Math.min(asked.tries - 1, 6))
          continue
        }
        // Heard from yet again while this was being asked: that later time is told too
        if (toUnpark.get(key) === asked) toUnpark.delete(key)
        const given = typeof answer.given === 'number' ? answer.given : 0
        if (given > 0)
          say(
            `${a(agentOf(asked.harness))} conversation (${short(asked.shown)}) is back: ${given} thing${given === 1 ? '' : 's'} set aside for it ${given === 1 ? 'is' : 'are'} tried again`,
          )
      }
    } finally {
      unparking = false
    }
  }
  /**
   * The person asked, from the click's page, for what was set aside there to be tried again,
   * after the last time this machine gave up on this click, or failed to deliver it: It says when
   * with the click. What this machine remembers of that is forgotten, and the click is tried
   * again as one that has just come, with all its tries, the same pauses between them, and the
   * same rules for when a conversation may be reopened. Each try is noted with the asking it came
   * after, so that the same asking is acted on once, also by a connector that started since: one
   * that remembers nothing has nothing to forget, and notes its own tries from then on.
   */
  function retried(click: Offered): void {
    const asked = click.retriedAt
    if (typeof asked !== 'number') return
    const which = tag(click)
    const aside = parked.get(which)
    const tried = queueTries.get(which)
    const pending = toPark.get(click.id)
    const before = (retry: number | undefined) => retry !== undefined && retry < asked
    if (!before(aside) && !before(tried?.retry) && !(pending?.tag === which && before(pending.retry))) return
    parked.delete(which)
    queueTries.delete(which)
    if (pending?.tag === which) toPark.delete(click.id)
    for (const [line, id] of [...stalled]) if (id === click.id) stalled.delete(line)
    stalledAt.delete(click.id)
    say(`click ${click.id} is tried again, as the person asked`)
  }
  /** The conversations this machine has reopened and that are running now, each with the way to stop it. */
  /**
   * The time by which this machine's holds on clicks are counted: its own clock, forward by
   * however far that clock has been set back since this program started. A hold lasts half a
   * minute by It's clock, and a machine whose own was set back a minute would go on believing
   * in a hold that It gave to another long since. Set forward, as it is when the machine wakes
   * from sleep, the clock counts as it is: that time did pass. It is looked at every second
   * at least, by the turn that routes what is waiting, so that a setting back is seen within one.
   */
  let setBack = 0
  let clockSeen = Date.now()
  const steady = (): number => {
    const now = Date.now()
    // Earlier than when it was last looked at, by more than a moment: the clock was set back by that much
    if (now < clockSeen - 1000) setBack += clockSeen - now
    clockSeen = now
    return now + setBack
  }
  /** When this connector began to listen to add-ons, by the clock that only goes forward: once its note says where it is (`ADDONS_HEARD_MS`). */
  let listeningSince: number | undefined
  /** How long a conversation of this app that is not listening must wait yet before it may be reopened, since the add-ons of open ones may not have found this connector yet. */
  const heardLeft = (harness: string): number =>
    harness === 'codex' ? 0 : listeningSince === undefined ? addonsHeardMs : Math.max(0, listeningSince + addonsHeardMs - performance.now())
  /** When this machine first saw each click that waits for a closed conversation, by the clock that is never set back. */
  const firstSeen = new Map<string, number>()
  /**
   * Hook freshness starts when this connector first sees a click for its current conversation.
   * performance.now() ignores wall-clock corrections, but on Linux and macOS it pauses during
   * sleep, so that time does not age the click here. These observations live only in memory.
   * After a connector restart, pending clicks get a new window when they are offered again.
   */
  const hookSeen = new Map<string, { tag: string; at: number }>()
  const reopenedNow = new Map<string, AbortController>()
  /** Which copies of its app's add-on spoke for each conversation, when each last did, by the clock that only goes forward, and the run of It's own each says that it is. */
  const spokeFor = new Map<string, Map<string, { at: number; run?: string }>>()
  /**
   * Every run this connector has started that has not been answered for yet. A run is answered
   * for once it has ended by itself, or once it was ended and nothing of it is left, or once
   * the ending of it has said that it cannot tell what is left (`carryOn`, `endTree`).
   */
  const runsGoing = new Set<Promise<void>>()
  /** The name each of them has with It, by which It says which run a person stopped. */
  const runNames = new Map<string, string>()
  /** Whether this connector is stopping: what it reopened is then ended with it, and is not taken for something a person stopped. */
  let closing = false
  /**
   * Whether this connector has stopped. Something it began may still be on its way then: a
   * turn it was ending, whose answer comes seconds later. What that then does is written
   * nowhere, since the notes are no longer this connector's to keep: the service may have
   * cleared them for an erase, or another connector may have them by now.
   */
  let over = false
  recovery.onErase = () => {
    lostClaims.clear()
    closing = true
    over = true
    stopping?.(0)
  }
  const journal = (event: string, id: string, more?: Record<string, string>): void => {
    if (!over) journalWrite(event, id, more)
  }
  /**
   * Why this machine and the It it joined do not fit, while they do not: the two speak
   * different versions of how machines talk to It, and what one of them means by a request is
   * not what the other takes it for. Nothing is handed to an agent meanwhile, and nothing is
   * reopened. Everything else goes on: what was left running from before is still ended, this
   * connector can still be stopped, and it goes on by itself once the two fit.
   */
  let unfitting: Problem | null = joined() ? NOT_ASKED : null
  /**
   * The conversations whose reopened turn was cut off when the connector before this one
   * stopped, as that connector wrote them down. Each is told so when it is reopened for the
   * same thing again, once.
   */
  const cutOff = new Set<string>()
  /**
   * Those of them whose turn may have left something running: It could not tell what was left
   * of the run, and the person let go of it with `it runs clear`. Every other turn that was cut
   * off had what it left ended before its conversation could be reopened. In the file such a
   * conversation is written as `{ key, left: 'unknown' }`, and every other by its key alone.
   */
  const mayRun = new Set<string>()
  /**
   * And those It is still to be told of (`tellCut`): each was cut off as It stopped here, and not
   * for a reason of the run's own. As this connector stops they are written with the conversation,
   * as `{ key, untold: true }`, for the one that starts next where this one cannot say it in time.
   */
  const cutUntold = new Set<string>()
  for (const noted of readJson<unknown[]>(cutOffFile()) ?? []) {
    const key = typeof noted === 'string' ? noted : (noted as { key?: unknown } | null)?.key
    if (typeof key !== 'string') continue
    cutOff.add(key)
    if (typeof noted !== 'string' && (noted as { left?: unknown }).left === 'unknown') mayRun.add(key)
    if (typeof noted !== 'string' && (noted as { untold?: unknown }).untold === true) cutUntold.add(key)
  }
  // Each is owed until its conversation has been told, which may be several starts of this
  // connector later: so the list is kept in its file for as long as anything is on it
  /** Whether the notes as they stand are on the disk: where they could not be written, a run's own note is kept in their place. */
  let cutOffKept = true
  const keepCutOff = () => {
    try {
      while (cutOff.size > 200) cutOff.delete(cutOff.values().next().value!)
      // What is said of a turn's leavings goes with the word that it was cut off
      for (const also of [mayRun, cutUntold]) for (const key of also) if (!cutOff.has(key)) also.delete(key)
      if (over) return
      if (cutOff.size)
        writePrivate(
          cutOffFile(),
          [...cutOff].map((key) =>
            mayRun.has(key) || (closing && cutUntold.has(key))
              ? { key, ...(mayRun.has(key) ? { left: 'unknown' } : {}), ...(closing && cutUntold.has(key) ? { untold: true } : {}) }
              : key,
          ),
        )
      else rmSync(cutOffFile(), { force: true })
      cutOffKept = true
    } catch {
      cutOffKept = false
    }
  }
  /**
   * The conversations whose last reopened turn the person stopped from the page. An app that is
   * ended in the middle of a turn writes nothing of that into the conversation, so the agent
   * that is next reopened there would read a turn that simply breaks off, and might carry on
   * with it. It is told once, with what it is next reopened for. That may be after this
   * connector has been started again, so the list is kept in a file: forgotten with a restart,
   * the next reopening told the agent nothing, and it did what the person had stopped.
   */
  const stoppedByPerson = new Set<string>(readJson<string[]>(stoppedFile()) ?? [])
  const pendingStops = new Set<string>()
  const keepStopped = (): boolean => {
    try {
      if (over) return false
      // Keep the latest 200 notices, as before: conversations that are never reopened must
      // not make this file grow for the lifetime of the installation.
      while (stoppedByPerson.size > 200) stoppedByPerson.delete(stoppedByPerson.values().next().value!)
      if (stoppedByPerson.size) writePrivate(stoppedFile(), [...stoppedByPerson])
      else rmSync(stoppedFile(), { force: true })
      pendingStops.clear()
      return true
    } catch {
      return false
    }
  }
  // A connector that died, where one that is stopped ends what it reopened, left its reopened
  // conversations running with nobody to stop them, and It offering the same click again
  // beside them. Each is ended now, with what it had started, before anything is handed out:
  // the process it was is known by its number and by when it began, so that no other process
  // that has since been given the number is touched. Its conversation is told, the next time
  // it is reopened, that its turn was cut off.
  /**
   * A run this connector or one before it noted. `workspace` and `click` are a run begun for a
   * workspace (`runStart`): the workspace's id and the start it was begun for. Such a run's key is
   * its conversation's where It chose the conversation's id (Claude Code's), and otherwise the app's
   * name and the workspace's id, since the conversation is not known when the run is noted.
   */
  type Run = {
    pid: number
    since: string
    boot?: string
    told?: number
    unsure?: true
    stopped?: true
    run?: string
    cgroup?: string
    workspace?: string
    click?: string
  }
  /** The workspaces' runs from before this connector that were found cut off and ended, whose ending It is still to be told (`sendStartEnds`). */
  const startsCut: { key: string; harness: string; run: string; click?: string }[] = []
  const startCutOff = (key: string, harness: string, run: string, click?: string) => void startsCut.push({ key, harness, run, ...(click ? { click } : {}) })
  /** Whether a run's key names the workspace it was begun for, and no conversation. */
  const unboundRun = (key: string, run: Run): boolean => run.workspace !== undefined && key.slice(key.indexOf(':') + 1) === run.workspace
  /** The note of runs from before could not be read, as this connector found when it started: it reopens nothing, whatever became of the file since. */
  let unread = false
  /** And it could not be moved aside either, so it is still where the note of runs is written. */
  let unreadWhereItWas = false
  /**
   * When this It began and ended each of its last runs of each Claude Code conversation, by the
   * conversation's id: a turn Claude Code wrote down in that time may be one It's run started,
   * and says nothing of the mode anyone chose (see `claudeModeOf`). Kept in a file across a
   * restart. Null where the file is there and could not be read: every turn of the command for
   * running without a window is then taken for one that may be It's.
   */
  const claudeRuns: Map<string, [number, number | null][]> | null = (() => {
    if (!existsSync(claudeRunsFile())) return new Map()
    const kept = readJson<unknown>(claudeRunsFile())
    const well =
      kept !== null &&
      typeof kept === 'object' &&
      !Array.isArray(kept) &&
      Object.values(kept).every(
        (runs) =>
          Array.isArray(runs) &&
          runs.every((r) => Array.isArray(r) && r.length === 2 && typeof r[0] === 'number' && (r[1] === null || typeof r[1] === 'number')),
      )
    if (!well) {
      say(
        'the note of when It ran each Claude Code conversation could not be read; a turn begun with Claude Code’s command for running without a window is taken for one It may have run',
      )
      return null
    }
    // A run whose end was never written down was left by a connector that stopped in the middle
    // of it, and is taken to go on until It has made sure that nothing of it is left (`endClaudeRuns`)
    return new Map(Object.entries(kept as Record<string, [number, number | null][]>))
  })()
  /** Writes that note down, as it stands: the last twenty runs of each of the last three hundred conversations. */
  /**
   * Writes that note down, as it stands, and says whether it was written. It is kept small without
   * ever letting a turn of one of It's runs count as anyone's choice: the oldest two runs of a
   * conversation with more than twenty are kept as one, from the first one's beginning to the
   * second one's end, and a conversation let go of where there are more than three hundred leaves
   * its last end behind under `*`, before which every turn written down as `sdk-cli` is taken
   * for one that may be It's, in every conversation.
   */
  const keepClaudeRuns = (): boolean => {
    if (!claudeRuns || over) return true
    try {
      trimClaudeRuns(claudeRuns)
      if (claudeRuns.size) writePrivate(claudeRunsFile(), Object.fromEntries(claudeRuns))
      else rmSync(claudeRunsFile(), { force: true })
      return true
    } catch (err) {
      seldom('claude-runs', `the note of when It ran each Claude Code conversation could not be written (${(err as NodeJS.ErrnoException).code ?? 'error'})`)
      return false
    }
  }
  /**
   * Notes that nothing is left of the runs of a conversation that a connector before this one
   * left, as a look at them has made sure or the person has said with `it runs clear`: each
   * that had no end is given this moment as its end, and the note is written down.
   */
  const endClaudeRuns = (key: string) => {
    if (!key.startsWith('claude-code:') || !claudeRuns) return
    const runs = claudeRuns.get(key.slice('claude-code:'.length))
    if (!runs?.some(([, to]) => to === null)) return
    const now = Date.now()
    for (const run of runs) if (run[1] === null) run[1] = now
    keepClaudeRuns()
  }
  /**
   * Ends each run with no end of a conversation that the note of runs from before does not
   * name, as one is where a connector stopped after it noted the run's beginning here and before
   * it noted the run itself: there is no run of it from before to make sure of. Looked at once,
   * after the runs from before are noted as held (`unsettled`); never while the note of runs
   * could not be read, which says nothing of which conversations ran.
   */
  const endUnnotedClaudeRuns = () => {
    if (!claudeRuns || unread) return
    for (const [id, runs] of claudeRuns)
      if (id !== '*' && runs.some(([, to]) => to === null) && !unsettled.has(`claude-code:${id}`)) endClaudeRuns(`claude-code:${id}`)
  }
  const running = new Map<string, Run>()
  /**
   * The runs from before this connector started that could not be checked on, or could not be
   * ended: each is still noted, is looked at again when its conversation is next to be
   * reopened, and until it is known to be gone that conversation is reopened for nothing.
   */
  const unsettled = new Map<string, Run>()
  /** Writes down which runs there are. `must` is for a run that is about to be given something to do: not written down, it is not to run. */
  const keepRuns = (must = false) => {
    // A note that could be neither read nor moved aside is left exactly as it is: it is the
    // only word there is of what was running, and nothing is written over it
    if (unreadWhereItWas) {
      if (must) throw new Error('the note of runs cannot be written while the one from before stands unread')
      return
    }
    try {
      const all = { ...Object.fromEntries(unsettled), ...Object.fromEntries(running) }
      if (over) {
        if (must) throw new Error('this connector has stopped')
        return
      }
      if (Object.keys(all).length) writePrivate(runsFile(), all)
      else rmSync(runsFile(), { force: true })
    } catch (err) {
      if (must) throw err
    }
  }
  /**
   * Ends a run that was noted before this connector started. True once nothing of it is left.
   * Its conversation is owed the word that its turn was cut off either way: a run that was
   * noted and never said to be over did not end as a turn ends, whether it was still there to
   * be ended now or went with the machine being started again.
   */
  const settling = new Map<string, { was: Run; task: Promise<boolean> }>()
  const settleOld = (key: string, was: Run): Promise<boolean> => {
    const pending = settling.get(key)
    // What is being settled already is that run's answer. Another note of the conversation's,
    // which came to be held meanwhile, is not settled by it: it is still held, and looked at again
    if (pending) return pending.was === was ? pending.task : pending.task.then(() => false)
    const task = settleRun(key, was).finally(() => settling.delete(key))
    settling.set(key, { was, task })
    return task
  }
  const settleRun = async (key: string, was: Run): Promise<boolean> => {
    const colon = key.indexOf(':')
    if (was.stopped) {
      stoppedByPerson.add(key)
      pendingStops.add(key)
      keepStopped()
    }
    // Older records have no conservative marker. Save one before recovery sends any signal,
    // or leave the process and its record alone until the disk can keep that evidence.
    if (!was.unsure) {
      unsettled.set(key, { ...was, unsure: true })
      try {
        keepRuns(true)
      } catch {
        unsettled.set(key, was)
        return false
      }
    }
    // The note being settled, as it stands now. Whatever becomes of the conversation's note while
    // the run is looked at (let go of with `it runs clear`, and another run's held in its place)
    // is not this one's to change
    const held = unsettled.get(key)
    // A run begun for a workspace whose conversation was not known is found by the workspace's id
    const unbound = unboundRun(key, was)
    const became = await endTree(was.pid, was.since, {
      harness: key.slice(0, colon),
      ...(unbound ? { workspace: was.workspace } : { session: key.slice(colon + 1) }),
      boot: was.boot,
      told: was.told,
      run: was.run,
      ...(was.cgroup ? { cgroup: was.cgroup } : {}),
    }).catch(() => 'unknown' as const)
    if (became === 'unknown' || unsettled.get(key) !== held) return false
    // An older uncertain record may have no run mark. With its leader gone, there is then
    // nothing by which to find a detached child missed before. Only a known reboot or the
    // person's explicit clearance can settle that record.
    if (was.unsure && !was.run && !fromAnotherStart(was.boot)) return false
    // The saved uncertainty makes recovery inspect the run again. Once that inspection has
    // accounted for its marked processes, a connector crash alone is no reason to hold it.
    const { unsure: _unsure, ...settled } = held ?? was
    unsettled.set(key, settled)
    was = settled
    if (became === 'ended')
      say(`${a(key.slice(0, colon))} conversation (${short(key)}) was still running from before this started, with nothing looking after it, and was ended`)
    // The word that its turn was cut off is written down before the note of the run is let go
    // of. Where it cannot be (a disk that is full), the note of the run stays and the
    // conversation stays held: let go of, nothing would be left to say that a turn was cut off
    if (was.stopped) {
      if (pendingStops.has(key)) return false
      if (cutOff.delete(key)) keepCutOff()
    } else if (!unbound) {
      cutOff.add(key)
      cutUntold.add(key)
      // Nothing of the run is left, as this look has made sure: where a clear of it had already
      // written down that something may still be running, and was cut short before it let go of
      // the run's note, that word no longer holds
      mayRun.delete(key)
      keepCutOff()
      if (!cutOffKept) return false
    }
    if (over) return false
    unsettled.delete(key)
    endClaudeRuns(key)
    // A workspace's run that was cut off with the connector that ran it is over, and It is told so,
    // as of a run that ended: its conversation, where it has one, is reopened for what is typed to
    // it next, told that its turn was cut off
    if (was.workspace && was.run) startCutOff(was.workspace, key.slice(0, colon), was.run, was.click)
    // What was set aside for it while it was held is tried again
    revive(key.slice(0, colon), key.slice(colon + 1))
    return true
  }
  /**
   * The note of runs from before could not be read, and was kept aside as it was. Which
   * conversations were running is then not known, so none is reopened until a person has seen
   * to it and taken the file away: reopened for the same thing, an agent might work beside
   * one that is still at it.
   */
  const unreadRuns = () => `${runsFile()}.unreadable`
  const UNREAD =
    'It could not read its own note of which conversations were running when it last stopped, so it reopens none until that is seen to: check that no agent It started is still running on this machine, and then run `it runs clear` there'
  {
    let noted: Record<string, Run> = {}
    if (existsSync(runsFile()))
      try {
        const read: unknown = JSON.parse(readFileSync(runsFile(), 'utf8'))
        // All of it, or none: a note with one line that cannot be read says nothing sure about the others
        if (!read || typeof read !== 'object' || Array.isArray(read)) throw new Error('not a note of runs')
        for (const [key, was] of Object.entries(read as Record<string, { pid?: unknown; since?: unknown; boot?: unknown }>)) {
          if (!key.includes(':') || typeof was?.pid !== 'number' || typeof was.since !== 'string') throw new Error('not a note of runs')
          noted[key] = {
            pid: was.pid,
            since: was.since,
            ...(typeof was.boot === 'string' ? { boot: was.boot } : {}),
            ...(typeof (was as { told?: unknown }).told === 'number' ? { told: (was as { told: number }).told } : {}),
            ...((was as { unsure?: unknown }).unsure === true ? { unsure: true as const } : {}),
            ...((was as { stopped?: unknown }).stopped === true ? { stopped: true as const } : {}),
            ...(typeof (was as { run?: unknown }).run === 'string' ? { run: (was as { run: string }).run } : {}),
            ...(typeof (was as { cgroup?: unknown }).cgroup === 'string' ? { cgroup: (was as { cgroup: string }).cgroup } : {}),
            ...(isWorkspaceId((was as { workspace?: unknown }).workspace) ? { workspace: (was as { workspace: string }).workspace } : {}),
            ...(typeof (was as { click?: unknown }).click === 'string' ? { click: (was as { click: string }).click } : {}),
          }
        }
      } catch {
        noted = {}
        unread = true
        try {
          // Never over one that was kept aside before and has not been seen to
          if (existsSync(unreadRuns())) throw new Error('one is kept aside already')
          renameSync(runsFile(), unreadRuns())
        } catch {
          unreadWhereItWas = true
        }
      }
    // Said once as it starts, where it is so: everything else about reopening looks ready
    if (!listsProcesses()) say(NO_PS.replace(/^This machine/, 'this machine'))
    if (existsSync(unreadRuns())) unread = true
    if (unread)
      say(`${UNREAD.replace(/^It could/, 'it could')} (the note is kept as ${unreadWhereItWas ? 'runs.json' : 'runs.json.unreadable'} in It’s folder)`)
    // Every old run must be in the next durable copy before the first one is ended.
    for (const [key, run] of Object.entries(noted)) unsettled.set(key, run)
    endUnnotedClaudeRuns()
    for (const [key, run] of Object.entries(noted)) {
      if (!(await settleOld(key, run)))
        say(
          `${a(key.slice(0, key.indexOf(':')))} conversation (${short(key)}) may still be running from before this started, and could not be checked on or ended: it is reopened for nothing until it can be, or until \`it runs clear\` says nothing of it is running`,
        )
    }
    keepRuns()
  }
  /** Preserve both the local notice and the backend Stop until one durable copy carries it. */
  const rememberStopped = (key: string) => {
    stoppedByPerson.add(key)
    pendingStops.add(key)
    keepStopped()
    for (const run of [running.get(key), unsettled.get(key)]) if (run) run.stopped = true
    keepRuns()
  }
  const pendingEnds = new Map<string, { for: { harness: string; id: string }; run?: string; ok?: true }>()
  let finishing = false
  const finishRuns = async () => {
    if (finishing || over) return
    finishing = true
    try {
      if (pendingStops.size) keepStopped()
      for (const [key, ended] of pendingEnds) {
        if (over || reopenedNow.has(key) || pendingStops.has(key)) continue
        const held = unsettled.get(key)
        // A completed process tree held only for an unsaved notice can be released once the
        // disk works again. Process uncertainty is checked before the next reopening.
        if (held && !held.unsure && (await settleOld(key, held))) keepRuns()
        if (over) continue
        // Still held, it is still said to be running for as long as its agent may be. Once the
        // agent's own process is known to be gone, it is not: left so, the page said "Working"
        // or "Stopping" for as long as the hold lasted, with no word of why, and hid why each
        // later click waited. Said to be over, the page says that instead.
        const still = unsettled.get(key)
        if (still) {
          const now = pendingStops.has(key) ? null : processes([still.pid])
          // (Another process that has its number by now is not the agent. On Windows nothing is asked
          // by number, and a note that told a process's start another way cannot be compared: both stay as they were)
          if (now === null || still.told !== SINCE_TOLD || now.get(still.pid) === still.since) continue
        }
        await call<{ stopped?: boolean } | null>('mutation', api.machines.runEnded, ended).then(
          (said) => {
            if (pendingEnds.get(key) === ended) pendingEnds.delete(key)
            // A person stopped it just before It was told it was over, and the word of that went
            // with it: its conversation is told it was stopped, as it would have been on hearing it
            if (said?.stopped && !reopenedNow.has(key)) {
              rememberStopped(key)
              if (!pendingStops.has(key) && cutOff.delete(key)) keepCutOff()
            }
          },
          () => {},
        )
      }
    } finally {
      finishing = false
    }
  }
  /**
   * Looks again, once a minute, at each run that is held because what was left of it could not be
   * checked on or ended, and lets go of it once nothing of it is left: what kept it held, such as
   * a program of the run's that could not be read, may have ended since. Without this a run was
   * looked at again only when its conversation was next to be reopened.
   */
  let heldLookedAt = Date.now()
  let lookingAtHeld = false
  const lookAtHeld = async () => {
    if (lookingAtHeld || over || closing || Date.now() - heldLookedAt < HELD_LOOKED_AT_MS) return
    heldLookedAt = Date.now()
    lookingAtHeld = true
    try {
      for (const [key, run] of [...unsettled]) {
        if (over || closing || reopenedNow.has(key) || !run.unsure || unsettled.get(key) !== run) continue
        if (await settleOld(key, run).catch(() => false)) keepRuns()
      }
    } finally {
      lookingAtHeld = false
    }
  }
  /**
   * The hand-overs whose reopened turn is being ended because this machine's hold on what it
   * was reopened for was lost: It was out of reach for as long as a hold lasts, and may have
   * given the click to another machine by now. A run that went on would act on it a second
   * time beside whoever has it. And those whose turn is ended because a person had the conversation
   * open all along (`giveWay`), for the same reason. Each is noted by the hand-over's own mark, and by nothing a
   * second hand-over of the same conversation shares with it: noted by the conversation, one
   * hand-over's note was read, and let go of, by another's.
   */
  const lostHold = new Set<object>()
  /** When the app was started for each conversation that is being reopened now, by both clocks. */
  const runBegan = new Map<string, { at: number; wall: number }>()
  /** The reopened runs that have taken a further click since: that one is handed over, and goes back to nobody. */
  const tookMore = new Set<string>()
  /**
   * The conversations whose reopened run is being ended to give way to a window (`giveWay`). Until
   * everything the run had is offered again (`ids`, once it is known), nobody is given a click of
   * theirs: neither the run, which is ending, nor the window, which would have a later click first.
   */
  const yielding = new Map<string, { ids?: Set<string>; until: number }>()
  /** The hand-over whose run each reopened conversation's is, by its own mark. */
  const handing = new Map<string, object>()
  /** The run of each conversation that a person stopped, by its name with It: by this a run that is ending is told to be ending for that reason. */
  const stoppedRun = new Map<string, string>()
  /** The conversations whose hold was lost while their run was still being got ready: it is not started. */
  const lostBefore = new Set<string>()
  /** When each conversation this machine reopened last ended. */
  const ranUntil = new Map<string, number>()
  /**
   * A window says that it has a conversation open that It is reopening just now, and since when. Where
   * it came to the conversation before the run began, a person had it open all along, and the window
   * had only said nothing for a while, as on a very busy computer or in a program that was stopped:
   * the run is a second one beside it. The run is ended, with all it started, as one whose hold was
   * lost is: what it was reopened for goes back, and to that window, which is told that some of it
   * may be done.
   *
   * Only where that is certain. A window that came to the conversation after the run began, by
   * opening it or by going back to it from another, ends nothing: the run was right, and the person
   * may well be watching it. It has to be so by the clock that only goes forward and by the clock of
   * the day: one goes on or stands still while a computer sleeps, by the system, and the other can
   * be set. An add-on from before it said so ends nothing, and nor does a run of It's own that
   * speaks. And a run that has taken a further click goes on, since that click would be lost.
   */
  const giveWay = (spoke: string, there: There): void => {
    if (there.run !== '') return
    for (const [key, began] of runBegan) {
      if (follow(key) !== spoke || tookMore.has(key) || there.ms <= performance.now() - began.at || there.at >= began.wall) continue
      const run = reopenedNow.get(key)
      const whose = handing.get(key)
      if (!run || !whose || lostHold.has(whose)) continue
      lostHold.add(whose)
      // Not without end: what comes back sets an end of its own, but under the id the conversation
      // has by then, and it may have carried on under a new one (`/clear`) while the run was ending
      yielding.set(spoke, { until: performance.now() + 15_000 })
      say(
        `${a(key.slice(0, key.indexOf(':')))} conversation (${short(spoke.slice(spoke.indexOf(':') + 1))}) is open after all, in a window that had said nothing for a while: its reopened run is ended`,
      )
      run.abort(AT_ONCE)
    }
  }
  /**
   * A copy of an app's add-on speaks for a conversation, by asking for its clicks or by a request it
   * has held open for it (`speaksFor`): a run of It's own that goes on beside a window gives way to
   * it, and once such a run is over it is known who else was there (`runOver`).
   */
  const spokeNow = (key: string, copy: string, there: There | undefined): void => {
    const spoke = follow(key)
    if (!spokeFor.has(spoke)) spokeFor.set(spoke, new Map())
    const copies = spokeFor.get(spoke)!
    if (there) giveWay(spoke, there)
    const run = there?.run ?? copies.get(copy)?.run
    copies.delete(copy)
    copies.set(copy, { at: performance.now(), ...(run !== undefined ? { run } : {}) })
    if (copies.size > 50) copies.delete(copies.keys().next().value!)
  }
  /** Whether nobody is given a click of a conversation for now, since a run of it is giving way: over once all that the run had is offered again, or has not been for some seconds. */
  const isYielding = (key: string): boolean => {
    const its = yielding.get(key)
    if (!its) return false
    if (performance.now() < its.until && !(its.ids && [...its.ids].every((id) => inbox.some((c) => c.id === id)))) return true
    yielding.delete(key)
    return false
  }
  /**
   * A run of It's own is over, one that was reopened or one that was started from the site, and
   * its conversation is closed again from this moment. While it ran, the add-on inside it asked
   * for its clicks, and for a while after an add-on last asked, its conversation counts as
   * listening and its app as open: left so, the next thing the person did would be kept for an
   * add-on that is gone, and they would wait for nothing. What was being kept for it goes back
   * now.
   *
   * Not where a person has the conversation open as well. An add-on says which run of It's own it
   * is, and one that is not this run's is a window: it is not taken for gone, however silent it is
   * now, and what is kept for the conversation stays. An add-on from before it said so may be
   * either: a single one that was first heard from since the run began is taken for the run's, and
   * where there are two, neither is. And where
   * It could not make sure that nothing of the run is left (`unsure`), its add-on may still be
   * there, and goes on holding back what it holds back.
   */
  const runOver = (key: string, began: { at: number; wall: number; run: string }, how: { stopped: boolean; unsure: boolean }): void => {
    const harness = key.slice(0, key.indexOf(':'))
    // Under the id it has by now as well, where it carried on under another while it ran
    const keys = new Set([key, follow(key)])
    const heard = new Map([...keys].flatMap((k) => [...(spokeFor.get(k) ?? [])].filter(([, said]) => said.at >= began.at)))
    const others = [...heard].filter(([, said]) => said.run !== began.run)
    const taken = others.length === 1 && heard.size === 1 && others[0]![1].run === undefined && (how.unsure || runtimes.over(harness, others[0]![0], began))
    const alone = others.length === 0 || taken
    if (!how.unsure) for (const [copy, said] of heard) if (said.run === began.run) runtimes.ended(harness, copy)
    for (const k of keys) {
      // Who holds the conversation is looked at again now that this run has gone. What was found
      // while it held the conversation is over: taken for some other Codex that has it open, it
      // would send what was done in the run's last seconds into Codex's queue, where nothing reads it.
      if (harness === 'codex') codexHold(k, true)
      if (ranUntil.size > 500) ranUntil.delete(ranUntil.keys().next().value!)
      ranUntil.set(k, Date.now())
      spokeFor.delete(k)
      if (alone) sessions.delete(k)
      for (const [id, h] of held) {
        if (h.key !== k) continue
        // What this machine was keeping for the run's own add-on is not kept on after a stop, or it
        // would be handed to the add-on of the next reopening. What the add-on was given is over
        // with the run. The rest goes back, and It gives to nobody what the stop took, and to the
        // next reopening what was done after it.
        if (how.stopped && h.served) {
          held.delete(id)
          journal('stopped', id)
        } else if ((how.stopped || alone) && !h.served) {
          held.delete(id)
          journal('released', id)
          void release(id)
            .catch(() => {})
            .then(() => route())
        }
        // What stays is a window's: it does not wait for the run's own add-on to come for what that one was told of
        else if (h.with && heard.get(String(h.with.instance))?.run === began.run) h.with = undefined
      }
    }
    // Looked at again once an add-on that is still there would have been heard from
    soon(GONE_MS + 10)
  }
  /** Clicks that went with an earlier click of their conversation, in the same message: each is done with when its own turn in line comes. */
  const rode = new Set<string>()
  const budgets = new Map<string, { all: Budget; unattended: Budget }>()
  const machineBudget = new Budget(WAKE_RATE_MACHINE.most, WAKE_RATE_MACHINE.everyMs)
  /**
   * Whether a conversation may be reopened now, for clicks that someone was at the page for or
   * was not. With `use`, one reopening is counted. Where there is no room the clicks wait, and
   * go together with the next reopening: nothing is lost for it.
   */
  function room(key: string, attended: boolean, use = false): boolean {
    let b = budgets.get(key)
    if (!b) {
      if (budgets.size > 500) budgets.delete(budgets.keys().next().value!)
      b = { all: new Budget(WAKE_RATE.most, WAKE_RATE.everyMs), unattended: new Budget(WAKE_RATE_UNATTENDED.most, WAKE_RATE_UNATTENDED.everyMs) }
      budgets.set(key, b)
    }
    const now = Date.now()
    if (!machineBudget.has(now) || !b.all.has(now) || (!attended && !b.unattended.has(now))) {
      seldom(
        `rate:${key}`,
        `${a(key.slice(0, key.indexOf(':')))} conversation (${short(key)}) has been reopened as often as it may be for now; what was done waits and goes with the next reopening`,
      )
      return false
    }
    if (use) {
      machineBudget.take(now)
      b.all.take(now)
      if (!attended) b.unattended.take(now)
    }
    return true
  }
  /** Gives back the reopening `room` counted, for one that was not started after all. */
  function unroom(key: string, attended: boolean): void {
    const now = Date.now()
    machineBudget.giveBack(now)
    const b = budgets.get(key)
    if (!b) return
    b.all.giveBack(now)
    if (!attended) b.unattended.giveBack(now)
  }
  /**
   * Runs an app's own command that carries a conversation on, in the folder the conversation
   * was held in, and says so to It for as long as it runs, so that the person sees it and can
   * stop it. Null when it ran, STOPPED when they stopped it, and otherwise why it did not run.
   */
  /** The last line a reopened app printed where it ended badly, by conversation, until its next reopening. */
  const saidLast = new Map<string, string>()
  /** It's runs of a Claude Code conversation, as `claudeModeOf` takes them. */
  const claudeRunsOf = (id: string): ClaudeRuns | null => (claudeRuns ? [...(claudeRuns.get(id) ?? []), ...(claudeRuns.get('*') ?? [])] : null)
  /**
   * The permission modes Claude Code lately started a reopened run in another mode when asked
   * for, and when, for each folder of Claude Code's settings: for an hour after, a run with the
   * same settings is asked for a lesser one (see `claudeReopening`). Another profile may offer
   * what this one does not, and so may another model of Auto, which is noted by `model`: that of a
   * start, by its name or as none chosen, and none for a reopening, whose conversation's model It does
   * not know, so that what was seen of either is never said of the other. Every other mode is
   * refused by who runs Claude Code or by its settings, whichever model it runs.
   */
  const claudeRefused = new Map<string, number>()
  const refusedKey = (folder: string, mode: string, model = '') => `${folder}\0${mode === 'auto' ? model : ''}\0${mode}`
  const refusedNow = (folder: string, model?: string): Set<string> => {
    for (const [key, at] of claudeRefused) if (Date.now() - at > 60 * 60_000) claudeRefused.delete(key)
    return new Set(startModes('claude-code').flatMap(({ id }) => (claudeRefused.has(refusedKey(folder, id, model)) ? [id] : [])))
  }
  // What a reopened app printed is kept in a file only while it runs, and on Windows how its run
  // went, as its keeper says it, beside that. One that was left by a connector that was ended in
  // the middle of a run goes now.
  try {
    for (const name of readdirSync(inHome('logs')))
      if (/^reopened-\d+-\d+(?:\.txt|-[0-9a-f-]{36}\.kept)$/.test(name)) rmSync(inHome('logs', name), { force: true })
  } catch {}
  async function carry(
    session: { harness: string; id: string },
    text: string,
    wanted: () => boolean = () => true,
    /** The clicks it is reopened for, which It looks at once more as it is told that the run begins. */
    ids: string[] = [],
    /** The mark of the hand-over this is for, by which it is told whether that hand-over's hold was lost. */
    owner: object = {},
  ): Promise<string | null> {
    const key = follow(keyOf(session.harness, session.id))
    // A conversation that was cleared carries on under another id, and it is that one which is carried on
    const now = { harness: session.harness, id: key.slice(key.indexOf(':') + 1) }
    const cwd = conversationFolder(now) ?? conversationFolder(session)
    if (runtimes.blocksWake(now.harness))
      return (
        runtimes.wakeHeld(now.harness) ?? 'an open app cannot confirm which idle conversations it holds; send a message in the conversation to start listening'
      )
    if (!cwd) return 'the folder its conversation was held in is not known on this machine, or is gone'
    // With what the person's shell gives a program, where this is the background service: an
    // app that takes its key from there cannot be reopened without it
    await shellLearned()
    const env = profileEnvironment(now.harness, conversationProfile(now) ?? conversationProfile(session), harnessEnv())
    if (typeof env === 'string') return env
    // In the mode chosen for it under Machines, as far as this app here can be: for Codex, without
    // its reviewer where this Codex may not have one
    const codexVersion = found.find((h) => h.id === 'codex')?.version
    let chosen = wakeModeFor(now.harness)
    const runIn = (mode: string | null) => (now.harness === 'codex' && mode !== null ? codexMode(codexVersion, mode) : { mode, unreviewed: false })
    const carryingWith = (mode: string | null) =>
      carrying(now.harness, now.id, text, {
        codex: codexIn(env),
        ...(mode !== null ? { wakeMode: mode } : {}),
        // On Windows an app is started by where its program is, which its name alone does not say there
        ...(process.platform === 'win32' && now.harness !== 'codex'
          ? { start: windowsProgram(PROGRAM[now.harness] ?? now.harness, env.PATH ?? env.Path ?? '', existsSync, (f) => readFileSync(f, 'utf8')) }
          : {}),
        itHome: home(),
        // The mode the conversation was last in, and where `it` is installed
        mode:
          now.harness === 'claude-code'
            ? (claudeModeOf(now.id, cwd, claudeFolder(env), claudeRunsOf(now.id)) ?? claudeModeOf(session.id, cwd, claudeFolder(env), claudeRunsOf(session.id)))
            : null,
        // Which modes this Claude Code would not give lately, and whether it refuses Bypass Permissions here
        ...(now.harness === 'claude-code'
          ? { refused: refusedNow(`${claudeFolder(env)}\0${cwd}`), root: process.platform !== 'win32' && claudeRefusesRoot(env, process.getuid?.()) }
          : {}),
        itAt: [
          ...new Set([path.join(home(), 'bin', process.platform === 'win32' ? 'it.exe' : 'it'), process.execPath].filter((p) => /[\\/]it(\.exe)?$/.test(p))),
        ],
      })
    let runMode = runIn(chosen)
    let how = carryingWith(runMode.mode)
    if (typeof how === 'string') return how
    if (reopenedNow.has(key)) return 'it is being reopened already'
    // This connector is running it for its workspace: what was done waits for that run's add-on, or for the run's end
    if (startedRunOn(key)) return NOT_STARTED
    // This connector is stopping, or does not fit the It it joined: nothing is started
    if (closing || unfitting) return NOT_STARTED
    // Which conversations were running when It last stopped is not known: none is reopened
    if (unread || existsSync(unreadRuns())) return UNREAD
    // A run of it from before this connector started may still be there
    // (Seen to once, before this turn's message was written: not again here, where settling
    // it would make a note that the message could no longer carry)
    if (unsettled.has(key) || pendingStops.has(key))
      return `a turn of it from before may still be running on its machine, and could not be checked on or ended. It is reopened once nothing of that turn is left, which It looks for every minute. To reopen it sooner, look that nothing of it runs there, then run \`it runs clear\` there${listsProcesses() ? '' : `. ${NO_PS}`}`
    if (closing || unfitting) return NOT_STARTED
    const stop = new AbortController()
    reopenedNow.set(key, stop)
    // This run's own name with It, so that the ending of the run before it, told late, does not take this one's place away
    const runId = randomUUID()
    runNames.set(key, runId)
    let ended: string | null = 'it did not end'
    /** The conversation as the log named it when it said it was being reopened, so that how that ended is said too. */
    let begun: string | undefined
    /** When the app was last started for this, by both clocks: nothing where it never was. */
    let ran: { at: number; wall: number; run: string } | undefined
    /** Whether a person stopped it, and it was not ended for this connector's own reasons. */
    let stoppedByThem = false
    try {
      // It is told first, and nothing is started where it could not be told: it is by that
      // word that the page says the agent is working, and offers to stop it
      let saidMode = undefined as string | undefined
      const told = await call<{ stopped?: boolean; off?: boolean; mode?: string } | null>('mutation', api.machines.runBegan, {
        for: session,
        run: runId,
        ids,
        // The apps this It reopens in the mode chosen for them
        modes: MODES_KNOWN,
      }).then(
        // Stopped meanwhile, or reopening switched off since this machine last heard: either way nothing is started
        (said) => {
          saidMode = said?.mode
          return said?.stopped || said?.off ? ('stopped' as const) : true
        },
        () => false,
      )
      if (!told) {
        ended = 'It could not be told that the conversation was being reopened, so it was not'
        return ended
      }
      // The person stopped the conversation while this was being got ready, and what it was
      // to be reopened for went with the stop: nothing is started for it
      if (told === 'stopped') {
        ended = NOT_STARTED
        return ended
      }
      // Written down as it is about to begin and, however it ends, as it ends, by a shortened id, a
      // count and a fixed word: a reopening that worked otherwise left no line at all, and could not be told from none
      begun = `${a(agentOf(now.harness))} conversation (${short(now.id)})`
      say(`${begun} is being reopened for ${ids.length} click${ids.length === 1 ? '' : 's'}`)
      // Everything that could have changed while this was being got ready is looked at once
      // more, at the last moment before anything runs: the connector stopping, the machine
      // ceasing to fit, the hold on what it is reopened for being lost, and the person
      // switching reopening off or disconnecting the app
      // And the person opening the conversation themselves: its own add-on is asking by now,
      // and is given the click in the open app, where another turn begun beside it would cross it
      const open = sessions.get(key)
      if (
        closing ||
        unfitting ||
        runtimes.blocksWake(now.harness) ||
        lostBefore.delete(key) ||
        !wanted() ||
        (open !== undefined && Date.now() - open.seen < LIVE_MS)
      ) {
        ended = NOT_STARTED
        return ended
      }
      // The mode as It has it now, where the person chose another a moment ago, before this machine
      // heard of it: what they chose last is what this run is in
      // (Read as this It reads a mode: one a newer It names that this one does not know is the one that allows least)
      if (saidMode !== undefined && saidMode !== chosen) {
        chosen = wakeModeOf([{ harness: now.harness, mode: saidMode }], now.harness)
        runMode = runIn(chosen)
        const again = carryingWith(runMode.mode)
        if (typeof again === 'string') {
          ended = again
          return ended
        }
        how = again
      }
      // Said on the page beside the run, where it is not run in the mode the person chose, by a code
      // and the modes' names: the page says it in It's words (`wakeNoteText`)
      const noted = (why: 'refused' | 'unreviewed' | 'raised', mode: string, instead: string) =>
        call('mutation', api.machines.runNoted, { for: session, run: runId, why, mode, instead }).catch(() => {})
      // For Claude Code, where the mode it is started in is less than chosen, as It knows before it starts: said
      // before it starts, and waited for, so that nothing said once Claude Code has written down its mode comes before it
      if (how.note?.why === 'refused') await noted(how.note.why, how.note.mode, how.note.instead)
      if (runMode.unreviewed && chosen) void noted('unreviewed', chosen, runMode.mode ?? '')
      // Codex saying, as it starts, that its administrator's requirements put a value of their own in
      // place of one It gave, which may allow more than was chosen: the run is ended there
      const noticed = now.harness === 'codex' ? (printed: string) => (CODEX_CHANGED_SAID.test(printed) ? CODEX_MODE_REFUSED : undefined) : undefined
      saidLast.delete(key)
      // Whether an attempt ended without the system saying that all of it was gone: nothing more is started beside it
      let uncertain = false
      const reopen = (how: Carrying) => {
        ran = { at: performance.now(), wall: Date.now(), run: runId }
        runBegan.set(key, ran)
        const run = carryOn(
          how,
          cwd,
          { harness: now.harness, session: now.id, run: runId },
          {
            env,
            ...(noticed ? { noticed } : {}),
            signal: stop.signal,
            // Ended without the system saying what of it was left: it stays noted, and is looked at again before its conversation is next reopened
            unsure: () => {
              uncertain = true
              const run = running.get(key)
              if (run) unsettled.set(key, { ...run, unsure: true })
            },
            // Ended because its fifteen minutes were over, in the middle of whatever it was
            // doing: what it was reopened for is tried again, and the turn that tries it is told
            // that an earlier one was cut off and may have done part of the work
            overtime: () => {
              cutOff.add(key)
              keepCutOff()
            },
            // Killed, or failing, in the middle of its turn: what it was reopened for is tried
            // again, and the turn that tries it is told, as after a restart, that the one before
            // was cut off and may have done part of the work
            brokeOff: () => {
              cutOff.add(key)
              keepCutOff()
            },
            keepIn: inHome('logs'),
            said: (words) => saidLast.set(key, words),
            // Written down before it is given anything to do, or it is not to run: see `carryOn`
            began: (pid, since, cgroup) => {
              if (since === undefined) throw new Error('which process it is could not be told')
              const boot = bootId()
              // This conservative copy predates every signal and every possible disk failure.
              // Only a verified ending removes it. A crash cannot turn missing evidence into
              // permission to reopen beside a detached command.
              running.set(key, { pid, since, told: SINCE_TOLD, run: runId, unsure: true, ...(boot ? { boot } : {}), ...(cgroup ? { cgroup } : {}) })
              try {
                keepRuns(true)
              } catch (err) {
                running.delete(key)
                throw err
              }
            },
          },
        )
        // Kept until it is answered for, for a connector that must not say it has stopped before then
        const answered = run.then(
          () => {},
          () => {},
        )
        runsGoing.add(answered)
        void answered.then(() => runsGoing.delete(answered))
        return run
      }
      // A Claude Code run is noted as It's from now, before it starts, so that a turn begun in it
      // by anything it starts is not taken for anyone's choice of mode
      const runFrom = Date.now()
      const ofRuns = now.harness === 'claude-code' && claudeRuns ? [...(claudeRuns.get(now.id) ?? []), [runFrom, null] as [number, number | null]] : null
      if (ofRuns && claudeRuns) {
        claudeRuns.delete(now.id)
        claudeRuns.set(now.id, ofRuns)
        // Not written down, it is not to run: a turn something in it began could be taken, after a restart, for a choice of anyone's
        if (!keepClaudeRuns()) {
          claudeRuns.get(now.id)?.pop()
          ended = 'It could not write down that it was reopening this conversation, so it was not reopened'
          return ended
        }
      }
      // And the mode Claude Code began it in is looked for as soon as it has written it down. Where
      // that is not the mode It asked for, Claude Code would not give that one, as where Auto is not
      // offered to the person's account or model, or a setting turns the mode off: the bar says so
      // while the run goes on, and later runs ask for the next one down for a while
      const lookFor = (asked: Carrying) => {
        // The mode chosen, whatever was asked for in its place, and for the conversation's own the one that was
        const meant = chosen && chosen !== CONVERSATIONS_OWN ? chosen : asked.note?.why === 'refused' ? asked.note.mode : asked.mode
        let looking = asked.mode !== undefined
        const done = (async () => {
          // For as long as the run goes on: Claude Code writes it down as the turn begins, however late that is
          while (looking) {
            await new Promise((r) => setTimeout(r, 500))
            const given = claudeRunMode(now.id, cwd, runFrom, claudeFolder(env))
            if (given === null) continue
            if (given !== asked.mode && asked.mode && meant) {
              claudeRefused.set(refusedKey(`${claudeFolder(env)}\0${cwd}`, asked.mode), Date.now())
              say(`${a(now.harness)} conversation (${short(key)}) was reopened, and Claude Code started it in another permission mode than It asked for`)
              await noted('refused', meant, given)
            }
            // Where it runs in more than the conversation was last in, that is said once Claude Code has written down that it does
            else if (asked.note?.why === 'raised') await noted('raised', asked.note.mode, asked.note.instead)
            return
          }
        })()
        return () => {
          looking = false
          return done
        }
      }
      let stopLooking = lookFor(how)
      ended = await reopen(how)
      await stopLooking()
      // Claude Code refused Bypass Permissions as it began, because it runs as root, and started
      // nothing: it is reopened at once in the next mode down, and later runs ask for that one first
      if (ended === CLAUDE_REFUSED_ROOT && !stop.signal.aborted && !uncertain) {
        claudeRefused.set(refusedKey(`${claudeFolder(env)}\0${cwd}`, 'bypassPermissions'), Date.now())
        const instead = carryingWith(runMode.mode)
        if (typeof instead !== 'string' && instead.mode && instead.mode !== 'bypassPermissions') {
          say(
            `${a(now.harness)} conversation (${short(key)}) was refused Bypass Permissions by Claude Code, as It runs as root; it is reopened in the mode below`,
          )
          await noted('refused', 'bypassPermissions', instead.mode)
          how = instead
          stopLooking = lookFor(how)
          ended = await reopen(how)
          await stopLooking()
        }
      }
      // Ended, unless It could not make sure that nothing of it is left: then it counts as going on
      // until that is made sure of (`endClaudeRuns`)
      if (ofRuns && !unsettled.has(key)) ofRuns[ofRuns.length - 1]![1] = Date.now()
      keepClaudeRuns()
      // Claude Code ended a turn in auto mode itself, whose actions its check could not reach: it
      // ran, and is handed over as any turn that ran (see `CLAUDE_AUTO_UNCHECKED`)
      if (ended === CLAUDE_AUTO_UNCHECKED) {
        say(
          `${a(now.harness)} conversation (${short(key)}) was reopened in auto mode, and Claude Code could not reach that mode’s check; it is taken as handed over`,
        )
        ended = null
      }
      // Codex would not run in the mode given, as its administrator's requirements forbid it: it is
      // reopened at once in the next mode down, which allows less, and so on, never in one that
      // allows more, and the page says so. Where there is none below, it is a failure as any is
      const refused = runMode.unreviewed ? chosen : runMode.mode
      while (ended === CODEX_MODE_REFUSED && !stop.signal.aborted && !uncertain && runMode.mode !== null) {
        const below = wakeModeBelow(now.harness, runMode.mode)
        if (below === null) break
        const fallback = runIn(below)
        const instead = carryingWith(fallback.mode)
        if (typeof instead === 'string' || fallback.mode === null) break
        say(`${a(now.harness)} conversation (${short(key)}) was refused its mode by Codex's requirements; it is reopened in the one below`)
        // By the mode it was refused first, whatever was tried since
        if (refused) void noted('refused', refused, fallback.mode)
        runMode = fallback
        ended = await reopen(instead)
      }
      // Codex interrupted the turn under its reviewer: it ran, its refusals are in the conversation,
      // and it is handed over as any turn that ran, so that the same request is not put to the
      // reviewer again (see `CODEX_REVIEW_ENDED`)
      if (ended === CODEX_REVIEW_ENDED) {
        say(`${a(now.harness)} conversation (${short(key)}) was reopened and Codex interrupted its turn under its reviewer; it is taken as handed over`)
        ended = null
      }
      // It ran: what was set aside for this conversation after too many tries is its to be given again
      if (ended === null) revive(now.harness, now.id)
      // It ended badly by itself: a key it lacked may be in the person's shell by the next try
      else if (ended !== STOPPED && ended !== NOT_STARTED) shellMayHaveChanged()
      // Ended because its hold on what it was reopened for was lost: nobody stopped it. Its
      // conversation is told, if it is reopened for the same thing again, that its turn was cut off.
      if (ended === STOPPED && lostHold.has(owner)) {
        cutOff.add(key)
        keepCutOff()
      }
      // Stopped by the person, and not by this connector closing: its next turn is told so
      if (ended === STOPPED && !closing && !lostHold.has(owner)) {
        rememberStopped(key)
        stoppedByThem = true
      }
      return ended
    } finally {
      // How the reopening said to be beginning ended, however it ended: a run that threw is `other`
      if (begun)
        say(
          `${begun} ended its reopened run (${ended === null ? 'done' : ended === STOPPED ? 'stopped' : ended === NOT_STARTED ? 'not_started' : wakeWhy(ended)})`,
        )
      reopenedNow.delete(key)
      runBegan.delete(key)
      tookMore.delete(key)
      runNames.delete(key)
      stoppedRun.delete(key)
      // Its turn was cut off, and the word of that could not be written down (a disk that is
      // full): the note of the run itself is kept on, which says as much to whichever
      // connector starts next, where letting go of it would leave no sign of the turn at all
      // (What is already held for it says more than the note of the run does, and is left as it is)
      const noted = running.get(key)
      if (noted && !unsettled.has(key) && ((cutOff.has(key) && !cutOffKept) || pendingStops.has(key))) {
        // Termination was verified in this process. Only its notice still needs saving.
        const { unsure: _unsure, ...settled } = noted
        unsettled.set(key, settled)
      }
      if (running.delete(key)) keepRuns()
      if (ran) runOver(key, ran, { stopped: stoppedByThem, unsure: unsettled.get(key)?.unsure === true })
      // That it ran, or was stopped, takes back anything said earlier of why it could not be reopened
      pendingEnds.set(key, {
        for: session,
        run: runId,
        ...(ended === null || ended === STOPPED || ended === NOT_STARTED ? { ok: true } : {}),
      })
      await finishRuns()
    }
  }
  /**
   * Says to It why a conversation could not be reopened, so that the page can say so to the
   * person: in this program's own words, and with the last line the app itself printed where
   * it ended badly, which is often the only word there is of why. That line is the person's
   * own app speaking to them, and goes to the page alone: never into the log.
   */
  const notReopened = async (session: { harness: string; id: string }, why: string) => {
    const words = saidLast.get(follow(keyOf(session.harness, session.id)))
    const said =
      words && signedOut(session.harness, words)
        ? signedOutWhy(APP_NAMES[session.harness] ?? session.harness)
        : words
          ? `${why}, and its last words were: ${words}`
          : why
    // Why its reopening failed is said all the same, since the conversation may be gone for good,
    // and after it what lets it hear the page where it is still open. A conversation known to be
    // open without the add-on is not reopened at all (`keptShut`), so this is said only of one
    // whose reopening was under way before It knew
    const open = session.harness === 'claude-code' ? await openNow() : []
    void call('mutation', api.machines.wakeFailed, { for: session, why: unloaded(session, open) ? notLoadedToo(said, session.harness) : said }).catch(() => {})
  }
  /**
   * Whether a Claude Code or Pi conversation is open without It's add-on, as far as this machine
   * knows: it published its page while the add-on did not run in it, as one that was already
   * open when the add-on was installed does, and the add-on has not been heard from in it since.
   * For Claude Code, live detection also covers upgraded conversations without that saved mark,
   * including ones heard from by an older add-on: only Claude Code's own notes and processes
   * count there. Pi keeps no note of which conversations are open, so a Pi conversation is known
   * by the mark alone, and only while the mark is newer than the last word from its add-on: one
   * that published without the add-on after its add-on was heard from, as where the add-on was
   * switched off and Pi reloaded, is open without it all the same. Its add-on heard from after
   * the mark takes the mark away on the disk (`forgetPiMarks`), so a restart of the connector
   * does not bring it back. Codex, OpenCode and Hermes are never taken to be: Codex says by its
   * own locks who has a conversation open, and Auto-wake waits for OpenCode and Hermes while any
   * of them with the add-on is heard from (`blocksWake`).
   */
  const unloaded = (session: { harness: string; id: string }, open: readonly OpenClaude[]): boolean => {
    const key = keyOf(session.harness, session.id)
    if (session.harness === 'pi') {
      const since = addonMarks('pi').get(session.id)
      return since !== undefined && ![key, follow(key)].some((k) => (sessions.get(k)?.seen ?? 0) > since)
    }
    const marked = publishedWithoutAddon(session) && ![key, follow(key)].some((k) => heardBefore.has(k) || sessions.has(k))
    return session.harness === 'claude-code' && (marked || notLoadedNow(open).some((c) => follow(keyOf(c.harness, c.sessionId)) === follow(key)))
  }
  /**
   * The Pi conversations whose note is being taken away at this moment (`forgetPiMarks`), each
   * with the time of the latest word from the add-on that came while it was: once the one under
   * way is over, the note is looked at again by that time, so that no word is passed over.
   */
  const piForgetting = new Map<string, number | undefined>()
  /** Takes away one Pi conversation's note, as of `heard`, and again as of any later word that came meanwhile. */
  const forgetPiMark = (mark: string, heard: number) => {
    if (piForgetting.has(mark)) {
      piForgetting.set(mark, Math.max(piForgetting.get(mark) ?? 0, heard))
      return
    }
    piForgetting.set(mark, undefined)
    void forgetAddonMark({ harness: 'pi', id: mark.slice(mark.indexOf(':') + 1) }, heard).finally(() => {
      const later = piForgetting.get(mark)
      piForgetting.delete(mark)
      if (later !== undefined && !over) forgetPiMark(mark, later)
    })
  }
  /**
   * Takes away, on the disk, the note that a Pi conversation published without It's add-on, of
   * the conversation heard from now and of every id it carried on from, where it was written no
   * later than now: what is done on their pages reaches it from now on. Looked at each time the
   * add-on asks, which is a read of one small file, so that no word from the add-on is passed
   * over: a page published while it listens (by an add-on of an earlier build, which does not
   * name its conversation for its commands) stops counting against it at the next.
   */
  const forgetPiMarks = (key: string) => {
    const now = Date.now()
    for (const [id, at] of addonMarks('pi')) {
      const mark = keyOf('pi', id)
      if (at <= now && follow(mark) === follow(key)) forgetPiMark(mark, now)
    }
  }
  /**
   * What this machine is telling It, or has told It, of why a click is held back from reopening
   * its conversation (`holdBack`), by click. `reason` null takes it away. While it is being said
   * it is not said again, and where it could not be said it is said again after a while, longer
   * each time. Kept while the click is off the page of the inbox being offered, which pages
   * through the conversations, so that one that comes round again neither skips its wait nor is
   * told again: until It offers the click with that said, which is then the record of it, kept
   * with the click itself; until this machine takes the click; and at most until the click would
   * be deleted for nobody having taken it (`until`), counted from when this machine first saw it.
   * It counts from when it received the click, which may be days after the click was made in a
   * browser that could not reach it, and is never before this machine was offered it. An It
   * that keeps no reason with a click never offers one, so there this note is what keeps the
   * click from being told again.
   */
  const telling = new Map<string, { reason: string | null; via: TellWay; asking: boolean; said: boolean; tries: number; next: number; until: number }>()
  let tellingSwept = 0
  /** Lets go, once a minute at most, of what is noted of clicks that have been deleted by now, having waited as long as a click may. */
  const sweepTelling = () => {
    if (Date.now() - tellingSwept < 60_000) return
    tellingSwept = Date.now()
    for (const [id, t] of telling) if (!t.asking && t.until < tellingSwept) telling.delete(id)
  }
  /** What is to be told in the next batch, by click, and whether one is to go soon. */
  const toTell = new Map<string, { click: Offered; reason: string | null; via: TellWay }>()
  let tellingSoon = false
  /**
   * Whether It takes `delivery.holdBack` (`TAKES.heldBack`), as it says at its door. An It of an
   * earlier build does not, and is told as it was before (`heldBackSaid`). Until the door has
   * answered, nothing is told for a while: an It that does not have the call would be asked for
   * it, and one that has it would be told the older way. The clicks are told once it answers.
   */
  let holdBackTaken: boolean | undefined
  /** Since when the door has not said, as this connector started. */
  const doorUnknownFrom = Date.now()
  /**
   * The way a held-back click is told now: kept with the click, where It takes that; as why its
   * conversation could not be woken, where It does not, or where its door has not said for
   * `DOOR_WAIT_MS`, which every It takes, so that the person is not left without a word while
   * the door stays shut; and not yet, before that.
   */
  const tellWay = (): TellWay | undefined =>
    holdBackTaken === true ? 'kept' : holdBackTaken === false || Date.now() - doorUnknownFrom >= DOOR_WAIT_MS ? 'woken' : undefined
  /**
   * Says to It, for clicks held back for the same reason, why: kept with each click (`kept`), or
   * as why their conversations could not be woken (`woken`), which an It of an earlier build says
   * on the page for its last few conversations, the most such an It can do.
   */
  const heldBackSaid = async (clicks: Offered[], reason: string | null, via: TellWay): Promise<void> => {
    if (via === 'kept') {
      await call('mutation', api.delivery.holdBack, { ids: clicks.map((c) => c.id), why: reason })
      return
    }
    if (reason === null) return
    const conversations = new Map(clicks.map((c) => [keyOf(c.session!.harness, c.session!.id), c.session!]))
    for (const session of conversations.values())
      await call('mutation', api.machines.wakeFailed, { for: { harness: session.harness, id: session.id }, why: reason })
  }
  /** Sends what is to be told, as few calls as it takes, each click marked told only once It has said it has it. */
  const tellNow = () => {
    tellingSoon = false
    const batches = new Map<string, { reason: string | null; via: TellWay; clicks: Offered[] }>()
    for (const { click, reason, via } of toTell.values()) {
      const batch = `${via}\u0000${reason}`
      const got = batches.get(batch) ?? { reason, via, clicks: [] }
      got.clicks.push(click)
      batches.set(batch, got)
    }
    toTell.clear()
    for (const { reason, via, clicks } of batches.values())
      for (let i = 0; i < clicks.length; i += HOLD_AT_ONCE) {
        const some = clicks.slice(i, i + HOLD_AT_ONCE)
        void heldBackSaid(some, reason, via).then(
          () => {
            for (const c of some) {
              const t = telling.get(c.id)
              if (t?.reason === reason && t.via === via) Object.assign(t, { asking: false, said: true })
            }
            const first = some[0]!.session!
            if (reason === CODEX_INTERRUPTED)
              seldom(
                `interrupted:${keyOf(first.harness, first.id)}`,
                `a codex conversation (${short(keyOf(first.harness, first.id))}) is open and its last turn was interrupted, so Codex would keep a click in its queue until the next message there; its page says to send one`,
              )
            else if (reason === CLAUDE_STOPPED)
              seldom(
                `stopped:${keyOf(first.harness, first.id)}`,
                `${a(first.harness)} conversation (${short(keyOf(first.harness, first.id))}) is open and its last turn was stopped, so it takes no click until something is sent there; its page says to send it a message`,
              )
            // Said in the log when the reopening was held back for it (`t3HoldsBack`)
            else if (reason !== null && reason !== T3_CHECKING)
              seldom(
                `shut:${keyOf(first.harness, first.id)}`,
                `${a(first.harness)} conversation (${short(keyOf(first.harness, first.id))}) is open without It’s add-on, so it is not reopened; its page says to type ${reloadIn(first.harness)} in it`,
              )
          },
          (err) => {
            let wait = 0
            for (const c of some) {
              const t = telling.get(c.id)
              if (t?.reason !== reason || t.via !== via) continue
              wait = Math.min(TELL_AGAIN_MOST_MS, 2_000 * 2 ** t.tries)
              Object.assign(t, { asking: false, tries: t.tries + 1, next: performance.now() + wait })
            }
            seldom(
              'hold-back',
              `could not tell It why ${some.length === 1 ? 'a click waits' : `${some.length} clicks wait`} (${why(err)}); told again in a while`,
            )
            if (wait) soon(wait + 10)
          },
        )
      }
  }
  /**
   * Has It say on a click's page why its machine holds it back, or with `reason` null that it no
   * longer does, unless It says so already, or is being told, or was told a moment ago and has
   * yet to offer the click again with it said.
   */
  const tellHeld = (click: Offered, reason: string | null) => {
    sweepTelling()
    if ((click.heldBack ?? null) === reason) {
      // It has it: what it keeps is the record from here on
      if (!telling.get(click.id)?.asking) telling.delete(click.id)
      return
    }
    // Not until It has said at its door which way it is told, or has not said for a while (`tellWay`)
    const via = tellWay()
    if (via === undefined) return
    const t = telling.get(click.id)
    const same = t?.reason === reason && t.via === via
    // Told already, or being told, or waiting to be told again. Told the older way while the
    // door was shut, it is told again the way It keeps, once It says it takes that
    if (same && (t.asking || t.said || performance.now() < t.next)) return
    // From when this machine first saw it, which is never before It received it: not from when it was made
    const until = t?.until ?? Date.now() + (RETENTION.pendingActionDays + 1) * 86_400_000
    telling.set(click.id, { reason, via, asking: true, said: false, tries: same ? t.tries : 0, next: 0, until })
    toTell.set(click.id, { click, reason, via })
    if (!tellingSoon) {
      tellingSoon = true
      queueMicrotask(tellNow)
    }
  }
  /**
   * The conversations whose app takes nothing from its add-on just now, by why, as the add-on says
   * with each asking for clicks: a Claude Code whose last turn the person stopped, until they send
   * it something. Nothing is taken for such a conversation. What waits for it waits at It, where its
   * page says what brings it on, and is handed over once the add-on no longer says so.
   */
  const refusing = new Map<string, string>()
  /** What was given back as an add-on began to say so, by conversation, each with how long it is waited for: nothing after it is handed over until all of it is offered again. */
  const givenUp = new Map<string, Map<string, number>>()
  /**
   * Gives one of them back, and says so again each second while It has not taken that. Until it
   * has, It keeps the click for this machine and offers it to nobody, for as long as the hold on it
   * lasts, and what comes after it waits that long.
   */
  const goesBack = async (key: string, id: string, leaseUntil: number): Promise<void> => {
    const back = givenUp.get(key) ?? new Map<string, number>()
    givenUp.set(key, back.set(id, leaseUntil + OFFERED_AGAIN_MS))
    const attempt = claimAttempts.get(id)
    while (!closing && steady() < leaseUntil) {
      const taken = await release(id).then(
        () => true,
        () => false,
      )
      if (taken) {
        if (back.has(id)) back.set(id, Math.min(back.get(id)!, steady() + OFFERED_AGAIN_MS))
        return
      }
      await new Promise((r) => setTimeout(r, 1000).unref())
      // Taken anew by now, since It had it back after all: that taking is not given back
      if (held.has(id) || claimAttempts.get(id) !== attempt) return
    }
  }
  /** The window that last asked for a conversation's clicks and said nothing of the kind. */
  const taking = new Map<string, { by: unknown; at: number }>()
  /** An add-on says, or no longer says, that its app takes nothing from it. Answers whether it says so now: it is then given nothing. */
  const refuses = (key: string, word: unknown, by: unknown): boolean => {
    const why = typeof word === 'string' && Object.hasOwn(REFUSES, word) ? REFUSES[word] : undefined
    if (why === undefined) {
      taking.set(key, { by, at: Date.now() })
      refusing.delete(key)
      return false
    }
    // Open in a second window too, which takes them: they are that one's, and what it is being given is not taken back
    const other = taking.get(key)
    if (other && other.by !== by && Date.now() - other.at < LIVE_MS) return true
    refusing.set(key, why)
    for (const [id, h] of [...held]) {
      if (follow(h.key) !== key) continue
      held.delete(id)
      journal('released', id)
      void goesBack(key, id, h.leaseUntil)
    }
    return true
  }
  /** Whether what a conversation's add-on could not hand over is still on its way back to being offered. */
  const comesBack = (key: string): boolean => {
    const back = givenUp.get(key)
    if (!back) return false
    if ([...back].some(([id, until]) => steady() < until && !inbox.some((c) => c.id === id))) return true
    givenUp.delete(key)
    return false
  }
  /**
   * Whether a click is kept from reopening its conversation, because the conversation is open
   * without It's add-on (`unloaded`). Reopened, it would run as a second copy of the one the
   * person has open, and in Pi its turn would fork the conversation's history from the one on
   * screen. The click waits instead, and reaches the conversation as soon as the person types
   * /reload-plugins in it, or /reload in Pi, which its page says for as long as it waits, as why
   * it was not woken. One no longer kept from it has that taken away from its page.
   */
  const keptShut = (click: Offered, open: readonly OpenClaude[]): boolean => {
    if (!unloaded(click.session!, open)) {
      // What T3 Code's word holds back is told, and taken away, by `t3HoldsBack` and the pass
      if (click.heldBack !== undefined && click.heldBack !== T3_CHECKING) tellHeld(click, null)
      return false
    }
    tellHeld(click, click.session!.harness === 'pi' ? PI_OPEN_WITHOUT_ADDON : OPEN_WITHOUT_ADDON)
    return true
  }
  /** Whether anybody was at the page for any click that is waiting for a click's conversation. One such, and the conversation is reopened as for a person, whatever else waits in front of it. */
  const someoneThere = (click: Offered, offered = inbox) =>
    click.attended !== false ||
    offered.some((c) => c.id !== click.id && c.attended !== false && c.session?.harness === click.session?.harness && c.session?.id === click.session?.id)
  /**
   * Whether a conversation that is not listening is at work all the same, in a window It cannot
   * see into, or may go on in a moment, as one that a script carries on in steps: Claude Code wrote
   * of it a moment ago, and what it wrote last and its own notes do not both show that a window
   * closed it with that.
   */
  const atWork = (session: { harness: string; id: string }, now: number) => {
    if (session.harness !== 'claude-code') return false
    const cwd = conversationFolder(session)
    const env = profileEnvironment(session.harness, conversationProfile(session), harnessEnv())
    const wrote = cwd && typeof env !== 'string' ? claudeWroteAt(session.id, cwd, claudeFolder(env)) : null
    if (wrote === null || now - wrote >= CLAUDE_QUIET_MS) return false
    if (typeof env !== 'string' && claudeClosed(claudeFolder(env), session.id, wrote) && claudeWindowClosed(session.id, cwd!, claudeFolder(env))) return false
    // What this machine's own reopening of it wrote is not somebody at work in it
    const ours = ranUntil.get(follow(keyOf(session.harness, session.id)))
    return ours === undefined || wrote > ours + 3000
  }
  /** The id Codex knows a conversation by now: the one it carries on under, if it was cleared. */
  const threadOf = (key: string) => key.slice(key.indexOf(':') + 1)
  /** Who has a Codex conversation open, in the profile it was held in: see `codexHolder`. */
  const codexHold = (key: string, fresh = false) => {
    const env = profileEnvironment('codex', conversationProfile({ harness: 'codex', id: threadOf(key) }), harnessEnv())
    return typeof env === 'string' ? null : codexHolder(threadOf(key), env.CODEX_HOME, Date.now(), fresh)
  }
  /**
   * Whether some Codex that takes a message from Codex's queue has a conversation open: one that
   * It did not start. A run that It started to carry the conversation on runs one turn and ends,
   * and what is put in the queue while it holds the conversation is cut off unanswered or waits
   * for whatever opens the conversation next, so the conversation is not open for the queue then.
   */
  const codexOpen = (key: string) => {
    const holder = codexHold(key)
    return holder === null ? null : holder === 'elsewhere'
  }
  /**
   * Whether a Codex conversation's last turn was interrupted, as Codex's own file of it says
   * (`codexInterruptedAt`), and no turn has begun since. A hook that said a turn began after the
   * interruption counts as well as the file: Codex may not have written of that turn yet.
   */
  const codexInterrupted = (key: string): boolean => {
    const env = profileEnvironment('codex', conversationProfile({ harness: 'codex', id: threadOf(key) }), harnessEnv())
    if (typeof env === 'string') return false
    const at = codexInterruptedAt(threadOf(key), env.CODEX_HOME)
    if (at === null) return false
    const s = sessions.get(key)
    return !(s?.busy === true && s.busyAt > at)
  }
  /** Whether a Codex conversation's last turn was interrupted, as Codex's own file of it says, since a turn was last heard to begin. */
  const codexStoppedSinceBegun = (key: string, begunAt: number): boolean => {
    const env = profileEnvironment('codex', conversationProfile({ harness: 'codex', id: threadOf(key) }), harnessEnv())
    if (typeof env === 'string') return false
    const at = codexInterruptedAt(threadOf(key), env.CODEX_HOME)
    return at !== null && at > begunAt
  }
  const codexPut = (thread: string, text: string) => {
    const env = profileEnvironment('codex', conversationProfile({ harness: 'codex', id: thread }), harnessEnv())
    return typeof env === 'string' ? Promise.resolve(env) : codexQueue(thread, text, env)
  }
  async function queueNow(
    click: Offered,
    reopening: boolean,
    offered: Offered[],
    t3?: { server: T3; thread: string },
    /** Said, for whoever put it in line, once the click was handed over. */
    done: { handed: boolean } = { handed: false },
  ): Promise<void> {
    let keeping: ReturnType<typeof setInterval> | undefined
    const receiptSlots: string[] = []
    /** This hand-over is finished: what its renewals are answered from now on is about nothing that is running. */
    let over = false
    /** This hand-over's own mark on a note that its hold was lost, by which it lets go of that note and of no other's. */
    const mine = {}
    const line = click.session!.id
    const harness = click.session!.harness
    // What the route is called where it is written down: Codex's own queue, the thread T3 Code holds the conversation in, or the reopening of a conversation that was closed
    const route = reopening ? 'the reopening of its conversation' : t3 ? 'its thread in T3 Code' : 'Codex’s queue'
    // T3 Code starts a turn for what it is given, as a reopening does, and is given it no oftener than a conversation may be reopened
    const starting = reopening || t3 !== undefined
    const key = follow(keyOf(harness, line))
    /** The other clicks waiting for the same conversation, which go with this one in the same message. */
    let withIt: Offered[] = []
    /** Whether a turn that is started was counted against the conversation (`room`), by a reopening or in its thread, and for clicks someone was at the page for. */
    let counted: { attended: boolean } | undefined
    /** Whether the reopening was not started because T3 Code may yet name a thread that holds the conversation. */
    let forT3 = false
    const giveBack = async () => {
      for (const c of withIt) {
        journal('released', c.id)
        await release(c.id).catch(() => {})
      }
      withIt = []
    }
    try {
      // This connector is stopping: what stood in line behind a run it has just ended is left for the connector that starts next
      if (closing || unfitting) return
      // It went with an earlier click of its conversation, in the same message
      if (rode.delete(click.id)) return
      // An earlier click for this conversation failed while this one was already in line
      // behind it: this one waits its turn, and is put in line again on a later pass
      if (stalled.has(line) && stalled.get(line) !== click.id) return
      // While this click stood in line (behind an earlier one, or for one of the few places a
      // command may run in), its agent may have begun to wait for it with `it wait`. The agent
      // is then blocked on the click, and Codex's queue would only hand it over once that turn
      // is done: so it is left where the waiter takes it.
      if (awaited(click, Date.now(), t3?.thread)) return
      // Nor is the app's command run once the app is not connected any more: the person may have
      // disconnected it while the click stood in line. T3 Code's server, which runs no command of
      // the app's, is asked only that the app is still chosen.
      const stillFor = () => (t3 ? throughT3(harness) : connected(harness))
      if (!stillFor()) return
      // Nor is a conversation reopened once the person has switched that off, or more often than it may be
      if ((reopening && !reopenable(click)) || (starting && !room(key, someoneThere(click, offered)))) return
      // Nor once a thread of T3 Code has been found to hold it while the click stood in line, as
      // a search that went on, or the conversation being heard from, may find, nor while T3 Code
      // may yet name one: the click is looked at afresh on the next pass
      if (reopening && t3Unsure(click, key)) return
      // Nor one that was to go before its wait was over, since T3 Code let It in, once that has been found not to be so while this one
      // stood in line: it is not claimed for nothing. The later clicks of its conversation that stand in line go on waiting behind it
      if (t3 && t3Shut?.origin === t3.server.origin && !t3Shut.letIn && t3Only(key) && t3KeptBack(key)) {
        stalled.set(line, click.id)
        stalledAt.set(click.id, Date.now())
        return
      }
      // Codex's queue is for a conversation some Codex has open. One that was closed while this
      // click stood in line is not given it: the click is looked at afresh on the next pass.
      if (!reopening && !t3 && codexOpen(key) !== true) return
      // Nor one whose last turn the person interrupted while this click stood in line: Codex
      // would keep it until their next message there, and the click is looked at afresh on the
      // next pass, which has the page say what brings it on
      if (!reopening && !t3 && codexInterrupted(key)) return
      // Only if it is still for this conversation on this machine: the page may have changed
      // hands while the click stood in line here
      // The hold is counted from before it was asked for: It starts counting when it gives it,
      // which may be long before its answer is here
      // Nor is a message that T3 Code may have sent again without a click it was in, while that one may still come on offer
      // again, as after a connector that was ended without a word: T3 Code would answer that it has the message, and the
      // click left out would go by itself, and be done twice. The later clicks of its conversation wait behind it (`owed`:
      // that message, from an earlier try)
      const owed = t3 ? t3Unanswered.get(click.id) : undefined
      if (owed && !owed.had && !t3Whole(owed, [click, ...offered]) && t3RestComes(owed)) {
        stalled.set(line, click.id)
        stalledAt.set(click.id, Date.now())
        return
      }
      if (!reopening && waiterRoom(key) === 0) return
      if (recovery.accepted.size + queueReceipts.size >= ACCEPTED_MOST) return
      queueReceipts.set(click.id, key)
      receiptSlots.push(click.id)
      const claimedAt = steady()
      const [got] = await claim([click.id], click.session!)
      if (!got) return
      // And looked at once more, now that the claim is answered: a waiter that began while it
      // was being asked for cannot take what this machine holds, so it is given back to it. It
      // is given back as well when Codex was disconnected in that time.
      if (
        closing ||
        unfitting ||
        awaited(click, Date.now(), t3?.thread) ||
        !stillFor() ||
        (reopening && !reopenable(click)) ||
        (reopening && t3Unsure(click, key)) ||
        (!reopening && !t3 && codexInterrupted(key))
      ) {
        journal('released', click.id)
        await release(click.id).catch(() => {})
        return
      }
      if (starting) {
        // Everything else that is waiting for the conversation goes with it, in the one
        // message: a conversation reopened for five clicks is reopened once, and reads all five
        const eligible = offered
          .filter(
            (c) =>
              c.id !== click.id &&
              c.session?.harness === harness &&
              c.session.id === line &&
              !held.has(c.id) &&
              !toConfirm.has(c.id) &&
              !confirmed.has(c.id) &&
              !toPark.has(c.id) &&
              !parked.has(tag(c)) &&
              !rode.has(c.id) &&
              (t3 !== undefined || reopenable(c)) &&
              (t3 === undefined || (t3Unanswered.get(click.id)?.ids.includes(c.id) ?? !t3Unanswered.has(c.id))) &&
              !awaited(c, Date.now(), t3?.thread),
          )
          .sort((a, b) => a.at - b.at)
        const most = Math.min(
          WAKE_MOST - 1,
          Math.max(0, ACCEPTED_MOST - recovery.accepted.size - queueReceipts.size),
          reopening ? Infinity : Math.max(0, waiterRoom(follow(key)) - 1),
        )
        const more = eligible.slice(0, most)
        // A person may pass older timer clicks, but must be in the batch that spends the
        // attended allowance. The remaining timers keep their order and stay pending.
        if (most > 0 && click.attended === false && more.every((c) => c.attended === false)) {
          const attended = eligible.find((c) => c.attended !== false)
          if (attended) {
            if (more.length === most) more.pop()
            more.push(attended)
            more.sort((a, b) => a.at - b.at)
          }
        }
        if (more.length) {
          for (const c of more) {
            queueReceipts.set(c.id, key)
            receiptSlots.push(c.id)
          }
          const got = await claim(
            more.map((c) => c.id),
            click.session!,
          ).catch(() => [] as string[])
          withIt = more.filter((c) => got.includes(c.id))
        }
        if (t3 && owed && !owed.had && !t3Whole(owed, [click, ...withIt])) {
          if (t3RestComes(owed)) {
            await giveBack()
            journal('released', click.id)
            await release(click.id).catch(() => {})
            stalled.set(line, click.id)
            stalledAt.set(click.id, Date.now())
            return
          }
          if (await t3HasMessage(t3.server, t3.thread, owed.name, owed.refused).catch(() => undefined)) {
            for (const id of owed.ids) t3Unanswered.set(id, { ...owed, had: true })
            keepUnanswered()
          }
        }
        // Taken now, and only now: several conversations may have been found to have room at the
        // same moment, while each was asking for its click, and the last place goes to one of
        // them. The others give back what they were given, which goes with a later reopening.
        if (
          !room(
            key,
            [click, ...withIt].some((c) => c.attended !== false),
            true,
          )
        ) {
          await giveBack()
          journal('released', click.id)
          await release(click.id).catch(() => {})
          return
        }
        counted = { attended: [click, ...withIt].some((c) => c.attended !== false) }
      }
      // Getting this far may have taken most of the time the hold is good for (a slow answer,
      // twice over). Then it is made good again before anything is started on the strength of
      // it, and where it cannot be, nothing is started: the click may be another machine's.
      let heldFrom = claimedAt
      if (steady() - claimedAt > LEASE_MS / 3) {
        const again = steady()
        const ids = [click.id, ...withIt.map((c) => c.id)]
        const kept = await call<string[]>('mutation', api.delivery.renew, { ids, ...byReceipts(ids) }).catch(() => [] as string[])
        if (!ids.every((id) => kept.includes(id))) {
          say(`click ${click.id} was not this machine’s any more by the time it could be handed over; it is left where it is`)
          await giveBack()
          journal('released', click.id)
          await release(click.id).catch(() => {})
          return
        }
        heldFrom = again
        // A waiter may have begun while the hold was being made good, as one may while it is
        // first asked for: what goes into Codex's queue now would stand behind the very turn
        // that is waiting for it, so it is given back for the waiter to take
        if (!reopening && awaited(click, Date.now(), t3?.thread)) {
          await giveBack()
          journal('released', click.id)
          await release(click.id).catch(() => {})
          return
        }
      }
      // And once more before the conversation is reopened: a thread of T3 Code found to hold it
      // while the clicks were being claimed has them, and nothing is run beside it
      if (reopening && t3Unsure(click, key)) {
        // Nothing was started, so nothing is counted against the conversation for it
        if (counted) unroom(key, counted.attended)
        await giveBack()
        journal('released', click.id)
        await release(click.id).catch(() => {})
        return
      }
      // The command can take as long as a lease lasts, so the lease is kept up while it runs.
      // Only a renewal the backend confirmed keeps it. Told that a click of this hand-over is
      // somebody else's to deliver by now, or told nothing for as long as a hold lasts, a
      // conversation that was reopened for it is ended. A click that is no longer held because
      // it is done with (its agent said so with `it ack`, or it was dropped) is no loss: it
      // is renewed no more, and the run goes on with the rest.
      let heldUntil = heldFrom + LEASE_MS
      const keptUp = new Set([click.id, ...withIt.map((c) => c.id)])
      /** The hold is gone, or may be: a conversation that was reopened for this is ended, once. */
      const lose = () => {
        if (over || !reopening || closing || lostHold.has(mine)) return
        const run = reopenedNow.get(follow(key))
        // Nothing is running yet: getting it ready takes a moment, and it is not to start
        if (!run) return void lostBefore.add(key)
        lostHold.add(mine)
        say(
          `${a(harness)} conversation (${short(line)}) is ended: this machine’s hold on what it was reopened for was lost, and that may be with another machine by now`,
        )
        run.abort()
      }
      // Asked again a while after it was last asked for, however long the answer to that took
      let renewedAt = heldFrom
      keeping = setInterval(() => {
        const asked = steady()
        const ids = [...keptUp]
        if (!ids.length) return
        // By the clock too, every second, and not only when an answer comes: an asking that hangs is no hold
        if (asked > heldUntil) return lose()
        if (asked - renewedAt < RENEW_MS) return
        renewedAt = asked
        void call<string[]>('mutation', api.delivery.renew, { ids, ...byReceipts(ids) })
          .then(async (kept) => {
            const not = ids.filter((id) => !kept.includes(id))
            // An It from before this could be asked says nothing: what is not held is then taken for lost, as it was
            const lost = not.length
              ? await call<string[]>('query', api.delivery.lost, { ids: not, ...byReceipts(not) }).then(
                  (theirs) => (Array.isArray(theirs) ? theirs : not),
                  () => not,
                )
              : []
            return { not, lost }
          })
          .catch(() => null)
          .then((said) => {
            // An answer that comes after this hand-over is over says nothing of whatever is running by then
            if (over) return
            if (said && !said.lost.length) {
              heldUntil = asked + LEASE_MS
              for (const id of said.not) keptUp.delete(id)
              return
            }
            if (!said && steady() <= heldUntil) return
            lose()
          })
      }, 1000)
      journal('queueing', click.id)
      // A run of this conversation from before this connector started is seen to first: ending
      // it now is what makes the note that this turn is owed
      if (reopening) {
        const before = unsettled.get(key)
        if (before) {
          await settleOld(key, before).catch(() => false)
          keepRuns()
        }
      }
      // Still not settled, it is reopened for nothing: said below, by `carry`, as why
      /** Whether this turn is told that the one before it was cut off: decided before it begins, since its own ending may make such a note anew. */
      const toldCutOff = cutOff.has(key)
      /** What it is told became of what that turn had started: ended by It, or let go of by the person while It could not tell. */
      const toldLeft = mayRun.has(key) ? LEFT_MAY_RUN : LEFT_ENDED
      const sent: { click: Offered; toWaiter: boolean; given?: Given; printed?: boolean } = { click, toWaiter: false }
      submitting.set(click.id, sent)
      // What is put into a conversation that is open, or into a thread: the mark alone, where a
      // hook of It's hands the agent the rest, and otherwise one short line for each click
      const lines = () => (t3 ? [click, ...withIt].map((c) => briefClick(asClick(c))).join('\n') : briefClick(asClick(click), false))
      // The same message to the same thread, sent again where T3 Code was not heard to answer, is the same command to it, and lands once
      const carried = () => [click, ...withIt].map((c) => c.id)
      const named = (asMark: boolean) => (t3 && t3Unanswered.get(click.id)?.name) || `${asMark ? 'mark' : 'line'} ${carried().join(' ')}`
      const put = (text: string) => {
        if (!t3) return codexPut(threadOf(follow(key)), text)
        // Its thread shows that T3 Code has it: nothing is sent
        if (t3Unanswered.get(click.id)?.had) return Promise.resolve(null)
        if (!owed) t3MayHave(carried(), named(text === MARK))
        // What T3 Code said of the thread's turn is not gone by again: this may start one (`t3Idle`)
        t3Turns.set(t3.thread, { asked: Date.now(), running: undefined })
        return t3Send(t3.server, t3.thread, text, named(text === MARK))
      }
      if (!reopening && turnRunning(follow(key), Date.now())) {
        await recovery.keepWaiters([click, ...withIt], follow(key))
      }
      const mark =
        !reopening && marks(follow(key), harness)
          ? await noteMark(
              follow(key),
              [click, ...(t3 ? withIt : [])].map((c) => describeClick(asClick(c))),
              t3 ? { via: 't3', thread: t3.thread, text: lines() } : { via: 'codex', text: lines() },
            )
          : undefined
      // Whose run it will be, where one is started: should every run be ended at once, as when
      // the machine is found not to fit, the note of that is this hand-over's to let go of
      if (reopening && !reopenedNow.has(key)) handing.set(key, mine)
      // What the person chose or typed is not put on a command line, where other users of the
      // machine could read it: the agent is told the action, and where to read what it carried
      const refused = reopening
        ? // Given on the command's input, where nobody else on the machine reads it, so in full.
          // What was done comes first and the note about it after: an app that lists its
          // conversations by how each last message begins then shows what was pressed, and
          // not the same note every time.
          await carry(
            click.session!,
            `${[click, ...withIt].map((c) => describeClick(asClick(c))).join('\n\n')}\n\n${wokenNote(harness)}${stoppedByPerson.has(key) ? `\n\n${WAS_STOPPED}` : ''}${toldCutOff ? `\n\n${WAS_CUT_OFF} ${toldLeft}` : ''}`,
            // Still wanted at the moment it would start: the app connected, reopening switched on
            // for it, and no thread of T3 Code found to hold it, or about to be, meanwhile
            () => {
              if (!connected(harness) || !reopenable(click)) return false
              forT3 = t3Unsure(click, key)
              return !forT3
            },
            [click, ...withIt].map((c) => c.id),
            mine,
          ).then((ended) => {
            // Told, where the conversation was in fact reopened: one that could not be is told the next time
            if (ended === null || ended === STOPPED) {
              // The note it was given is used up. A turn that was itself cut off, by a hold
              // that was lost or by this connector stopping, is owed the note again
              if (toldCutOff && !(ended === STOPPED && (lostHold.has(mine) || closing))) {
                cutOff.delete(key)
                keepCutOff()
              }
              // Stopped again, it is owed the note again, which the stopping itself has written down
              if (ended === null && stoppedByPerson.delete(key)) keepStopped()
            }
            return ended
          })
        : // Not once this connector is stopping or the machine has ceased to fit, which may have come while the hold was made good again
          closing || unfitting
          ? NOT_STARTED
          : // What stands in the thread, or in the conversation, is the person's to look at: the
            // mark alone, or the short line for each click, and never It's words to the agent.
            // In a thread the line holds what they typed themselves, since it goes to T3 Code
            // on this machine alone. In Codex's queue it does not: that one is put on a
            // command line.
            await put(mark ? MARK : lines())
      /** Nothing of it was sent, so that T3 Code cannot have it from this try. */
      const unsent = refused === T3_ENDED || refused === T3_NOT_YET
      // So no turn was started either, and nothing is counted for it. The machine has few places for that, which come back one at
      // a time: used up by tries that sent nothing, most clicks would wait for a place once T3 Code is back
      if (unsent && counted) unroom(key, counted.attended)
      if (t3 && !reopening && refused !== NOT_STARTED) {
        if (refused === T3_NOT_YET) shutOut(t3.server.origin)
        else shutOver(refused !== T3_ENDED)
      }
      // A message T3 Code did not answer is sent again as it was, under the name it went under (see `t3Unanswered`)
      if (t3 && !reopening && refused !== NOT_STARTED) {
        // It cannot have it where it said no, or where nothing was sent, now or before. One it has taken is let go of below, once that is written down
        if (refused !== null && !wentUnanswered(named(Boolean(mark))) && !(unsent && owed)) t3Has([...carried(), ...(owed?.ids ?? [])])
      }
      // A mark that was not taken stands for nothing. One that was is waited on: a hook asks
      if (mark && refused !== null) await mark.takeAway()
      else mark?.wait()
      // A conversation the person stopped had what was done all the same: it is handed over,
      // and nothing is tried again for it
      // Ended because this connector is stopping, it is given back, to be reopened for by the
      // connector that starts next: nobody stopped it, and nothing is counted against it
      // Never started: given back as it was, with nothing counted against the conversation and no note used up
      if (refused === NOT_STARTED) {
        // Kept from running for T3 Code's word at the last moment: nothing is counted against the conversation for it
        if (forT3 && counted) unroom(key, counted.attended)
        lostHold.delete(mine)
        await giveBack()
        journal('released', click.id)
        await release(click.id).catch(() => {})
        return
      }
      if (refused === STOPPED && (closing || (unfitting && !lostHold.has(mine)))) {
        await giveBack()
        journal('released', click.id)
        await release(click.id).catch(() => {})
        return
      }
      // Ended because the hold on it was lost: it is not this machine's to hand over or to give
      // back, and nothing is counted against the conversation. Whatever else was held with it goes back.
      if (refused === STOPPED && lostHold.delete(mine)) {
        const carriedNow = [click, ...withIt].map((c) => c.id)
        await giveBack()
        journal('lost', click.id)
        // It may be a click that went with this one that was lost, and this one still held
        // here: given back, it is reopened for again, with the note that its turn was cut
        // off. Where it is not this machine's, the giving back does nothing.
        await release(click.id).catch(() => {})
        // Its run gave way to a window: what was being kept for the conversation meanwhile goes back
        // as well, and nothing of it is given out until all of it is offered again, oldest first
        const its = yielding.get(follow(key))
        if (its) {
          for (const [id, h] of [...held]) {
            if (follow(h.key) !== follow(key)) continue
            held.delete(id)
            journal('released', id)
            carriedNow.push(id)
            await release(id).catch(() => {})
          }
          its.ids = new Set(carriedNow)
          its.until = performance.now() + YIELD_MS
          soon(YIELD_MS + 10)
        }
        return
      }
      const handed = refused === null || refused === STOPPED
      if (t3 && refused === null) t3Taken(key)
      if (!handed) {
        await recovery.dropWaiters([click, ...withIt].map((c) => c.id))
        await giveBack()
      }
      // Refused by the command, and given meanwhile to an agent that is waiting for it: the
      // waiter has it and says so to It itself, so there is nothing to try again or set aside
      if (!handed && sent.toWaiter) return
      if (handed) {
        done.handed = true
        // The app has already taken these clicks. A failed receipt write must not turn
        // that handoff into a refusal or release the rest of its batch for redelivery.
        if (!recovery.stopped) {
          try {
            // A turn may have begun while the queue command was running. The click then
            // waits behind it, so keep its waiter copy with the acceptance receipt as well.
            await recovery.accept(
              [click, ...withIt].map((c) => c.id),
              { id: click.id, printed: sent.printed, given: sent.given },
              !reopening && turnRunning(follow(key), Date.now()) ? { clicks: [click, ...withIt], key: follow(key) } : undefined,
            )
            // One that did not go now, of a message T3 Code is known to have, is still to be known by that when it comes
            if (t3) t3Has(t3Unanswered.get(click.id)?.had ? carried() : [...carried(), ...(owed?.ids ?? [])])
          } catch (err) {
            seldom('recovery', `could not keep the delivery receipt (${why(err)}); confirming the accepted clicks`)
          }
        }
        if (refused === STOPPED) say(`${a(harness)} conversation (${short(line)}) was stopped by the person`)
        for (const c of [click, ...withIt]) {
          journal('queued', c.id)
          toConfirm.set(c.id, 'queue')
          // A conversation It reopened is shown as working by its run, which has ended by now
          if (!reopening) handedOver(c, follow(key), true)
          // The queue, or the reopening, starts a turn in a conversation that was not working
          counting.set(c.id, { at: c.at, harness, path: 'woke' })
          if (c !== click) {
            if (rode.size > 500) rode.delete(rode.values().next().value!)
            rode.add(c.id)
          }
        }
        record('agent.woken', { result: 'resumed', agent: agentOf(harness), why: 'none' })
        if (stalled.get(line) === click.id) stalled.delete(line)
        await confirmAll()
      } else {
        // Its thread of T3 Code is the only way it may go: it is tried there for as long as it waits, and never given up on
        const forThread = t3 !== undefined && t3Only(key)
        // T3 Code cannot have it, now or from an earlier try that it was not heard to answer: that is no try, and it goes once
        // T3 Code is back. Where T3 Code may have it, it is left alone for a while, since one given twice is worse than one that is late
        const spared = unsent && forThread && !owed
        const n = (queueTries.get(tag(click))?.n ?? 0) + 1
        if (!spared) queueTries.set(tag(click), { n, at: Date.now(), reopening, retry: click.retriedAt ?? 0 })
        // The later clicks of its conversation wait behind it either way
        stalled.set(line, click.id)
        stalledAt.set(click.id, Date.now())
        // Why, as one of a few fixed words made from the refusal: its own words stay on this machine
        record('agent.woken', { result: n >= QUEUE_WAITS.length && !forThread ? 'failed' : 'declined', agent: agentOf(harness), why: wakeWhy(refused ?? '') })
        if (reopening) await notReopened(click.session!, refused)
        // T3 Code could not take it, and is not asked again for a while (see `t3For`). A conversation that may go
        // other ways goes as any other meanwhile, which is tried at once; one held in a thread waits for it
        if (spared) {
          // Tried before its wait was over, it goes on waiting no longer than it would have
          if (!t3KeptBack(key)) t3Refused.set(key, Date.now())
          t3Unsent.set(key, refused === T3_ENDED ? { ended: performance.now() } : {})
        } else if (t3) {
          // Nor does one that was cut off in such an early try, but for a minute in which T3 Code may still be at it: sent again, it is the same message
          t3Refused.set(key, t3KeptBack(key) ? Math.max(t3Refused.get(key)!, Date.now() - T3_REFUSED_MS + 60_000) : Date.now())
          t3Unsent.delete(key)
          soon(10)
        }
        if (spared) {
          if (refused === T3_ENDED) say(`click ${click.id} was not put to ${route}, since T3 Code had ended; it goes there once T3 Code is back`)
          await release(click.id).catch(() => {})
        } else if (n >= QUEUE_WAITS.length && forThread) {
          seldom(`t3-tries:${click.id}`, `click ${click.id} was not taken by ${route} after ${n} tries (${refused}); it waits for T3 Code, and is tried again`)
          await release(click.id).catch(() => {})
        } else if (n >= QUEUE_WAITS.length) {
          stalled.delete(line)
          // Given up on from here. It is set aside so that it does not hide clicks that can be
          // delivered; it is still waiting, and the person and `it wait` still see it.
          say(`click ${click.id} was not taken by ${route} after ${n} tries (${refused}); it stays waiting`)
          toPark.set(click.id, { for: click.session, tag: tag(click), retry: click.retriedAt ?? 0, attempt: claimAttempts.get(click.id) })
          await parkAll()
        } else {
          say(`click ${click.id} was not taken by ${route} (${refused}); try ${n} of ${QUEUE_WAITS.length}`)
          await release(click.id).catch(() => {})
        }
      }
    } catch (err) {
      say(`queue: click ${click.id}: ${why(err)}`)
      await giveBack()
    } finally {
      over = true
      // What was noted for a run that never came to be started is not left for the next one.
      // Nor is the note that this hand-over's hold was lost, however the hand-over ended: a
      // run that had run out of its time when the hold went ended as one that ran out, and the
      // note it left kept the conversation's next run from being ended when its own hold was lost
      lostBefore.delete(key)
      // (Only the note this hand-over made itself. Another hand-over of the same conversation
      // may have a run going whose hold has just been lost, and that note is still to end it)
      lostHold.delete(mine)
      if (handing.get(key) === mine) handing.delete(key)
      // Ended in another way in that very moment, the run had nothing to give back
      if (yielding.get(follow(key))?.ids === undefined) yielding.delete(follow(key))
      clearInterval(keeping)
      submitting.delete(click.id)
      queueing.delete(click.id)
      for (const id of receiptSlots) queueReceipts.delete(id)
    }
  }
  // Only a few such commands at a time, however many clicks are waiting. A queue's command is
  // over in a moment and a reopened conversation runs for as long as its turn does, so each has
  // places of its own, and neither waits behind the other.
  const places = (most: number) => {
    let running = 0
    const waitingForOne: (() => void)[] = []
    return async (work: () => Promise<void>) => {
      if (running >= most) await new Promise<void>((go) => waitingForOne.push(go))
      running++
      try {
        await work()
      } finally {
        running--
        waitingForOne.shift()?.()
      }
    }
  }
  const withSlot = places(QUEUE_AT_ONCE)
  const withRunSlot = places(RUNS_AT_ONCE)

  // ---- workspaces: an agent app started from It's site ----
  //
  // A start is offered as a click is, and taken as one is: claimed, then It is told the run
  // begins (`workspaces.began`) and that the start is handed over, and only then is the app
  // started, with its own command, in the folder the person chose. Handed over first, a start is
  // never offered again, so that no workspace has its app started twice: a connector that stops
  // between the claim and the hand-over leaves the start leased, and the next one gives it back
  // as it starts and takes it again, with nothing begun. The run is noted in `runs.json` before
  // it is given anything, as a reopened run is, and ended with this connector, by the person's
  // Stop, or by its limit (`STARTED_LIMITS`). How it ended is written in the journal before It is
  // told, so that a connector that stops in between tells It the next time it starts.
  /** A run this connector began for a workspace, by the workspace's id. */
  interface Start {
    click: string
    /** The run's name with It, by which It says that the person stopped it. */
    run: string
    harness: string
    /** What `runs.json` notes it under: its conversation where It chose the conversation's id, and otherwise the app and the workspace. */
    key: string
    stop: AbortController
    /** When its agent was last heard from through `it`, by this machine's clock (`/heard`). */
    heard: number
    /** Whether the person asked for it to be stopped. */
    asked: boolean
    /** Its conversation, where It knows it: chosen by It, or said by the agent's own `it`. */
    conversation?: string
    /** The folder it runs in, which its conversation is noted to be held in once It knows the conversation, so that it can be reopened there. */
    folder: string
    /** The files the person sent with the start, which its agent is told of, and writes out with `it save` on the start's action. */
    files?: Offered['files']
  }
  const startsNow = new Map<string, Start>()
  /** Whether It takes the lists of the apps' models as they are said now (`TAKES.machineModels`), as it says at its door. */
  let offersTaken = false
  /** Whether It takes workspaces, as it says at its door (`TAKES.workspaces`): only then are its starts asked for, and what this machine can start reported. */
  let workspacesTaken: boolean | undefined
  /** Reports this machine to It at once, once the report is there to be made: what it can start has changed. */
  let reportNow: () => void = () => {}
  /** The runs this connector began for workspaces, by name, whose ending It has not confirmed: It's word of one of them is not of a run left from before. */
  const startRuns = new Set<string>()
  /** The starts being taken now, by the click's id, with the workspace each is for, and those given back while a run of their workspace from before was still held, with when. */
  const startTaking = new Map<string, string>()
  const startHeldBack = new Map<string, number>()
  /** Each start that is being taken or run, so that a connector that stops waits a moment for each to say how it ended. */
  const startsGoing = new Set<Promise<void>>()
  /** How many workspaces' apps are started at the same time: a start runs for as long as its agent's first turn does, and It's site says why one waits. */
  const withStartSlot = places(STARTS_AT_ONCE)
  /** The folders the workspaces started here run in, the latest last, for the report of this machine's folders. */
  const startedFolders: { path: string; at: number }[] = []
  /** Whether a conversation that this connector is running for a workspace is this one: nothing reopens it beside that run. */
  const startedRunOn = (key: string): boolean =>
    [...startsNow.values()].some((s) => s.key === key || (s.conversation !== undefined && follow(s.conversation) === key))

  /** How each start's run ended, by the run's name, until It has been told. */
  const startEnds = new Map<string, { key: string; outcome: 'ok' | 'failed' | 'stopped'; failure?: string; click?: string; code?: number; cut?: string }>()
  for (const told of startsUntold()) startEnds.set(told.run, told)
  let sendingEnds = false
  /** Tells It how each start's run that has ended ended, and tries again with each pass for any it could not tell. */
  const sendStartEnds = async (): Promise<void> => {
    for (const cut of startsCut.splice(0))
      if (!startEnds.has(cut.run)) startEnds.set(cut.run, { key: cut.key, outcome: 'ok', cut: cut.harness, ...(cut.click ? { click: cut.click } : {}) })
    if (sendingEnds || over || recovery.erased || !startEnds.size) return
    sendingEnds = true
    try {
      for (const [run, end] of [...startEnds]) {
        // One that was found cut off is told so first, by its workspace: the connector that died with it may not have known its conversation
        if (end.cut) {
          if (cutTaken === undefined) continue
          const told =
            !cutTaken ||
            (await call('mutation', api.turns.say, { for: { harness: end.cut, id: end.key }, cut: true })
              .then(() => true)
              .catch(() => false))
          if (!told) continue
        }
        const done = await call('mutation', api.workspaces.ended, {
          key: end.key,
          run,
          outcome: end.outcome,
          ...(end.failure ? { failure: end.failure } : {}),
          ...(end.code !== undefined ? { code: end.code } : {}),
        }).then(
          () => true,
          (err) => {
            // A workspace that is gone, or another machine's, has nothing more to be told
            if (/not_found|forbidden/.test(String((err as { code?: string }).code))) return true
            seldom('start-ended', `could not tell It how a workspace’s run ended (${why(err)}); trying again`)
            return false
          },
        )
        if (!done) continue
        startEnds.delete(run)
        startRuns.delete(run)
        if (end.click) journal('start-ended', end.click)
      }
    } finally {
      sendingEnds = false
    }
  }
  /** Notes how a start's run ended, first in the journal and then with It. */
  const startEnded = async (
    key: string,
    run: string,
    outcome: 'ok' | 'failed' | 'stopped',
    failure?: StartFailure,
    click?: string,
    /** The app's own exit code, where it ended by itself with one. */
    code?: number,
  ): Promise<void> => {
    const coded = code !== undefined ? { code } : {}
    if (click)
      journal('start-ran', click, { workspace: key, run, outcome, ...(failure ? { failure } : {}), ...(code !== undefined ? { code: String(code) } : {}) })
    startEnds.set(run, { key, outcome, ...(failure ? { failure } : {}), ...(click ? { click } : {}), ...coded })
    say(`a workspace’s run (${short(key)}) ended (${outcome === 'failed' ? (failure ?? 'unknown') : outcome})`)
    await sendStartEnds()
  }

  /** What this machine can start from It's site: each connected app It has a command for, at a version It starts, and Claude Code and Codex in T3 Code where T3 Code runs here. */
  const startsHere = (): string[] => {
    const out: string[] = []
    for (const h of found) {
      if (!connected(h.id) || !(STARTED_BY_COMMAND as readonly string[]).includes(h.id)) continue
      const min = KNOWN[h.id as keyof typeof KNOWN]?.min
      if (min && h.version && newer(min, h.version)) continue
      out.push(h.id)
    }
    if (!t3Seen || Date.now() - t3Seen.at > 5000) t3Seen = { at: Date.now(), server: t3Server() }
    if (t3Seen.server?.command?.length && t3Refusal() === undefined) for (const h of START_VIAS.t3.harnesses) if (throughT3(h)) out.push(startRoute(h, 't3'))
    return out
  }
  /** What It was last told of this machine's folders, so that the same is not said again. */
  let foldersSaid = ''
  /** Tells It which folders this machine's conversations run in, for the site to offer, where that has changed. */
  const reportFolders = async (): Promise<void> => {
    if (!workspacesTaken || closing || over || recovery.erased) return
    const folders = machineFolders(startedFolders)
    const said = JSON.stringify(folders)
    if (said === foldersSaid) return
    await call('mutation', api.workspaces.folders, { folders }).then(
      () => {
        foldersSaid = said
      },
      (err) => seldom('folders', `could not tell It which folders this machine has (${why(err)}); trying again`),
    )
  }

  /** Codex's list of its models as last read, by when the file was last written and its size, so that it is read again only once it changes. */
  let codexListed: { stamp: string; offer: StartModelOffer | undefined } | undefined
  const codexOffer = (): StartModelOffer | undefined => {
    const file = codexModelsFile()
    let stamp = 'none'
    try {
      const st = statSync(file)
      stamp = `${st.mtimeMs}:${st.size}`
    } catch {}
    if (codexListed?.stamp !== stamp) codexListed = { stamp, offer: stamp === 'none' ? undefined : codexModelOffer(file) }
    return codexListed.offer
  }
  /** What T3 Code last said it offers for its threads (`t3Offers`), why it did not the last time where it did not, and when it was last asked, which is every five minutes at most, or every minute where it did not say. */
  let t3Offered: { at: number; offers?: StartModels; why?: 'late' | 'failed'; asking?: boolean } = { at: 0 }
  /** Asking the apps which models they have is broken off as this connector ends. */
  const modelsAsked = new AbortController()
  /** The models the other apps have, each as the app itself says when it is asked. */
  const lists = new ModelLists((harness) => {
    if (closing) return Promise.resolve(null)
    const env = harnessEnv()
    return askModels(harness, {
      words: startWords(harness, env).start ?? (process.platform === 'win32' ? null : [PROGRAM[harness] ?? harness]),
      env,
      cwd: home(),
      version: found.find((h) => h.id === harness)?.version ?? null,
      signal: modelsAsked.signal,
    })
  })
  /** The apps whose models are asked for: those that a start can be made of here, and that It takes models for. */
  const askedHere = () =>
    startsHere()
      .filter(isAsked)
      .filter((h) => offersTaken || (MODEL_CHOOSERS_BEFORE as readonly string[]).includes(h))
  /**
   * What each start this machine can make offers to choose: what each app says it has, the models
   * Codex lists here, and for a thread of T3 Code what T3 Code offers for that app. Where one of
   * them has none to say, why. Never one's for another's: T3 Code runs a model by a name of its own.
   */
  const startModelsHere = (): StartModels => {
    const out: StartModels = {}
    for (const route of startsHere()) {
      const [via, harness] = route.includes(':') ? (route.split(':', 2) as [string, string]) : [undefined, route]
      if (via === 't3') {
        const offer = t3Offered.offers?.[harness]
        if (offer || t3Offered.offers || t3Offered.why)
          out[route] = { ...(offer ?? { models: [], efforts: [] }), ...(t3Offered.why ? { why: t3Offered.why } : offer ? {} : { why: 'none' }) }
      } else if (harness === 'codex') out[route] = codexOffer() ?? { models: [], efforts: [], why: codexListed?.stamp === 'none' ? 'none' : 'failed' }
      else if (isAsked(harness)) {
        const offer = lists.offer(harness)
        if (offer) out[route] = offer
      }
    }
    return startModelsOf(out)
  }
  /** What It was last told of what this machine's starts offer to choose, so that the same is not said again. */
  let modelsSaid = ''
  /** Tells It what this machine's starts offer to choose, where that has changed, asking the apps and T3 Code again first where it is time to. */
  const reportModels = async (): Promise<void> => {
    // Nothing is known of what can be started here before It has said which apps are wanted: to tell it that it is nothing would take away what it has
    if (!workspacesTaken || wantedNow === null || closing || over || recovery.erased) return
    const env = harnessEnv()
    const now = askedHere()
    for (const harness of ASKED) {
      if (!now.includes(harness)) lists.forget(harness)
      else {
        const version = found.find((h) => h.id === harness)?.version
        void lists.look(harness, standing(harness, version, env)).then((changed) => (changed ? tellModels() : undefined))
      }
    }
    const server = t3Seen?.server
    if (server && !t3Offered.asking && Date.now() - t3Offered.at > (t3Offered.why ? 60_000 : 5 * 60_000)) {
      t3Offered = { ...t3Offered, at: Date.now(), asking: true }
      const said = await Promise.resolve()
        .then(() => t3Offers(server))
        .catch(() => ({ why: 'failed' as const }))
      // What it said before is kept where it could not be asked this time
      t3Offered = { at: t3Offered.at, ...('offers' in said ? said : { ...(t3Offered.offers ? { offers: t3Offered.offers } : {}), why: said.why }) }
    }
    await tellModels()
  }
  /** The telling itself. Nothing is told while an app that was found has not been asked to the end yet: what It has of it from before, as from the connector before this one, stands until then. */
  function tellModels(): Promise<void> {
    // One at a time, so that an older list never lands after a newer one
    modelsTold = modelsTold
      .then(tellModelsNow)
      .catch((err) => seldom('models', `could not tell It which models this machine offers for a start (${why(err)}); trying again`))
    return modelsTold
  }
  let modelsTold: Promise<void> = Promise.resolve()
  async function tellModelsNow(): Promise<void> {
    if (!workspacesTaken || wantedNow === null || closing || over || recovery.erased) return
    if (t3Offered.asking || askedHere().some((h) => !lists.offer(h))) return
    const offers = startModelsHere()
    // An It from before cannot be told that an app did not answer, and would take it to offer nothing: it keeps what it has
    const unsaid = ([route, o]: [string, StartModelOffer]) => route !== 'codex' && (o.why === 'late' || o.why === 'failed') && !o.models.length
    if (!offersTaken && Object.entries(offers).some(unsaid)) return
    const startModels = offersTaken ? offers : startModelsBefore(offers)
    const said = JSON.stringify(startModels)
    if (said === modelsSaid) return
    await call('mutation', api.workspaces.models, { startModels, ...(offersTaken ? { asked: true } : {}) }).then(
      () => {
        modelsSaid = said
      },
      (err) => seldom('models', `could not tell It which models this machine offers for a start (${why(err)}); trying again`),
    )
  }

  /** A start It offers: taken and run, one at a time for each workspace, and a few at once in all. */
  function startOffered(click: Offered): void {
    const key = click.workspace!
    if (closing || unfitting || recovery.erased || startTaking.has(click.id) || [...startTaking.values()].includes(key) || startsNow.has(key)) return
    // Nor one whose launch in T3 Code may have happened and is being asked after: it is that start's still
    if (t3Launched.get(key)?.maybe) return
    const back = startHeldBack.get(click.id)
    if (back !== undefined && Date.now() - back < HELD_LOOKED_AT_MS) return
    startTaking.set(click.id, key)
    const going: Promise<void> = withStartSlot(() => runStart(click))
      .catch(() => say(`a workspace’s start (${short(key)}) could not be taken (other)`))
      .finally(() => {
        startTaking.delete(click.id)
        startsGoing.delete(going)
      })
    startsGoing.add(going)
  }

  /**
   * Takes a start and runs it: claims it, checks what it asks for, binds a Claude Code
   * workspace to the conversation It chooses for it, tells It the run begins and that the start
   * is handed over, and starts the app with its own command (`starting`), or has T3 Code launch a
   * thread for it (`runT3Start`). How it ended is told It either way, and a start refused before
   * anything ran is ended as failed with why, so that it is never offered again.
   */
  async function runStart(click: Offered): Promise<void> {
    const key = click.workspace!
    if (closing || unfitting || startsNow.has(key)) return
    const [got] = await call<string[]>('mutation', api.delivery.claim, { ids: [click.id] }).catch(() => [] as string[])
    if (!got) return
    journal('start-claimed', click.id, { workspace: key })
    const run = randomUUID()
    const giveBack = async () => {
      journal('start-released', click.id)
      await release(click.id).catch(() => {})
    }
    const failed = (failure: StartFailure) => startEnded(key, run, 'failed', failure, click.id)
    const start = startHere(click.payload)
    if (!start || start.workspace !== key) return failed('invalid')
    // The app is to be connected at the moment its run begins: T3 Code's thread asks only that it is chosen, as a click put to a thread does
    const viaT3 = start.via === 't3'
    if (viaT3 ? !throughT3(start.harness) : !connected(start.harness)) return failed('unsupported')
    // A run of this workspace from before is still held, as one that could not be checked on: nothing is started beside it
    if ([...running.values(), ...unsettled.values()].some((r) => r.workspace === key)) {
      startHeldBack.set(click.id, Date.now())
      say(`a workspace’s start (${short(key)}) waits while a run of it from before is still held`)
      return giveBack()
    }
    const entry: Start = {
      click: click.id,
      run,
      harness: start.harness,
      key: `${start.harness}:${key}`,
      stop: new AbortController(),
      heard: Date.now(),
      asked: false,
      folder: start.folder,
      ...(click.files?.length ? { files: click.files } : {}),
    }
    startsNow.set(key, entry)
    startRuns.add(run)
    try {
      await shellLearned()
      const env = harnessEnv()
      let resume = false
      if (start.harness === 'claude-code' && !viaT3) {
        // Its conversation's id is It's to choose, and the workspace is bound to it before Claude Code says a word
        const session = claudeSessionFor(key)
        entry.key = keyOf('claude-code', session)
        entry.conversation = entry.key
        // A conversation of that id that Claude Code has already written is resumed, and not begun a second time
        resume = claudeWroteAt(session, start.folder, claudeFolder(env)) !== null
        const bound = await call('mutation', api.workspaces.bind, { key, harness: 'claude-code', conversation: session }).then(
          () => 'bound' as const,
          (err) => ((err as { code?: string }).code === 'conflict' ? ('refused' as const) : ('unknown' as const)),
        )
        if (bound === 'refused') return failed('invalid')
        if (bound === 'unknown') return giveBack()
        // Where it is held, so that what is typed to it later reopens it there
        await noteConversation({ harness: 'claude-code', id: session }, start.folder)
      }
      // It is told that the run begins, and that the start is handed over, before anything is started
      const began = await call<{ stopped?: boolean } | null>('mutation', api.workspaces.began, { key, run }).catch(() => undefined)
      if (began === undefined) return giveBack()
      if (began?.stopped) return startEnded(key, run, 'stopped', undefined, click.id)
      journal('start-began', click.id, { workspace: key, run, harness: start.harness, ...(viaT3 ? { via: 't3' } : {}) })
      if (closing || unfitting) return giveBack()
      let handed: 'yes' | 'gone' | 'no' = 'no'
      for (let n = 0; n < 3 && handed === 'no'; n++)
        handed = await call('mutation', api.delivery.handedOff, { id: click.id, route: 'start' }).then(
          () => 'yes' as const,
          (err) => (/conflict|not_found/.test(String((err as { code?: string }).code)) ? ('gone' as const) : ('no' as const)),
        )
      // Another machine has it, or it is gone: nothing is begun here
      if (handed === 'gone') return
      if (handed === 'no') return giveBack()
      journal('start-handed', click.id)
      startedFolders.push({ path: start.folder, at: Date.now() })
      if (startedFolders.length > 100) startedFolders.shift()
      void reportFolders()
      // And it is still connected, or still chosen for T3 Code's thread, as the run begins: the person may have disconnected it meanwhile
      if (viaT3 ? !throughT3(start.harness) : !connected(start.harness)) return failed('unsupported')
      if (viaT3) return await runT3Start(start, entry, failed)
      // Whether a model or an effort was chosen, and never which
      const chose = [start.model ? 'model' : '', start.effort ? 'effort' : ''].filter(Boolean).join(' and ')
      say(`a workspace (${short(key)}) is being started in ${agentOf(start.harness)}${chose ? `, with the ${chose} chosen` : ''}`)
      const ended = await runStarted(start, entry, env, resume)
      await startEnded(key, run, ended.outcome, ended.failure, click.id, ended.code)
    } finally {
      startsNow.delete(key)
    }
  }

  /** The words that start an app on Windows, where its name alone does not say where its program is. */
  const startWords = (harness: string, env: NodeJS.ProcessEnv) =>
    process.platform === 'win32' && harness !== 'codex'
      ? { start: windowsProgram(PROGRAM[harness] ?? harness, env.PATH ?? env.Path ?? '', existsSync, (f) => readFileSync(f, 'utf8')) }
      : {}
  /** Where `it` is installed, which a Claude Code run is allowed to run by its path as well as its name. */
  const itAtNow = () => [
    ...new Set([path.join(home(), 'bin', process.platform === 'win32' ? 'it.exe' : 'it'), process.execPath].filter((p) => /[\\/]it(\.exe)?$/.test(p))),
  ]

  /**
   * Runs a workspace's app with its own command until it ends, and says how it went: `ok` where
   * it ran, `stopped` where the person stopped it, and otherwise `failed` with a code. A run that
   * ends because this connector stops ends as `ok`: the conversation is there, and is reopened
   * for what is typed to it next, told that its turn was cut off. In a mode Claude Code refuses
   * as root, or Codex's requirements forbid, it is run again in the one below, as a reopened run is.
   */
  async function runStarted(
    start: StartPayload,
    entry: Start,
    env: NodeJS.ProcessEnv,
    resume: boolean,
  ): Promise<{ outcome: 'ok' | 'failed' | 'stopped'; failure?: StartFailure; code?: number }> {
    const key = start.workspace
    const harness = start.harness
    const session = entry.conversation ? entry.conversation.slice(entry.conversation.indexOf(':') + 1) : undefined
    const text = describeStart({
      prompt: start.prompt,
      workspace: key,
      folder: start.folder,
      app: harness,
      mode: start.mode ?? null,
      ...(entry.files?.length ? { files: entry.files, action: entry.click } : {}),
    })
    const version = found.find((h) => h.id === harness)?.version ?? null
    const model = `start:${start.model ?? ''}`
    const refusedHere = () => refusedNow(`${claudeFolder(env)}\0${start.folder}`, model)
    const root = harness === 'claude-code' && process.platform !== 'win32' && claudeRefusesRoot(env, process.getuid?.())
    /** The command for the mode asked, or why there is none, as a code. */
    const command = (mode?: string, isFolder?: (folder: string) => boolean): Starting | Carrying | StartFailure => {
      if (resume && session) {
        const again = carrying('claude-code', session, `${text}\n\n${WAS_CUT_OFF} ${LEFT_ENDED}`, {
          codex: null,
          ...((mode ?? start.mode ?? wakeModeFor(harness)) ? { wakeMode: (mode ?? start.mode ?? wakeModeFor(harness))! } : {}),
          ...startWords(harness, env),
          itHome: home(),
          mode: null,
          refused: refusedHere(),
          root,
          itAt: itAtNow(),
        })
        if (typeof again === 'string') return 'unknown'
        return { ...again, env: { [WORKSPACE_VARS.app]: harness, [WORKSPACE_VARS.session]: session } }
      }
      const how = starting(harness, {
        folder: start.folder,
        text,
        workspace: key,
        mode: mode ?? start.mode ?? null,
        ...(wakeModeFor(harness) ? { wakeMode: wakeModeFor(harness)! } : {}),
        model: start.model ?? null,
        effort: start.effort ?? null,
        itHome: home(),
        itAt: itAtNow(),
        codex: codexIn(env),
        version,
        ...startWords(harness, env),
        ...(harness === 'claude-code' ? { refused: refusedHere(), root } : {}),
        ...(session ? { session } : {}),
        ...(isFolder ? { isFolder } : {}),
      })
      return 'failure' in how ? how.failure : how
    }
    // A new conversation's folder is made where it is missing, once nothing else refuses the start
    if (!(resume && session)) {
      const first = command(undefined, () => true)
      if (typeof first === 'string') return { outcome: 'failed', failure: first }
      if (!folderReady(start.folder, key)) return { outcome: 'failed', failure: 'folder_gone' }
    }
    let how = command()
    if (typeof how === 'string') return { outcome: 'failed', failure: how }
    let overtime = false
    let uncertain = false
    /** Its conversation, where It knows it, is told when it is next reopened that this turn was cut off in the middle. */
    const cutShort = () => {
      if (!entry.conversation) return
      cutOff.add(follow(entry.conversation))
      keepCutOff()
    }
    const noticed = harness === 'codex' ? (printed: string) => (CODEX_CHANGED_SAID.test(printed) ? CODEX_MODE_REFUSED : undefined) : undefined
    /** When the app was last started for this, by both clocks. */
    let ran: { at: number; wall: number; run: string } | undefined
    const go = (how: Starting | Carrying) => {
      ran = { at: performance.now(), wall: Date.now(), run: entry.run }
      return carryOn(
        how,
        start.folder,
        { harness, ...(session ? { session } : {}), run: entry.run, workspace: key },
        {
          env,
          ...(noticed ? { noticed } : {}),
          signal: entry.stop.signal,
          ...startedPatience(() => entry.heard),
          keepIn: inHome('logs'),
          unsure: () => {
            uncertain = true
            const run = running.get(entry.key)
            if (run) unsettled.set(entry.key, { ...run, unsure: true })
          },
          // Ended in the middle of its turn, by its limit or badly by itself
          overtime: () => {
            overtime = true
            cutShort()
          },
          brokeOff: cutShort,
          // Written down before it is given anything to do, or it is not to run, as a reopened run is
          began: (pid, since, cgroup) => {
            if (since === undefined) throw new Error('which process it is could not be told')
            const boot = bootId()
            running.set(entry.key, {
              pid,
              since,
              told: SINCE_TOLD,
              run: entry.run,
              unsure: true,
              workspace: key,
              click: entry.click,
              ...(boot ? { boot } : {}),
              ...(cgroup ? { cgroup } : {}),
            })
            try {
              keepRuns(true)
            } catch (err) {
              running.delete(entry.key)
              throw err
            }
          },
        },
      )
    }
    // A Claude Code run is noted as It's from before it starts, so that a turn begun in it is never taken for anyone's choice of mode
    const runFrom = Date.now()
    const ofRuns = harness === 'claude-code' && session && claudeRuns ? [...(claudeRuns.get(session) ?? []), [runFrom, null] as [number, number | null]] : null
    if (ofRuns && session && claudeRuns) {
      claudeRuns.delete(session)
      claudeRuns.set(session, ofRuns)
      if (!keepClaudeRuns()) {
        claudeRuns.get(session)?.pop()
        return { outcome: 'failed', failure: 'unknown' }
      }
    }
    /** Says that this runs in less than was chosen, by a code and the modes' names, as is said of a reopened run: the workspace has the words (`wakeNoteText`). */
    const noted = async (why: 'refused' | 'unreviewed', mode: string, instead: string) => {
      say(`a workspace’s run (${short(key)}) goes in a lesser permission mode than the one chosen (${why})`)
      await call('mutation', api.machines.runNoted, { for: { harness, id: session ?? key }, run: entry.run, why, mode, instead }).catch(() => {})
    }
    /** Runs it, having said where it is started in less than was chosen, and says so too where Claude Code begins it in another mode than it was given, without a word. */
    const run = async (how: Starting | Carrying) => {
      if (how.note?.why === 'refused') await noted('refused', how.note.mode, how.note.instead)
      let looking = harness === 'claude-code' && session !== undefined
      const looked = (async () => {
        while (looking) {
          await new Promise((r) => setTimeout(r, 500))
          const given = claudeRunMode(session!, start.folder, runFrom, claudeFolder(env))
          if (given === null) continue
          if (how.mode && given !== how.mode) {
            claudeRefused.set(refusedKey(`${claudeFolder(env)}\0${start.folder}`, how.mode, model), Date.now())
            await noted('refused', how.note?.mode ?? how.mode, given)
          }
          return
        }
      })()
      try {
        return await go(how)
      } finally {
        looking = false
        await looked
      }
    }
    let ended: string | null = null
    try {
      if ('unreviewed' in how && how.unreviewed) await noted('unreviewed', 'approve-for-me', how.mode ?? 'ask')
      ended = await run(how)
      // Claude Code refused Bypass Permissions as root, and started nothing: started again at once in the mode below
      if (ended === CLAUDE_REFUSED_ROOT && !entry.stop.signal.aborted && !uncertain) {
        claudeRefused.set(refusedKey(`${claudeFolder(env)}\0${start.folder}`, 'bypassPermissions'), Date.now())
        const instead = command()
        if (typeof instead !== 'string' && instead.mode !== 'bypassPermissions') {
          how = instead
          ended = await run(how)
        }
      }
      // (Approve for me where that was chosen, and It started it in Ask for approval by itself)
      const refused = 'unreviewed' in how && how.unreviewed ? 'approve-for-me' : how.mode
      // Codex's requirements forbid the mode: started again in the one below, which allows less, and never in one that allows more
      while (ended === CODEX_MODE_REFUSED && !entry.stop.signal.aborted && !uncertain && how.mode) {
        const below = wakeModeBelow(harness, how.mode)
        if (below === null) break
        const instead = command(below)
        if (typeof instead === 'string') break
        how = instead
        // By the mode it was refused first, whatever was tried since
        if (refused && how.mode) await noted('refused', refused, how.mode)
        ended = await run(how)
      }
    } finally {
      if (ofRuns && !unsettled.has(entry.key)) ofRuns[ofRuns.length - 1]![1] = Date.now()
      keepClaudeRuns()
      if (running.delete(entry.key)) keepRuns()
      if (ran && entry.conversation) runOver(follow(entry.conversation), ran, { stopped: ended === STOPPED && entry.asked, unsure: uncertain })
    }
    // It ran, and ended its turn as these apps end one that their own checks could not finish
    if (ended === CLAUDE_AUTO_UNCHECKED || ended === CODEX_REVIEW_ENDED) ended = null
    if (ended === null) return { outcome: 'ok', code: 0 }
    if (ended === STOPPED) {
      if (entry.asked) return { outcome: 'stopped' }
      // Ended with this connector, or because this machine does not fit the It it joined: the conversation is there, cut off
      if (entry.conversation) {
        cutOff.add(follow(entry.conversation))
        cutUntold.add(follow(entry.conversation))
        keepCutOff()
        // Before its run is said to have ended, so that its workspace is not said to have finished in between
        await tellCut().catch(() => {})
      }
      return { outcome: 'ok' }
    }
    if (overtime) return { outcome: 'failed', failure: 'timed_out' }
    const word = wakeWhy(ended)
    // The app's own exit code, where it ended by itself with one, as `carryOn` says it
    const code = / exited with (\d+)$/.exec(ended)?.[1]
    return {
      outcome: 'failed',
      failure: word === 'not_found' ? 'not_found' : word === 'unnoted' ? 'unknown' : 'exited',
      ...(code !== undefined ? { code: Number(code) } : {}),
    }
  }

  /** Why T3 Code launched no thread, as a code of `START_FAILURES`. */
  const T3_FAILED: Record<T3LaunchFailure, StartFailure> = {
    t3_unreachable: 't3_unreachable',
    t3_no_project: 't3_no_project',
    t3_no_model: 't3_no_model',
    t3_mode: 't3_mode',
    t3_refused: 't3_refused',
    t3_unanswered: 't3_unreachable',
    folder_gone: 'folder_gone',
  }
  /**
   * Makes a workspace's folder where nothing is at its path (`makeFolder`), and says so by the
   * workspace's id, and never by the folder. Whether the folder is there now.
   */
  const folderReady = (folder: string, key: string): boolean => {
    const made = makeFolder(folder)
    if ('code' in made) say(`a workspace’s folder could not be made (${short(key)}, ${made.code})`)
    else if (made.made) say(`a workspace’s folder was made (${short(key)})`)
    return !('code' in made)
  }
  /** Whether a start's folder is named by a whole path It takes: only such a one is ever made. */
  const folderTaken = (folder: string): boolean => wholePath(folder) && folder.length <= FOLDER_PATH_MOST && !folder.includes('\0')
  /** What T3 Code is asked for a workspace's thread: the same each time the launch is asked for, since it is one launch. */
  const t3Launching = (start: StartPayload, click: string, files: Offered['files']) => ({
    harness: start.harness,
    folder: start.folder,
    text: describeStart({
      prompt: start.prompt,
      workspace: start.workspace,
      folder: start.folder,
      app: start.harness,
      mode: start.mode ?? null,
      ...(files?.length ? { files, action: click } : {}),
    }),
    title: start.prompt,
    workspace: start.workspace,
    mode: start.mode ?? null,
    ...(wakeModeFor(start.harness) ? { wakeMode: wakeModeFor(start.harness)! } : {}),
    model: start.model ?? null,
    effort: start.effort ?? null,
    folderReady: () => folderReady(start.folder, start.workspace),
  })
  /**
   * Has T3 Code launch a workspace's thread, in the project that is the folder, with what the agent
   * is told as the thread's first message. T3 Code then runs the agent app in the thread, and the
   * start's own run is over once it is launched. A launch T3 Code did not answer is asked again, a
   * few times, under the same ids, which T3 Code takes for the same launch. The conversation T3
   * Code begins in the thread is learned from it afterwards and bound (`bindThread`).
   */
  async function runT3Start(start: StartPayload, entry: Start, failed: (failure: StartFailure) => Promise<void>): Promise<void> {
    const key = start.workspace
    const server = t3Server()
    if (!server) return failed('t3_unreachable')
    if (!folderTaken(start.folder)) return failed('invalid')
    let launched: Awaited<ReturnType<typeof t3Launch>> = { failure: 't3_unreachable', why: '' }
    for (let n = 0; n < 4 && !closing; n++) {
      launched = await t3Launch(server, t3Launching(start, entry.click, entry.files))
      if (!('failure' in launched) || launched.failure !== 't3_unanswered') break
      await new Promise((r) => setTimeout(r, 1000 * 2 ** n))
    }
    // Taken by T3 Code, perhaps, with its answer lost each time: the thread may be there, so the
    // launch is noted as one that may have happened and asked after, and the start is not ended yet
    if ('failure' in launched && launched.failure === 't3_unanswered' && !closing) {
      noteLaunched(key, { harness: start.harness, thread: null, at: Date.now(), maybe: { click: entry.click, run: entry.run } })
      if (entry.asked) launchStops.add(key)
      say(`a workspace’s launch in T3 Code (${short(key)}) was not answered, and is asked after (t3_unanswered)`)
      void findLaunch(key)
      return
    }
    if ('failure' in launched) return failed(T3_FAILED[launched.failure])
    say(`a workspace (${short(key)}) was launched as a thread of T3 Code`)
    noteLaunched(key, { harness: start.harness, thread: launched.thread, at: Date.now() })
    // Stopped by the person while T3 Code was launching it: the thread is stopped there as soon as it is there
    if (entry.asked) void t3Stop(server, launched.thread, `${key}:launch`)
    void bindThread(key)
    await startEnded(key, entry.run, 'ok', undefined, entry.click)
  }

  /**
   * The workspaces whose thread T3 Code launched and whose conversation It has not yet bound: by
   * the workspace's id, the app, the thread and when it was launched. Kept in a file of its own so
   * that a connector that starts again goes on looking. A file that is not as It wrote it is read
   * as none: what it held is only that much less looked for.
   */
  const t3LaunchedFile = () => inHome('t3-launched.json')
  /**
   * `thread` is null for a launch T3 Code may have taken without its answer reaching It: `maybe`
   * then names the start's action and run, by which the launch is asked again under its own ids
   * until T3 Code names the thread or refuses it (`findLaunch`), and the start is ended only then.
   */
  type Launched = { harness: string; thread: string | null; at: number; maybe?: { click: string; run: string } }
  const t3Launched = new Map<string, Launched>()
  for (const [key, was] of Object.entries(readJson<Record<string, unknown>>(t3LaunchedFile()) ?? {})) {
    const w = was as { harness?: unknown; thread?: unknown; at?: unknown; maybe?: { click?: unknown; run?: unknown } } | null
    if (!isWorkspaceId(key) || typeof w?.harness !== 'string' || typeof w.at !== 'number') continue
    if (typeof w.thread === 'string' && w.thread) t3Launched.set(key, { harness: w.harness, thread: w.thread, at: w.at })
    else if (w.thread === null && typeof w.maybe?.click === 'string' && typeof w.maybe.run === 'string')
      t3Launched.set(key, { harness: w.harness, thread: null, at: w.at, maybe: { click: w.maybe.click, run: w.maybe.run } })
  }
  /** How long after its launch a thread's conversation is looked for. */
  const T3_BIND_MS = 24 * 3_600_000
  /**
   * And for how long that is every second. T3 Code makes the thread's worktree and starts its app
   * first, which takes seconds or a minute, and until the conversation is found nothing its agent
   * says or shows is the workspace's.
   */
  const T3_BIND_SOON_MS = 2 * 60_000
  const keepLaunched = () => {
    if (over || recovery.erased) return
    try {
      if (t3Launched.size) writePrivate(t3LaunchedFile(), Object.fromEntries(t3Launched))
      else rmSync(t3LaunchedFile(), { force: true })
    } catch (err) {
      seldom('t3-launched', `the note of the threads of T3 Code launched for workspaces could not be written (${why(err)})`)
    }
  }
  const noteLaunched = (key: string, launched: Launched) => {
    t3Launched.set(key, launched)
    while (t3Launched.size > 100) t3Launched.delete(t3Launched.keys().next().value!)
    keepLaunched()
  }
  /** The thread of each workspace this connector bound to its thread's conversation, by the workspace's id, the latest last. */
  const threadBound = new Map<string, string>()
  /** The workspaces whose thread's conversation is being looked for now. */
  const binding = new Set<string>()
  /** By the workspace, has the next look for it made now, while one is waited for. */
  const bindSooner = new Map<string, () => void>()
  /**
   * Looks, every second at first and then less and less often, and as soon as a command of its
   * agent's shows that the thread runs it, for the conversation T3 Code runs in a workspace's thread, and once
   * it has one binds the workspace to it and notes that the thread holds it, so that everything
   * typed to the workspace goes to the thread and nowhere else. Looked for until it is found, for
   * a day after the launch at most, while this connector runs.
   */
  async function bindThread(key: string): Promise<void> {
    if (binding.has(key)) return
    binding.add(key)
    try {
      for (let wait = 1000; !closing && !over; ) {
        const launched = t3Launched.get(key)
        if (!launched?.thread || Date.now() - launched.at > T3_BIND_MS) break
        if (!t3Seen || Date.now() - t3Seen.at > 5000) t3Seen = { at: Date.now(), server: t3Server() }
        const server = t3Seen.server
        const now = server ? await t3ThreadConversation(server, launched.thread!).catch(() => undefined) : undefined
        if (now) {
          const said = await call('mutation', api.workspaces.bind, { key, harness: now.harness, conversation: now.id }).then(
            () => 'bound' as const,
            (err) => (/conflict|not_found|invalid/.test(String((err as { code?: string }).code)) ? ('refused' as const) : ('unknown' as const)),
          )
          if (said === 'bound') {
            noteThread(keyOf(now.harness, now.id), launched.thread!)
            // Kept by the workspace's id as well, for a stop It names that way in the moment before it has its conversation
            threadBound.set(key, launched.thread!)
            while (threadBound.size > 100) threadBound.delete(threadBound.keys().next().value!)
            say(`a workspace (${short(key)}) runs in its thread of T3 Code, and is bound to its conversation`)
          } else if (said === 'refused') say(`a workspace (${short(key)}) could not be bound to its thread’s conversation (refused)`)
          if (said !== 'unknown') {
            t3Launched.delete(key)
            keepLaunched()
            break
          }
        }
        await new Promise<void>((looked) => {
          bindSooner.set(key, looked)
          setTimeout(looked, wait).unref?.()
        })
        // Where T3 Code gave no session its command is run again for each look, so those come seldom
        wait = Date.now() - launched.at < T3_BIND_SOON_MS && t3Refusal() === undefined ? 1000 : Math.min(wait * 2, 30_000)
      }
    } finally {
      binding.delete(key)
      bindSooner.delete(key)
    }
  }
  /**
   * Ends, one way or the other, each start that the journal says was handed over and never ran:
   * the connector before this one stopped after the hand-over, which means the start is never
   * offered again, and before it wrote the run down, which means nothing of the run is known.
   * Never is an app started a second time for one start:
   *
   * - Claude Code, whose conversation It named, is begun again under that name: resumed where
   *   Claude Code has the conversation, and started where it has not, which it has not where the
   *   app never began, since a run is given what it was asked only once it is written down.
   * - A thread of T3 Code is asked after as a launch that may have happened (`findLaunch`), whose
   *   own ids T3 Code answers with the thread it made, or makes it now.
   * - Any other app chooses its conversation itself, so It cannot tell whether it began: the start
   *   is ended as failed with `cut_off`, and the person can start it again.
   *
   * A start whose run was written down is ended as a run from before is (`settleRun`), and is
   * passed over here.
   */
  async function recoverStarts(): Promise<void> {
    // Which apps the person has connected is known first, once It has said which they chose
    for (const until = Date.now() + 60_000; wantedNow === null && Date.now() < until && !closing; ) await new Promise((r) => setTimeout(r, 200))
    const written = new Set([...unsettled.values(), ...running.values()].flatMap((r) => (r.click ? [r.click] : [])))
    for (const cut of startsCut) if (cut.click) written.add(cut.click)
    for (const h of startsHandedNotRun()) {
      if (written.has(h.click) || startsNow.has(h.key) || over || closing) continue
      say(`a workspace’s start (${short(h.key)}) was handed over and never ran before It last stopped (cut_off)`)
      if (h.via === 't3' && h.harness) {
        noteLaunched(h.key, { harness: h.harness, thread: null, at: Date.now(), maybe: { click: h.click, run: h.run } })
        startRuns.add(h.run)
        void findLaunch(h.key)
        continue
      }
      if (h.harness !== 'claude-code') {
        await startEnded(h.key, h.run, 'failed', 'cut_off', h.click)
        continue
      }
      // Claude Code: what was asked is read again from the start's own action, and the run begun again under the conversation It named
      const action = await call<{ payload: string; files?: Offered['files'] } | null>('query', api.delivery.get, { id: h.click }).catch(() => null)
      const start = action ? startHere(action.payload) : null
      if (!start || start.workspace !== h.key) {
        await startEnded(h.key, h.run, 'failed', 'cut_off', h.click)
        continue
      }
      if (!connected('claude-code')) {
        await startEnded(h.key, h.run, 'failed', 'unsupported', h.click)
        continue
      }
      const run = randomUUID()
      const session = claudeSessionFor(h.key)
      const entry: Start = {
        click: h.click,
        run,
        harness: 'claude-code',
        key: keyOf('claude-code', session),
        conversation: keyOf('claude-code', session),
        stop: new AbortController(),
        heard: Date.now(),
        asked: false,
        folder: start.folder,
        ...(action?.files?.length ? { files: action.files } : {}),
      }
      startsNow.set(h.key, entry)
      startRuns.add(run)
      try {
        const began = await call<{ stopped?: boolean } | null>('mutation', api.workspaces.began, { key: h.key, run }).catch(() => undefined)
        // The old run is ended under its own name where It could not be told of the new one
        if (began === undefined) {
          await startEnded(h.key, h.run, 'failed', 'cut_off', h.click)
          continue
        }
        if (began?.stopped) {
          await startEnded(h.key, run, 'stopped', undefined, h.click)
          continue
        }
        journal('start-began', h.click, { workspace: h.key, run, harness: 'claude-code' })
        journal('start-handed', h.click)
        await shellLearned()
        const env = harnessEnv()
        const resume = claudeWroteAt(session, start.folder, claudeFolder(env)) !== null
        const ended = await runStarted(start, entry, env, resume)
        await startEnded(h.key, run, ended.outcome, ended.failure, h.click, ended.code)
      } finally {
        startsNow.delete(h.key)
      }
    }
  }
  /** The workspaces whose launch may have happened that the person has asked to stop meanwhile: the thread is stopped as soon as T3 Code names it. */
  const launchStops = new Set<string>()
  /** How long a launch that may have happened is asked after, from when it was first asked for. */
  const T3_MAYBE_MS = 30 * 60_000
  /** The launches being asked after now, by the workspace. */
  const finding = new Set<string>()
  /**
   * Asks T3 Code again, now and then, for a launch it may have taken without its answer reaching
   * It, under the launch's own ids, which T3 Code answers with the thread it made the first time,
   * or makes it now where it never had it. What the launch was is read again from the start's
   * own action, which this machine may read. Once T3 Code names the thread it is noted, bound as
   * any launched thread is, and stopped where the person asked for that meanwhile, and only then
   * is the start ended: `ok`, or `stopped`. One T3 Code refuses, or that half an hour of asking
   * does not settle, is ended as failed with why.
   */
  async function findLaunch(key: string): Promise<void> {
    if (finding.has(key)) return
    finding.add(key)
    const end = async (outcome: 'ok' | 'failed' | 'stopped', failure?: StartFailure) => {
      const was = t3Launched.get(key)
      if (!was?.maybe) return
      const { click, run } = was.maybe
      if (outcome === 'failed') t3Launched.delete(key)
      else t3Launched.set(key, { harness: was.harness, thread: was.thread, at: was.at })
      keepLaunched()
      await startEnded(key, run, outcome, failure, click)
    }
    try {
      for (let wait = 5000; !closing && !over; wait = Math.min(wait * 2, 60_000)) {
        const was = t3Launched.get(key)
        if (!was?.maybe) return
        if (Date.now() - was.at > T3_MAYBE_MS) {
          say(`a workspace’s launch in T3 Code (${short(key)}) was given up on (t3_unanswered)`)
          return await end('failed', 't3_unreachable')
        }
        if (!t3Seen || Date.now() - t3Seen.at > 5000) t3Seen = { at: Date.now(), server: t3Server() }
        const server = t3Seen.server
        const action = server
          ? await call<{ payload: string; files?: Offered['files'] } | null>('query', api.delivery.get, { id: was.maybe.click }).catch((err) =>
              /not_found/.test(String((err as { code?: string }).code)) ? null : undefined,
            )
          : undefined
        if (action === null) return await end('failed', 't3_unreachable')
        const start = action ? startHere(action.payload) : null
        if (server && action && !(start && folderTaken(start.folder))) return await end('failed', 'invalid')
        if (server && start) {
          const launched = await t3Launch(server, t3Launching(start, was.maybe.click, action?.files))
          if (!('failure' in launched)) {
            t3Launched.set(key, { ...was, thread: launched.thread })
            keepLaunched()
            say(`a workspace’s launch in T3 Code (${short(key)}) was found, as a thread of T3 Code`)
            const stopped = launchStops.delete(key)
            if (stopped) await t3Stop(server, launched.thread, `${key}:launch`)
            void bindThread(key)
            return await end(stopped ? 'stopped' : 'ok')
          }
          if (launched.failure !== 't3_unanswered' && launched.failure !== 't3_unreachable') return await end('failed', T3_FAILED[launched.failure])
        }
        await new Promise((r) => setTimeout(r, wait).unref?.())
      }
    } finally {
      finding.delete(key)
    }
  }
  for (const [key, launched] of t3Launched) {
    if (launched.thread) void bindThread(key)
    else if (launched.maybe) {
      startRuns.add(launched.maybe.run)
      void findLaunch(key)
    }
  }

  /**
   * The stops It keeps for this machine's conversations, as It last gave them, put to the thread
   * of T3 Code that holds each conversation, as T3 Code's own Stop, since It runs nothing there to
   * end itself. A stop is done once T3 Code has taken it: until then it is tried again, a little
   * later each time, for up to `T3_STOP_TRYING_MS` from when it was first heard, and then given up
   * on with a line in the log by its code. One whose thread is not known yet waits for it the same
   * way, and a launch that may have happened takes it with it (`launchStops`).
   *
   * Which stops are acted on: every stop asked after this connector first heard which there were,
   * and of those it heard then, as one asked while no connector was running, each asked in the
   * last `T3_STOP_FRESH_MS`. A turn that a stop was meant for, and that went on for longer than
   * that, is far less likely to be what runs in the thread now than one the person began there
   * since, which an old stop put to the thread would end.
   */
  const T3_STOP_FRESH_MS = 10 * 60_000
  const T3_STOP_TRYING_MS = 10 * 60_000
  /** The latest stop of each conversation that is done with, put to its thread or given up on, by when it was asked. */
  const stopsDone = new Map<string, number>()
  /** The stops still to be put to a thread, by the conversation (or the workspace, before its conversation is known). */
  const stopsPending = new Map<string, { sessionId: string; at: number; first: number; next: number; wait: number; trying: boolean }>()
  let stopsHeard = false
  const stopThreads = (stops: readonly { harness: string; sessionId: string; at: number }[]) => {
    const now = Date.now()
    for (const s of stops) {
      const key = follow(keyOf(s.harness, s.sessionId))
      if ((stopsDone.get(key) ?? -1) >= s.at || (stopsPending.get(key)?.at ?? -1) >= s.at) continue
      // Of those there were when this connector first heard, only the ones asked lately
      if (!stopsHeard && now - s.at > T3_STOP_FRESH_MS) {
        stopsDone.set(key, s.at)
        continue
      }
      stopsPending.set(key, { sessionId: s.sessionId, at: s.at, first: now, next: 0, wait: 1000, trying: false })
    }
    while (stopsDone.size > 500) stopsDone.delete(stopsDone.keys().next().value!)
    stopsHeard = true
    void deliverStops()
  }
  /** Puts each stop that is due to its thread, and lets go of it once T3 Code has taken it, or it has been tried for as long as a stop is. */
  const deliverStops = async () => {
    const now = Date.now()
    for (const [key, p] of [...stopsPending]) {
      if (p.trying || now < p.next) continue
      const done = (said: string | null) => {
        stopsPending.delete(key)
        stopsDone.set(key, p.at)
        if (said) say(said)
      }
      // A workspace whose launch may have happened takes the stop with it: the thread is stopped once T3 Code names it
      const launching = isWorkspaceId(p.sessionId) ? t3Launched.get(p.sessionId) : undefined
      if (launching?.maybe && !launching.thread) {
        launchStops.add(p.sessionId)
        done(null)
        continue
      }
      const thread = notedThread(key) ?? (isWorkspaceId(p.sessionId) ? (launching?.thread ?? threadBound.get(p.sessionId)) : undefined)
      const again = () => {
        if (Date.now() - p.first > T3_STOP_TRYING_MS)
          return done(`a stop of a conversation held in a thread of T3 Code (${short(key)}) was given up on (${thread ? 't3_refused' : 't3_no_thread'})`)
        p.next = Date.now() + p.wait
        p.wait = Math.min(p.wait * 2, 60_000)
      }
      if (!thread) {
        // No thread is known for it at all, and none may be coming: a stop for a conversation no thread holds is none of T3 Code's
        if (!isWorkspaceId(p.sessionId)) {
          done(null)
          continue
        }
        again()
        continue
      }
      if (!t3Seen || Date.now() - t3Seen.at > 5000) t3Seen = { at: Date.now(), server: t3Server() }
      const server = t3Seen.server
      if (!server) {
        again()
        continue
      }
      p.trying = true
      const refused = await t3Stop(server, thread, `${key}:${p.at}`).catch(() => 'T3 Code could not be asked')
      p.trying = false
      if (stopsPending.get(key) !== p) continue
      if (refused === null) done(`a conversation held in a thread of T3 Code (${short(key)}) was stopped there, as the person asked`)
      else again()
    }
  }
  /**
   * Puts a click in its harness's own queue, behind any earlier click for the same conversation.
   * False when it has to wait before it is tried again: the clicks behind it for the same
   * conversation then wait too, so that what was pressed first still arrives first.
   */
  function queue(click: Offered, reopening: boolean, t3?: { server: T3; thread: string }): boolean {
    if (closing || unfitting) return false
    const key = follow(keyOf(click.session!.harness, click.session!.id))
    // A conversation's copies can hold back only its own queue. Restored copies expire
    // independently of session evidence; a missing session does not prove a turn ended.
    if (recovery.accepted.size >= ACCEPTED_MOST) return false
    if (!reopening && !queueing.has(click.id) && waiterRoom(key) === 0) return false
    let tried = queueTries.get(tag(click))
    if (queueing.has(click.id)) return true
    // Tried one way and now to go the other: its conversation was closed and is open, or was
    // open and is closed. What stood in the way of the one says nothing of the other, so it is
    // tried at once, and nothing behind it waits out a pause that was for something else.
    if (tried && tried.reopening !== reopening) {
      queueTries.delete(tag(click))
      tried = undefined
    }
    // Its tries are used up and it is on offer again (the machine that had taken it let it
    // go): it is set aside again, and does not hold up its conversation's later clicks. A
    // click whose conversation's clicks go to its thread of T3 Code and nowhere else is never
    // set aside: nothing would bring it back once T3 Code takes messages again. It waits for
    // T3 Code however long that takes, and is tried again after the longest of the pauses.
    if (tried && tried.n >= QUEUE_WAITS.length && !t3Only(key)) {
      toPark.set(click.id, { for: click.session, tag: tag(click), retry: tried.retry })
      return true
    }
    if (queueing.size >= 50 || (tried && Date.now() - tried.at < QUEUE_WAITS[Math.min(tried.n, QUEUE_WAITS.length - 1)]!)) return false
    // In line by the conversation as it is now, whichever of its ids the click names: a
    // conversation that was cleared carries on under another id, and its pages still name the
    // old one. Two hand-overs of one conversation side by side read and let go of each other's
    // notes of how a run ended, and each of four repairs to that left another way for it to
    // happen. One at a time, there is no other hand-over's note to meet.
    // Every line that is this conversation's by now: also one that was begun under an id the
    // conversation has since been found to have had
    const before = [...queues].filter(([line]) => follow(line) === key).map(([, pending]) => pending)
    // A reopening does not stand in line behind another hand-over of its conversation. It
    // stays with It, where the add-on of the app that is being reopened can take it as soon
    // as it asks, and is looked at again when that hand-over is over.
    if (reopening && before.length) return false
    queueing.add(click.id)
    // Discovery advances while a command waits for its place. Keep this conversation's
    // offers with it, especially the attended click that permits this turn. Claims still
    // check ownership and whether each click is pending when the command gets its place.
    const offered = inbox.filter((c) => c.session?.harness === click.session!.harness && c.session?.id === click.session!.id)
    const done = { handed: false }
    const next = Promise.all(before).then(() => (reopening ? withRunSlot : withSlot)(() => queueNow(click, reopening, offered, t3, done)))
    queues.set(key, next)
    void next.then(() => {
      if (queues.get(key) === next) queues.delete(key)
      // What waited for a hand-over that handed its click over, as what was done while a reopened
      // run of the conversation was finishing does, is looked at again at once, and not at the
      // next second. One that handed nothing over leaves its click as it was, and what kept it
      // back is asked about again at the next second: asked again at once, it is asked without pause.
      if (done.handed) soon(0)
    })
    return true
  }

  /** Looks at what is waiting again in a moment, and not only at the next second: what is reopened at once is not kept waiting for the clock. */
  let sooner: ReturnType<typeof setTimeout> | undefined
  let soonerAt = 0
  const soon = (ms: number) => {
    const at = steady() + ms
    if (sooner && soonerAt <= at) return
    // A discovery retry may be a minute away. A click whose route is ready sooner keeps
    // its earlier pass, rather than waiting for that retry or the next one-second tick.
    if (sooner) clearTimeout(sooner)
    soonerAt = at
    sooner = setTimeout(() => {
      sooner = undefined
      // A pass that is under way may have looked before what this is for: another follows it
      if (routing) return soon(50)
      void route()
    }, ms)
    sooner.unref?.()
  }
  /**
   * Whether what is on offer changed while a pass was under way, which may have looked before
   * it did: another pass follows that one at once, and not at the next second.
   */
  let changedMeanwhile = false
  /** How many passes in a row have put off the word to the add-ons (`ring`) for the one that follows. */
  let ringOwed = 0
  /** And at how many it is put off no more, so that a page that never stops sending keeps nothing back. */
  const RING_OWED_MOST = 5
  const offersChanged = () => {
    if (routing) changedMeanwhile = true
    else void route()
  }
  async function route(): Promise<void> {
    if (routing || closing || unfitting || recovery.erased) return
    routing = true
    stillOpen()
    try {
      // Discovery outlives the click that started it, including a completed fallback delivery.
      for (const [key, session] of t3Pending) if (throughT3(session.harness)) t3For(key, session)
      await retireLostClaims()
      await recovery
        .pruneWaiters(Date.now(), (key, restored) => (!restored || sessions.has(follow(key))) && !turnRunning(follow(key), Date.now()))
        .catch(cleanupFailed)
      if (givingBack === 'due') {
        const asked = await recoverBatch()
        if (asked === null) {
          // An expired lease is still hidden until the backend requeues it. Only a complete
          // recovery answer proves that older work no longer waits behind a newer click.
          soon(1000)
          return
        } else {
          await recovery.recover(
            asked.back,
            (asked.routes ?? []).flatMap((row) => (row.session ? [[row.id, keyOf(row.session.harness, row.session.id)]] : [])),
            asked.person,
          )
          for (const id of asked.back) comingBack.add(id)
          for (const id of asked.back) journal('released', id)
          if (!asked.done) {
            soon(1000)
            return
          }
          givingBack = 'asked'
        }
      }
      if (givingBack === 'asked') {
        // A current inbox row is evidence too, including for an older backend.
        const seen = inbox.filter((c) => comingBack.has(c.id))
        if (seen.length) {
          await recovery.retire(seen.map((c) => c.id))
          for (const c of seen) comingBack.delete(c.id)
        }
        if (comingBack.size) {
          const ids = [...comingBack].slice(0, RECOVERY_BATCH)
          try {
            const rows = legacyRecover
              ? await Promise.all(
                  ids.map(async (id) => {
                    try {
                      const click = await call<Offered & { delivery: string }>('query', api.delivery.get, { id })
                      if (!click) throw new Error('unanswered')
                      if (click.delivery === 'pending') {
                        // Older get answers do not say whether a pending click is parked.
                        // Keep its ordering hold until the inbox actually offers it, without
                        // preventing unrelated conversations from receiving their clicks.
                        if (click.session && !recovery.targets.has(id)) await recovery.recover([], [[id, keyOf(click.session.harness, click.session.id)]])
                        throw new Error('waiting for the recovered click to be offered')
                      }
                      return { id, click: null }
                    } catch (err) {
                      if ((err as { code?: string }).code === 'not_found') return { id, click: null }
                      throw err
                    }
                  }),
                )
              : await call<{ id: string; click: Offered | null }[]>('query', api.delivery.recover, { ids })
            if (!Array.isArray(rows) || rows.length !== ids.length || rows.some((r, i) => r.id !== ids[i] || (r.click !== null && r.click?.id !== r.id)))
              throw new Error('incomplete recovery')
            await recovery.retire(rows.map((row) => row.id))
            for (const row of rows) comingBack.delete(row.id)
            for (const row of rows) if (row.click) recoveredClicks.set(row.id, row.click)
          } catch (err) {
            if (/could not find/i.test(String((err as Error)?.message ?? err))) legacyRecover = true
            for (const id of ids) {
              comingBack.delete(id)
              comingBack.add(id)
            }
          }
          if (comingBack.size) {
            soon(1000)
            if ([...comingBack].some((id) => !recovery.targets.has(id))) return
          }
        }
        if (!comingBack.size) givingBack = 'done'
      }
      let now = Date.now()
      // Telling It what was handed over is done beside this, never ahead of it: a slow answer
      // there must not hold up renewing leases or taking new clicks
      void confirmAll()
      void parkAll()
      void unparkAll()
      // A held click stays held while something will come for it: an add-on that is asking, or
      // a Codex turn that is still running and will reach a hook. Otherwise it goes back, so
      // another route can have it.
      /** Gives back a click that is held for an app the person has since disconnected: it is given to nothing there. Whether it was. */
      const disconnected = async (id: string, h: Held): Promise<boolean> => {
        if (!h.click.session || chosen(h.click.session.harness)) return false
        held.delete(id)
        journal('released', id)
        say(`click ${id} was kept for an agent app that is not connected any more; it goes back to waiting`)
        await release(id).catch(() => {})
        return true
      }
      // How long each has been held is counted by the clock that is never set back
      const at = steady()
      for (const [id, h] of held) {
        if (await disconnected(id, h)) continue
        const s = sessions.get(h.key)
        const listening = !h.forHook && s !== undefined && now - s.seen < LIVE_MS
        const hookComing = h.forHook && turnRunning(h.key, now) && at - h.claimedAt < HOOK_HOLD_MS
        if (listening || hookComing) {
          if (at < h.leaseUntil - LEASE_MS + RENEW_MS) continue
          // Only a renewal the backend confirmed extends the lease. Past it the click may be
          // someone else's, so serving it from here stops.
          // Counted from before the request went out: the backend's clock started no later than that
          const asked = steady()
          const attempt = claimAttempts.get(id)
          const kept = await call<string[]>('mutation', api.delivery.renew, { ids: [id], ...byReceipts([id]) }).catch(() => null)
          // While that was being asked, the click may have been handed over or given to a waiting
          // agent: it is not held here then, and nothing about it is lost
          if (held.get(id) !== h) continue
          // Or the person may have disconnected its app, and then it is not kept a moment longer
          if (await disconnected(id, h)) continue
          if (kept?.includes(id)) h.leaseUntil = asked + LEASE_MS
          else if (kept !== null || at > h.leaseUntil - 2000) {
            held.delete(id)
            // A refused renewal proves this claim is over. An unanswered renewal does not.
            // Stop serving it even if saving the cleanup fails, and retry that save separately.
            if (kept !== null) {
              lostClaims.set(id, attempt)
              await retireLostClaims()
            }
            journal('lost', id)
            say(
              `click ${id} is not this machine's to deliver any more (${kept === null ? 'It could not be reached to keep it' : 'It gave it to another'}); it goes back to waiting`,
            )
          }
        } else if (at - h.claimedAt > HOLD_MS && !h.served) {
          held.delete(id)
          journal('released', id)
          say(`click ${id} was kept for ${h.forHook ? 'a Codex turn that ended without taking it' : 'an add-on that stopped asking'}; it goes back to waiting`)
          await release(id).catch(() => {})
        } else if (at > h.leaseUntil - 2000) {
          held.delete(id)
          journal('lost', id)
        }
      }
      // Oldest first, so that what was pressed first arrives first. A conversation whose earlier
      // click is waiting to be tried again has its later ones wait behind it.
      const waitingBehind = new Set([...yielding.keys()].filter(isYielding))
      /** Conversations whose app takes nothing just now, by why: each of their clicks waits, and says so on its own page. */
      const refusedHere = new Map<string, string>()
      // A click that held its conversation's line holds it until it is known to be done with:
      // delivered, set aside, or so long gone from what is offered that something else has it.
      // Being absent for a moment proves nothing: it is absent while its lease is given back.
      for (const [line, id] of stalled) {
        const done = toConfirm.has(id) || toPark.has(id) || [...parked.keys()].some((p) => p.startsWith(`${id}|`))
        const longGone = !queueing.has(id) && !inbox.some((c) => c.id === id) && now - (stalledAt.get(id) ?? 0) > LEASE_MS + 90_000
        if (done || longGone) {
          stalled.delete(line)
          stalledAt.delete(id)
        }
      }
      /**
       * How long a click has been there. That is told by when this machine first saw it, as well
       * as by when It says it was made: the second is by It's clock, and a joined machine whose
       * own is three quarters of a minute behind waited that long before every reopening.
       */
      const beenThere = (click: Offered, now: number): number => {
        const here = steady()
        if (!firstSeen.has(click.id)) {
          if (firstSeen.size > 5000) firstSeen.clear()
          firstSeen.set(click.id, here)
        }
        return Math.max(now - click.at, here - firstSeen.get(click.id)!)
      }
      const offeredHere = new Map([...inbox, ...recoveredClicks.values()].map((c) => [c.id, c]))
      // Await one shared snapshot before deciding routes. HTTP requests continue to be served;
      // all session, ownership and wake checks below use the state after discovery completes.
      const openThisPass =
        connected('claude-code') &&
        Date.now() - connectorBegan >= NOT_HEARD_MS &&
        [...offeredHere.values()].some((c) => c.session?.harness === 'claude-code' && reopenable(c))
          ? await openNow()
          : []
      if (closing || unfitting || recovery.erased) return
      now = Date.now()

      for (const id of t3Waits.keys()) if (!offeredHere.has(id)) t3Waits.delete(id)
      for (const [id, held] of t3HoldFrom)
        if (offeredHere.has(id)) held.seen = steady()
        else if (steady() - held.seen > T3_HOLD_KEPT_MS) {
          t3HoldFrom.delete(id)
          t3HeldSaid.delete(id)
          t3OverSaid.delete(id)
        }
      // Before anything is decided about any of them: a click the person asked to have tried
      // again may be one that a click behind it would otherwise wait for, or go with
      for (const click of offeredHere.values()) retried(click)
      for (const click of [...offeredHere.values()].sort((a, b) => a.at - b.at)) {
        if (taken(click)) {
          recoveredClicks.delete(click.id)
          continue
        }
        if (unconfirmed.has(click.id)) {
          // Its harness's queue took it before a restart; all that was missing was telling It
          unconfirmed.delete(click.id)
          toConfirm.set(click.id, 'queue')
          continue
        }
        // The start of a workspace is no click for a conversation: it is taken and run by itself
        if (click.name === START) {
          if (click.workspace) startOffered(click)
          continue
        }
        if (!click.session) continue
        // Left for an `it wait`, unless it goes to a thread of T3 Code that runs no turn: then it goes there, or nowhere
        let toThread: string | undefined
        if (awaited(click, now)) {
          toThread = t3Waited(click, now)
          if (toThread === undefined) continue
        }
        // A click for an app that is not connected is left where it is, for the person and `it wait`
        if (!chosen(click.session.harness)) continue
        const key = follow(keyOf(click.session.harness, click.session.id))
        if (waitingBehind.has(key) || [...comingBack].some((id) => follow(recovery.targets.get(id) ?? '') === key)) continue
        // The thread of T3 Code the conversation is held in, asked for only where no step before it has taken the click
        const session = click.session
        let thread: ReturnType<typeof t3For>
        const heldInT3 = (): boolean => {
          thread = throughT3(session.harness) && !reopenedNow.has(key) ? t3For(key, session, click.id) : undefined
          return thread !== undefined
        }
        const s = sessions.get(key)
        const codex = click.session.harness === 'codex'
        // An add-on that asks every second is listening. Codex's hooks only run at moments in a
        // turn, so having heard from one says nothing about the next.
        const listening = !codex && s !== undefined && now - s.seen < LIVE_MS
        // A Codex turn that is running will reach a hook: after its next command, or when it stops
        const inTurn = codex && turnRunning(key, now)
        // Codex's queue may hold an earlier click of the conversation behind this very turn, or
        // one may have its place in line for the queue, from the moment it was given that place
        // and before anything was asked for it. Given to the turn's next hook, this one would
        // be read before it: so it follows the earlier one, and is handed over after it.
        const queuedBefore =
          inTurn && ([...queues.keys()].some((line) => follow(line) === key) || [...recovery.waiters.values()].some((b) => follow(b.key) === key))
        const seen = hookSeen.get(click.id)
        const fresh = seen?.tag === tag(click) && performance.now() - seen.at < FRESH_MS
        // Its add-on is there and its app takes nothing from it: the click waits, its page says what
        // brings it on, and the conversation is open, so it is never reopened. One that a thread of T3
        // Code holds has another way in: what T3 Code sends there is the person's own message to it
        const refused = refusedHere.get(key) ?? (listening ? refusing.get(key) : undefined)
        if (refused !== undefined && (refusedHere.has(key) || !heldInT3())) {
          refusedHere.set(key, refused)
          tellHeld(click, refused)
          continue
        }
        if (listening && comesBack(key)) {
          waitingBehind.add(key)
          soon(200)
          continue
        }
        const forAddOn = (listening && refused === undefined) || (inTurn && fresh && !queuedBefore)
        // Whether this pass keeps it from reopening while T3 Code has yet to say, or for being open without It's add-on, each of which its page says
        let heldForT3 = false
        let shut = false
        // Which of the other ways it goes, asked only where the first does not take it
        const way = forAddOn
          ? undefined
          : refused !== undefined
            ? ('t3' as const)
            : wayOf({
                inT3: heldInT3,
                codexOpen: () => codex && connected('codex') && !reopenedNow.has(key) && codexOpen(key) === true,
                // Only once nothing holds a Codex conversation: Codex lets one program at a time
                // write it, and refuses another. A run of It's own that is ending holds it until it
                // has gone, which is a moment, and the click is reopened for then.
                // Nor while T3 Code, running here, has yet to say that none of its threads holds it:
                // reopened outside T3 Code, a conversation a thread holds would run beside the
                // thread. That is waited for only so long (`t3HoldsBack`)
                reopens: () => {
                  if (
                    !reopenable(click) ||
                    !connected(session.harness) ||
                    // A conversation this connector is running for its workspace is not reopened beside that run
                    startedRunOn(key) ||
                    (codex && (reopenedNow.has(key) || codexHold(key) !== false)) ||
                    runtimes.blocksWake(session.harness)
                  )
                    return false
                  // Asked last, since each tells the page: only of a click that would otherwise be
                  // reopened for. One that is open without It's add-on is not reopened whatever T3
                  // Code says, and its wait for T3 Code begins only once nothing else keeps it shut
                  shut = keptShut(click, openThisPass)
                  if (shut) return false
                  heldForT3 = t3HoldsBack(click, key)
                  return !heldForT3
                },
              })
        // Left for an `it wait` that has ended, but for its thread of T3 Code: it goes nowhere else.
        // Codex's queue would keep it behind the turn that is about to wait for it, and a
        // conversation reopened for it would run beside that turn
        if (toThread !== undefined && !(way === 't3' && typeof thread === 'object' && thread.thread === toThread)) continue
        // A Codex that has the conversation open, and whose last turn the person interrupted,
        // keeps what its queue is given until their next message there, and no hook of that
        // turn is still to come. Put in the queue, the click would be said to be with the
        // agent while nothing ran. It waits here instead, its page says what brings it on, and
        // it is as new to the turn that message begins as one made then, so that turn's hooks
        // hand it over. A conversation held in a thread of T3 Code goes to its thread as ever.
        if (codex && (forAddOn || way === 'queue') && !t3Only(key) && codexInterrupted(key)) {
          tellHeld(click, CODEX_INTERRUPTED)
          hookSeen.delete(click.id)
          hookSeen.set(click.id, { tag: tag(click), at: performance.now() })
          continue
        }
        if (click.heldBack === CODEX_INTERRUPTED || Object.values(REFUSES).includes(click.heldBack ?? '')) tellHeld(click, null)
        // Its page said It was checking with T3 Code, and this pass does not keep it for that
        if (click.heldBack === T3_CHECKING && !heldForT3 && !shut) tellHeld(click, null)
        if (forAddOn) {
          // Route 1: the add-on will ask for it, or the running turn's next hook will
          const asked = steady()
          const [got] = await claim([click.id], click.session)
          // An agent may have begun to wait for it while the claim was being asked for. A waiter
          // cannot take what this machine holds, so the click is given back for it to take. It
          // is given back as well when the person disconnected its app in that time.
          if (got && (unfitting || closing || awaited(click, Date.now()) || !chosen(click.session.harness))) {
            journal('released', click.id)
            await release(click.id).catch(() => {})
          } else if (got) {
            // Under the id the conversation has by now: it may have carried on under another while the claim was being asked for
            held.set(click.id, {
              click,
              key: follow(key),
              taking: claimAttempts.get(click.id),
              claimedAt: at,
              leaseUntil: asked + LEASE_MS,
              forHook: inTurn,
              served: false,
            })
            // Taken by this machine: whatever was told of why it was held back is done with
            telling.delete(click.id)
            journal('claimed', click.id)
          }
        } else if (way === 't3') {
          // Route 2: the conversation is held in a thread of T3 Code. The click is put to the
          // thread, where T3 Code starts a turn for it and shows it, in the mode the thread is
          // held in. That is so whether T3 Code still holds the conversation's program or has
          // let it go, as it does when a thread has been quiet or T3 Code is started anew: the
          // person has closed nothing, and the thread is where it was. Any other way runs the
          // turn where they do not see it. Reopened with the agent app's own command, it runs
          // outside T3 Code. And put in Codex's own queue while T3 Code holds Codex, it runs
          // inside the very program T3 Code holds, and the thread still shows nothing: T3
          // Code shows the turns it started. This is not a reopening, and is not asked of the
          // switch for one. Not for a conversation this machine is itself running at this
          // moment, and not until a few things done together can go together.
          // A conversation whose clicks go to its thread and nowhere else waits while T3 Code
          // cannot take them, and is looked at again with the next pass, every second.
          const left = SETTLE_MS - beenThere(click, now)
          if (thread === 'asking') {
            waitingBehind.add(key)
            soon(300)
          } else if (thread === 'held') {
            waitingBehind.add(key)
          } else if (left > 0) {
            waitingBehind.add(key)
            soon(left + 10)
          } else if (atWork(click.session, now) || !queue(click, false, thread)) waitingBehind.add(key)
        } else if (way === 'queue') {
          // Route 2b: some Codex has the conversation open, in a window or an app that is not
          // T3 Code, and takes a message from Codex's own queue by itself: at once when it is
          // idle, after its turn when it is not. Not waited for here: one slow command must
          // not hold up every other click. A conversation this machine is itself running is
          // not given one that way: that run ends with its turn, and would cut off whatever
          // Codex began for the message.
          if (!queue(click, false)) waitingBehind.add(key)
        } else if (way === 'reopen') {
          // Route 3: the conversation is not listening, which is to say closed, and the person
          // has switched on reopening for its agent app on this machine. It is reopened at once,
          // but for the moment that lets a few things done together go together. It is run in
          // line like a queue, one click of a conversation at a time. And only so often: past
          // that the click waits, and goes with the next reopening. Nor while it is at work in a
          // window It cannot see into: it is looked at again once it is quiet. Never where It
          // knows it is open without It's add-on (`keptShut`): that click waits for /reload-plugins, or /reload in Pi.
          // Nor in the first seconds after this connector began to listen, when an open
          // conversation's add-on may not have found it yet (`ADDONS_HEARD_MS`): heard by then,
          // the conversation is given the click by its add-on instead.
          const left = Math.max(SETTLE_MS - beenThere(click, now), heardLeft(session.harness))
          if (left > 0) {
            waitingBehind.add(key)
            soon(left + 10)
          } else if (atWork(click.session, now) || !room(key, someoneThere(click)) || !queue(click, true)) waitingBehind.add(key)
        }
        // Route 4: nothing to do. The click stays waiting and the site shows it.
      }
    } catch (err) {
      if (!closing) seldom('delivery', `delivery: ${why(err)}`)
    } finally {
      routing = false
      const more = changedMeanwhile
      changedMeanwhile = false
      if (more) void route()
      // The add-ons are told once nothing more has come while the last was being taken: what a
      // page sent in one go is then handed over together, as one turn, with nothing waited for
      if (!more || ++ringOwed >= RING_OWED_MOST) {
        ringOwed = 0
        ring()
      }
    }
  }

  // ---- the add-ons that hold a request open ----
  /**
   * Whether a click is another add-on's to hand over for now. One conversation can be open in two
   * windows, and a click given to both would be handed to the agent of each. So it is with the
   * one that was told of it or given it first while that one goes on asking, for some seconds at
   * the most, and is the other's once it has not for a moment or those have passed.
   * A hook of Codex's is a program of its own each time it runs, and is given what is there.
   */
  const withAnother = (h: Held, instance: unknown): boolean => {
    if (h.forHook || typeof h.with?.instance !== 'string' || h.with.instance === instance) return false
    const at = steady()
    return at - h.with.at < TOLD_MS && at - h.with.since < KEPT_FOR_ONE_MS
  }
  const nowWith = (h: Held, instance: unknown, told: boolean): void => {
    const at = steady()
    const was = h.with?.instance === instance ? h.with : undefined
    h.with = { instance, at, since: was?.since ?? at, ...(told ? { told: was?.told ?? at } : {}) }
  }
  /**
   * The clicks held for a conversation that are this add-on's to hand over now, oldest first.
   * What comes after one that is another's is not, since it would be handed over before it.
   */
  const heldFor = (key: string, instance: unknown): Held[] => {
    // Whether each is still held is told by the clock that is never set back
    const at = steady()
    const here = [...held.values()].filter((h) => h.key === key && at < h.leaseUntil - 1000).sort((a, b) => a.click.at - b.click.at)
    const stop = here.findIndex((h) => withAnother(h, instance))
    return stop < 0 ? here : here.slice(0, stop)
  }
  /** Whether this add-on is told now that there is something for a conversation. Nobody is while a run of it gives way: it would come, and be given nothing. */
  const isFor = (key: string, instance: unknown): boolean => {
    if (isYielding(follow(key))) return false
    const mine = heldFor(key, instance)
    for (const h of mine) nowWith(h, instance, true)
    return mine.length > 0
  }
  /**
   * The conversations of one held request that there is something for. Also one this connector
   * has not heard ask for its clicks since its app was connected, one it took to be closed as a
   * run of it ended while it is open here too, and one that is down as carrying on under another
   * id: the add-on then asks for the clicks of each, which is what makes them known here.
   */
  const rangFor = (r: Ringer): string[] =>
    unfitting || !chosen(r.harness)
      ? []
      : [...r.talks].filter(([key, t]) => !t.heard || sessions.get(key) !== t.heard || aliases.has(key) || isFor(key, r.instance)).map(([, t]) => t.id)
  /** Answers each held request that there is something for, and every one once this connector is stopping. */
  function ring(): void {
    for (const r of [...ringers]) {
      const rang = closing ? null : rangFor(r)
      if (rang === null || rang.length) r.answer(rang)
    }
  }
  /**
   * An add-on whose request is held open says by that, for each of its conversations and every second
   * for as long as it is held, what one says that asks for the clicks of each every second: that it is there
   * (`spokeNow`), and that its app takes them. As it comes in it says as well since when, and which run of
   * It's own it is, if any (`there`).
   * Without it a window that has nothing to do would be taken for gone, and a run begun beside it.
   */
  function speaksFor(r: Ringer, there?: ReadonlyMap<string, There | undefined>): void {
    if (typeof r.instance !== 'string' || !chosen(r.harness)) return
    for (const [key, t] of r.talks) {
      if (!t.heard) continue
      spokeNow(key, r.instance, there?.get(key))
      taking.set(follow(key), { by: r.instance, at: Date.now() })
    }
  }
  /** What an add-on says of its conversations by asking about each every second is taken to be said for as long as its request is held open: how their turns stand, and that they are here for the thread of T3 Code that runs them. */
  function saysAgain(r: Ringer): void {
    if (!chosen(r.harness)) return
    for (const [key, t] of r.talks) {
      if (!t.heard) continue
      if (t.turn !== undefined) {
        turnsSaid.set(key, { on: t.turn, at: Date.now() })
        turnSeen(key)
      }
      followThread(key, { harness: r.harness, id: t.id })
    }
  }
  /** A conversation is listening for as long as a request is held open for it: that is open because its app is there. Seen to before each pass and each answer, however long this program was held up before. */
  function stillOpen(): void {
    for (const r of ringers) if (chosen(r.harness)) for (const t of r.talks.values()) if (t.heard) t.heard.seen = Date.now()
  }

  // ---- what add-ons on this machine ask ----
  const token = randomBytes(24).toString('hex')
  const handle = async (
    req: http.IncomingMessage,
    bodyText: string,
    gone: () => boolean,
    /** Has something done as soon as whoever asked hangs up before being answered. */
    whenGone: (then: () => void) => void,
  ): Promise<[number, unknown]> => {
    // Who is asking comes first: nothing about the request is looked at before that. Over the
    // socket, which only this user can open, knowing the token is enough. Over a port, which
    // any program on the machine can connect to, the token itself is never sent: the request
    // carries a code made from it, and so does the answer (see `sealed` below).
    const known = info.socket
      ? req.headers['x-it-token'] === token
      : macOk(token, String(req.headers['x-it-nonce'] ?? ''), `${req.method}\n${req.url}\n${bodyText}`, String(req.headers['x-it-mac'] ?? ''))
    if (!known) {
      // Something on this machine that does not know the token: an add-on from before a
      // restart, for a moment, or something that should not be asking at all
      seldom('stranger', 'a request to the connector without its token was refused')
      return [401, { error: 'not for you' }]
    }
    stillOpen()
    // What was asked for is whatever the caller wrote. Something that is no address is answered as that, and nothing is made of it
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://local')
    } catch {
      return [400, { error: 'that is no address' }]
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      const now = Date.now()
      return [
        200,
        {
          ok: true,
          addons: Object.fromEntries(found.map((h) => [h.id, runtimes.status(h.id)])),
          ...(unfitting && unfitting !== NOT_ASKED ? { unfit: `${unfitting.message} ${unfitting.hint ?? ''}`.trim() } : {}),
          ...(unfitting === NOT_ASKED ? { unchecked: true } : {}),
          ...(unread || unsettled.size ? { heldRuns: (unread ? 1 : 0) + unsettled.size } : {}),
          ...(service.askedOfWindows() ? { task: service.askedOfWindows() } : {}),
          ...(clockBehind() === undefined ? {} : { clockBehind: clockBehind() }),
          version: VERSION,
          pid: process.pid,
          waiting: inbox.length,
          held: held.size,
          sessions: [...sessions].filter(([, v]) => now - v.seen < LIVE_MS).map(([k]) => k),
        },
      ]
    }
    let body: Record<string, any> = {}
    if (req.method === 'POST') {
      const parsed = parseJson(bodyText || '{}')
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return [400, { error: 'send a JSON object' }]
      body = parsed as Record<string, any>
    }
    const harness = String(url.searchParams.get('harness') ?? body.harness ?? '').slice(0, 40)
    const id = String(url.searchParams.get('session') ?? body.session ?? '').slice(0, 200)
    // A workspace's agent ran `it`: its run has been heard from, and its conversation is this one.
    // Taken only of a workspace this connector is running now, in the app it started
    if (req.method === 'POST' && url.pathname === '/heard') {
      const started = typeof body.workspace === 'string' ? startsNow.get(body.workspace) : undefined
      if (started && harness === started.harness && id) {
        started.heard = Date.now()
        // Learned now: where it is held is noted, so that what is typed to it later reopens it there
        if (started.conversation === undefined) {
          started.conversation = keyOf(harness, id)
          await noteConversation({ harness, id }, started.folder)
        }
      }
      return [200, { ok: true }]
    }
    // How what is done on this conversation's pages would reach it now: asked by the `it`
    // command that publishes a page or says how It stands, run in that conversation
    if (req.method === 'GET' && url.pathname === '/route') {
      if (!harness || !id) return [400, { error: 'say which harness and session' }]
      // The thread of T3 Code the command says it runs in, where it says one: one that is no thread's id is no claim
      const claimed = url.searchParams.get('thread') ?? ''
      // How long ago the command asked, by the clock of the machine both run on: a connector that was busy hears it late, and a page may be shown by then
      const ago = Math.min(Math.max(Date.now() - Number(req.headers['x-it-at']), 0), 10_000) || 0
      return [200, await wayFor(harness, id, T3_THREAD_CLAIM.test(claimed) ? claimed : undefined, ago)]
    }
    // What the marks put into a conversation stand for: asked by the conversation's own hook
    // as the turn begins that a mark started, or at the next moment one of its hooks runs.
    // Given for as long as no hook has said that it has it, so that an answer lost on its way
    // is asked for again and given again.
    if (req.method === 'POST' && url.pathname === '/marked') {
      if (recovery.erased) return [200, { ok: true, marks: [], texts: [] }]
      if (!harness || !id) return [400, { error: 'say which harness and session' }]
      const key = follow(keyOf(harness, id))
      // The hook has what it was given, and says which: only then is it let go of
      if (Array.isArray(body.taken)) {
        await recovery.removeMarks(key, body.taken)
        return [200, { ok: true }]
      }
      // A hook of an app the person has disconnected is handed nothing, as its add-on is given
      // no clicks, and nor is any hook by a machine that hands nothing over. What the marks
      // stood for is kept as it is.
      if (!chosen(harness) || unfitting || closing) return [200, { ok: true, marks: [], texts: [] }]
      // For a turn the person started with a message of their own, only what has waited past
      // its time is handed over: a mark's own turn is still to come, and has first claim
      const due = (recovery.marks.get(key) ?? []).filter((m) => body.own !== true || Date.now() - m.at > MARK_ASKED_MS)
      return [200, { ok: true, marks: due.map((m) => m.id), texts: due.flatMap((m) => m.texts) }]
    }
    if (req.method === 'POST' && url.pathname === '/addon') {
      const runtime = heardAddon(harness, body.instance, body.addon)
      return runtime ? [200, { ok: runtime.state === 'active', api: 1, runtime, ring: !deaf.has(body.instance) }] : [400, { error: 'invalid add-on report' }]
    }
    if (url.pathname === '/session' || url.pathname === '/clicks') {
      if (!harness || !id) return [400, { error: 'say which harness and session' }]
      // An add-on in an app that is not connected (one the person has disconnected, still
      // running in a conversation that was open) is answered, given nothing, and not listened for
      if (!chosen(harness)) {
        if (wantedNow !== null)
          seldom(
            `unconnected:${agentOf(harness)}`,
            `${a(agentOf(harness))} conversation asked for its clicks, and that app is not connected here; it is given none`,
          )
        return [200, url.pathname === '/session' ? { ok: true } : { clicks: [] }]
      }
      const runtime = body.addon === undefined ? undefined : heardAddon(harness, body.instance, body.addon)
      const blocked = body.addon !== undefined && runtime?.state !== 'active'
      if (runtime && typeof body.instance === 'string') {
        // Its last word, read after the run it was in was over: nobody is there to be given
        // anything. But a change of its conversation's id is said once, and is always noted.
        if (typeof body.was !== 'string' && runtimes.gone(harness, body.instance)) return [200, url.pathname === '/session' ? { ok: true } : { clicks: [] }]
        spokeNow(keyOf(harness, id), body.instance, thereOf(body.there))
      }
      // What the add-on says of its conversation is still taken where only the app lacks a delivery capability.
      if (blocked && (!runtime || body.addon.api !== 1)) return [200, { ok: false, clicks: [], runtime }]
      const key = keyOf(harness, id)
      // An add-on that can see which folder its conversation is held in says so, and it is noted
      // here: where the app runs the agent's commands with It's folder shut to them (Codex does),
      // the `it` that publishes a page cannot note it itself, and without it the conversation
      // could never be reopened.
      const previous = typeof body.was === 'string' && body.was && body.was !== id && body.was.length <= 200 ? { harness, id: body.was } : undefined
      const profile =
        readProfile(harness, body.profile) ??
        readProfile(harness, conversationProfile({ harness, id })) ??
        (previous ? readProfile(harness, conversationProfile(previous)) : undefined)
      if (typeof body.folder === 'string' && body.folder.length <= 4096 && path.isAbsolute(body.folder))
        void noteConversation({ harness, id }, body.folder, profile ?? null)
      else if (previous && !conversationProfile({ harness, id })) {
        const folder = conversationFolder(previous)
        if (folder && profile) void noteConversation({ harness, id }, folder, profile)
      }
      let changed = false
      // A conversation that is here under its own id is not somewhere else under another
      if (aliases.delete(key)) changed = true
      if (typeof body.was === 'string' && body.was && body.was !== id && body.was.length <= 200) {
        const was = keyOf(harness, body.was)
        // Whatever led to the old id leads straight to the new one, so no chain grows
        for (const [from, to] of aliases) if (to === was) aliases.set(from, key)
        aliases.set(was, key)
        // And whatever is kept here for the conversation under its old id is kept for it under
        // the new one: a click it was given and has not said it has, which it now asks for
        // by the new id and would not be given again until its hold ran out; and what a mark
        // put into it stands for. The add-on may have been loaded anew with the new id, and is
        // given at once what the one before it was
        for (const h of held.values())
          if (h.key === was) {
            h.key = key
            h.with = undefined
          }
        turnMoved(was, key)
        if (unmarked.delete(was)) unmarked.add(key)
        while (aliases.size > 500) aliases.delete(aliases.keys().next().value!)
        changed = true
      }
      // A turn has ended or a new one has begun: Codex now hands over what its queue held
      // behind the turn. Clear those copies after moving anything kept under the old id.
      if ((changed && typeof body.was === 'string') || (url.pathname === '/session' && typeof body.busy === 'boolean'))
        await recovery.session(
          key,
          typeof body.was === 'string' ? keyOf(harness, body.was) : undefined,
          url.pathname === '/session' && typeof body.busy === 'boolean',
        )
      if (changed && !over) writePrivate(aliasFile(), Object.fromEntries(aliases))
      if (blocked) {
        if (changed) watch()
        return [200, { ok: false, clicks: [], runtime }]
      }
      // An add-on that speaks is one its app lets run. Where the last look found it waiting for
      // the person's yes, as Codex has an add-on's hooks wait, that has been given since: the
      // machine is looked at again now, and not at the next half hour, until when `it status`
      // would go on saying that something is left for the person to do. Not more often than
      // every quarter of a minute, since a look runs every app's own command.
      if (found.some((h) => h.id === harness && h.addon === 'needs_approval') && Date.now() - lookedAgainAt > 15_000) {
        lookedAgainAt = Date.now()
        void lookAgain()
      }
      // An add-on that asks about a conversation by itself is done with the request it had held open
      // for it. One that cannot hang up says so with another, and the two can cross: the one it was
      // done with would then go on saying that no turn runs
      for (const r of [...ringers]) if (r.harness === harness && r.instance === body.instance && r.talks.has(key)) r.answer([])
      const s = sessions.get(key) ?? { seen: 0, asked: 0, busy: false, busyAt: 0 }
      const isNew = Date.now() - s.seen > KNOWN_MS
      s.seen = s.asked = Date.now()
      // A conversation new to this connector speaks through an add-on that the last look found
      // turned off in its app: the app has it on again, most likely, and the machine is looked at
      // again to see. Only a conversation new to it: one that loaded the add-on before the person
      // turned it off goes on asking every second, and says nothing new
      if (isNew && found.some((h) => h.id === harness && h.addon === 'disabled')) lookForOn()
      if (typeof body.busy === 'boolean') {
        s.busy = body.busy
        s.busyAt = Date.now()
        if (body.busy && body.begins === true) s.begunAt = s.busyAt
        // A turn has begun in a conversation that It is not reopening: the person is in it
        // themselves, and what they stopped is no longer its last turn. The note of the stop
        // is let go, where it would otherwise be told to the agent at some later reopening,
        // of a turn that by then was long over.
        if (body.busy && !reopenedNow.has(follow(key)) && [key, follow(key)].map((k) => stoppedByPerson.delete(k)).some(Boolean)) keepStopped()
      }
      sessions.set(key, s)
      // An add-on that says in as many words whether a turn of its conversation is running: noted for what the page shows, and for nothing else
      if (typeof body.turn === 'boolean') turnsSaid.set(key, { on: body.turn, at: Date.now() })
      if (typeof body.busy === 'boolean' || typeof body.turn === 'boolean') turnSeen(key)
      if (isNew && (harness === 'codex' || harness === 'claude-code')) noteHeard(key)
      if (harness === 'pi') forgetPiMarks(key)
      // A conversation that had not loaded the add-on and is heard from now has: the site is told at once
      if (isNew && harness === 'claude-code') void reportNotLoaded()
      // The harness as It knows it, and never as whoever asked spelled it
      if (isNew) say(`${a(agentOf(harness))} conversation is listening (${short(id)})`)
      if (changed && typeof body.was === 'string') say(`${a(agentOf(harness))} conversation carries on under a new id (${short(body.was)} is now ${short(id)})`)
      if (isNew || changed) watch()
      // Where a thread of T3 Code runs it now, what that thread ran before carries on as it
      followThread(key, { harness, id })
      // Heard from after a while: what was set aside for it, here and in It, is its to be given
      // again. Not where it is this machine's own reopening that is heard from: that is a try
      // like the ones before it, and forgetting them there would have it tried without end.
      if (isNew && !reopenedNow.has(follow(key))) revive(harness, id)
      if (url.pathname === '/session') return [200, { ok: true }]
      const turnsDown = refuses(follow(key), body.refuses, body.instance)
      // A pass is started, and waited for only a moment: an add-on must have its answer at
      // once, whatever the backend is doing, and what was claimed meanwhile is there next time
      await Promise.race([route(), new Promise((r) => setTimeout(r, 300))])
      // The person may have disconnected the app while that pass was asking It. Whether the app
      // is connected is what counts at the moment a click is handed over, so it is looked at
      // again here: nothing is handed to it now, and what was claimed for it goes back.
      if (!chosen(harness)) return [200, { clicks: [] }]
      // Nor while this machine does not fit the It it joined, or once this connector is stopping: what it held is given back by then
      if (unfitting || closing) return [200, { clicks: [] }]
      // A few at a time, oldest first, and never more than an add-on will read: the rest are
      // given on its next asking, a second later
      const mine: Held[] = []
      // An add-on that says by a receipt that it has a click asks for them: each click is then
      // given with the receipt of the taking it is held by, and is taken as received by that
      // receipt alone. One loaded from a build before that asks for none, and is given none.
      const withReceipts = url.searchParams.get('receipts') === '1'
      const given = (h: Held): Delivered & { receipt?: string } => ({
        ...asDelivered(h.click),
        ...(withReceipts && h.taking ? { receipt: h.taking.receipt } : {}),
      })
      // A turn that It had reopened and that was cut off is told of here as well, where the person
      // has the conversation open by now: what it was reopened for may be among these. Not to that
      // turn itself, nor to the next one It reopens, which is told as it begins.
      const cut = cutOff.has(follow(key)) && !reopenedNow.has(follow(key)) ? `\n\n${WAS_CUT_OFF} ${mayRun.has(follow(key)) ? LEFT_MAY_RUN : LEFT_ENDED}` : ''
      // Measured as it will be sent, in bytes: a click in another alphabet takes three bytes a letter
      let size = 20 + 2 * Buffer.byteLength(cut)
      // One whose app takes nothing just now is given nothing: another window of the conversation may be there for it
      const here = turnsDown ? [] : heldFor(key, body.instance)
      // It has come for the conversation, also where not all that it was told of fits into one answer
      for (const h of here) if (h.with && h.with.instance === body.instance) h.with.told = undefined
      for (const h of here) {
        size += Buffer.byteLength(JSON.stringify(given(h))) + 1
        if (mine.length >= SERVE_MOST || (mine.length > 0 && size > SERVE_BYTES)) break
        mine.push(h)
      }
      // Counted as given only if whoever asked is still there to be answered
      if (gone() || isYielding(follow(key))) return [200, { clicks: [] }]
      for (const h of mine) {
        if (!h.served) journal('served', h.click.id)
        h.served = true
        h.toldCut = cut !== ''
        nowWith(h, body.instance, false)
        if (!withReceipts) h.plain = true
      }
      const clicks = mine.map(given)
      // It speaks of what is above it, so it follows the last of them
      if (cut && clicks.length) {
        const last = clicks[clicks.length - 1]!
        last.text += cut
        last.brief += `\n${WAS_CUT_OFF_BRIEF}`
      }
      // `turns`: that a request held open is also heard to say how a turn stands, and is ended by one that waits for nothing
      return [200, { clicks, ring: !deaf.has(body.instance), turns: true }]
    }
    // An add-on asks to be told once there is something for one of its conversations, or that
    // it is open where it has none to ask for, and is answered then, or after a while with
    // nothing. Meanwhile each of them is listening. The answers to `/addon` and `/clicks` say
    // that it may ask this (`ring`). A connector from before this does not say so, and is asked
    // every second; an add-on from before this never asks it, and goes on asking every second.
    if (req.method === 'POST' && url.pathname === '/ring') {
      if (closing) return [200, { ok: false }]
      const runtime = heardAddon(harness, body.instance, body.addon)
      if (!runtime) return [400, { error: 'invalid add-on report' }]
      const wait = typeof body.wait === 'number' && body.wait > 0 ? Math.min(body.wait, RING_MS) : 0
      // An app that cannot take back a request of its own has the one it holds ended by one that waits for nothing
      if (!wait) for (const before of [...ringers]) if (before.harness === harness && before.instance === body.instance) before.answer([])
      if (ringers.size >= RINGERS_MOST || deaf.has(body.instance)) return [200, { ok: false }]
      const r: Ringer = { harness, instance: body.instance, addon: body.addon, talks: new Map(), answer: () => {} }
      const there = new Map<string, There | undefined>()
      const asked: unknown[] = runtime.state === 'active' && Array.isArray(body.talks) ? body.talks.slice(0, RING_TALKS) : []
      for (const t of asked as ({ session?: unknown; turn?: unknown; there?: unknown } | null)[]) {
        if (typeof t?.session !== 'string' || !t.session) continue
        const id = t.session.slice(0, 200)
        const key = keyOf(harness, id)
        // Counted as listening only where its clicks are given to it: an app that is not connected is not
        r.talks.set(key, { id, turn: typeof t.turn === 'boolean' ? t.turn : undefined, heard: chosen(harness) ? sessions.get(key) : undefined })
        there.set(key, thereOf(t.there))
      }
      // Before it is looked whether there is something for it: a run may have to give way to it first
      speaksFor(r, there)
      saysAgain(r)
      // One that waits for nothing is not listened to for its answer: told of a click by it, an add-on would keep it from another window
      const rang = wait ? rangFor(r) : []
      if (rang.length || !wait || gone()) return [200, { ok: true, rang }]
      return new Promise((resolve) => {
        const timer = setTimeout(() => r.answer([]), wait)
        r.answer = (rang) => {
          stillOpen()
          if (!ringers.delete(r)) return
          clearTimeout(timer)
          resolve([200, rang === null ? { ok: false } : { ok: true, rang }])
        }
        ringers.add(r)
        stillOpen()
        // The app has gone, or its add-on has something else to ask
        whenGone(() => r.answer([]))
      })
    }
    // The runs from before that are held, for `it runs`, and letting go of them at the person's word, for `it runs clear`
    if (url.pathname === '/runs') {
      if (req.method === 'POST' && body.clear === true) {
        // Only what the person was shown is let go of: a run that came to be held while they
        // were being asked is one they have not looked for. (A command from before this was
        // sent names none, and means all of them)
        const shown = Array.isArray(body.of) ? new Set(body.of.filter((k: unknown): k is string => typeof k === 'string')) : null
        const keys = [...unsettled.keys()].filter((key) => !shown || shown.has(key))
        const unreadToo = unread && (shown === null || body.unread === true)
        // Each is still owed the word that a turn of its was cut off, and that is written down
        // first: where it cannot be, nothing is let go of, and the person is told so
        /** Those newly said to have been let go of, and to be said so no longer where they are not let go of after all: a run that stays held is still looked at, and may yet be ended. */
        const letGo: string[] = []
        const keptOn = () => {
          for (const key of letGo) mayRun.delete(key)
          if (letGo.length) keepCutOff()
        }
        for (const key of keys) {
          if (unsettled.get(key)?.stopped || stoppedByPerson.has(key)) rememberStopped(key)
          else {
            cutOff.add(key)
            // Nothing of the run was ended, and whatever it started may be there still: its next turn is told that as well
            if (!mayRun.has(key)) letGo.push(key)
            mayRun.add(key)
          }
        }
        keepCutOff()
        if ((keys.length && !cutOffKept) || keys.some((key) => pendingStops.has(key))) {
          keptOn()
          return [200, { cleared: 0, unkept: true }]
        }
        const clearing = keys.map((key) => [key, unsettled.get(key)!] as const)
        for (const key of keys) unsettled.delete(key)
        try {
          if (keys.length) keepRuns(true)
        } catch {
          for (const [key, run] of clearing) unsettled.set(key, run)
          keptOn()
          return [200, { cleared: 0, unkept: true }]
        }
        for (const key of keys) endClaudeRuns(key)
        // What was set aside meanwhile is tried again: for each conversation that was held,
        // and where none was reopened at all, for every conversation this machine had given up on
        const back = new Set(keys)
        if (unreadToo) {
          // The note that could not be read is taken away first, and nothing is said to be let
          // go of where it cannot be: it is by that file that every reopening is refused
          try {
            rmSync(unreadRuns(), { force: true })
            // And where it could not be moved aside when it was found, it is still where the note of runs is written
            if (unreadWhereItWas) rmSync(runsFile(), { force: true })
          } catch {
            return [200, { cleared: 0, unkept: true }]
          }
          for (const tagged of [...parked.keys(), ...queueTries.keys()]) back.add(tagged.slice(tagged.indexOf('|') + 1))
          for (const { for: tried } of toPark.values()) if (tried) back.add(keyOf(tried.harness, tried.id))
          unread = false
          unreadWhereItWas = false
          // The person says that nothing It reopened before is running: nothing of a run with no end is either
          if (claudeRuns) for (const id of claudeRuns.keys()) if (id !== '*') endClaudeRuns(`claude-code:${id}`)
        }
        for (const [id, { for: tried }] of [...toPark]) if (tried && back.has(keyOf(tried.harness, tried.id))) toPark.delete(id)
        for (const key of back) revive(key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1))
        keepRuns()
        const n = keys.length + (unreadToo ? 1 : 0)
        if (n) say(`${n} note${n === 1 ? '' : 's'} of a run from before ${n === 1 ? 'was' : 'were'} let go of at the person’s word`)
        void route()
        return [200, { cleared: n }]
      }
      return [
        200,
        {
          unread,
          held: [...unsettled].map(([key, run]) => ({
            key,
            agent: key.slice(0, key.indexOf(':')),
            conversation: key.slice(key.indexOf(':') + 1),
            pid: run.pid,
            since: run.since,
          })),
          running: [...running.keys()].map((key) => ({ agent: key.slice(0, key.indexOf(':')), conversation: key.slice(key.indexOf(':') + 1) })),
        },
      ]
    }
    if (req.method === 'POST' && url.pathname === '/waiting') {
      if (recovery.erased) return [200, { ok: true, clicks: [] }]
      await recovery
        .pruneWaiters(Date.now(), (key, restored) => (!restored || sessions.has(follow(key))) && !turnRunning(follow(key), Date.now()))
        .catch(cleanupFailed)
      const who = String(body.id ?? '')
      if (!who) return [400, { error: 'say who is waiting' }]
      // What the waiter says it has printed, of what was kept for a turn that waits, is let go of
      const got: string[] = Array.isArray(body.got) ? body.got.slice(0, 1000).filter((id: unknown): id is string => typeof id === 'string') : []
      await recovery.printed(who, got).catch(cleanupFailed)
      for (const id of got) {
        const sent = submitting.get(id)
        if (sent?.given?.who === who) sent.printed = true
        // A waiter from before receipts has printed a click this machine holds under one: what
        // it tells It of that itself, with no receipt, It refuses, so this machine tells It for
        // it, by the receipt it holds the click by. Not where the click was taken again since the
        // waiter was given it, as it is once its hold has run out: the waiter's word is of the
        // earlier taking, and the click is handed over again under the later one, with the same id
        const told = toldFor.get(id)
        if (told?.who === who) {
          toldFor.delete(id)
          if (claimAttempts.get(id) === told.taking && !toConfirm.has(id) && !confirmed.has(id)) {
            toConfirm.set(id, 'waiter')
            journal('acked', id)
            void confirmAll()
          }
        }
      }
      if (body.done) {
        // What it was given and never said it printed is told to nobody: its hold runs out, and it is offered again
        for (const [id, told] of [...toldFor]) if (told.who === who) toldFor.delete(id)
        // Kept, as one that has ended: see `waiters`
        const ended = waiters.get(who)
        if (ended) ended.endedAt = Date.now()
      } else {
        const slug = typeof body.slug === 'string' ? body.slug : null
        // With no page named, the waiter says which conversation it is, and only that
        // conversation's clicks are left for it: everyone else's are delivered as usual. A
        // conversation that was cleared made its earlier pages under earlier ids; the waiter is
        // told the latest few, and waits for clicks on those pages too.
        const s = body.session as { harness?: unknown; id?: unknown } | undefined
        const session =
          slug === null && typeof s?.harness === 'string' && typeof s?.id === 'string' ? follow(keyOf(s.harness.slice(0, 40), s.id.slice(0, 200))) : null
        const watched = session ? knownAs(aliases, session) : []
        const waiter = { slug, sessions: new Set(watched), seen: Date.now() }
        waiters.set(who, waiter)
        /**
         * Whether the waiter says by a receipt that it has printed a click this machine holds:
         * an `it wait` of this version says that it does. It is then given, with such a click,
         * the receipt this machine holds it by, and tells It of the hand-over by it. One still
         * running from before an update does not, and what it tells It of the click, with no
         * receipt, It refuses. It is given the click all the same, as it always was: withheld,
         * the click would wait behind the very turn that is waiting for it. This machine then
         * tells It of the hand-over itself, once that waiter says it has printed the click.
         */
        const waiterReceipts = body.receipts === true
        const handed = (click: Offered): Offered & { receipt?: string } => {
          const taking = claimAttempts.get(click.id)
          if (taking?.told && !waiterReceipts) {
            toldFor.delete(click.id)
            toldFor.set(click.id, { who, taking })
            if (toldFor.size > 500) toldFor.delete(toldFor.keys().next().value!)
          }
          return waiterReceipts && taking?.told ? { ...click, receipt: taking.receipt } : click
        }
        // A machine that does not fit the It it joined hands nothing over, to a waiter either, and nor does a connector that is stopping
        if (unfitting || closing) return [200, { ok: true, clicks: [] }]
        const handedBack: Offered[] = []
        // Only so much in one answer. Whoever asked reads no more than a megabyte, and an
        // answer larger than that was taken from here and read by nobody: thirty clicks that
        // each carry as much as a click may are enough. What does not fit stays as it is, and
        // is given at the waiter's next asking, two seconds on.
        let size = 0
        const fits = (c: Offered): boolean => {
          const bytes = Buffer.byteLength(JSON.stringify(c)) + 1
          if (handedBack.length > 0 && size + bytes > WAITER_BYTES) return false
          size += bytes
          return true
        }
        for (const [clickId, h] of held) {
          if (!waitedFor(waiter, h.click)) continue
          // What an add-on has been given and has not reported may be something it can only
          // hand over with a command's result, and the command now running is the waiter. So
          // the waiter is given it too, still held for this machine. Should the add-on hand it
          // over as well, the agent can tell by its id that it is the same click.
          const given = h.served && steady() < h.leaseUntil - 1000
          if (given && !fits(h.click)) continue
          held.delete(clickId)
          if (given) handedBack.push(handed(h.click))
          // Anything set aside for an add-on and not yet given to it goes back, so the waiter
          // can have it. Not waited for: the waiter must have its answer at once.
          else void release(clickId).catch(() => {})
        }
        // A click that Codex's own command has been started with, and has not yet answered for,
        // cannot be taken back: Codex may have it already, and would hand it over only
        // after the turn that is now waiting. So the waiter is given it too, still held for
        // this machine. Should Codex hand it over as well, its id shows it is the same click.
        for (const sent of submitting.values()) {
          // Once: an agent that took it, dealt with it and waits again is not given it a second
          // time. Unless it never had it: the same waiter asking again with no word of it was
          // sent an answer that did not arrive
          if (sent.printed || (sent.toWaiter && sent.given?.who !== who) || !waitedFor(waiter, sent.click) || !fits(sent.click)) continue
          sent.toWaiter = true
          if (sent.given?.who !== who) sent.given = { who, at: Date.now() }
          handedBack.push(handed(sent.click))
        }
        // And a click that Codex's queue has taken, and holds until the turn now running is
        // done: the waiter is that turn, so it is given the click too. Given once to a waiter
        // that says it has it. One that asks again and has not said so was sent an answer that
        // never arrived, and is given it again; and one that went quiet without saying so
        // leaves it for the next waiter of the turn.
        const now = Date.now()
        await recovery.giveWaiters(who, now, (b, clickId) => {
          // Asking again keeps a waiter's hold in memory; it does not rewrite the saved
          // receipt's timestamp. After a restart its original timestamp is the fallback.
          if (handedBack.some((c) => c.id === clickId)) return true
          const seen = b.given ? (waiters.get(b.given.who)?.seen ?? b.given.at) : 0
          if (!waitedFor(waiter, b.click) || (b.given && b.given.who !== who && now - seen <= GIVEN_MS) || !fits(b.click)) return false
          // What Codex's queue took is told to It by this machine itself, whatever the waiter then says of it
          handedBack.push(handed(b.click))
          return true
        })
        const sessions = watched.map((k) => ({ harness: k.slice(0, k.indexOf(':')), id: k.slice(k.indexOf(':') + 1) }))
        return [200, { ok: true, ...(session ? { sessions } : {}), ...(handedBack.length ? { clicks: handedBack } : {}) }]
      }
      return [200, { ok: true }]
    }
    if (req.method === 'POST' && url.pathname === '/ack') {
      // The agent has it. It is never offered again from here, whatever happens to the report of that.
      // Only a click that was given out from here is taken as received. One that is held and
      // not yet given to anyone was claimed afresh, for a conversation that has not asked for it
      // yet: a receipt for it is an old one, from whoever had it before, and taking it would
      // mark the click as handed to an agent that never saw it.
      // And only by the receipt it was given out with, which each id is said beside: a click
      // that was taken again since, and given out under another receipt, perhaps to another
      // conversation, is not received by a word about the taking before. On its id alone a
      // click is taken as received only where it was given, in this taking, to an add-on that
      // asked for no receipts, as one loaded from an earlier build does.
      const said: unknown[] = Array.isArray(body.receipts) ? body.receipts : []
      const ids: string[] = (Array.isArray(body.ids) ? (body.ids as unknown[]) : []).filter((x, i): x is string => {
        const h = typeof x === 'string' ? held.get(x) : undefined
        // One given to a run that is giving way, or to its window before that was known, goes back with the rest: the run is ended before it can act on it
        if (h?.served !== true || isYielding(follow(h.key))) return false
        return typeof said[i] === 'string' ? said[i] === h.taking?.receipt : h.plain === true
      })
      // An add-on that knows says whether the click started a turn or joined one that was
      // running. One that does not say is taken to have been heard at once.
      const woke = body.woke === true
      // One report is one turn, however many clicks it carried: counted as one waking
      if (woke && ids.length) record('agent.woken', { result: 'resumed', agent: agentOf(held.get(ids[0]!)!.click.session?.harness), why: 'none' })
      for (const clickId of ids) {
        const { click, key, toldCut } = held.get(clickId)!
        if (toldCut && cutOff.delete(follow(key))) keepCutOff()
        for (const its of runBegan.keys()) if (follow(its) === follow(key)) tookMore.add(its)
        counting.set(clickId, { at: click.at, harness: click.session?.harness, path: woke ? 'woke' : 'heard' })
        if (counting.size > 2000) counting.delete(counting.keys().next().value!)
        held.delete(clickId)
        toConfirm.set(clickId, 'addon')
        journal('acked', clickId)
        // How its conversation's turn stands at this moment, where the add-on says so with its receipt
        if (typeof body.turn === 'boolean') turnsSaid.set(key, { on: body.turn, at: Date.now() })
        // One that joined a running turn begins none of its own. Any other does, as far as is known
        handedOver(click, key, body.woke !== false, body.turnOver === true)
      }
      void confirmAll()
      return [200, { ok: true, acked: ids.length }]
    }
    return [404, { error: 'no such thing' }]
  }
  const server = http.createServer((req, res) => {
    // What is sent is kept as bytes and read as text once it is all here. It arrives in pieces
    // that can end in the middle of a character, and a piece read by itself would turn that
    // character into another: the text would then be neither what was sent nor what was sealed.
    const pieces: Buffer[] = []
    let size = 0
    let tooLarge = false
    // Whoever asked hung up before being answered
    let hungUp = false
    let whenGone = () => {}
    res.on('close', () => {
      if (res.writableFinished) return
      hungUp = true
      whenGone()
    })
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 65_536) tooLarge = true
      else pieces.push(chunk)
    })
    req.on('end', () => {
      const sent = tooLarge ? null : textOfBytes(Buffer.concat(pieces))
      ;(tooLarge
        ? Promise.resolve<[number, unknown]>([413, { error: 'too large' }])
        : sent === null
          ? Promise.resolve<[number, unknown]>([400, { error: 'send text' }])
          : handle(
              req,
              sent,
              () => hungUp,
              (then) => {
                whenGone = then
              },
            )
      )
        .catch((err): [number, unknown] => {
          // A fault of the connector's own, and the only trace of it: an add-on is told nothing more than "that did not work".
          // What was asked for is written as one of the connector's own words for it, and never as the caller wrote it
          const asked = `${req.method === 'GET' || req.method === 'POST' ? req.method : 'other'} ${routeOf(req.url)}`
          seldom(`fault:${asked}`, `a request to the connector failed (${asked}: ${why(err)})`)
          return [500, { error: 'that did not work' }]
        })
        .then(([status, body]) => {
          const text = JSON.stringify(body)
          // The answer is sealed with the token too, so whoever asked can tell it came from the
          // real connector and not from something else that took its port
          const nonce = String(req.headers['x-it-nonce'] ?? '')
          res.writeHead(status, {
            'content-type': 'application/json',
            ...(status !== 401 && nonce ? { 'x-it-mac': mac(token, nonce, `${status}\n${text}`) } : {}),
          })
          res.end(text)
        })
    })
  })
  server.on('clientError', (_err, socket) => socket.destroy())

  // On systems that have them, a socket in It's own folder, which only this user can open: no
  // other user of the machine can take its place if this program stops. Elsewhere, a port on
  // this machine only, and the token.
  const info: ConnectorInfo = { token, pid: process.pid, version: VERSION, startedAt: Date.now() }
  // IT_CONNECTOR_PORT=1 is for testing the port route on a system that has sockets
  const useSocket = process.platform !== 'win32' && process.env.IT_CONNECTOR_PORT !== '1'
  // A socket's path can only be so long. Falling back to a port would give up what the socket
  // is for, so a folder too deep for one is refused instead.
  if (useSocket && Buffer.byteLength(socketFile()) > 100)
    throw new Problem(`${home()} is too long a path for the connector's socket.`, 'home_too_long', 'Set IT_HOME to a shorter one.')
  if (useSocket) {
    rmSync(openingFile(), { force: true })
    // Where the socket is, is where add-ons ask: only the holder of the lock may be found there
    if (!holdsLock()) throw lockLost()
    // Closing a listener takes away the file it was told to listen at, whoever's that is by
    // then. So it is told another name than the one add-ons ask at: this connector may close
    // because another has taken its place, and that one's socket has to stay
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(openingFile(), resolve))
    chmodSync(openingFile(), 0o600)
  } else {
    if (!holdsLock()) throw lockLost()
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    info.port = (server.address() as { port: number }).port
  }
  // The note says to every add-on and command where the folder's connector is. One that has
  // come to be another's meanwhile is not written over: this one closes what it opened and stops
  if (!holdsLock()) {
    server.close()
    if (useSocket) rmSync(openingFile(), { force: true })
    throw lockLost()
  }
  try {
    if (useSocket) {
      renameSync(openingFile(), socketFile())
      info.socket = socketFile()
    }
    writePrivate(infoFile(), info)
    listeningSince = performance.now()
  } catch (err) {
    // Where the note cannot be written, on a disk that is full say, nothing can find this
    // connector. What it opened is closed, so that the next try, half a minute on, does not
    // leave one more listener open behind it each time
    server.close()
    if (info.socket) rmSync(info.socket, { force: true })
    throw err
  }
  tookSaid(say, 'connector_listen', connectingSince)
  // Where it listens is said by kind: the socket's own address would name the person's home folder
  say(`connector ${VERSION} started (pid ${process.pid}); connector listening on ${info.socket ? 'its socket' : `127.0.0.1:${info.port}`}`)
  // Usage counts are sent from here, in the background, for every command on this machine.
  // Counting begins here where no command has begun it: an installation an agent made, where
  // no person ever ran a command, is counted like any other.
  begin()
  const usage = startSender()
  // The service is up: whatever fails from here on fails while it runs
  stepTo('running')
  /** What is counted as this service starts, and once a day while it runs: that it runs, and what kind of machine this is. */
  const countMachine = () => {
    record('service.started', thisProgram())
    record('machine.seen', thisMachine(elsewhere() ? 'joined' : 'serves'))
  }
  countMachine()
  let countedAt = Date.now()
  /**
   * Counts the agent apps this machine was last found to have: which app, how its add-on
   * stands, the three numbers of its version, and whether its closed conversations are
   * reopened here. Once the machine has first been looked at, and once a day after.
   */
  const countApps = () => {
    for (const h of found)
      record('app.seen', {
        agent: agentOf(h.id),
        // A published field, whose words do not change here: an add-on the app has turned off is counted as it was before It told the two apart
        addon: h.addon === 'disabled' ? 'not_connected' : h.addon,
        version: /^\d{1,4}\.\d{1,4}\.\d{1,4}/.exec(h.version ?? '')?.[0] ?? 'unknown',
        wake: wakesOn(process.platform, true) && wakesNow.has(h.id),
      })
  }

  // ---- what It says ----
  let notOurs = false
  /**
   * Whether It itself said that this machine is not one of its machines any more: that it was
   * revoked on the site, or that It holds no record of it, as after everything was erased. A
   * refusal as nobody that does not say so (a key that is not the one It has for this machine,
   * a call refused though a fresh token was given) stops this connector all the same, and is
   * not this.
   */
  let gone = false
  /**
   * It refused this machine as nobody, with `why`. Nothing more can be done from here as this
   * machine, so the connector stops. Where the refusal is It's own word that the machine is not
   * one of its machines any more, that is said, and is what `runConnector` answers.
   */
  const notOursNow = (why: unknown) => {
    const saidSo = why instanceof Problem && why.gone === true
    if (saidSo) gone = true
    if (notOurs) return
    say(
      saidSo
        ? "this machine is not one of It's machines any more; stopping"
        : 'It would not take this machine for one of its machines, and did not say that it was revoked; stopping',
    )
    notOurs = true
    eraseDeliveryRecovery()
    stopping?.(0)
  }
  const client = live(
    notOursNow,
    // Waited out, and said: with no network, a busy backend or a clock that is wrong, nothing
    // else would show why no click arrives
    (err) => seldom('token', `could not get a token from It (${why(err)}); trying again`),
  )
  // Clicks are watched for the conversations that are here, and for harnesses with a queue of
  // their own, of the apps the person has connected. When who is here changes, or which apps are
  // connected, so does what is watched.
  let watching = ''
  let watchingScope = ''
  let watchGeneration = 0
  const inboxAfter = new Map<string, string>()
  let nextInbox: { harness: string; id: string }[] | null = null
  /** Where the asking for workspaces' starts and messages is to begin, and where the last answer said the next is to. */
  let workspacesAfter = ''
  let nextWorkspaces: string | null = null
  let saidTooMany = false
  let unwatch: (() => void) | null = null
  /** Whether the backend has answered what is watched now, and since when it has not. */
  let answered = false
  let unanswered = Date.now()
  /**
   * Whether It takes the conversations held in threads asked for with since when
   * (`TAKES.inboxHeld`), as it says at its door. An older It refuses that whole asking, and
   * nothing would be offered for any conversation, so until It has said that it takes it,
   * none of those conversations is asked for: their clicks wait as they did, and none made
   * before is offered. Asked as the connector starts, every minute, and again where what is
   * watched fails while they are asked for. Where the door cannot be asked it stays as it was,
   * and it is not known until It has answered once. It says its time there too (`itAhead`).
   */
  let heldTaken: boolean | undefined
  const askHeld = async () => {
    const door = await backendDoor()
    if (closing || over) return
    // Asked again with the next minute. Said, now and then, since clicks held back meanwhile are
    // told the older way after a while, and only the door's answer would say that It keeps more
    turnsTaken = door?.takes.includes(TAKES.turnReports)
    notLoadedTaken = door?.takes.includes(TAKES.notLoadedReports)
    cutTaken = door?.takes.includes(TAKES.turnCut)
    if (door === undefined) return seldom('door', 'could not ask It at its door which later forms of a call it takes; asked again in a minute')
    // Whether It takes workspaces: its starts are then asked for, and what this machine can start is reported
    offersTaken = door.takes.includes(TAKES.machineModels)
    const startsTaken = door.takes.includes(TAKES.workspaces)
    if (startsTaken !== workspacesTaken) {
      workspacesTaken = startsTaken
      watch()
      reportNow()
      void reportFolders()
    }
    // Taken as the answer came, after It said its time, so that what is worked out from it is never later than It's own
    if (door.now !== undefined) itAhead = door.now - Date.now()
    // What was held back meanwhile is told with the next pass, which comes every second. Not with
    // a pass of its own: one that came as a hand-over was handing nothing over would try that
    // click again at once, where it is to wait for the next second like any other
    holdBackTaken = door.takes.includes(TAKES.heldBack)
    receiptsTaken = door.takes.includes(TAKES.receipts)
    const takes = door.takes.includes(TAKES.inboxHeld)
    const names = door.takes.includes(TAKES.waitingIn)
    if (takes === heldTaken && names === namesTaken) return
    heldTaken = takes
    namesTaken = names
    watch()
  }
  /**
   * The conversations held in threads of T3 Code that do not fit beside the ones that are here
   * are asked for in turn, a few at a time: the last of them that was asked for before the ones
   * asked for now, and since when those are asked for.
   */
  let threadsAfter = ''
  let threadsMoved = 0
  /**
   * The conversations the newest waiting clicks are for, as It names them by itself when one is
   * made (`TAKES.waitingIn`), with when that click was made. With hundreds of conversations held
   * in threads, a click for one would otherwise wait until its turn comes. This only brings the
   * turn of the one it names forward: what is asked for it, what it is offered and what becomes
   * of that are the same as in its own turn, and the turns go on underneath. So a name that comes
   * late, twice or never leaves a click where it would be without this.
   *
   * One that is named keeps its place until the very click it was named for has been offered, or
   * for as long as a turn (`THREADS_TURN_MS`) where none is, as one made before It was asked for
   * its clicks this way. An answer without the click says nothing: it may be from before the
   * click, as where what is watched was watched a moment ago as well and the client gives out
   * what it had, or where the names come first on a slow line. Taken for the end of it, it would
   * have the click wait for a whole round of turns.
   */
  let newest: { key: string; made: number }[] = []
  let namesTaken = false
  let unhear: (() => void) | null = null
  /** The conversations held in threads that are asked for now. */
  let heldNow = new Set<string>()
  /** Up to which click, by when it was made, each one named has been offered its clicks, or has had its time. */
  const offeredUpTo = new Map<string, number>()
  const offeredTo = (key: string, made: number) => void offeredUpTo.set(key, Math.max(made, offeredUpTo.get(key) ?? 0))
  /**
   * The ones whose turn is brought forward now, each for which click and since when. The turns of
   * the others are shorter for as long by the share of places these take, so that nobody's turn
   * comes later for them than it would without, whatever is named. And once the backend has owed
   * an answer for a second, what is watched is not changed for a name, since each change has it
   * begin anew, and no turn is over before it has answered.
   */
  let toldNow = new Map<string, { made: number; at: number }>()
  /** Has It name them while there are more held than are asked for at once, and not otherwise. */
  const hearNames = (wanted: boolean) => {
    if (!wanted) {
      unhear?.()
      unhear = null
      newest = []
      offeredUpTo.clear()
      return
    }
    if (unhear) return
    const stop = client.onUpdate(
      api.delivery.waitingIn,
      {},
      (names: { harness: string; id: string; made: number }[]) => {
        if (unhear !== stop) return
        newest = Array.isArray(names) ? names.flatMap((n) => (n && Number.isFinite(n.made) ? [{ key: keyOf(n.harness, n.id), made: n.made }] : [])) : []
        for (const key of offeredUpTo.keys()) if (!newest.some((n) => n.key === key)) offeredUpTo.delete(key)
        // The inbox hears of the same change right after this, in the same go: only then is it seen whether a turn has to be brought forward
        queueMicrotask(() => {
          if (unhear === stop && !closing && !over) watch()
        })
      },
      (err) => {
        if (unhear !== stop) return
        seldom(
          'waiting-in',
          `It could not name the conversations with new clicks, so those held in threads of T3 Code are asked for in turn alone: ${why(err)}`,
        )
        // It may have been put back to a version that has no such question: asked at its door again within a minute
        namesTaken = false
        hearNames(false)
      },
    )
    unhear = stop
  }
  /**
   * How long the conversations held in threads that are asked for together are asked for
   * before the next ones are. Every turn watches anew, so turns are not taken with every pass.
   */
  const THREADS_TURN_MS = 5_000
  /**
   * The conversations held in threads of T3 Code, as noted, under every id each is known by,
   * that are not among the ones that are here, and whose app is connected: a click for one of
   * them is put to its thread wherever its app's add-on has gone quiet, which it does once T3
   * Code lets the thread's agent app go. In a fixed order, so that they can be taken in turn.
   *
   * Every id is every earlier id that is kept, of which there are at most 500, as a click is
   * routed by them (`notedThread`): a page made under an id the conversation had long ago is
   * asked for as well, and a note under such an id holds the conversation's clicks to its thread.
   */
  const heldInThreads = (here: ReadonlySet<string>): string[] => {
    // Every earlier id by the one each carries on under now, found once for all of them, as `knownAs` finds them for one
    const earlier = new Map<string, string[]>()
    for (const [from, to] of aliases) {
      const now = follow(to)
      const before = earlier.get(now)
      if (before) before.push(from)
      else earlier.set(now, [from])
    }
    const noted = new Set<string>()
    const ids = new Set<string>()
    for (const key of t3Threads.keys()) {
      const now = follow(key)
      for (const k of [key, now, ...(earlier.get(now) ?? [])]) {
        noted.add(k)
        if (throughT3(k.slice(0, k.indexOf(':')))) ids.add(k)
      }
    }
    // Counted whether or not they are here, so that what one is offered while here is still
    // asked for once it is not, and before It has said whether it takes them, so that what one
    // is offered while It cannot be asked is still asked for once It has said it does. Where It
    // has said it does not, they are forgotten, and counted afresh from when it says it does: a
    // click that waited for one all that time does not start a turn the day It is brought up to
    // date.
    if (heldTaken === false) {
      countAsked([], new Set())
      return []
    }
    countAsked(ids, noted)
    return [...ids].filter((k) => !here.has(k)).sort()
  }
  function watch(advance = false): void {
    const now = Date.now()
    // Where there are more than are asked for at once, those a request is held open for take turns
    // in half of the room: they ask for nothing until they are told that there is something, and
    // would never be told if they were never asked for. The other half is left to the ones at work
    if (advance && answered && sessions.size > LISTENING_MOST) {
      const quiet = new Set([...ringers].flatMap((r) => [...r.talks.values()].flatMap((t) => t.heard ?? [])))
      for (const s of [...quiet].sort((a, b) => a.asked - b.asked).slice(0, LISTENING_MOST / 2)) s.asked = now
    }
    // The conversations that are here, the one that asked most recently first
    const here = [...sessions]
      .filter(([k, s]) => chosen(k.slice(0, k.indexOf(':'))) && (now - s.seen < KNOWN_MS || (s.busy && now - s.busyAt < TURN_QUIET_MS)))
      .sort((a, b) => b[1].asked - a[1].asked)
      .map(([k]) => k)
    // A page made before a conversation was cleared is still recorded under its old id. Those
    // ids come after every conversation that is here, so they never take a live one's place.
    const before = [...aliases].filter(([from, to]) => here.includes(follow(to)) && !here.includes(from)).map(([from]) => from)
    const named = [...here, ...before.reverse()]
    if (named.length > LISTENING_MOST && !saidTooMany) {
      saidTooMany = true
      say(`more than ${LISTENING_MOST} conversations are open here; clicks for the ones heard from least recently wait until there is room`)
    }
    // And in what room is left, the conversations held in threads of T3 Code that are not here.
    // Their clicks are asked for whether or not they may be reopened, since a click for one
    // goes to its thread and nowhere else (`t3For`), which is no reopening. Asked for this way
    // they are not taken for conversations that are listening: what is said of those is said
    // of the ones whose add-on has asked (`sessions`). Where more are held than there is room
    // for, they are taken in turn, and one with a click on offer that is waiting for its
    // thread keeps its place until the click has gone, in up to half the room. They are asked
    // for apart from the ones that are here, each with since when (`t3Asked`), and only of an
    // It that takes that (`heldTaken`): It reads for them only what came after.
    const room = LISTENING_MOST - Math.min(named.length, LISTENING_MOST)
    // Counted whatever It has said, and asked for only once it has said it takes them
    const noted = t3ThreadsHeld() ? [] : heldInThreads(new Set(named))
    const threads = heldTaken ? noted : []
    const offeredFor = new Set(inbox.flatMap((c) => (c.session ? [keyOf(c.session.harness, c.session.id)] : [])))
    const kept = threads.filter((k) => offeredFor.has(k)).slice(0, Math.floor(room / 2))
    const turn = () => {
      const rest = threads.filter((k) => !kept.includes(k))
      return [...rest.filter((k) => k > threadsAfter), ...rest.filter((k) => k <= threadsAfter)].slice(0, room - kept.length)
    }
    let inTurn = turn()
    // The next ones are taken once the backend has answered for these and they have had their time
    const turnMs = Math.max(1000, Math.floor(((THREADS_TURN_MS / 1000) * Math.max(0, inTurn.length - toldNow.size)) / inTurn.length) * 1000)
    if (threads.length > room && advance && answered && now - threadsMoved >= turnMs && inTurn.length) {
      // Past the last one that was asked for: the last of the turn may have made room for one brought forward, and are the next ones then
      threadsAfter = inTurn.filter((k) => heldNow.has(k)).at(-1) ?? inTurn[inTurn.length - 1]!
      threadsMoved = now
      inTurn = turn()
    }
    // One whose turn is brought forward stands in for the last of those whose turn it is, in half of their places at the most
    hearNames(namesTaken && (threads.length > room || (unhear !== null && threads.length > 0)))
    const waits = new Set(threads.filter((k) => !kept.includes(k) && !inTurn.includes(k)))
    for (const [key, t] of toldNow) if (answered && now - t.at >= THREADS_TURN_MS) offeredTo(key, t.made)
    const due = new Map(newest.filter((n) => waits.has(n.key) && n.made > (offeredUpTo.get(n.key) ?? 0)).map((n) => [n.key, n.made]))
    const owed = !answered && now - unanswered >= 1000
    const told = (owed ? [...toldNow.keys()].filter((k) => waits.has(k)) : [...due.keys()]).slice(0, Math.floor((room - kept.length) / 2))
    toldNow = new Map(
      told.map((k) => {
        const was = toldNow.get(k)
        const made = due.get(k)
        return [k, was && (owed || was.made === made) ? was : { made: made!, at: now }]
      }),
    )
    inTurn = inTurn.slice(0, room - kept.length - told.length)
    const session = (k: string) => ({ harness: k.slice(0, k.indexOf(':')), id: k.slice(k.indexOf(':') + 1) })
    // In a fixed order, so that the same set is not taken for a different one
    const listening = named.slice(0, LISTENING_MOST).sort().map(session)
    // Each with since when it has been asked for this way, which It reads only what came after
    const held = [...kept, ...told, ...inTurn].sort().map((k) => ({ ...session(k), since: t3Asked.get(k)! }))
    // A click is asked for an app's own queue only while that app is connected, and for a
    // conversation that is closed only where it may be reopened
    const scope = {
      listening,
      ...(held.length ? { held } : {}),
      queues: [...new Set<string>([...QUEUES, ...WAKES.filter((h) => wakesNow.has(h))])].filter(connected),
    }
    const scopeKey = JSON.stringify(scope)
    // A changed listener set advances an answered page too. Frequent add-on updates cannot
    // restart discovery at the first names, and an unanswered subscription advances nothing.
    if (nextInbox && (advance || scopeKey !== watchingScope)) {
      for (const s of nextInbox) inboxAfter.set(s.harness, s.id)
      nextInbox = null
    }
    watchingScope = scopeKey
    // And where It takes them, the starts this machine is to make and what is typed to its workspaces, a few workspaces at a time
    if (nextWorkspaces !== null && advance) {
      workspacesAfter = nextWorkspaces
      nextWorkspaces = null
    }
    const args = {
      ...scope,
      after: scope.queues.map((harness) => ({ harness, id: inboxAfter.get(harness) ?? '' })),
      ...(workspacesTaken ? { workspaces: { after: workspacesAfter } } : {}),
    }
    const next = JSON.stringify(args)
    if (next === watching) return
    watching = next
    const generation = ++watchGeneration
    if (answered) unanswered = now
    answered = false
    heldNow = new Set(held.map((s) => keyOf(s.harness, s.id)))
    unwatch?.()
    unwatch = client.onUpdate(
      api.delivery.inboxPage,
      args,
      (page: { clicks: Offered[]; after: { harness: string; id: string }[]; workspaces?: { after: string } }) => {
        // Ignore an answer already in flight when that subscription was replaced.
        if (watchGeneration !== generation) return
        const clicks = page.clicks
        nextInbox = page.after
        if (typeof page.workspaces?.after === 'string') nextWorkspaces = page.workspaces.after
        answered = true
        if (unhear) for (const c of clicks) if (c.session) offeredTo(keyOf(c.session.harness, c.session.id), c.at)
        const here = performance.now()
        for (const click of clicks) {
          // A new owner gets its own window, including when the observation table is full.
          // Repeated offers to the same conversation keep their age. Old observations are
          // evicted even when another connector took the click and this one never confirmed it.
          const seen = hookSeen.get(click.id)
          const destination = tag(click)
          if (seen?.tag === destination) continue
          hookSeen.delete(click.id)
          hookSeen.set(click.id, { tag: destination, at: here })
          while (hookSeen.size > 5000) hookSeen.delete(hookSeen.keys().next().value!)
        }
        inbox = clicks
        for (const click of clicks) recoveredClicks.delete(click.id)
        // A picture that an action of the tour's first page carried is written to a file for its agent now, so that it is there when the agent is told
        for (const click of clicks) keepPictureFor(click, conversationFolder)
        offersChanged()
      },
      (err) => {
        say(`inbox: ${why(err)}`)
        // It may have been put back to a version that does not take them: asked again, and they are left out where it says so
        if (held.length && watchGeneration === generation) void askHeld()
      },
    )
  }
  watch()
  void askHeld()

  // A newer copy of this program has installed an add-on since this one started: the program
  // was brought up to date and this connector went on running. It stops, with a failure so
  // that whatever keeps it running starts it again, as the newer program.
  const makeWay = () => {
    if (!newerProgramSeen() || notOurs) return
    say('a newer It has been installed on this machine; stopping, to be started again as it')
    stopping?.(1)
  }
  // Nothing has been heard yet. The first answer is acted on whatever it says: an add-on
  // unticked while the connector was off is removed even if nothing is wanted any more.
  let wanted: string | null = null
  // The newest version of It there is, as this machine last learned it: asked every half hour while
  // that is not turned off, with a request that says nothing of this installation. Empty where
  // it is turned off, so that the site stops speaking of a version nobody is looking for.
  let latestKnown: string | undefined
  // Until when this machine reports only what the oldest It takes: an It that refused the
  // fuller report is given the plain one for a while, and then offered the fuller one again,
  // so that a refusal which was something else (a moment without a connection) does not
  // leave the machine saying less for as long as it runs
  let plainUntil = 0
  /** And until when a machine on Windows leaves out of its report that it reopens conversations there, for the same reason. */
  let unsaidUntil = 0
  /** Until when the word that this It reopens in the mode chosen is left out of reports, where It refused it lately. */
  let unmodedUntil = 0
  /** The newer versions this connector has counted as out, so that each is counted once while it runs. */
  const announced = new Set<string>()
  const lookForNewer = async () => {
    if (!looksForNewer()) latestKnown = ''
    else {
      // Counted under the reporting id there was before the look, which takes a moment
      const counting = generation()
      const is = await latest().catch(() => null)
      if (is === null) return
      if (is !== latestKnown && newer(is, VERSION)) say(`It ${is} is out, and this is ${VERSION}; \`it upgrade\` puts it in place`)
      // That a newer version is out, once for each such version while this connector runs: the
      // version the releases name, held to the shape a version has, and this one
      if (newer(is, VERSION) && !announced.has(is) && announced.size < 100) {
        announced.add(is)
        recordUnder(counting, 'upgrade.available', { from: three(VERSION), to: three(is) })
      }
      latestKnown = is
    }
    await report().catch(() => {})
  }
  // An upgrade the person asked for on the site: the newest program is fetched, checked and put
  // in place of this one, as `it upgrade` does it, and It is then started again as it where the
  // system starts It by itself. See `afterUpgrade`.
  let upgradingNow = false
  const upgradeAsked = async (version: string | undefined) => {
    if (upgradingNow) return
    upgradingNow = true
    const began = performance.now()
    // Counted as asked for on the site, and then by how it went, under the reporting id there
    // was when it was asked for. The version the request names is not counted: only this one
    const counting = generation()
    const from = three(VERSION)
    recordUnder(counting, 'upgrade.requested', { by: 'site', from })
    /** Whether the new program has been put in place, after which a failure is no failure to fetch it. */
    let installed = false
    try {
      await call('mutation', api.machines.upgrading, { state: 'working' }).catch(() => {})
      if (!version || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version))
        throw new Problem(
          'The update request names no valid release, so nothing was changed.',
          'upgrade_program',
          'Refresh the Machines page and request the update again.',
        )
      // Its sentences are a person's, and one of them names the folder the program is in: that one is said here without the folder
      const done = await fetchNewer({
        expectedVersion: version,
        say: (line) => say(`upgrade: ${line.startsWith('Installed in ') ? 'installed' : line}`),
        // The rest of an update has two minutes before the site offers it to be tried again
        before: (fresh, to) => backendBeforehand(fresh, to, { until: began + UPGRADE_MS - 2 * 60_000, say: (line) => say(`upgrade: ${line}`) }),
      })
      if (!done) {
        recordUnder(counting, 'upgrade.current', { by: 'site', version: from })
        return void (await call('mutation', api.machines.upgrading, { state: 'none' }).catch(() => {}))
      }
      installed = true
      // Counted: from which version to which, asked for on the site and now installed. That It
      // then runs as the new version is said by its next `service.started`
      recordUnder(counting, 'upgrade.done', { from: three(done.from), to: three(done.to), by: 'site', result: 'ok' })
      await afterUpgrade(done, service.restartWay(), {
        say,
        tell: (args) => call('mutation', api.machines.upgrading, args),
        stop: stopWith,
      })
    } catch (err) {
      say(`upgrade: ${why(err)}`)
      // Nothing was put in place: why, in a few words and never the error's own
      if (!installed) recordUnder(counting, 'upgrade.failed', { by: 'site', from, reason: upgradeFailureOf(err) })
      // With what to do about it, where the problem says: on the site that is all the person is told
      const said = err instanceof Problem ? `${err.message}${err.hint ? ` ${err.hint}` : ''}` : 'It could not be upgraded.'
      await call('mutation', api.machines.upgrading, { state: 'failed', why: said }).catch(() => {})
    } finally {
      upgradingNow = false
    }
  }
  /**
   * An app that has It's add-on turned off, which the person may have done on purpose, is said
   * in the log by a code, when it is first found so and then every few hours while it stays so,
   * and not with every look: It does not turn the add-on on again, and the site says how to.
   */
  const offSaid = new Map<string, number>()
  const sayOff = () => {
    for (const h of found) {
      if (h.addon !== 'disabled' || !chosen(h.id)) {
        // Said once, where it was said to be off: the app has It's add-on on again
        if (offSaid.delete(h.id) && chosen(h.id) && (h.addon === 'connected' || h.addon === 'needs_approval'))
          say(`${KNOWN[h.id].label}: addon_enabled: the app has It’s add-on on again`)
        continue
      }
      const at = offSaid.get(h.id)
      if (at !== undefined && Date.now() - at < OFF_SAID_MS) continue
      offSaid.set(h.id, Date.now())
      say(
        `${KNOWN[h.id].label}: addon_disabled: the app has It’s add-on turned off, so none of its conversations is handed a click but through T3 Code; It turns it on again only when the person asks, under Machines or with it setup`,
      )
    }
  }
  // Turning an add-on back on, as the person asked on the site: with the app's own command,
  // for an app the person connected here whose add-on this machine finds turned off, and with
  // nothing from the site but which app. What became of it goes back to the site in a sentence.
  const turningNow = new Set<string>()
  // The apps this connector has begun to turn on. One that It has down as being turned on, and
  // that this connector never began, was begun by a connector that stopped before it was done,
  // and is done again: it changes nothing where the add-on is on by now.
  const begunHere = new Set<string>()
  // The askings this connector stopped claiming once no answer came back, each by when it was
  // asked: heard of again, as It's every report has it heard of, one is not begun again. One the
  // person makes afresh, once It takes this one to have been cut short, is another asking.
  const gaveUp = new Map<string, number | undefined>()
  const turnOnAsked = async (harness: string, at?: number) => {
    if (turningNow.has(harness)) return
    turningNow.add(harness)
    begunHere.add(harness)
    try {
      // Only an asking that It answers it has taken this machine's word for is acted on: one It
      // no longer has, or an It that does not answer so, waits. Nothing else has an asking taken
      // up again until It takes it to have been cut short (`TURN_ON_MS`), so one whose answer did
      // not come back is asked again a few times before then, after a short wait that grows. It
      // takes the same word twice for one asking, and the app's command is run once, after the
      // answer that does come back.
      let claimed: unknown
      let answered = false
      const began = steady()
      for (let wait = 1000; ; wait = Math.min(wait * 2, 30_000)) {
        try {
          claimed = await call('mutation', api.machines.turningOn, { harness, state: 'working' })
          answered = true
          break
        } catch {}
        if (closing || steady() - began + wait > TURN_ON_MS - 60_000) break
        await new Promise((resolve) => setTimeout(resolve, wait).unref())
        if (closing) break
      }
      // No answer came back at all: one of the claims may have reached It all the same, and It
      // then has the asking down as at work, which this connector began and is not to begin again
      if (!answered) {
        if (gaveUp.size > 20) gaveUp.clear()
        gaveUp.set(harness, at)
        return
      }
      if (claimed !== true) {
        begunHere.delete(harness)
        return
      }
      const answer =
        (TURNS_ON as readonly string[]).includes(harness) && chosen(harness)
          ? await turnBackOn(harness as (typeof TURNS_ON)[number])
          : { ok: false as const, why: 'That agent app is not connected on this machine, so nothing was changed.', code: 'not_chosen' }
      const label = KNOWN[harness as keyof typeof KNOWN]?.label ?? 'an agent app'
      say(answer.ok ? `${label}: It’s add-on was turned back on, as asked on the site` : `${label}: turn_on_failed: ${answer.code}`)
      // Looked at afresh, so that the site has the app as it is now before it is told this is over
      if (!closing) {
        found = await detectAll()
        watch()
        sayOff()
        await report()
      }
      await call('mutation', api.machines.turningOn, answer.ok ? { harness, state: 'done' } : { harness, state: 'failed', why: answer.why }).catch(() => {})
    } finally {
      turningNow.delete(harness)
    }
  }
  // What is installed on the machine is looked at when the connector starts, when what is
  // wanted changes, when an add-on that was found waiting for the person's yes speaks, and
  // every half hour: each look runs every harness's own command. The report in between says
  // the connector is alive, with what was found last time.
  const looking0 = performance.now()
  found = await detectAll()
  tookSaid(say, 'connector_first_look', looking0)
  countApps()
  watch()
  let lookedAt = Date.now()
  let looking = false
  const report = async (look = false) => {
    if ((look || Date.now() - lookedAt > 30 * 60_000) && !looking) {
      // One look at a time, and the time of it noted before it starts: a harness that is slow
      // to answer must not have look after look queued up behind it
      looking = true
      looksBegun++
      lookedAt = Date.now()
      try {
        // Every half hour what is installed is also made to match what is wanted again, in
        // case an install or a removal could not be finished the last time
        // Not once this machine has left: what `it logout` took out stays out
        if (!look && wantedNow && enrolledHere()) await reconcile(() => wantedNow ?? [], say, true).catch((err) => say(`add-ons: ${why(err)}`))
        makeWay()
        found = await detectAll()
        watch()
        sayOff()
      } finally {
        looking = false
      }
    }
    // With the newest version this machine has learned of, where it looks for one and the It it
    // reports to takes that: one that is older than this program does not, and is told the rest
    const told = { connectorVersion: VERSION, harnesses: found.map((h) => ({ ...h, runtime: runtimes.status(h.id) })) }
    const legacy = { connectorVersion: VERSION, harnesses: found }
    // And with the system it runs on, which an It of the same age takes too
    const full = {
      ...told,
      system: process.platform,
      // Whether it hands nothing over for now, so that the site says so beside the machine and on its pages
      paused: unfitting ? (unfitting === NOT_ASKED ? 'unchecked' : 'unfit') : '',
      ...(latestKnown !== undefined ? { latest: latestKnown } : {}),
      // What it can start from It's site, only to an It that takes it, which refuses no report for it
      ...(workspacesTaken ? { starts: startsHere() } : {}),
    }
    // And on Windows that it reopens closed conversations there, which an It from before one did
    // takes nothing of: each report that It refuses is made again with less, down to the plainest
    const tries = reports(process.platform, full, legacy, {
      plain: Date.now() < plainUntil,
      unsaid: Date.now() < unsaidUntil,
      unmoded: Date.now() < unmodedUntil,
    })
    await (async () => {
      for (const [n, args] of tries.entries()) {
        // A connector that is stopping has told It that its machine is going, and a report after that,
        // from a look or an asking that was still under way, would say that the machine is there again
        if (closing) return
        try {
          await call('mutation', api.machines.report, args)
          return
        } catch (err) {
          if ((err as { code?: string }).code === 'unauthenticated' || n === tries.length - 1) throw err
          // The word from Windows is left out only where It refused the report for what it said. A
          // report that did not reach It, or was not answered, says nothing of that, and made again
          // without the word just after an update, it would have It take the word away
          if ('modes' in args) {
            if (!refusedFor(err)) throw err
            unmodedUntil = Date.now() + 10 * 60_000
          } else if ('reopens' in args) {
            if (!refusedFor(err)) throw err
            unsaidUntil = Date.now() + 10 * 60_000
          } else plainUntil = Date.now() + 10 * 60_000
        }
      }
    })().catch((err) => {
      // It refused this machine as nobody, even with a fresh token asked for: where the bridge
      // would give it none and said that it was revoked, the refusal carries that word. Found
      // out here within half a minute, where the live connection would take until its own
      // token ran out.
      if ((err as { code?: string }).code === 'unauthenticated') notOursNow(err)
      else say(`report: ${why(err)}`)
    })
    // And what its starts offer to choose, where that has changed
    reportModels().catch((err) => seldom('models', `could not tell It which models this machine offers for a start (${why(err)}); trying again`))
  }
  lookAgain = () => report(true)
  reportNow = () => void report()
  client.onUpdate(
    api.machines.me,
    {},
    (me: {
      wanted: string[]
      wakes?: { harness: string; since: number }[]
      wakeModes?: { harness: string; mode: string }[]
      runs?: { harness: string; sessionId: string; stop?: boolean; run?: string }[]
      stops?: { harness: string; sessionId: string; at: number }[]
      upgrade?: { state: string; version?: string } | null
      turnOn?: { harness: string; state: string; at?: number }[]
    }) => {
      if (me.upgrade?.state === 'asked') void upgradeAsked(me.upgrade.version)
      for (const t of me.turnOn ?? []) {
        if (t.state === 'asked' && t.at !== undefined && gaveUp.get(t.harness) === t.at) continue
        if (t.state === 'asked' || (t.state === 'working' && !begunHere.has(t.harness))) void turnOnAsked(t.harness, t.at)
      }
      // A conversation the person asked to have stopped is stopped. One that It has down as
      // running and that is not, which a connector that died leaves behind, is said to be over.
      for (const r of me.runs ?? []) {
        // A run this connector began for a workspace is known by its name alone: It notes it under
        // the workspace's id until the workspace is bound, and under its conversation from then on
        if (r.run !== undefined && startRuns.has(r.run)) {
          // A launch in T3 Code that may have happened, which the person stopped: its thread is stopped once T3 Code names it
          const maybe = [...t3Launched].find(([, l]) => l.maybe?.run === r.run)
          if (maybe && r.stop) launchStops.add(maybe[0])
          const started = [...startsNow.values()].find((s) => s.run === r.run)
          if (started && r.stop && !started.asked) {
            started.asked = true
            // Its conversation, where It knows it, is told when it is next reopened that the person stopped its last turn
            if (started.conversation) rememberStopped(follow(started.conversation))
            say(`a workspace’s run (${short(started.run)}) is being stopped, as the person asked`)
            started.stop.abort()
          }
          continue
        }
        const key = follow(keyOf(r.harness, r.sessionId))
        const run = reopenedNow.get(key)
        // The stop is of the run It names. One heard late, of the run before, is not a stop of the one that has begun since
        if (run && r.stop && r.run === runNames.get(key)) {
          // That a person stopped it is written down as it is heard, and not when the app has
          // ended: this connector may itself be asked to stop in the seconds the app is given
          // to end in, and the turn would then be remembered as cut off, which it was not
          if (stoppedRun.size > 200) stoppedRun.delete(stoppedRun.keys().next().value!)
          if (r.run) stoppedRun.set(key, r.run)
          rememberStopped(key)
          run.abort()
        }
        // Named as It has it, so that only that run is taken away: one that began since stays
        if (!run) {
          // A run this connector found left from before it started, and ended, which a person
          // had stopped while no connector was there to hear: its conversation is told it was
          // stopped, which says to leave the work undone, and not that it was cut off
          if (r.stop) {
            rememberStopped(key)
            if (!pendingStops.has(key) && cutOff.delete(key)) keepCutOff()
          }
          pendingEnds.set(key, { for: { harness: r.harness, id: r.sessionId }, ...(r.run ? { run: r.run } : {}) })
        }
      }
      void finishRuns()
      // A stop asked of a conversation that a thread of T3 Code holds is put to the thread, where It knows of it
      if (Array.isArray(me.stops)) stopThreads(me.stops)
      // Read each time, whatever else changed or did not: it changes nothing that is installed
      const before = [...wakesNow.keys()].sort().join(',')
      wakesNow = new Map((me.wakes ?? []).map((w) => [w.harness, w.since]))
      // A mode chosen anew is tried as it is at the next reopening: what Claude Code refused before it was chosen is let go of
      const modesNow = me.wakeModes ?? []
      if (JSON.stringify(modesNow) !== JSON.stringify(wakeModesNow)) claudeRefused.clear()
      wakeModesNow = modesNow
      if ([...wakesNow.keys()].sort().join(',') !== before) {
        watch()
        void route()
      }
      const next = [...me.wanted].sort().join(',')
      if (next === wanted) return
      wanted = next
      wantedNow = me.wanted
      restoreMarks()
      // What is watched and what is held follow at once, before anything is installed or taken out
      watch()
      void route()
      ring()
      void reconcile(() => wantedNow ?? me.wanted, say, true)
        .catch((err) => say(`add-ons: ${why(err)}`))
        .then(() => report(true))
        .then(makeWay)
        .then(lookForRefusal)
    },
    (err) => say(`settings: ${why(err)}`),
  )
  /**
   * Asks whether this machine and the It it joined fit, and acts on a change. Found not to
   * fit: said, with which of the two to update, and whatever this machine reopened is ended and
   * what it held given back. Found to fit again: said, and delivery goes on. Where the door
   * could not be asked, nothing changes: a machine that did not fit still does not.
   */
  async function fitsNow(): Promise<void> {
    const wrong = await unfit()
    if (wrong === undefined && unfitting === NOT_ASKED)
      seldom(
        'unasked',
        'the It this machine joined could not be asked which version it speaks, so nothing done on a page is handed to an agent here yet; it is asked again every minute',
      )
    if (wrong === undefined || closing) return
    if (wrong && unfitting !== wrong && (unfitting === null || unfitting === NOT_ASKED)) {
      unfitting = wrong
      say(
        `${wrong.message} ${wrong.hint ?? ''} This machine stays joined. Nothing done on a page is handed to an agent on it until then, and it is asked again every minute.`,
      )
      // What is running was started for an It that this program does not fit any more
      for (const [key, run] of reopenedNow) {
        // The note is the hand-over's whose run this is, which lets go of it when it is over
        const whose = handing.get(key)
        if (whose) lostHold.add(whose)
        run.abort()
      }
      // And so is what it started for a workspace
      for (const started of startsNow.values()) started.stop.abort()
      // And what this machine holds for a conversation that is listening goes back, unless it was given already
      for (const [id, h] of held) {
        if (h.served) continue
        held.delete(id)
        journal('released', id)
        void release(id).catch(() => {})
      }
      // Said to It at once, so that the site says it beside the machine and on its pages: in
      // full, whatever plainer report this machine had fallen back on for a while
      plainUntil = 0
      unsaidUntil = 0
      void report()
    } else if (!wrong && unfitting) {
      const waited = unfitting !== NOT_ASKED
      unfitting = null
      if (waited) say('this machine and the It it joined fit again: what is done on a page is handed over again')
      plainUntil = 0
      unsaidUntil = 0
      void report()
      void route()
    }
  }
  // Asked once before anything is handed out, and then every minute
  let step = performance.now()
  await fitsNow()
  tookSaid(say, 'connector_fits', step)
  // The first report is not waited for: a backend that is slow to answer it held up every pass
  // that follows, the handing over of clicks among them, for as long as an asking of it may take
  step = performance.now()
  void report().finally(() => tookSaid(say, 'connector_first_report', step))
  // What the connector before this one handed over and never ran is ended now, one way or the other
  void recoverStarts().catch(() => say('the starts the connector before this one left could not be looked at (other)'))
  const tick = setInterval(() => {
    // An add-on that holds a request open is heard from every second, as one that asks is. Whatever
    // changed for it with no word of it is found here
    stillOpen()
    for (const r of ringers) {
      heardAddon(r.harness, r.instance, r.addon)
      speaksFor(r)
      if (r.harness === 'pi' && chosen('pi')) for (const [key, t] of r.talks) if (t.heard) forgetPiMarks(key)
      saysAgain(r)
    }
    for (const { with: w } of held.values())
      if (w?.told !== undefined && steady() - w.told > TOLD_MS) {
        if (deaf.size > 1000) deaf.clear()
        deaf.add(w.instance)
      }
    ring()
    void finishRuns()
    void sendStartEnds()
    void deliverStops()
    void lookAtHeld()
    void route()
    turnsSettle = true
    void tellTurns()
    watch(true)
  }, 1000)
  // Which open Claude Code conversations have not loaded It's add-on, looked at every few seconds
  const looksOpen = setInterval(() => void reportNotLoaded(), 5_000)
  // Whether Codex's hooks, found waiting for the person's yes, have been trusted since. Codex
  // notes that in its settings as the person chooses "Trust all and continue", and may run no
  // hook of It's until their next message, so its settings are read every few seconds while it
  // waits, and the machine is looked at again once they say so: the site stops asking at once
  const looksTrusted = setInterval(() => {
    try {
      if (found.some((h) => h.id === 'codex' && h.addon === 'needs_approval') && !codexHooksPending()) void lookAgain()
    } catch {}
  }, 3_000)
  // Whether OpenCode refused to load It's add-on, which only its log says: looked at every few
  // seconds while OpenCode is connected, and as soon as the apps have been looked at
  function lookForRefusal() {
    try {
      const data = connected('opencode') ? profileOf('opencode', harnessEnv())?.paths.XDG_DATA_HOME : undefined
      const plugins = data ? opencodePlugins(readJson(inHome('addons', 'opencode.json'))) : []
      const before = runtimes.refusedSince('opencode')
      // A refusal the log no longer shows still stands while It's file is as it was then: the
      // line may only have gone past the part of the log that is read, and an older line that
      // is still read must not take its place. The later of the two is the one that stands.
      const found = data ? opencodeRefusedAt(plugins, [path.join(data, 'opencode', 'log')]) : undefined
      const kept = data && before !== undefined && unchangedSince(plugins, before) ? before : undefined
      const at = found === undefined ? kept : kept === undefined ? found : Math.max(found, kept)
      if (!runtimes.refused('opencode', at)) return
      // The site is told at once
      say(
        at === undefined
          ? 'OpenCode no longer refuses It’s add-on'
          : 'OpenCode refused to load It’s add-on, as its log says; its clicks wait, and its conversations are not reopened',
      )
      void report()
    } catch {}
  }
  lookForRefusal()
  const looksRefused = setInterval(lookForRefusal, REFUSED_EVERY_MS)
  // Said this often and no less: the site takes a machine that has been quiet for a few of these to be off
  const alive = setInterval(() => void report(), ALIVE.everyMs)
  // Whether this machine still fits the It it joined is asked for as long as this runs: that
  // It may be updated under it, and so may this one. See `fitsNow`.
  const fits = setInterval(() => {
    void fitsNow()
    void askHeld()
  }, FITS_EVERY_MS)
  // Whether a newer It is out: asked a little after starting, and every half hour from then on
  const firstLook = setTimeout(() => void lookForNewer(), 20_000)
  const looks = setInterval(() => void lookForNewer(), LOOKS_EVERY_MS)
  const beat = setInterval(() => {
    const now = Date.now()
    for (const [k, s] of sessions) if (now - s.seen > 3_600_000) sessions.delete(k)
    for (const [k, t] of turnsSaid) if (now - t.at > 3_600_000) turnsSaid.delete(k)
    for (const k of refusing.keys()) if (now - (sessions.get(k)?.seen ?? 0) > KNOWN_MS) refusing.delete(k)
    for (const [k, t] of taking) if (now - t.at > KNOWN_MS) taking.delete(k)
    for (const [k, copies] of spokeFor) {
      for (const [copy, said] of copies) if (performance.now() - said.at > 3_600_000) copies.delete(copy)
      if (!copies.size) spokeFor.delete(k)
    }
    for (const [k, w] of waiters) if (now - (w.endedAt ?? w.seen) > Math.max(60_000, WAIT_AGAIN_MS)) waiters.delete(k)
    // Another connector has the lock, which it could only take by finding no sign that this one lived: this one stops
    if (!holdsLock()) {
      say('another connector has taken over; stopping')
      stopping?.(0)
    }
    if (queueTries.size > 1000) queueTries.clear()
    // The folders this machine's conversations run in, as they stand, where they have changed
    void reportFolders()
    // Anything still remembered about a click that has not stalled a line for an hour is forgotten
    for (const [id, at] of stalledAt) if (now - at > 3_600_000) stalledAt.delete(id)
    watch()
    // Once a day while it runs, so that an installation left running is still counted as in use
    if (now - countedAt > 86_400_000) {
      countedAt = now
      countMachine()
      countApps()
    }
  }, 60_000)

  // Whether this connector was asked to stop, which leaves its machine with none. One that
  // stops because another took over, or because its machine was revoked, leaves no such thing.
  let asked = false
  const code = await new Promise<number>((resolve) => {
    stopping = resolve
    // It may have been found out before this point was reached, and a stop may have been asked for
    if (notOurs) resolve(0)
    if (stopAsked !== undefined) resolve(stopAsked)
    for (const sig of ['SIGINT', 'SIGTERM'] as const)
      process.once(sig, () => {
        say(`stopping (${sig})`)
        asked = true
        resolve(0)
      })
  })
  clearInterval(tick)
  clearInterval(looksOpen)
  clearInterval(looksTrusted)
  clearInterval(looksRefused)
  clearInterval(beat)
  clearInterval(alive)
  clearTimeout(firstLook)
  clearInterval(looks)
  clearInterval(fits)
  clearTimeout(offLookOwed)
  usage.stop()
  // The conversations this connector reopened are ended with it, and everything they had
  // started: nothing It runs with nobody watching runs on once It has been stopped. What each
  // was reopened for is given back, and is reopened for again when It next starts.
  closing = true
  modelsAsked.abort()
  // Nothing is held open by a connector that is stopping: each add-on is answered, and looks for the next one
  ring()
  await discovery.stop()
  for (const timer of markTimers) clearTimeout(timer)
  for (const timer of followTimers.values()) clearTimeout(timer)
  followTimers.clear()
  // Written down for the connector that starts next: each of these is given what it was
  // reopened for a second time, and must be told that its first turn at it was cut off
  // (Not the run a person has just stopped, which is ending for that reason and is noted as
  // stopped. That is told by the run's own name: the conversation may still be owed the word
  // that the run before this one was stopped, which says nothing of why this one is ending)
  for (const key of reopenedNow.keys())
    if (stoppedRun.get(key) === undefined || stoppedRun.get(key) !== runNames.get(key)) {
      cutOff.add(key)
      cutUntold.add(key)
    }
  keepCutOff()
  for (const run of reopenedNow.values()) run.abort()
  // What it started for a workspace ends with it too, and It is told so before this connector goes
  for (const started of startsNow.values()) started.stop.abort()
  // Every run that is being ended now, the ones from before this connector started that it was
  // looking at again and the ones it started for a workspace among them: each answers once
  // nothing of it is left, or once the ending of it has said that it cannot tell, which is as
  // long as that ending takes and no longer (`endTree`: some seven seconds on Linux and macOS,
  // where what does not stop when asked is ended for it after five; on Windows as long as the
  // run's keeper and its job take to end). A start also tells It how its run ended, and each
  // call it makes for that has a limit of its own (`call`)
  const runsEnded = Promise.allSettled([...runsGoing, ...[...settling.values()].map((s) => s.task), ...startsGoing])
  // Held no more from this moment, before It is told so: an add-on that asks while the telling
  // is on its way is given nothing that is about to be somebody else's
  const givenBack = [...held].filter(([, h]) => !h.served).map(([id]) => id)
  for (const id of givenBack) held.delete(id)
  // What is held goes back, and what was handed over is confirmed, all at once and for a few
  // seconds at most: whoever asked this program to stop will not wait long, and anything not
  // given back in that time goes back by itself when its lease runs out
  await Promise.race([
    Promise.allSettled([
      // And It is told that this machine is going, so that its pages say at once that they wait
      // for the machine, where they would otherwise say for minutes that a conversation was closed
      ...(asked ? [call('mutation', api.machines.stopping, {})] : []),
      ...givenBack.map((id) => release(id)),
      confirmAll(),
      tellCut().catch(() => {}),
      ...queues.values(),
      ...startsGoing,
    ]),
    new Promise((r) => setTimeout(r, 5000)),
  ])
  server.close()
  await Promise.race([client.close(), new Promise((r) => setTimeout(r, 2000))])
  // Only what is still this program's own: another connector may have started meanwhile and
  // written its own file and socket in the same places
  if (readJson<ConnectorInfo>(infoFile())?.pid === process.pid) {
    rmSync(infoFile(), { force: true })
    if (info.socket) rmSync(info.socket, { force: true })
  }
  // A connector that says its machine is gone ends a service that is the connector alone, and
  // the program with it. The few seconds above are what the handing back was given, and are
  // not what the runs are given: a run that does not stop when it is asked to is ended for it
  // some seconds later, by this program, and would run on with nothing looking after it if the
  // program had ended by then. So that is waited for here, for as long as the ending of a run
  // takes. A connector that stops for anything else does not wait: asked to stop, it stops in
  // the time whoever asked gives it, and its runs are noted for the connector that starts next;
  // stopped by itself for another reason, its service runs on, and the endings with it.
  // (Decided once, here: It's word arriving later than this is not answered with, and the
  // service then waits as it does for any other connector that stopped by itself)
  const saysGone = gone
  if (saysGone) await runsEnded
  over = true
  await recovery.close()
  say('stopped')
  process.exitCode = code
  return saysGone
}

/** The code that proves a message came from someone who knows the token, without the token being sent. */
export const mac = (token: string, nonce: string, what: string) => createHmac('sha256', token).update(`${nonce}\n${what}`).digest('hex')
function macOk(token: string, nonce: string, what: string, given: string): boolean {
  if (!/^[0-9a-f]{16,64}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(given)) return false
  return timingSafeEqual(Buffer.from(mac(token, nonce, what)), Buffer.from(given))
}

/** How a command, and a hook that goes the ordinary way, reaches the connector on this machine. */
export const local = asking({ mac, macOk, send: ask })
