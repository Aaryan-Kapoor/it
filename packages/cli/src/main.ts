// `it`: the one command agents and people use. A command prints JSON on standard output, and
// anything said along the way goes to standard error, so that what a command printed can always
// be parsed. Three print text and no JSON: `it help`, `it skill` and `it service logs`. And the
// five that a person runs to look after It (`it setup`, `it status`, `it site`, `it network`
// and `it service status`) print a few plain sentences where standard output is a terminal, and
// the same JSON as ever where it is not, or when `--json` is given.

// First, before anything that brings `ws` with it (see there)
import './no-native'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import {
  ATTENTION,
  appsNotConnected,
  attentionFault,
  contentPort,
  describeClick,
  firstFile,
  HARNESSES,
  type Harness,
  httpsPort,
  isSlug,
  LIMITS,
  listed,
  NOUN,
  newer,
  noAppFound,
  PROTOCOL_VERSION,
  parseJson,
  sizeSaid,
  TAKES,
  UPLOAD,
  wakeModeOf,
  withoutFiles,
} from '@it/protocol'
import { MORE, SKILL } from './addons.generated'
import {
  type Args,
  askHelp,
  beforeDashes,
  commandLine,
  fileText,
  helpWord,
  json,
  loose,
  need,
  nested,
  OPTIONS,
  optionsFor,
  outputArgs,
  parse,
  setValue,
  text,
} from './args'
import {
  type Arrives,
  afterSetupForAgent,
  arrives,
  CODEX_RESTART,
  claudeReloadLine,
  claudeRunning,
  type Facts,
  itForAgent,
  notLoadedHere,
  onWindows,
  refusedForAgent,
  reloadLine,
  setupLine,
  tellWordForWord,
  tooOldToReload,
} from './arrives'
import { openPairing } from './browser'
import { CODEX_SAVE_ESCALATE } from './codex-settings'
import { choices, conversationIds, local, type Route, refusedFor, T3_THREAD_CLAIM } from './connector'
import { deletePage, deletionStatus } from './delete'
import * as failing from './failing'
import { saveAttached } from './files'
import * as flow from './flow'
import { hook } from './hooks'
import { tailscaleRefused, tailscaleRun, turnHttpsOn } from './https'
import { checkInstallationFolder, checkInstallationRecord, legacyInstallation, markedInstallation, markInstallation } from './installation'
import { withInstallerLock } from './installer-lock'
import {
  addonHere,
  api,
  askConnectorWith,
  askRegisteredWith,
  askShell,
  backend,
  backendAt,
  backendTakes,
  basePort,
  call,
  changeWhole,
  closedToNetwork,
  codexMayAsk,
  direct,
  doorRefusal,
  elsewhere,
  end,
  enrolledHere,
  forgetMachine,
  handed,
  hasLeft,
  home,
  inHome,
  joinedAnother,
  joinLine,
  keptFromHome,
  keptFromIt,
  keptOut,
  left,
  machine,
  machineFile,
  NOT_SET_UP,
  noteLeft,
  noteWas,
  notKnown,
  notRunningHint,
  notSetUp,
  PROXIED,
  Problem,
  plainWord,
  proxiedForClaude,
  readJson,
  readOnlyHere,
  sessionAsked,
  sessionNote,
  settingsFile,
  shutIn,
  siteAddress,
  textOf,
  throughDoor,
  VERSION,
  why,
  windowsPathCommand,
  windowsPathHas,
  windowsPathRemoval,
  withoutTables,
  workspaceAsked,
  writePrivate,
  writeRefused,
  written,
} from './lib'
import { joinedBefore, login, runsItsOwn } from './login'
import { lenientAboutServiceMarks, nodeTooOld, quietAboutItsDatabase } from './node'
import { failure, foldRepeats, forPerson } from './output'
import { keepToOwner } from './owner'
import { conversationFolder, gather, noteConversation, publish, sendSmallPage, unlinkedNote } from './publish'
import { alone, asAdmin, nothingLeft, standing, startBackend } from './serve/backend'
import { HTTPS_NAME, noteHttps, noteNetwork, readConfig } from './serve/config'
import { failure as endedSaying } from './serve/ended'
import { begin } from './serve/firstrun'
import { serve } from './serve/index'
import { onTheInternet, reachable } from './serve/network'
import { startupStatus } from './serve/startup'
import { funnelSaid, funnelWarning, inspectFunnel, servedAs, tailnetAddresses, tailnetName } from './serve/tailnet'
import * as service from './service'
import {
  type AddonOutcome,
  AFTER,
  asLoaded,
  CODEX_RULE_FILE,
  claudeDesktopHere,
  claudeFolders,
  codexHooksPending,
  codexRuleLetsItOut,
  codexShutSaid,
  detectAll,
  disconnect,
  type HarnessStatus,
  holdsAddons,
  KNOWN,
  type LoadedStatus,
  reconcile,
  refresh,
  shim,
  stampFile,
  supported,
  t3Here,
  whyHeldBack,
} from './setup'
import { printEnv } from './shell-env'
import { shellKind, shellName, zshDirectory } from './shell-profile'
import { GUIDE, NAMES, END as TOUR_END, TOUR_PREFIX, START as TOUR_START, STEPS as TOUR_STEPS, tourPage } from './tour'
import { answerAction, dropPicture, dropPictures, keepPicture, pictureLeft, picturesFile, START_SLUG } from './tour-answer'
import { FOR_A_PERSON, guideFor, type Installation, START_FAILED, START_FAILED_TO_AGENT, startFailedLast } from './triage'
import { inUnloadedOpenCode } from './unclaimed'
import { finishInstallationRemoval, installationFile, removeInstallationFiles, stepOutOf, withInstallationLock } from './uninstall-files'
import { fetchNewer, keepBase, latest, watch, watched, withCurrentProgram } from './upgrade'
import { addonsSaid, afterUpgrade, RELOAD_OPEN, restartLine } from './upgraded'
import * as usage from './usage'
import { type Listed, printed, wait } from './wait'
import { codexMode } from './wake'
import { listActions, watchActions } from './watch-actions'
import { recoveredArgs } from './windows-args'

// Everything is written through `written`, which follows each write until it has left the
// process, and nothing here ends the process before all of it has: see `end` and `left`.
const say = (line: string): void => written(process.stderr, `${line}\n`)
const out = (value: unknown): void => written(process.stdout, `${JSON.stringify(value, null, 2)}\n`)

/** Says something to a person, a sentence or a paragraph to the line, on standard output. */
const tell = (lines: (string | undefined)[]): void => written(process.stdout, `${lines.filter((line) => line !== undefined).join('\n')}\n`)
/** Takes the background service away, and tells a person who waits for it what is waited for. */
const removeService = (a: Args): void =>
  service.uninstall(undefined, () => {
    if (forPerson(a)) tell(['The background service is still stopping, since it closes its database first. This waits up to five minutes for it.'])
  })

/** Whether It's add-on is in the app, whatever the app has loaded of it. */
const inApp = (h: LoadedStatus) => h.addon === 'connected' || h.addon === 'outdated' || h.addon === 'incompatible'
/**
 * What It says of this machine (`machines.me`), as far as it bears on a Codex conversation that
 * It reopens: the apps it reopens closed conversations of here, and the mode chosen for each.
 */
type Reopening = { wakes?: { harness: string }[]; wakeModes?: { harness: string; mode: string }[] } | null | undefined
/**
 * The mode a Codex conversation that It reopens on this machine is in fact run in, where
 * Auto-wake is on for Codex here: the one chosen under Machines, or the next one down where the
 * Codex found here has no reviewer (`codexMode`). Undefined where Auto-wake is off for Codex, or
 * It said nothing of this machine.
 */
function codexReopenedIn(me: Reopening, found: readonly { id: string; version?: string }[]): string | undefined {
  if (!me?.wakes?.some((w) => w.harness === 'codex')) return undefined
  const chosen = wakeModeOf(me.wakeModes, 'codex')
  return chosen === null ? undefined : codexMode(found.find((h) => h.id === 'codex')?.version, chosen).mode
}
/** The same, asked of It now, as a setup that has just chosen the apps asks it. Undefined where It cannot be asked. */
const codexReopenedNow = (found: readonly { id: string; version?: string }[]): Promise<string | undefined> =>
  call<Reopening>('query', api.machines.me).then(
    (me) => codexReopenedIn(me, found),
    () => undefined,
  )
/**
 * What a person is told where Codex is connected and would keep `it` from reaching It: as it is
 * set, or in a conversation that It reopens, which runs in the mode chosen for it (`reopened`,
 * see `codexReopenedIn`) and not with the access Codex has in a window. Null where it would not.
 */
function codexShut(found: LoadedStatus[], reopened?: string): string | null {
  if (!found.some((h) => h.id === 'codex' && (inApp(h) || h.addon === 'needs_approval'))) return null
  return codexShutSaid(reopened)
}
/**
 * What a person is told where Claude's desktop app has a Claude Code of its own here and no
 * `claude` command was found: the app's sessions would load the add-on, and the add-on is put in
 * with that command alone. Null where Claude Code was found, or was not looked for at all.
 */
function claudeDesktopOnly(found: readonly { id: string }[]): string | null {
  if (found.some((h) => h.id === 'claude-code')) return null
  const only = process.env.IT_HARNESSES?.split(',').map((x) => x.trim())
  if (only && !only.includes('claude-code')) return null
  return claudeDesktopHere()
    ? 'Claude Code: Claude’s desktop app is on this machine, and the sessions its Code tab runs here would load It’s add-on, but It puts that add-on in with the `claude` command, which this machine does not have. Install it as https://code.claude.com/docs/en/setup says, then open a new terminal and run `it setup` again.'
    : null
}
/** What a person is told of the agent apps on this machine: each one that was found, and whether It is connected to it. */
/**
 * Tells It which agent apps were chosen on this machine, and what system the machine runs,
 * which no connector has reported yet when setup is first run, and on Windows that It reopens
 * closed conversations there. Answers with the apps of them that It reopens closed
 * conversations of here. An It from before it took the system is told the choice alone, and
 * says nothing of that, and one from before it took the word from Windows is told the rest.
 */
async function chosen(wanted: string[]): Promise<string[]> {
  const tries = choices(process.platform, wanted)
  for (const [n, args] of tries.entries())
    try {
      return (await call<{ wakes?: string[] } | null>('mutation', api.machines.choose, args))?.wakes ?? []
    } catch (err) {
      // As with a report: the word from Windows is left out only where It refused it
      if (n === tries.length - 1 || ('reopens' in args && !refusedFor(err))) throw err
    }
  return []
}
/**
 * The apps It reopens closed conversations of on this machine as things stand, asked before a
 * setup chooses anything. Null where It cannot be asked.
 */
const wokenNow = (): Promise<Set<string> | null> =>
  call<{ wakes?: { harness: string }[] } | null>('query', api.machines.me).then(
    (me) => new Set((me?.wakes ?? []).map((w) => w.harness)),
    () => null,
  )
/**
 * Of the apps that It reopens closed conversations of once a setup has chosen, those it does
 * so for because of this setup: it did not before, by It's own word. That is what the person
 * is told of, and not whether the app's add-on was installed already: a machine that was
 * enrolled anew in the place of the one it was has its add-ons as they were, and reopening
 * comes on for it with the choice all the same. Where It could not be asked how things stood,
 * it is taken to have come on for the apps that were not connected before.
 */
const cameOn = (woken: string[], before: Set<string> | null, connected: Set<Harness>): string[] =>
  woken.filter((id) => (before ? !before.has(id) : !connected.has(id as Harness)))
/**
 * What setup says, once, of the apps it has just connected that It reopens closed
 * conversations of: reopening is on from the start, and it runs an agent with nobody
 * watching, so the person is told that it is, what it does and where to turn it off.
 */
function wakesSaid(woken: string[]): string | null {
  if (!woken.length) return null
  const names = woken.map((id) => KNOWN[id as Harness]?.label ?? id)
  const listed = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
  return `Auto-wake is on for ${listed}: when you use a page whose conversation is closed, It reopens the conversation and runs the agent on this machine with nobody watching. You can turn it off for each app on the site’s Machines page.`
}

/**
 * What setup says of the apps that had It's add-on before it ran and whose add-on's code it has
 * just brought to another build: one that is running goes on with the build it loaded until it is
 * restarted. An app connected for the first time is told what to do by `AFTER`.
 */
/**
 * What an app whose add-on was brought up to date is to do to load the new one: restart, or,
 * in Claude Code, type /reload-plugins in each conversation that was open, which loads it there
 * without a restart. A conversation that was open goes on with what it loaded until then, which
 * after 0.1.36 is nothing at all.
 */
const restartSaid = (outcomes: AddonOutcome[], before: Set<Harness>): string | null => {
  const brought = outcomes.filter((o) => o.did === 'installed' && o.restart && before.has(o.id))
  const lines = [
    restartLine(brought.filter((o) => o.id !== 'claude-code').map((o) => KNOWN[o.id].label)),
    brought.some((o) => o.id === 'claude-code') ? RELOAD_OPEN : null,
  ].filter(Boolean)
  return lines.length ? lines.join(' ') : null
}

function appsSaid(found: LoadedStatus[], advise = true, withCodex = true, codexReopened?: string): string[] {
  // Said as long as it is so, as Codex's is: otherwise someone who uses Claude Code in its desktop app alone is told only that no app was found
  const desktop = claudeDesktopOnly(found)
  if (!found.length) return ['No agent app was found on this machine.', ...(desktop ? [desktop] : [])]
  const lines = found.map((h) => {
    const app = KNOWN[h.id].label
    if (inApp(h)) return h.runtime ? `${app}: ${h.runtime.detail}` : `${app}'s add-on is installed. Its loaded code has not been verified.`
    if (h.addon === 'needs_approval') return `${app} is connected, and one thing is left for you to do: ${h.detail}`
    if (h.addon === 'disabled') return h.detail ?? `${app} has It’s add-on turned off.`
    return `${app} is not connected${h.detail && h.addon !== 'not_connected' ? `: ${h.detail}` : '.'}`
  })
  // Said each time it is asked for as long as it is so: the first thing a Codex user would otherwise learn of it is a page that never appears
  const shut = withCodex ? codexShut(found, codexReopened) : null
  if (shut) lines.push(shut)
  if (desktop) lines.push(desktop)
  if (advise && found.some((h) => h.addon === 'not_connected' && supported(h.id))) lines.push('Run `it setup` to choose which agent apps are connected.')
  return lines
}
/** What is said, to an agent as to a person, where some conversations are held back because a turn of theirs from before may still be running. */
const HELD_SAID =
  'Some conversations are not reopened for now, since a turn of theirs from before may still be running here and could not be checked on or ended. `it runs` says which, and what lets them be reopened: once you have looked that nothing of them is running, `it runs clear` does.'
/** What a person is told of the background service, and of whether what is done on a page is being handed to the conversations on this machine, which is the connector's doing. */
function serviceSaid(
  background: { registered: boolean; state: string; startup?: service.ServiceStatus['startup']; note?: string },
  connector: Record<string, unknown>,
  running: boolean,
): string[] {
  return [
    ...(background.startup
      ? [
          background.startup.paused
            ? `Automatic startup stopped after ${background.startup.failures} failed starts (${background.startup.code}). ${background.startup.hint} ${START_FAILED}`
            : `Startup is waiting to retry after ${background.startup.code}. ${background.startup.hint} ${START_FAILED}`,
        ]
      : []),
    background.registered
      ? `It is registered with the system to start by itself (${background.state}).`
      : service.reachable()
        ? 'It is not registered to start by itself. `it setup` registers it, and `it serve` runs it in a terminal until then.'
        : 'Nothing starts It by itself on this machine: no systemd for your account can be reached from here. `it serve` runs it, in a terminal or under a supervisor of your own.',
    // Something the person should know about how it runs, as inside WSL, where Windows stops it with its last window
    ...(background.registered && background.note ? [background.note] : []),
    // A machine that joined an It of a version it does not fit hands nothing over, and says which of the two to update
    ...(typeof connector.unfit === 'string' ? [`${connector.unfit} Nothing done on a page is handed to an agent on this machine until then.`] : []),
    ...(connector.unchecked === true
      ? [
          'The It this machine joined has not yet said which version it speaks, so nothing done on a page is handed to an agent here yet. It is asked again every minute: check that that It is running and can be reached from here.',
        ]
      : []),
    ...(typeof connector.heldRuns === 'number' && connector.heldRuns > 0 ? [HELD_SAID] : []),
    ...(running && connector.ok !== true
      ? [
          'It is not handing what is done on a page to the conversations on this machine, so nothing done there reaches an agent here by itself. `it service logs` says what it met.',
        ]
      : []),
  ]
}

async function piped(): Promise<string | undefined> {
  if (process.stdin.isTTY) return undefined
  // What is piped in is text, a page's HTML or a value's JSON, and is read into memory whole: no
  // more of it than one request carries, so that a pipe that goes on and on, a log or a file
  // that is no page, is given up there and not read to its end. A larger file is published from
  // the disk, with --file or --dir
  const all = await textOf(process.stdin, UPLOAD.requestBytes).catch((err) => {
    if ((err as { code?: string })?.code === 'too_much')
      throw new Problem(
        `What was piped in is larger than this command reads from a pipe (${sizeSaid(UPLOAD.requestBytes)}).`,
        'limit',
        'Write it to a file and publish that with --file or --dir.',
      )
    throw err
  })
  return all.trim() ? all : undefined
}

/**
 * What a here-document or a pipe gave a command that was given no other input, where it was
 * given one. Nothing where standard input is a terminal or no pipe or file at all, as where a
 * harness gives a command `/dev/null`. A pipe that has given nothing at all after `grace`
 * milliseconds is left, and taken for nothing: a harness may leave a command's standard input
 * open and never write to it, and the command is not to wait on that for ever. A here-document is
 * whole before the command begins, so it is never taken for nothing.
 */
async function pipedIfAny(grace: number): Promise<string | undefined> {
  let kind: { isFIFO(): boolean; isFile(): boolean; isSocket(): boolean } | undefined
  try {
    kind = fstatSync(0)
  } catch {
    kind = undefined
  }
  if (process.stdin.isTTY) return undefined
  // Windows does not say of every pipe that it is one, so there whatever is not a terminal is
  // listened to, and the grace below decides as it does for a pipe anywhere else
  if (process.platform !== 'win32' && !(kind && (kind.isFIFO() || kind.isFile() || kind.isSocket()))) return undefined
  if (kind?.isFile()) return piped()
  let heard = false
  const first = () => {
    heard = true
  }
  process.stdin.once('data', first)
  const reading = piped()
  const quiet = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(!heard), grace)
    const ended = () => {
      clearTimeout(timer)
      resolve(false)
    }
    reading.then(ended, ended)
  })
  if (quiet) {
    process.stdin.off('data', first)
    process.stdin.pause()
    process.stdin.destroy()
    reading.catch(() => {})
    return undefined
  }
  return reading
}

// ---------- pages ----------

async function source(a: Args) {
  // The three say where one page is, and a command given two of them would have to choose which
  // it meant: an agent that changed `--html` for `--file` and left the first in would publish
  // the page it had meant to replace. So nothing is read and nothing published
  const given = ['file', 'dir', 'html'].filter((name) => text(a, name) !== undefined).map((name) => `--${name}`)
  if (given.length > 1)
    throw new Problem(
      `A ${NOUN.one} is published from one source, and this command was given ${given.slice(0, -1).join(', ')} and ${given.at(-1)}.`,
      'invalid',
      'Give one of --file, --dir and --html, or pipe HTML in with none of them.',
    )
  const html = text(a, 'html') ?? (text(a, 'file') || text(a, 'dir') ? undefined : await piped())
  return gather({ html, file: text(a, 'file'), dir: text(a, 'dir') })
}
/** Where a command was told to show or send something, as it is asked of It. */
type Where = { display?: string; displayId?: string; everywhere?: true }
/**
 * Where a command was told to show or send something: on the display of a name, with `--on`, on
 * the one display of an id, with `--on-id`, on every display agents may use, with
 * `--everywhere`, or, with none of them, on the display the person is using. Only one of them,
 * and neither name nor id empty. A name is always a name, "all" too. Read before anything is
 * published, so that a command that cannot say where publishes nothing.
 */
function aimedAt(a: Args): Where {
  const name = a.flags.on
  const id = a.flags['on-id']
  const everywhere = a.flags.everywhere === true
  if ([name !== undefined, id !== undefined, everywhere].filter(Boolean).length > 1)
    throw new Problem(
      'A display is named with --on or with --on-id, and every display is asked for with --everywhere: give only one of them.',
      'invalid',
      '`it displays` lists each display with its name and its id.',
    )
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw new Problem('--on needs the name of a display.', 'invalid')
  if (id !== undefined && (typeof id !== 'string' || !id.trim())) throw new Problem('--on-id needs the id of a display.', 'invalid')
  if (everywhere) return { everywhere: true }
  if (typeof id === 'string') return { displayId: id.trim() }
  return typeof name === 'string' ? { display: name } : {}
}
/** The later forms of a call that naming a display by its id, or asking for every display, is, for showing a page and for sending a notification. */
const SHOW_FORMS = { byId: TAKES.showById, everywhere: TAKES.showEverywhere }
const NOTIFY_FORMS = { byId: TAKES.notifyById, everywhere: TAKES.notifyEverywhere }
/** Names in quotes, joined as a sentence joins them. */
const andJoined = (names: string[]): string => (names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
/**
 * What the It this machine asks has said of whether it takes a later form of a call, once it
 * has said it either way. A lookup that could not be made is not kept, so it is made again.
 */
const saidTakes = new Map<string, boolean>()
async function takesForm(form: string): Promise<boolean | undefined> {
  const known = saidTakes.get(form)
  if (known !== undefined) return known
  const said = await backendTakes(form)
  if (said !== undefined) saidTakes.set(form, said)
  return said
}
const olderForId = () =>
  new Problem(
    'The It this machine reaches is of an earlier version, and cannot be asked for a display by its id.',
    'invalid',
    'Name the display with --on "<name>" instead, or update It. `it status` says which version it is.',
  )
/** What is said where It could not say whether it takes a later form of a call: nothing is sent in a form it may not take. */
const unknownForm = () =>
  new Problem(
    'It could not be asked whether it takes this, so nothing was sent and nothing was published.',
    'offline',
    'Check that It is running and can be reached (`it status`), then try again.',
  )
/**
 * Before a display is asked for by its id, or anything is published to be shown on one: whether
 * the It this machine asks takes the form, on its own word. Where it says it does not, the command
 * is refused as `invalid`, and it never asks again by a name, since the id was given to reach that
 * display and no other. Where it could not be asked, the command is refused as `offline`. Either
 * way nothing is sent and nothing is published. Does nothing where no display is named by its id.
 */
async function canAimById(a: Args, form: string): Promise<void> {
  if (aimedAt(a).displayId === undefined) return
  const takes = await takesForm(form)
  if (takes === false) throw olderForId()
  if (takes === undefined) throw unknownForm()
}
/**
 * Before every display is asked for, or anything is published to be shown on them all: whether
 * the It this machine asks has said whether it takes `everywhere`, either way. Where it could not
 * be asked, the command is refused as `offline`, with nothing sent and nothing published. Does
 * nothing where every display is not asked for.
 */
async function canAimEverywhere(a: Args, form: string): Promise<void> {
  if (!aimedAt(a).everywhere) return
  if ((await takesForm(form)) === undefined) throw unknownForm()
}
/**
 * Runs something that names where it goes, with `run` given what to ask It. The backend says only
 * that there is no display of that name or id, or that the one named takes nothing now and why:
 * which display was asked for, and which there are, is said here, where it is the person's own
 * machine saying it.
 *
 * A display named by its id is asked for only once It has said it takes the form (`canAimById`).
 * Every display is asked for with `everywhere` only where It has said it takes that. On its word
 * that it does not, every display is asked for with none named, which on such an It is every
 * display, and the answer says so in `older`. Where It could not be asked, nothing is sent or
 * published, and the command is refused as `offline`.
 */
/** A display named as the person would read it: by its name, or by its id. */
const whichDisplay = (target: Where): string => (target.displayId !== undefined ? `The display ${named(target.displayId)}` : named(target.display ?? ''))
/**
 * A display named in the middle of a sentence: by its name, and one asked for by its id by the
 * name It lists it under, with the id after it, where It can be asked; otherwise by its id.
 */
async function displaySaid(target: Where): Promise<string> {
  if (target.displayId === undefined) return named(target.display ?? '')
  // Whatever comes of asking, the refusal this is said in stands
  const name = await call<{ id: string; name: string }[]>('query', api.displays.list)
    .then((all) => all.find((d) => d.id === target.displayId)?.name)
    .catch(() => undefined)
  return name ? `the display ${named(name)} (${target.displayId})` : `the display ${named(target.displayId)}`
}
/**
 * What is said where the one display named takes nothing from agents now, alike for a page and a
 * notification: closed to agents, or no longer paired. And, for a page alone, locked by the user to
 * another page, which a notification is not kept from. `link` is the page's, where there is one to give instead.
 */
async function notTaken(
  target: Where,
  code: 'agents_off' | 'not_paired' | 'locked',
  what: 'sent' | 'shown',
  address: { url?: string; urlNote?: string } = {},
): Promise<Problem> {
  const said = await displaySaid(target)
  // At the head of a sentence, and in the middle of one
  const which = said.charAt(0).toUpperCase() + said.slice(1)
  const nothing = what === 'sent' ? 'Nothing was sent.' : 'It was shown nowhere.'
  // The link as `it create` gives it, with why it is not at the place chosen for links where it is not
  const link = address.url ? ` Or give the user its link: ${address.url}${address.urlNote ? ` ${address.urlNote}` : ''}` : ''
  const instead = `Leave out --on and --on-id to ${what === 'sent' ? 'send it to' : 'show it on'} the display in use.${link}`
  if (code === 'locked')
    return new Problem(
      `${which} is locked to another page by the user, and keeps to it. ${nothing}`,
      'locked',
      `Only the user can unlock it, on that display or on the site under Displays: if the page belongs there, ask them to, and do not try another way. ${instead}`,
    )
  return code === 'agents_off'
    ? new Problem(
        `Agents may not use ${said}: the user turned that off for it, on the display itself or on the site under Displays. ${nothing}`,
        'agents_off',
        `${instead} Only the user can let agents use that display again.`,
      )
    : new Problem(`${which} is not paired any more, and takes nothing until its browser is paired again. ${nothing}`, 'not_paired', instead)
}
async function onDisplay<T extends object>(
  a: Args,
  run: (where: Where) => Promise<T>,
  forms: { byId: string; everywhere: string } = SHOW_FORMS,
): Promise<T & { older?: true }> {
  const target = aimedAt(a)
  await canAimById(a, forms.byId)
  await canAimEverywhere(a, forms.everywhere)
  try {
    if (target.everywhere && saidTakes.get(forms.everywhere) === false) return { ...(await run({})), older: true }
    return await run(target)
  } catch (err) {
    if (!(err instanceof Problem)) throw err
    const which = whichDisplay(target)
    if (err.code === 'agents_off' || err.code === 'not_paired') throw await notTaken(target, err.code, 'sent')
    if (err.code === 'shared_name') {
      const ids = await call<{ id: string; name: string }[]>('query', api.displays.list).then(
        (all) => all.filter((d) => d.name.toLowerCase() === (target.display ?? '').trim().toLowerCase()).map((d) => `${named(d.name)} (${d.id})`),
        () => [] as string[],
      )
      throw new Problem(
        `More than one display is called ${which}, so it is not clear which one is meant. Nothing was sent.`,
        'conflict',
        `Send it to one of them by its id, with --on-id <id>${ids.length ? `: ${andJoined(ids)}` : '. `it displays` lists the ids.'}`,
      )
    }
    // None was named, and none can take it: each display, with why, as far as It says
    if (err.code === 'nowhere') {
      const all = await call<{ name: string; paired?: boolean; agents?: boolean }[]>('query', api.displays.list).catch(() => null)
      const why = (d: { paired?: boolean; agents?: boolean }) =>
        d.paired === false ? 'is not paired any more' : d.agents === false ? 'is closed to agents' : null
      const each = (all ?? []).flatMap((d) => (why(d) ? [`${named(d.name)} ${why(d)}`] : []))
      throw new Problem(
        'No display can take it now, so nothing was sent.',
        'nowhere',
        all && !all.length ? noDisplay() : each.length ? `${andJoined(each)}.` : undefined,
      )
    }
    if (err.code !== 'no_such_display') throw err
    const all = await call<{ id: string; name: string }[]>('query', api.displays.list).then(
      (all) => all.map((d) => (target.displayId !== undefined ? `${named(d.name)} (${d.id})` : named(d.name))).join(', '),
      () => '',
    )
    const said = target.displayId !== undefined ? `No display has the id ${named(target.displayId)}.` : `No display is called ${named(target.display ?? '')}.`
    // "all" is the name of a display like any other: every display is asked for in its own way
    const every = target.display?.trim().toLowerCase() === 'all' ? ' To ask every display, use --everywhere in place of --on.' : ''
    // The list of displays ends a sentence of its own where another follows it
    throw new Problem(said, 'not_found', `${all ? `Displays: ${all}${every ? '.' : ''}` : noDisplay()}${every}`)
  }
}
/**
 * What to say when something was shown on no display because there is none. A display is a
 * browser with the site open and paired, so the person is told how to get one: neither they
 * nor an agent would otherwise learn why nothing appeared anywhere.
 */
const noDisplay = () =>
  `No display is paired yet, so there is nowhere to show it. If you are an agent, run \`it site\` yourself: it opens ${siteAddress() ?? 'the site'} in a browser on this machine where it can and pairs that browser, and prints the link to give the user. Other displays are added from there.`
/**
 * What It answers when asked to show a page: the displays it is now shown on, and each other one
 * with why it is not shown there. `chosen` says, where no display was named, whether the one
 * chosen had the site open or was only the one used last. `older` is this command's own: that
 * `--everywhere` was asked of an It of an earlier version, with no display named.
 */
interface Shown {
  displays: string[]
  /** The ids of the displays it is shown on, in the same order. An It of an earlier version leaves them out. */
  displayIds?: string[]
  notShown?: { display: string; displayId?: string; reason: string }[]
  chosen?: 'open' | 'last_used'
  older?: true
  /** The page's address, as a publish gives it: the site's on this computer, the link at the place chosen for links, or why it cannot be there. An It of an earlier version leaves them out. */
  url?: string
  link?: string
  unlinked?: { to: string; why: string }
}
/** The page's address to give the person, as `it create` gives it: `url`, and `urlNote` where it is not at the place chosen for links. */
function addressOf(shown: Shown): { url?: string; urlNote?: string } {
  const link = typeof shown.link === 'string' && /^http:\/\/[^/?#]+\/p\//.test(shown.link) ? shown.link : undefined
  const url = link ?? (typeof shown.url === 'string' ? throughDoor(shown.url) : undefined)
  if (!url) return {}
  return { url, ...(shown.unlinked && !link ? { urlNote: unlinkedNote(shown.unlinked) } : {}) }
}
/**
 * Shows a page. Where the one display named, by its name or its id, shows nothing, that is a
 * refusal, said as \`it notify\` says it and with the page's link: an agent that asked for that
 * display gets no answer that reads as success. Shown somewhere, it is answered as it was.
 */
async function show(slug: string, a: Args, also: Record<string, unknown> = {}) {
  const shown = await onDisplay(a, (where) => call<Shown & { took?: boolean }>('mutation', api.displays.show, { slug, ...where, ...also }))
  const target = aimedAt(a)
  const reason = shown.notShown?.[0]?.reason
  if (
    (target.display !== undefined || target.displayId !== undefined) &&
    !shown.displays.length &&
    (reason === 'agents_off' || reason === 'not_paired' || reason === 'locked')
  )
    throw await notTaken(target, reason, 'shown', addressOf(shown))
  return shown
}
/** What is said where `--everywhere` was asked of an It of an earlier version, of a page or of a notification. */
const OLDER = (what: string) =>
  `The It this machine asked is of an earlier version than this command, and does not take \`--everywhere\`. It was asked with no display named, which on that It ${what} on every display, those closed to agents among them. Update that It, with \`it upgrade\` on the machine it runs on, or the Update button on its Machines page.`
/** How an agent asks for another display, or for every one. */
const ELSEWHERE = 'To show it elsewhere, run this again with `--on "<display>"` or `--on-id <id>`, or with `--everywhere` for every display agents may use.'
/**
 * What is printed of where a page was asked to be shown: `shownOn` names the displays it is
 * shown on, with their ids in `shownDisplayIds`, and `notShownOn` each other display, with the
 * reason beside it: `not_paired` for one whose browser's pairing was ended, which shows nothing
 * until that browser is paired again; `agents_off` for one the user said agents may not use; and
 * `not_chosen` for one passed over for the display in use, where no display was named. The `hint`
 * says in words where the page went and why, and where no display was there to be asked at all,
 * how one is paired.
 */
function shownAs(shown: Shown): {
  shownOn: string[]
  shownDisplayIds?: string[]
  notShownOn?: { display: string; displayId?: string; reason: string }[]
  hint?: string
} {
  const notShownOn = shown.notShown ?? []
  const of = (reason: string) => notShownOn.filter((d) => d.reason === reason).map((d) => named(d.display))
  const ended = of('not_paired')
  const off = of('agents_off')
  const kept = of('locked')
  const said: string[] = []
  const where = shown.displays[0]
  if (shown.chosen && where !== undefined)
    said.push(
      shown.chosen === 'open'
        ? `No display was named, so it is shown on ${named(where)} alone: the most recently used unlocked display with It’s site open.`
        : `No display was named and no unlocked display has It’s site open now, so it was sent to ${named(where)} alone, the most recently used unlocked display. A display whose site is closed brings the page up only when its site is next opened in that browser, so the user needs the link to see it now${shown.url ? ': give them `url` in the chat' : ''}.`,
      ELSEWHERE,
    )
  else {
    if (shown.older) said.push(OLDER('shows the page'))
    if (ended.length) {
      const one = ended.length === 1
      said.push(
        `${andJoined(ended)} ${one ? 'is' : 'are'} not paired any more: the pairing of ${one ? 'its browser' : 'their browsers'} was ended, and ${one ? 'it shows' : 'they show'} nothing until ${one ? 'that browser is' : 'those browsers are'} paired again. On the machine It runs on, \`it site\` pairs the browser there. Another screen is paired from the site, under Displays, with “Add a display”.`,
      )
    }
    if (off.length)
      said.push(
        `Agents may not use ${andJoined(off)}: the user turned that off for ${off.length === 1 ? 'it' : 'each of them'}, on the display itself or on the site under Displays, and only the user can turn it on again.`,
      )
    if (kept.length)
      said.push(
        `${andJoined(kept)} ${kept.length === 1 ? 'is' : 'are'} locked to another page by the user, and ${kept.length === 1 ? 'keeps' : 'keep'} to it. Only the user can unlock ${kept.length === 1 ? 'it' : 'them'}, on that display or on the site under Displays: ask them to if the page belongs there, and do not try another way.`,
      )
    if (!shown.displays.length && !notShownOn.length) said.push(noDisplay())
    // Said only where It gave the address, which an It of an earlier version does not
    if (!shown.displays.length && shown.url) said.push('No display brought it up, so give the user `url` in the chat to open it.')
  }
  return {
    shownOn: shown.displays,
    ...(shown.displayIds ? { shownDisplayIds: shown.displayIds } : {}),
    ...(notShownOn.length ? { notShownOn } : {}),
    ...(said.length ? { hint: said.join(' ') } : {}),
  }
}
/**
 * What is printed of a notification that was sent: its id, `sentTo`, the displays it went to,
 * with their ids in `sentToIds`, and `notSentTo`, each other display with why, as `it open` says
 * them. A backend that does not say where it went is printed as it answered.
 */
function notified(sent: { id: string } & Partial<Shown>): {
  id: string
  sentTo?: string[]
  sentToIds?: string[]
  notSentTo?: { display: string; displayId?: string; reason: string }[]
  hint?: string
} {
  if (!Array.isArray(sent.displays)) return { id: sent.id, ...(sent.older ? { hint: OLDER('sends the notification') } : {}) }
  const notSentTo = sent.notShown ?? []
  const where = sent.displays[0]
  const hint =
    sent.chosen && where !== undefined
      ? sent.chosen === 'open'
        ? `No display was named, so it went to ${named(where)} alone: of the displays with It’s site open, that is the one used most recently. To send it elsewhere, use \`--on "<display>"\` or \`--on-id <id>\`, or \`--everywhere\` for every display agents may use.`
        : `No display was named and none has It’s site open now, so it went to ${named(where)} alone, where it waits in the tray and comes as a notification if that display takes them.`
      : undefined
  return {
    id: sent.id,
    sentTo: sent.displays,
    ...(sent.displayIds ? { sentToIds: sent.displayIds } : {}),
    ...(notSentTo.length ? { notSentTo } : {}),
    ...(hint ? { hint } : {}),
  }
}

const LOGIN = 'login --url <address> --code <invite> [--name <name>] [--no-setup]'
const PATCH_USAGE = "patch <id> ('<json>' | --file <path>) [--replace] [--if-revision <n>]"
const SET_USAGE = 'set <id> <key> (<value> | --file <path>) [--if-revision <n>]'
// How many words each command takes besides its switches, and how it is written. `set` and
// `notify` are not here: they read all their last words together as one text.
const WORDS: Record<string, [most: number, usage: string]> = {
  login: [0, LOGIN],
  logout: [0, 'logout [--force]'],
  uninstall: [0, 'uninstall [--yes]'],
  whoami: [0, 'whoami'],
  status: [0, 'status'],
  setup: [0, 'setup [--all | --only a,b | --without a,b | --none] [--name <name>] [--no-service]'],
  site: [0, 'site [--no-open]'],
  network: [1, 'network [on | off | tailscale | internet]'],
  https: [1, 'https [on | off]'],
  serve: [0, 'serve [--log <file>]'],
  service: [1, 'service install | uninstall | status | logs'],
  skill: [0, 'skill'],
  tour: [3, "tour [--wait | --guide] [show <name> | show next | answer <action-id> [- | '<json>' | --file <path>] | next | clear]"],
  triage: [0, 'triage [--guide]'],
  telemetry: [1, 'telemetry [on | off]'],
  upgrade: [0, 'upgrade [--check]'],
  updates: [1, 'updates [on | off]'],
  runs: [1, 'runs [clear]'],
  create: [1, 'create "<title>" [--id <id>] (--file f | --dir d | --html "<…>" | pipe)'],
  update: [1, 'update <id> (--file f | --dir d | --html "<…>" | pipe)'],
  list: [0, 'list'],
  read: [1, 'read <id>'],
  delete: [1, 'delete <id> [--status]'],
  rollback: [2, 'rollback <id> <version>'],
  patch: [2, PATCH_USAGE],
  state: [1, 'state <id>'],
  open: [1, 'open <id> [--on "<display>" | --on-id <display-id> | --everywhere]'],
  displays: [0, 'displays'],
  wait: [0, 'wait [--id <id>] [--follow] [--timeout <seconds>]'],
  actions: [0, 'actions [--id <id> [--after <cursor>] [--follow]]'],
  action: [1, 'action <action-id>'],
  save: [2, 'save <action-id> <file> [--number <n>]'],
  ack: [1, 'ack <action-id> [--failed]'],
}
const TOUR_ANSWER_USAGE = "tour answer <action-id> [- | '<json>' | --file <path>] [--wait | --no-wait] [--timeout <seconds>]"
// The parts of a command that take a number of words of their own, counting the part's name:
// with one count for the whole command, a word more than `tour clear` takes, given after --,
// would let it remove the tour's pages. `tour next` refuses any word after it by itself
const PART_WORDS: Record<string, Record<string, [most: number, usage: string]>> = {
  tour: {
    show: [2, 'tour show (<name> | next)'],
    answer: [3, TOUR_ANSWER_USAGE],
    clear: [1, 'tour clear'],
  },
}
const RUNNING =
  '`it serve` runs It in this terminal, and `it service install | uninstall | status | logs` registers it to run in the background, takes it away, says how it is, or prints what it wrote down.'
/**
 * The commands that do what a person most often types another word for. A word that names no
 * command, and is one of these, is answered with the command that does it. Nothing here runs
 * anything.
 */
const NEAR: Record<string, string> = {
  start: RUNNING,
  stop: RUNNING,
  restart: RUNNING,
  run: RUNNING,
  pair: '`it site` opens the site in a browser on this machine and pairs that browser. Other screens are paired from there.',
  logs: '`it service logs` prints what the background service last wrote down.',
  log: '`it service logs` prints what the background service last wrote down.',
  install: '`it setup` sets It up on this machine and connects your agent apps.',
  connect: '`it setup` sets It up on this machine and connects your agent apps.',
  doctor: '`it status` says whether It is running, where its site is, and what is connected.',
  check: '`it status` says whether It is running, where its site is, and what is connected.',
  show: '`it open <id>` brings a page up on a display, and `it create` publishes one.',
  publish: '`it create` publishes a page, and `it open <id>` brings it up on a display.',
  '-V': '`it version` says which version of It this is.',
}
/** The refusal of a word that names no command, with the command that does what it most likely meant where there is one. */
const noSuchCommand = (cmd: string): Problem =>
  new Problem(`No such command: ${cmd}`, 'invalid', Object.hasOwn(NEAR, cmd) ? `${NEAR[cmd]} Run \`it help\` for every command.` : 'Run `it help`.')

/**
 * Refuses a word a command has no use for. One left after a switch (`--force false`) would
 * otherwise be dropped in silence and the switch read as given, which for `ack --failed` or
 * `setup --none` does what the person meant not to do.
 */
function noMore(cmd: string, a: Args): void {
  if (!Object.hasOwn(WORDS, cmd)) return
  const parts = Object.hasOwn(PART_WORDS, cmd) ? PART_WORDS[cmd]! : {}
  const part = a._[0]
  const [most, usage] = part !== undefined && Object.hasOwn(parts, part) ? parts[part]! : WORDS[cmd]!
  // A word for help after a value is a word like any other (see `parse`), and none of these
  // commands takes it as a value. After --, every word is taken as written
  const stray = beforeDashes(a).findIndex(helpWord)
  if (a._.length <= most && stray === -1) return
  const extra = stray !== -1 && stray < most ? stray : most
  // A patch with more words after it, or a page made with --state and more words after its
  // title, is one whose JSON a shell split at a space, as Windows PowerShell 5.1 does to JSON
  // whose quotes were written \" and that has a space in a value
  const split =
    cmd === 'patch'
      ? ` If your shell split the JSON at a space, write it to a file and run \`it patch ${a._[0]} --file <path>\`.`
      : cmd === 'create' && text(a, 'state') !== undefined
        ? ' If your shell split the JSON of --state at a space, write it to a file and give it with `--state-file <path>`.'
        : cmd === 'tour' && a._[0] === 'answer'
          ? ` If your shell split the JSON at a space or at an apostrophe in it: ${PLAIN_ANSWER(a._[1] ?? '<action-id>')}`
          : ''
  const word = a._[extra]!
  const help = extra === stray ? ` To see the help, put ${askHelp(word)} straight after \`it ${cmd}\`.` : ''
  throw new Problem(`It does not know what to do with "${word}".`, 'invalid', `Usage: it ${usage}${split}${help}`)
}

/** The commands that take the rest of their words as text or as a value: the index of its first word, its usage, and what it is called. */
const FREE: Record<string, [from: number, usage: string, as: string]> = {
  say: [1, 'say <id> "<text>"', 'text'],
  notify: [0, 'notify "<text>"', 'text'],
  set: [2, SET_USAGE, 'value'],
}
/**
 * Refuses a word for help that `it say`, `it notify` or `it set` would take as the start of its
 * text or value. After a word of the text it is text, as in `it say board press -h for help`.
 * With none before it, as in `it say board -h` or `it notify --on Kitchen -h`, it was most likely
 * meant as the help, and taken as text it would replace what the page says or send a notification
 * that says only that. After --, it is taken as written.
 */
function noHelpAsText(cmd: string, a: Args): void {
  if (!Object.hasOwn(FREE, cmd)) return
  const [from, usage, as] = FREE[cmd]!
  const word = beforeDashes(a)
    .slice(0, from + 1)
    .find(helpWord)
  if (word === undefined) return
  throw new Problem(
    `It does not know what to do with "${word}".`,
    'invalid',
    `Usage: it ${usage} To see the help, put ${askHelp(word)} straight after \`it ${cmd}\`. To give ${word} as the ${as}, put -- before it.`,
  )
}

function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Problem(`${what} is a JSON object.`, 'invalid')
  return value as Record<string, unknown>
}

async function create(a: Args) {
  const title = need(a._[0], `the ${NOUN.one}'s title`, 'create "<title>" [--id <id>] (--file f | --dir d | --html "<…>" | pipe)')
  const slug = text(a, 'id')
  if (slug !== undefined && !isSlug(slug)) throw new Problem('An id is lowercase letters, digits, dots, dashes and underscores, at most 64.', 'invalid')
  // The starting state is given on the command line, where JSON that Windows PowerShell 5.1
  // spoilt was read back whole before the command began, or in a file, which reads the same in
  // every shell
  const stateFile = text(a, 'state-file')
  if (stateFile !== undefined && text(a, 'state') !== undefined)
    throw new Problem('The starting state is given once, with --state or with --state-file, and this command was given both.', 'invalid')
  const state = stateFile === undefined ? text(a, 'state') : fileText(stateFile, 'the state')
  if (state !== undefined)
    object(
      stateFile === undefined ? json(state, '--state', 'it create … --state-file <path>') : json(state, `The state in ${stateFile}`),
      stateFile === undefined ? '--state' : `The state in ${stateFile}`,
    )
  // A conversation that makes a page is the one that hears what is done on it. Where the id is
  // already another conversation's page, nothing is made, and the conversation is told whose it
  // is: two that each chose `counter` ended with one page, and the first went on telling its
  // person to press a button whose presses it never heard of again. Someone who says "show me
  // the board again" the next day means that very page, and the conversation in front of them
  // says so, with `it open` or with --take. `it update` leaves a page with whoever has it,
  // unless told --take.
  aimedAt(a)
  // Asked before anything is published, so that a page meant for a display It cannot reach by
  // its id is not published there to no display
  if (a.flags.open === true) {
    await canAimById(a, TAKES.showById)
    await canAimEverywhere(a, TAKES.showEverywhere)
  }
  const take = a.flags.take === true
  const page = { slug, title, files: await source(a), agent: text(a, 'agent'), state, shown: a.flags.open === true }
  let done: Awaited<ReturnType<typeof publish>>
  try {
    done = await publish({ ...page, take, own: !take })
  } catch (err) {
    if (!(err instanceof Problem) || err.code !== 'anothers' || slug === undefined) throw err
    const theirs = await call<Made>('query', api.artifacts.get, { slug }).catch(() => null)
    // The same conversation, under the id its app gave it before it was cleared or carried on: the page is its own
    if (theirs?.session && carriedOn(theirs.session, theirs.machineId))
      done = await publish({ ...page, take: true, expectedOwner: { machineId: theirs.machineId!, session: theirs.session } })
    else throw anothers(slug, theirs)
  }
  // Brought up as this conversation's page, which it is: a workspace's conversation that opens it has it shown as the workspace's face
  await published(done, a, done.version === 1, false, false, undefined, sessionAsked()?.session)
}

/** What is known of a page that a conversation meant to make and that is another's. */
type Made = {
  title?: string
  agent?: string | null
  machine?: string | null
  machineId?: string | null
  updatedAt?: number
  session?: { harness: string; id: string } | null
}
/**
 * Whether a conversation is the one this command runs in, under an id it had before: an agent
 * app that clears a conversation, or carries it on, gives it a new id, and the connector on
 * this machine keeps which id became which.
 *
 * It is asked of a page the backend has just said is another conversation's. One under the very
 * id this conversation has is therefore on another machine, where a conversation that was
 * copied there has the same id: it is another's, and so is any page the backend says is on
 * another machine than this, whatever became of its id here. Taking a page from another machine
 * is for whoever says so, with --take or `it open`.
 */
function carriedOn(was: { harness: string; id: string }, onMachine?: string | null): boolean {
  const now = sessionAsked()?.session
  if (!now || now.harness !== was.harness || now.id === was.id) return false
  if (typeof onMachine !== 'string' || onMachine !== readJson<{ id?: string }>(inHome('machine.json'))?.id) return false
  const became = readJson<Record<string, string>>(inHome('aliases.json')) ?? {}
  let key = `${was.harness}:${was.id}`
  for (let hops = 0; hops < 10 && typeof became[key] === 'string'; hops++) key = became[key]!
  return key === `${now.harness}:${now.id}`
}
/**
 * A name that a person or an agent chose (a page's title, a display's or a machine's name), as
 * it stands in a sentence this command says as its own: in quotation marks that nothing in
 * the name can close, so that no name reads as more of the sentence, or as another.
 */
const named = (name: string): string => JSON.stringify(name)

/** What a conversation is told when the id it chose for a page is another conversation's page: whose it is, and the three things it can do. */
function anothers(slug: string, theirs: Made | null): Problem {
  const app = appName(theirs?.agent ?? theirs?.session?.harness)
  const whose = [app ? `${app}’s` : '', theirs?.machine ? `on ${named(theirs.machine)}` : ''].filter(Boolean).join(', ')
  const changed = ago(theirs?.updatedAt)
  return new Problem(
    `There is already a ${NOUN.one} with the id ${slug}${theirs?.title ? `, ${named(theirs.title)}` : ''}, and it belongs to another conversation${whose ? ` (${whose}${changed ? `, last changed ${changed}` : ''})` : ''}. Nothing was published.`,
    'conflict',
    `If you are making something new, publish it under another id. If the person asked for that very ${NOUN.one}, \`it open ${slug}\` brings it up as it is and makes it this conversation’s, and this command with --take replaces it with yours. Taken either way, what is done on it comes here, and the other conversation hears no more of it.`,
  )
}

/**
 * Says what was published, having brought it up on a display if that was asked for. The page
 * exists by now whatever becomes of showing it, so it is always said, with what went wrong
 * beside it: an agent told only "no such display" would publish the same page a second time.
 */
/**
 * Whether what the person does on this conversation's pages arrives here by itself, by which
 * way, and what the agent is to do about it, as `arrives` says it: the connector says whether
 * the conversation's add-on is listening and whether a thread of T3 Code holds it. Given with
 * every page an agent publishes or shows, where `slug` is that page, and by `it status`. Nothing
 * where the command cannot tell which conversation it runs in: a person's or a script's, or an
 * agent app's that does not say, which the skill tells to wait.
 */
async function arrivalHere(slug?: string, tour = false, unclaimedLeft?: 'unanswered' | 'older'): Promise<Arrives | undefined> {
  const facts = await factsHere(slug, tour, unclaimedLeft)
  return facts && arrives(facts)
}
/** What It knows of the conversation a command runs in, which `arrives` goes by. Nothing where the command cannot tell which conversation that is. */
async function factsHere(slug?: string, tour = false, unclaimedLeft?: 'unanswered' | 'older'): Promise<Facts | undefined> {
  const asked = sessionAsked()
  const session = asked?.session
  // A command that OpenCode ran and that names no conversation is told what to do about that. The
  // connector is asked of OpenCode alone, under a name no conversation has: whether its add-on
  // is connected here, and whether an OpenCode that has loaded it is heard from.
  if (!session && inUnloadedOpenCode(asked))
    return {
      session: undefined,
      addonHere: undefined,
      route: await routeOf({ harness: 'opencode', id: 'unnamed' }),
      slug,
      tour,
      unloadedOpenCode: true,
    }
  if (!session) return undefined
  const route = await routeOf(session)
  return {
    session,
    addonHere: addonHere(session.harness),
    claude: claudeRunning(),
    route,
    slug,
    tour,
    codexPending: session.harness === 'codex' && codexHooksPending(),
    t3: t3Here(),
    unclaimedLeft,
    ...(workspaceAsked() ? { workspace: workspaceAsked()!.workspace } : {}),
  }
}

/** What the connector says of the way to a conversation (`/route`), or null where it could not be asked or gave no answer that is one. */
async function routeOf(session: { harness: string; id: string }): Promise<Route | null> {
  // The thread of T3 Code this command says it runs in, which T3 Code sets for the commands of the Claude Code and Codex it runs:
  // the connector reads that thread beside the running ones, and notes it only where T3 Code says it runs this conversation
  const claimed = process.env.T3CODE_THREAD_ID ?? ''
  const thread =
    (session.harness === 'claude-code' || session.harness === 'codex') && T3_THREAD_CLAIM.test(claimed) ? `&thread=${encodeURIComponent(claimed)}` : ''
  // The connector gives T3 Code up to eight seconds, the first time a couple of them to issue It a session
  const asked = await local<Partial<Route>>(`/route?harness=${encodeURIComponent(session.harness)}&session=${encodeURIComponent(session.id)}${thread}`, {
    timeoutMs: 10_000,
  })
  // An answer that is not one is no answer: a connector from before it answered this says nothing of it
  return asked && typeof asked.connected === 'boolean' && typeof asked.listening === 'boolean' && ['held', 'none', 'unknown'].includes(asked.thread as string)
    ? (asked as Route)
    : null
}

/**
 * What the person is told, word for word, of the conversation a command of setup's runs in,
 * where its app is connected (`setupLine`): the connector is asked of the way to it only where
 * there is something to tell, since only then can a thread of T3 Code change what it is.
 */
async function lineHere(connected: (harness: string) => boolean): Promise<string | undefined> {
  const session = sessionAsked()?.session
  if (!session || !connected(session.harness)) return undefined
  const facts = {
    session,
    addonHere: addonHere(session.harness),
    claude: claudeRunning(),
    connected: true,
    codexPending: session.harness === 'codex' && codexHooksPending(),
    t3: t3Here(),
  }
  if (!setupLine({ ...facts, route: null })) return undefined
  return setupLine({ ...facts, route: await routeOf(session) })
}
/**
 * Whether the conversation is a Claude Code one that has not loaded It's add-on and can load it
 * with /reload-plugins: the case in which `arrives` has the agent tell the person to type that,
 * in a Claude Code that is not too old to load an add-on into an open conversation.
 */
export const reloadsHere = (f: Facts | undefined): boolean => f !== undefined && notLoadedHere(f) && !tooOldToReload(f.claude)
/**
 * What the agent that shows the tour's first page is told to do where its conversation has not
 * loaded the add-on. The page says so to the person and keeps what they do on it, and the agent
 * ends its turn: Claude Code loads an add-on that /reload-plugins asks for only once the reply
 * is over, so an agent that went on waiting would keep it from ever loading.
 */
export const asleepNext = (claude: string | undefined, it = itForAgent()): string =>
  `It’s add-on is not running in this conversation yet, so the page says that it cannot be heard, and It keeps what the person does on it. Write the person one message that gives them the link to the page, and in that same message tell them this, word for word: “${reloadLine(claude)}” Then end your turn, and do not run \`${it} wait\`: Claude Code loads the add-on only once your reply is over. From then on what the person does arrives here by itself, as a message that begins [It], what was kept first.`

async function published(
  done: { slug: string; version: number; url: string; note?: string; urlNote?: string; unclaimedLeft?: 'unanswered' | 'older' },
  a: Args,
  fresh = false,
  tour = false,
  updated = false,
  /** What is said of how things arrive, where whoever published the page has worked that out already, and what else to say beside it. */
  worked?: { arrives: Arrives; beside: Record<string, unknown> },
  /**
   * The conversation the page is shown for, where it has just made it its own: It then knows the
   * page was opened by the conversation that has it, and a conversation that a workspace runs in
   * has the workspace show it.
   */
  shownFor?: { harness: string; id: string },
): Promise<void> {
  const arrival = worked?.arrives ?? (await arrivalHere(done.slug, tour, done.unclaimedLeft))
  const result = {
    id: done.slug,
    version: done.version,
    url: done.url,
    // Why the url is not at the place the owner chose for links, where It cannot be reached there just now
    ...(done.urlNote ? { urlNote: done.urlNote } : {}),
    ...(done.note ? { note: done.note } : {}),
    // A page that was just made is one the person has no way to yet, but for a display that
    // happens to be open: the agent is told, each time, to put its address in the chat. Said
    // by the command and not left to the skill, which an agent has read once and long ago
    ...(fresh ? { tell: `Give the user this url in the chat, in one short line that says what is on the ${NOUN.one}.` } : {}),
    // Whether what the person does on it comes back here by itself, and so whether to end the turn or to wait
    ...(arrival ? { arrives: arrival } : {}),
    ...worked?.beside,
  }
  let said: Record<string, unknown> & { hint?: string }
  if (!a.flags.open)
    said = {
      ...result,
      hint: !updated
        ? shownNowhere(done.slug, false)
        : `No display was asked to bring this page up, because --open was not given. Displays already showing it update by themselves. Run \`it open ${done.slug}\` to bring it up on a display.`,
    }
  else
    try {
      const where = shownAs(await show(done.slug, a, shownFor ? { session: shownFor } : {}))
      said = { ...result, ...where, ...(where.shownOn.length ? {} : { hint: shownNowhere(done.slug, true, where.hint) }) }
    } catch (err) {
      if (!(err instanceof Problem)) throw err
      said = {
        ...result,
        shownOn: [],
        notShown: { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) },
        // Said in so many words: an empty `shownOn` alone reads as "no display is paired", and this is not that
        hint: `The ${NOUN.one} is published, and only showing it failed: \`notShown\` says why. Do not publish it again. Run \`it open ${done.slug}\` to show it.`,
      }
      process.exitCode = 1
    }
  out(said)
  // A person at a terminal is told it in a line of its own, beside the JSON
  if (said.hint && forPerson(a)) tell([said.hint])
}
/**
 * What `it create` and `it update` say when the page they published is shown on no display.
 * Showing a page is asked for with --open, and an agent that left it out would otherwise go on
 * as though the person could see the page. Where --open was given, `why` says why no display
 * took it, and how to get one that would.
 */
const shownNowhere = (slug: string, opened: boolean, why?: string): string =>
  opened
    ? `The ${NOUN.one} is published and not shown on any display.${why ? ` ${why} Then run` : ' Run'} \`it open ${slug}\` to show it.`
    : `The ${NOUN.one} is published and not shown on any display, because --open was not given. Run \`it open ${slug}\` to show it, or add --open when you publish.`

/** How often an agent that waits to give the tour says so, and asks whether it was asked for. */
const TOUR_ASK_EVERY_MS = 2500
/**
 * What an agent that waited is told before the tour itself, when the person has asked for it
 * on the site.
 */
const TOUR_ASKED = `The person pressed "Take the tour" on It's site a moment ago, and is looking at that screen now. Give them the tour below, in this conversation, starting now. The tour's first page is what answers their press, so show it before you say anything.`
/** The words the tour's first rule begins with, by which it is found. */
const TOUR_RULE_ONE = '1. **Never block.**'
/**
 * The tour's first rule for an agent that waited for the button. Such an agent has usually just
 * installed It, in a conversation that was open before It's add-on was there, and is told
 * nothing by itself. The rule as the tour has it sends such an agent to a waiter left running
 * in the background, which an app without one runs in front and never hears from again: so
 * here the rule is another, in the place of the first, and not a second word against it.
 */
const TOUR_RULE_ONE_WAITING = `1. **Wait for each thing they do.** This conversation was most likely open before It's add-on was installed, and then what the person does on a page does not arrive here by itself. What each \`it tour show\` prints says so under \`arrives\`. Where \`arrives.byItself\` is \`true\`, as it is in a thread of T3 Code, what they do arrives as a message that begins \`[It]\`: after each page and each answer, end your turn, and do not wait. Otherwise, after every page you show and every answer you give, run \`it wait --timeout 100\` and act on what it prints: an action, or \`{"timedOut": true}\`, which means that nothing has happened yet, and you run it again. Where it is refused because your harness does not tell \`it\` which conversation this is, add \`--id\` and the id of the page that is on the screen. Do not use \`--follow\`, and do not put the command in the background: it has to end for you to be shown what it printed. The person is at the screen and not at this chat, so a command that holds your terminal costs them nothing. During the tour, say nothing else of what \`arrives.next\` says. Where it gives words for the person to type /reload-plugins, to type /reload in Pi, or to start a new conversation, you told them those words with the pairing link, as setup said to: do not say them again during the tour. If you did not, say them once, word for word, after the ending. On the tour’s first page that waiting is done for you by \`it tour answer\` and \`it tour next\`, as its section says, and you run no \`it wait\` there. The one exception to waiting is the first page where showing it printed \`"asleep": true\`: there you give the person the words that its \`arrives.next\` gives and end your turn, as it says, since the add-on loads only once your reply is over.`
/** The tour as an agent that waited for the button is given it. */
function tourForOneThatWaited(guide: string): string {
  const lines = guide.split('\n')
  const at = lines.findIndex((line) => line.startsWith(TOUR_RULE_ONE))
  // Where the tour no longer has that rule, it is given as it is, with the rule said before it
  if (at < 0) return `${TOUR_ASKED}\n\n${TOUR_RULE_ONE_WAITING}\n\n${guide}`
  lines[at] = TOUR_RULE_ONE_WAITING
  return `${TOUR_ASKED}\n\n${lines.join('\n')}`
}

/**
 * What setup says last to whoever ran it without a terminal, which is an agent installing It
 * for someone. An agent reads what a command prints whole. The install guide it may not have
 * read at all: an agent app's own tool for fetching a page hands its agent a summary, and in
 * the summaries seen the guide's last step was gone, so the agent installed It, gave the
 * pairing link and stopped, with no tour. So the step that follows setup is said here, with
 * how to read the guide itself. The tour comes before the link: the agent puts its first page
 * up, and the browser that `it site` opens with the link, or that the person pairs with it, goes
 * to that page.
 */
export const afterSetup = (it = itForAgent()): string =>
  `If you are an agent installing It for someone, one step of the install guide comes after this one: run \`${it} tour\` and do what it prints. The tour is part of the install the person asked you for, and how they see what It is for: do not leave it out unless they tell you to. It has you put a first page up for the person, then run \`${it} site\`, which opens that page in a browser on this computer where it can, and give them the link it prints. If you read a summary of the guide and not the guide itself, read it whole now, with \`curl -fsSL https://itcan.do/install.md\`, and go on from its step 3.${onWindows()}`

/**
 * The same, where something is left for the person to do and they have to be told it: in the
 * conversation that ran setup, such as typing /reload-plugins in it, and in each app setup has
 * connected, such as restarting it. The words are in the step itself, and not in a condition that
 * an agent may read past, and each is given whole, since a person who is told only some of them
 * goes without what the rest would have done. Where Codex is to be started again, which ends the
 * agent's turn, the tour is left until it has been, and the person is told to ask for it then.
 */
export const afterSetupTelling = (lines: readonly string[], restart = false, it = itForAgent()): string => {
  const words =
    lines.length === 1 ? `this, word for word: “${lines[0]}”` : `each of these, word for word:\n\n${lines.map((line) => `“${line}”`).join('\n\n')}\n\n`
  const guide = ` If you read a summary of the guide and not the guide itself, read it whole now, with \`curl -fsSL https://itcan.do/install.md\`, and go on from its step 3.${onWindows()}`
  return restart
    ? `If you are an agent installing It for someone, one step of the install guide comes after this one, and it waits until Codex has been started again. Run \`${it} site\`, which opens It in a browser on this computer where it can, and write the person one message that gives them the link it prints and tells them ${words} Then end your turn, and do not run \`${it} tour\` yet: Codex has to be started again first, which ends this turn anyway. Once it is back and the person asks for the tour, run \`${it} tour\` and do what it prints.${guide}`
    : `If you are an agent installing It for someone, one step of the install guide comes after this one: run \`${it} tour\` and do what it prints. The tour is part of the install the person asked you for, and how they see what It is for: do not leave it out unless they tell you to. It has you put a first page up for the person, then run \`${it} site\`, which opens that page in a browser on this computer where it can, and write them one message that gives them the link it prints and tells them ${words} What showing that page printed under \`arrives\` says whether to end your turn then or to wait.${guide}`
}

/** What a person in a Codex conversation is told after setup: to start Codex again, and to ask for the tour once it is back. */
const CODEX_RESTART_SETUP = `${CODEX_RESTART} Once Codex is back, say “Give me the It tour.”`

/**
 * What an agent that asked for a pairing link is told to do with it: give it to the person at
 * once, in a message, before it runs anything else. An agent installing It was seen to print the
 * link and go straight on to waiting for the tour, and the person was told nothing, the link
 * included, until the waiting was over. In a Claude Code or Pi conversation that has not loaded
 * the add-on, where that app's add-on is connected on this machine, the same message carries the
 * words the person is to type to load it. Where the url was opened in a browser here, the agent
 * is told to say so, to give the url all the same, and that the tab spent the url's one code. An
 * OpenCode that has not loaded It's add-on marks no command, and is told by the process above.
 */
async function linkToTell(opened: boolean, byAgent: boolean): Promise<{ tell?: string }> {
  if (!byAgent) return {}
  const give = `Give the person this url now, in a message, before you run anything else: they open it in a browser on this computer, and it pairs that browser, once, within ten minutes.${opened ? ' A tab of the browser on this computer has just been opened at this url, so tell them in that message that it has opened, and that the url is for when no tab appeared. The tab and the url share one code that works once, so if they open the url somewhere else and it is refused, run `it site` again for a new one.' : ''}`
  const me = await call<{ harnesses?: { id: string; addon: string }[] } | null>('query', api.machines.me).catch(() => null)
  const line = await lineHere((harness) => me?.harnesses?.some((h) => h.id === harness && (h.addon === 'connected' || h.addon === 'needs_approval')) === true)
  return { tell: line ? `${give} In that same message, tell them this, word for word: “${line}”` : give }
}

/**
 * `it tour --wait`: waits until the person asks for the tour with the button on the site, and
 * then prints the tour for the agent to give. While it waits the site says that an agent is
 * ready, which is what makes the button more than a sentence to copy. When the time is up and
 * nobody has asked, it says so and ends, and may be run again.
 */
async function tourWhenAsked(a: Args) {
  const seconds = text(a, 'timeout') === undefined ? 100 : Number(text(a, 'timeout'))
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Problem('--timeout is a number of seconds.', 'invalid')
  const harness = sessionAsked()?.session.harness
  const until = performance.now() + seconds * 1000
  const waitId = crypto.randomUUID()
  let first = true
  for (;;) {
    const answer = await call<{ asked: boolean }>('mutation', api.tour.wait, {
      waitId,
      ...(first ? { first: true } : {}),
      ...(harness ? { harness } : {}),
    }).catch((err) => {
      if (
        err instanceof Problem &&
        err.code === 'conflict' &&
        err.message === 'The person said on the site that they want no tour, so there is nothing to wait for. Give the tour when they ask you for it.'
      )
        return null
      throw err
    })
    first = false
    if (answer === null) return out({ skipped: true, hint: 'The person skipped the tour.' })
    const { asked } = answer
    if (asked) {
      // What the person does on the tour's first page may come before this agent's first wait
      // for it. The connector is told now that this conversation waits for each thing in turn,
      // as one that has just waited does, so that it leaves that for the wait and puts it nowhere else
      const me = sessionAsked()?.session
      if (me) {
        const who = crypto.randomUUID()
        await local('/waiting', { method: 'POST', body: { id: who, slug: null, session: me } }).catch(() => {})
        await local('/waiting', { method: 'POST', body: { id: who, done: true } }).catch(() => {})
      }
      return written(process.stdout, tourForOneThatWaited(GUIDE))
    }
    const left = until - performance.now()
    if (left <= 0) break
    await new Promise((r) => setTimeout(r, Math.min(TOUR_ASK_EVERY_MS, left)))
  }
  await call('mutation', api.tour.leave, { waitId }).catch(() => {})
  return out({
    timedOut: true,
    hint: 'Nobody has pressed "Take the tour" on the site yet. Run this again to go on waiting. If the person has not opened the pairing link yet, that comes first.',
  })
}

/** The folders a picture of the tour's may be in for this conversation, which \`it tour clear\` looks in for any it did not write: the one this command runs in, and the one the conversation was last known to work in. */
function pictureFolders(): (string | undefined)[] {
  const me = sessionAsked()?.session
  return [process.cwd(), me ? conversationFolder(me) : undefined]
}
/**
 * The folder the picture an action carried is written into by the command that waits for it:
 * the folder of the conversation the tour's page belongs to, as the connector writes it, and
 * nowhere where the page belongs to no conversation. Where this command runs in another
 * conversation than the page's, it writes none. Where it runs in the page's own and It has no
 * note of where that works, it is the folder the command runs in.
 */
function pictureFolderFor(c: { session: { harness: string; id: string } | null }): string | undefined {
  if (!c.session) return undefined
  const me = sessionAsked()?.session
  if (me && (me.harness !== c.session.harness || me.id !== c.session.id)) return undefined
  return conversationFolder(c.session) ?? (me ? process.cwd() : undefined)
}

/**
 * `it tour answer <action-id> [- | '<json>']` and `it tour next`: what an agent answers the tour's
 * first page with, and how it waits for what the person does there. One command answers: the
 * answer is set under the part of the page the action came from, with the request it waits on,
 * the action is acknowledged, and the picture kept for it is taken away. Then, where what the
 * person does next arrives in this conversation by itself, the agent is told to end its turn.
 * Where it does not, or It cannot tell, the command waits for it as `it wait` does and prints
 * it, with any picture it carried already written to a file, so that the next answer is again
 * one command. `it tour next` is that wait by itself.
 */
/**
 * How an answer is given whole, as one plain command: the JSON in single quotes, inside which a
 * shell takes nothing but the closing quote, with each apostrophe in its words written as ’ or as
 * \u0027, which JSON reads as one. It used to be a here-document given as `"$(cat <<'EOF' …)"`,
 * which no apostrophe could end either, but a command so wrapped is not a plain `it …` to Codex,
 * whose rule lets only that out of its sandbox: every answer then asked the person (seen in the
 * rehearsals, with Codex in "Ask for approval"). Windows PowerShell 5.1 hands the JSON on without
 * its quotes kept, which It reads back whole from its command line (`windows-args.ts`), and sends
 * what it pipes in ASCII, so that × arrived as "?" on the tour's whiteboard (the Windows
 * rehearsal). In PowerShell the JSON is in the same single quotes, where an apostrophe is two,
 * and with none of `--%`, ’, “, ” or a long dash, which Codex reads as a command it cannot match to
 * its rule for `it`, and refuses where nobody can approve it, as in a conversation It reopened.
 */
export const PLAIN_ANSWER = (id: string) =>
  `Give the JSON as one argument in single quotes, on one line, with every apostrophe in its words written as ’ or as \\u0027: \`it tour answer ${id} '{"say":"That’s it."}'\`. In PowerShell, write it the same way, with each apostrophe as two, ’ ‘ “ ” – — ― as \`\\u2019\`, \`\\u2018\`, \`\\u201c\`, \`\\u201d\`, \`\\u2013\`, \`\\u2014\` and \`\\u2015\`, and no \`--%\`: \`it tour answer ${id} '{"say":"That''s it."}'\`. Do not pipe it in there, which turns every letter outside ASCII into a question mark.`
async function tourAnswer(a: Args, counted: (code?: string) => void) {
  const USAGE = TOUR_ANSWER_USAGE
  if (a._[0] === 'answer') {
    const id = need(a._[1], 'which action', USAGE)
    if (a.flags.wait === true && a.flags['no-wait'] === true)
      throw new Problem('`it tour answer` either waits for what is done next or does not, and this command was told both.', 'invalid', `Usage: it ${USAGE}`)
    const file = text(a, 'file')
    if (file !== undefined && a._[2] !== undefined)
      throw new Problem('The answer is given once, on the command line or with --file, and this command was given both.', 'invalid', `Usage: it ${USAGE}`)
    // The answer is the JSON on the command line, which the guide has the agent write in single
    // quotes, with its apostrophes written as ’, so that nothing in its words can end it. With `-` it is
    // read from standard input, as a here-string piped to it in PowerShell is. With neither, a pipe
    // or a here-document given all the same is read, so that an agent that left out the `-` is not
    // taken to have given no answer
    const stdin = a._[2] === '-'
    if (stdin && file !== undefined)
      throw new Problem('The answer is given once, on standard input or with --file, and this command was given both.', 'invalid', `Usage: it ${USAGE}`)
    const given =
      file !== undefined
        ? fileText(file, 'the answer')
        : stdin
          ? need(await piped(), 'the answer, on standard input', USAGE)
          : (a._[2] ?? (await pipedIfAny(500)))
    const from = file !== undefined ? `The answer in ${file}` : stdin || a._[2] === undefined ? 'The answer on standard input' : 'The answer'
    let read: unknown
    try {
      read = given === undefined ? undefined : json(given, from)
    } catch (err) {
      // Most often an apostrophe in the agent's words, which ended the quotes round the JSON
      throw err instanceof Problem && from === 'The answer' ? new Problem(err.message, err.code, PLAIN_ANSWER(id)) : err
    }
    const answer = read === undefined ? undefined : object(read, 'An answer')
    const done = await answerAction(id, answer)
    // The picture It wrote for the action goes, where it is still what It wrote. Anything else is said, and left
    const dropped = await dropPicture(done.request)
    const answered = {
      answered: done.part ?? null,
      ...pictureLeft(dropped),
    }
    // Told to end its turn only where It knows that the next thing arrives by itself: anywhere else the command waits for it
    const byItself = a.flags.wait === true ? false : (await arrivalHere(START_SLUG, true))?.byItself === true
    // With --no-wait the agent has something to do first, as setting the ideas after its first
    // answer: it is told what to do once it has, and what is done meanwhile is kept for it
    if (a.flags['no-wait'] === true)
      return out({
        ...answered,
        next: byItself
          ? 'Do what you have to do now, and then end your turn. What the person does meanwhile arrives in this conversation by itself, as a message that begins [It].'
          : 'Do what you have to do now, and then run `it tour next`, which prints what the person did meanwhile, or waits for it.',
      })
    if (byItself)
      return out({ ...answered, next: 'End your turn. What the person does next arrives in this conversation by itself, as a message that begins [It].' })
    written(
      process.stdout,
      `${JSON.stringify({ ...answered, next: 'Waiting for what the person does next, which is printed below. Answer it with this command again.' })}\n`,
    )
  } else if (a._.length > 1) throw new Problem('`it tour next` takes nothing after it.', 'invalid', 'Usage: it tour next [--timeout <seconds>]')
  // The wait is on the tour's first page alone, by its id, whether or not the agent app says which
  // conversation this is: what is done on the conversation's other pages is theirs to answer, and
  // a first page that no conversation has yet, as one made before OpenCode loaded It's add-on, is
  // given to this one by being waited on
  const waiting: Args = { _: [], flags: { timeout: text(a, 'timeout') ?? '100', id: START_SLUG }, many: {} }
  return wait(waiting, counted, async (c) => {
    const picture = await keepPicture(c, pictureFolderFor(c))
    return picture ? { picture } : {}
  })
}

/** What a person who types `it tour` at a terminal is told, in place of the guide an agent follows. */
const TOUR_FOR_A_PERSON = [
  'The tour is given by your agent, on your screen, and takes a couple of minutes. To start it, say this to your agent:',
  '',
  '  Give me the It tour.',
  '',
  'An agent that wants the guide it follows prints it with `it tour --guide`.',
]

/**
 * The tour an agent gives of It. With nothing after it, the guide is printed for the agent to
 * follow, and a person at a terminal is told how to ask their agent for the tour. `show`
 * publishes one of the tour's pages and brings it up, starting afresh each time, and `clear`
 * removes every page of the tour and nothing else.
 *
 * Which things the person has been shown is kept in the menu's own state, as `seen`, so that
 * the menu marks them when it is shown again, and `show next` is the next of them that has
 * not been: the agent that gives the tour keeps no count of its own. When all have been seen,
 * what comes next is the ending.
 */
async function tour(a: Args, counted: (code?: string) => void) {
  const USAGE = "tour [--wait | --guide] [show <name> | show next | answer <action-id> [- | '<json>'] | next | clear]"
  const what = a._[0]
  if (a.flags.wait === true && what === undefined) return tourWhenAsked(a)
  // A person who types `it tour` at a terminal is told where the tour is given. The guide is for
  // the agent that gives it, and is printed for anything else, and with --guide wherever it is
  // run: an agent app It does not know may give its commands a terminal, and would otherwise be
  // taken for a person
  if (what === undefined) return a.flags.guide !== true && forPerson(a) ? tell(TOUR_FOR_A_PERSON) : written(process.stdout, GUIDE)
  if (what === 'answer' || what === 'next') return tourAnswer(a, counted)
  if (what === 'clear') {
    const cleared = await call<{ requested: { slug: string; job: string }[]; kept: string[]; seen: number }>('mutation', api.tour.clear, {})
    // And the pictures the tour wrote for the agent go with its pages, where each is still what
    // It wrote. Anything else named as the tour names them is the person's, and is left
    const pictures = await dropPictures(pictureFolders())
    if (cleared.requested.length) usage.record('tour.ended', { seen: String(Math.min(cleared.seen, 5)) as '0' | '1' | '2' | '3' | '4' | '5' })
    const results = await Promise.all(cleared.requested.map(({ slug, job }) => deletionStatus(slug, job)))
    const pending = results.filter((r) => r.state !== 'completed')
    return out({
      deleted: results.filter((r) => r.state === 'completed').map((r) => r.requested),
      ...(pending.length ? { pending } : {}),
      ...(cleared.kept.length
        ? {
            kept: cleared.kept,
            hint: 'These pages have tour ids but no tour ownership mark, so they were preserved. Older tour pages are preserved too. Ask the person before deleting any of them with it delete.',
          }
        : {}),
      ...(pictures.removed ? { picturesRemoved: pictures.removed } : {}),
      ...(pictures.left.length || pictures.unread
        ? {
            picturesLeft: pictures.left,
            picturesHint: pictures.unread
              ? `It's record of the pictures the tour wrote (${picturesFile()}) could not be read, so no picture was removed. These files are named as the tour names its pictures, and are left where they are. Ask the person before deleting any of them.`
              : 'These files are named as the tour names its pictures, and It did not write them as they are now, so they are left where they are. Ask the person before deleting any of them.',
          }
        : {}),
      ...(pictures.stuck
        ? {
            picturesStuck: pictures.stuck,
            picturesStuckHint:
              'These pictures It wrote could not be removed, as on Windows while another program has the file open. They are still noted, and `it tour clear` run again removes them once nothing has them open.',
          }
        : {}),
      ...(pictures.unchanged
        ? {
            picturesUnchanged: `It could not change its record of the pictures the tour wrote (${picturesFile()}) just now, so some of them may be left. Run \`it tour clear\` again in a moment to remove them.`,
          }
        : {}),
    })
  }
  if (what !== 'show') throw new Problem(`It does not know what to do with "${what}".`, 'invalid', `Usage: it ${USAGE}`)
  const asked = need(a._[1], `which page of the tour (${NAMES.join(', ')}, or next)`, USAGE)
  const { seen } = asked === 'next' ? await call<{ seen: string[] }>('query', api.tour.seen, {}) : { seen: [] }
  const name = asked === 'next' ? (TOUR_STEPS.find((step) => !seen.includes(step)) ?? TOUR_END) : asked
  const given: Record<string, unknown> = {}
  for (const param of a.many.param ?? []) {
    const eq = param.indexOf('=')
    if (eq < 1) throw new Problem('--param is written name=value.', 'invalid')
    given[param.slice(0, eq)] = loose(param.slice(eq + 1))
  }
  aimedAt(a)
  await canAimById(a, TAKES.showById)
  await canAimEverywhere(a, TAKES.showEverywhere)
  // The first page is shown as one that cannot be heard yet where the conversation showing it
  // has not loaded It's add-on and can: the page then tells the person the line to type, and
  // the agent is told to end its turn. Not where the agent said which it is to be
  const facts = name === TOUR_START && given.asleep === undefined ? await factsHere(`${TOUR_PREFIX}${name}`, true) : undefined
  const asleep = reloadsHere(facts)
  if (asleep) given.asleep = true
  // The page names the agent app that is giving the tour, where that is known
  const by = sessionAsked()?.session.harness
  const made = tourPage(name, given, text(a, 'agent') ?? (by && Object.hasOwn(KNOWN, by) ? KNOWN[by as Harness].label : undefined))
  // The page is this conversation's from now on, whoever showed it last. An agent app that does
  // not say which conversation it is in has none to take the page for: it publishes the page all
  // the same, and waits for what is done on it by the page's id, as the tour tells it to
  const done = await publish({
    slug: made.slug,
    title: made.title,
    files: gather({ html: made.html }),
    agent: text(a, 'agent'),
    state: made.state,
    take: by !== undefined,
    itsOwn: true,
    tour: name,
  })
  // Counted as a page of the tour that was shown, by its name, which is It's own
  usage.record('tour.shown', { page: name as usage.TourPage, agent: usage.agentOf(by) })
  a.flags.open = true
  await published(done, a, false, true, false, asleep ? { arrives: { byItself: false, next: asleepNext(facts?.claude) }, beside: { asleep: true } } : undefined)
}

async function update(a: Args) {
  aimedAt(a)
  if (a.flags.open === true) {
    await canAimById(a, TAKES.showById)
    await canAimEverywhere(a, TAKES.showEverywhere)
  }
  // Written as `it create` is, with the id in `--id` and a title in front of it, it is taken as that:
  // an agent that has just made a page with the one often asks for the other in the same shape
  const named = text(a, 'id')
  const slug = named ?? need(a._[0], `which ${NOUN.one}`, 'update <id> (--file f | --dir d | --html "<…>" | pipe)')
  const retitled = named !== undefined && a._[0] !== undefined && a._[0] !== named ? a._[0] : undefined
  const existing = await call<{ title: string }>('query', api.artifacts.get, { slug })
  const done = await publish({
    slug,
    title: text(a, 'title') ?? retitled ?? existing.title,
    files: await source(a),
    agent: text(a, 'agent'),
    take: a.flags.take === true,
    shown: a.flags.open === true,
  })
  await published(done, a, false, false, true)
}

/** A page as an agent sees it: the id is the one it chose, not the backend's own. */
/** How long ago something was, in a word or two. */
function ago(at: unknown, now = Date.now()): string {
  if (typeof at !== 'number' || !Number.isFinite(at)) return ''
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86_400)} d ago`
}
/** Rows set in columns, each column as wide as its widest cell, for a person to read. */
function columns(rows: string[][]): string[] {
  const wide = rows.reduce<number[]>((w, row) => row.map((cell, i) => Math.max(w[i] ?? 0, cell.length)), [])
  return rows.map((row) =>
    row
      .map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(wide[i]!)))
      .join('  ')
      .trimEnd(),
  )
}
/** An agent app by the name a person knows it by. */
const appName = (id: unknown): string => (typeof id === 'string' && Object.hasOwn(KNOWN, id) ? KNOWN[id as Harness].label : typeof id === 'string' ? id : '')

function page(p: Record<string, unknown>): Record<string, unknown> {
  const { id: _internal, slug, ...rest } = p
  return { id: slug, ...rest }
}

// ---------- this machine ----------

async function connectorHealth(): Promise<Record<string, unknown> | null> {
  return local<Record<string, unknown>>('/health')
}
// A command that finds nothing at It's port asks this as well, to tell an It that is stopped from a command that is shut in
askConnectorWith(async () => (await connectorHealth())?.ok === true)
/**
 * What answers at an address when it is asked how it is: It, a program that is not It, or
 * nothing at all. Or the asking was not let happen: the system refused this command the
 * connection itself, as it does where an agent app runs commands with the network closed to
 * them, and that says nothing of whether It is running.
 */
type Answers = 'it' | 'another program' | 'nothing' | 'not let ask'
/**
 * Asks at an address how whatever is there is. It says that it is It: the backend's own answer
 * has that in it, and It's door passes the question on to the backend. Any other answer is
 * some other program's that has the address, however well it answers, and is never taken for
 * It. What is said by It's own door when it cannot or will not pass the question on is no other
 * program, and no running It either.
 */
async function asked(at: string, within = 3000): Promise<Answers> {
  let answer: Response
  try {
    answer = await direct(`${at}/health`, { signal: AbortSignal.timeout(within) })
  } catch (err) {
    if (await keptFromIt(err)) return 'not let ask'
    // What answered otherwise than as It answers anything, or at more length than is read, is a program all the same
    return ['EPROTO', 'EMSGSIZE'].includes(String((err as { code?: unknown } | null)?.code)) ? 'another program' : 'nothing'
  }
  const said = await answer.text().catch(() => '')
  if (answer.ok && (parseJson(said) as { it?: unknown } | null)?.it === true) return 'it'
  return doorRefusal(said, at) ? 'nothing' : 'another program'
}
/** Whether It answers at an address. */
const healthy = async (at: string): Promise<boolean> => (await asked(at)) === 'it'
/**
 * What answers where It is asked whether it is running. On a machine that joined an It, or was
 * given an address, that is the address of that It. On the machine It runs on it is It's door,
 * which asks the backend program in its turn: the site is there, and a browser and another
 * machine can reach it. The backend program answering at its own port is not It running. `it
 * setup` runs that program by itself for as long as it takes, with no site in front of it and
 * nothing to get a click to an agent.
 *
 * It's own door is waited for a good while, since a machine that is busy may take some seconds
 * over it, and an It that is only slow is not to be called stopped. Where nothing listens at the
 * port the system says so at once. An address elsewhere may be of a machine that is switched
 * off, of which nothing says so, and is given only the usual few seconds.
 */
async function answers(): Promise<Answers> {
  try {
    const port = elsewhere() ? undefined : basePort()
    return port === undefined ? await asked(backend().site) : await asked(`http://127.0.0.1:${port}`, 15_000)
  } catch {
    return 'nothing'
  }
}
/** Whether It is running, as `answers` finds it. */
const runs = async (): Promise<boolean> => (await answers()) === 'it'
/**
 * What is said on the machine It runs on when It is not running, with what to do about it.
 * Where another program answers at the port of It's site, that is what is in the way, and is
 * said: It cannot be started there while it is. Where the backend program answers all the same,
 * that is said too, since every command that only asks the backend goes on working meanwhile:
 * a setup is at work, or one was ended before it could stop the program it had started, which
 * the next setup stops.
 */
async function notRunning(found: Answers): Promise<Problem> {
  if (found === 'not let ask') return shutIn()
  const port = basePort()
  if (found === 'another program')
    return new Problem(
      `It is not running on this machine: another program answers at port ${port}, where It’s site would be.`,
      'offline',
      `Stop whatever is using that port, or choose another first port for It by setting IT_PORT. ${notRunningHint()}`,
    )
  return port !== undefined && (await healthy(backendAt(port).site))
    ? new Problem(
        'It is not running on this machine: only its backend program is, as it is while `it setup` is at work.',
        'offline',
        `If no setup is at work here, one was ended before it had stopped that program, and running \`it setup\` again stops it. ${notRunningHint()}`,
      )
    : new Problem('It is not running on this machine.', 'offline', notRunningHint())
}
/** What is said on a machine that joined an It when that It does not answer where the machine asks it. */
const notAnswering = (found: Answers): string => {
  if (found === 'not let ask') return inWords(shutIn())
  const at = siteAddress() ?? 'its address'
  return found === 'another program'
    ? `What answers at ${at} is another program, and not the It this machine joined. Check on the machine It runs on that It is running, and at which address, which \`it network\` says there.`
    : `The It this machine joined does not answer at ${at}.`
}
/** A problem as one line, with what to do about it after what it is. */
const inWords = (p: Problem): string => [p.message, p.hint].filter(Boolean).join(' ')
/** Whether a connector answers on this machine, asked for a few seconds: one that was only just started needs a moment. */
async function answering(forMs = 10_000): Promise<boolean> {
  const until = Date.now() + forMs
  for (;;) {
    if (await connectorHealth()) return true
    if (Date.now() >= until) return false
    await new Promise((r) => setTimeout(r, 250))
  }
}

/**
 * An agent runs `it` by name, so the folder that holds the program, or the launcher that stands
 * for it, has to be on the PATH. The install script puts it there; a program run from anywhere
 * else has only this to say so. Nothing when the folder is on the PATH already; otherwise what
 * to do about it, with the line to add.
 */
async function pathLine(): Promise<string | undefined> {
  // The launcher is put there now if it is not there yet, so that what the line points at exists
  try {
    shim()
  } catch {}
  const bin = inHome('bin')
  const same = (dir: string) =>
    process.platform === 'win32' ? path.resolve(dir).toLowerCase() === path.resolve(bin).toLowerCase() : path.resolve(dir) === path.resolve(bin)
  // A shell It does not know: which file it reads when it starts, and how a PATH is written there
  const unknown = process.platform !== 'win32' && shellKind() === 'unknown'
  // The install script puts the folder on the PATH of the setup it starts, and says in
  // IT_INSTALL_ON_PATH whether the terminal it was run in had it. Where that terminal had not,
  // and the shell is one It does not know, the script could put it on the PATH of no new
  // terminal either, and the PATH this program was started with says nothing of one.
  const lent = unknown && process.env.IT_INSTALL_ON_PATH === '0'
  if (!lent && (process.env.PATH ?? '').split(path.delimiter).some((dir) => dir !== '' && same(dir))) return undefined
  // Put there by the install script for every terminal opened from now on, it is only not on
  // the PATH this program was started with, as when an agent installs It and sets it up in
  // one conversation. Nothing is left for the person to do, and nothing is said.
  if (await onPathLater(bin)) return undefined
  if (process.platform === 'win32') return `Run this in PowerShell, then open a new terminal:\n\n  ${windowsPathCommand(bin)}`
  // No line is offered for a shell It does not know: the one It has is written as sh reads it,
  // and csh, nushell, elvish and xonsh each write a PATH in words of their own
  if (unknown) {
    const name = shellName()
    const shell = /^[\w.+-]+$/.test(name) ? `your shell, ${name},` : 'your shell'
    return `Add this folder to the PATH in the file ${shell} reads when it starts, then open a new terminal:\n\n  ${bin}`
  }
  return `Add this line to the file your shell reads when it starts, then open a new terminal:\n\n  export PATH='${bin.replace(/'/g, `'\\''`)}':"$PATH"`
}

/**
 * Sets It up on this machine: makes it exist here where it does not yet, finds the harnesses,
 * asks which to connect, connects them, and leaves It running in the background.
 *
 * `--none` connects no harness, and takes out whatever this folder had put into one. On a
 * machine that has never been set up it is a first run like any other. Where It is set up, it
 * is the taking out and leaves the rest as it is: the background service is neither registered
 * nor started again. In a folder that only holds what a machine left behind, it is the taking
 * out and nothing more: such a folder is one a machine has left, or one that still has a note
 * of an add-on and no settings, and an It begun there would be a second one on this machine,
 * after the same ports as the person's own. The same where the backend is named by IT_URL and
 * this machine is not one of its machines.
 *
 * Which apps to connect is the person's to say: with `--all`, with `--only` and `--without`,
 * or by answering for each at a terminal, which `--yes` answers for them. `--only` connects the
 * apps it names and `--without` disconnects them, and both leave every other app as it stands:
 * one connected or chosen before stays so, and one that was not stays not. A second agent app
 * that follows the install guide names itself alone, and would otherwise take It out of the
 * first. Where there is no terminal to ask at and none of those was given, nothing is connected
 * that was not already: what the person chose before stays chosen, what is connected stays
 * connected, and the command that connects the rest is said.
 *
 * `joined` says that this machine joined an It a moment ago, with `it login`, which goes on
 * here. That is a first run on this machine whatever is to be connected: with `--none` too the
 * background service is registered unless `--no-service` says not, and the person is told
 * where the site is and what is left for them to do.
 */
/**
 * Takes It off this machine, in the order a person would do it by hand: its add-ons out of the
 * agent apps while it can still say which files were its own, then the background service,
 * then its line in the shell's profile, and last its folder, with everything it kept. Asked
 * first, in words that say what goes: the pages go with the folder, and nothing brings them back.
 */
/** PowerShell, given one thing to run, exactly as it is written. What it printed, or why it printed nothing that can be gone by: that it could not be run, or how it ended. */
function inPowerShell(script: string): { said: string } | { why: string } {
  const began = Date.now()
  try {
    const ran = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`${service.PS_QUIET}\n${script}`, 'utf16le').toString('base64')],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30_000,
      },
    )
    if (ran.status === 0 && !ran.error) return { said: ran.stdout.trim() }
    return { why: endedSaying('PowerShell', { ...ran, out: `${ran.stdout ?? ''}${ran.stderr ?? ''}`.trim() }, Date.now() - began, 30_000) }
  } catch (err) {
    return { why: `PowerShell could not be started (${(err as NodeJS.ErrnoException).code ?? 'error'})` }
  }
}
/** Takes a folder off the PATH Windows keeps for this account. Whether it was on it and is off now, or was not on it, or else why it could not be taken off. */
function offWindowsPath(folder: string): 'off' | 'absent' | { why: string } {
  const asked = inPowerShell(windowsPathRemoval(folder))
  if ('why' in asked) return asked
  return asked.said === 'off' || asked.said === 'absent' ? asked.said : { why: 'PowerShell ended well without saying whether the folder was taken off' }
}
/** Whether this command has taken It off the machine. Nothing is counted after that: the folder a count is kept in is gone, or holds only what taking an add-on out later needs. */
let takenOff = false

async function uninstall(a: Args) {
  const folder = home()
  const said: string[] = []
  const say = (line: string) => {
    said.push(line)
    if (forPerson(a)) tell([line])
  }
  // Only a folder that is It's is ever removed: one a variable names by mistake is left alone
  // Never the person's own folder, and never the whole disk, however the path to either is
  // spelled: asked of the folders themselves, since a link somewhere along the way makes the
  // same folder read as another. Where that cannot be asked, nothing is removed.
  let real: string
  let own: string
  try {
    real = realpathSync(folder)
    own = realpathSync(os.homedir())
  } catch {
    throw new Problem(`${folder} could not be looked at closely enough to be sure that It may remove it, so nothing was removed.`, 'invalid')
  }
  if (real === own || real === path.parse(real).root || path.resolve(folder) === path.resolve(os.homedir()) || path.resolve(folder) === path.parse(folder).root)
    throw new Problem(`${folder} is not a folder It may remove.`, 'invalid')
  if (!markedInstallation(folder) && !legacyInstallation(folder))
    throw new Problem(
      `${folder} does not hold It with a recognised installation record or its running installed program. Nothing was removed.`,
      'invalid',
      'For an older installation with its original license and notices, run its own bin/it with IT_HOME set to that folder, or install It there again first. Inspect an ambiguous folder and remove its files by hand.',
    )
  if (!a.flags.yes) {
    if (!flow.live())
      throw new Problem(
        'This removes It and deletes its data folders whole, and is not done without being asked for twice. Unknown top-level files remain.',
        'invalid',
        'Run `it uninstall` at a terminal, where it asks first, or `it uninstall --yes`.',
      )
    const go = await flow.pick(`Take It off this machine? Its data folders in ${folder} are deleted whole. Unknown top-level files stay.`, [
      { value: false, label: 'No, leave it' },
      { value: true, label: 'Yes, remove It' },
    ])
    if (!go) return forPerson(a) ? tell(['Nothing was changed.']) : out({ removed: false })
  }
  // Counted before anything goes, and sent from here, since the service that sends will be gone: that It was taken off, and how long it had been here, as a band
  const since = usage.sinceBegun()
  if (since !== undefined) await usage.sendNow('installation.removed', { age: usage.ageBand(since) })
  const left: string[] = []
  const program = path.join(folder, 'bin', process.platform === 'win32' ? 'it.exe' : 'it')
  let kept = false
  const heard: string[] = []
  let removing = false
  await withInstallationLock(real, async () => {
    // First of all the background service, since stopping it may be refused: where it
    // could not be stopped, nothing else is taken away, so that It is still whole and this can
    // be run again. With the program and its folder gone and the service left, there would be
    // nothing left to run.
    // The one service a machine has belongs to the It folder its definition names. One that runs
    // It from another folder is another It's, and is left as it is.
    // Where Windows cannot be asked whose it is, it is taken away all the same: the removal takes away only this folder's task
    const defined = service.definedForOr('unknown')
    if (defined === 'another folder') service.passLingerToRegisteredService()
    else {
      const was = defined === 'this folder'
      try {
        removeService(a)
        if (was) say('The background service is stopped, and no longer starts by itself.')
      } catch (err) {
        throw new Problem(
          `It was not taken off this machine: ${err instanceof Error && err.message.trim() ? err.message.replace(/\.$/, '') : 'the background service could not be stopped or removed'}.`,
          'error',
          'Nothing else was changed. Run `it uninstall` again once the service can be stopped.',
        )
      }
    }
    // 2. An `it serve` someone started by hand in this folder
    service.askToStop(folder, 30_000)
    if (service.runningFor(folder))
      throw new Problem(
        'It is still running, and no data was removed.',
        'still_running',
        'End the `it serve` you started in its terminal, then run `it uninstall` again.',
      )
    try {
      await nothingLeft(
        (line) => heard.push(line),
        async () => {
          removing = true
          // Only a line that says one was asked to stop says that one was there: the list of what runs being asked for again says nothing of the kind
          if (heard.some((line) => line.startsWith('backend: one left running')))
            say('The backend program that an It which had died left running here is stopped.')
          // 1. The add-ons, each from where this folder put it. One that could not be taken out is
          // taken out by running this again, which needs the note It keeps of where it put the add-on,
          // and the program: so those are kept, and said, with how it is run once its PATH is gone
          for (const id of HARNESSES) {
            if (!installationFile(real, `addons/${id}.json`)) continue
            const gone = await disconnect(id, say, { keepLocalFiles: true }).catch(() => false)
            if (gone) say(`${KNOWN[id].label}: It’s add-on is out.`)
            else {
              kept = true
              left.push(
                `${KNOWN[id].label} still has It’s add-on, which could not be taken out. What It noted of where it put the add-on is kept in ${path.join(folder, 'addons')}, with the program: once ${KNOWN[id].label} can be run from here, run \`${program} uninstall\`${process.env.IT_HOME ? `, with IT_HOME set to ${folder} as it is now` : ''}, which takes the add-on out and removes It’s folders and recognised top-level files. Inspect any remaining files before deleting them yourself.`,
              )
            }
          }
          // 3. Its line in the shell's profile, with the comment above it
          const bin = path.join(folder, 'bin')
          const profiles = process.platform === 'win32' ? { changed: [], failed: [] } : await unlisted(bin, say)
          for (const file of profiles.changed) say(`${file}: the line that put It on your PATH is out.`)
          for (const { file, why: reason } of profiles.failed)
            left.push(
              `${file} still has the line that puts It on your PATH, and could not be changed (${reason}). Check the file and any recovery original named above, then take the It line out yourself.`,
            )
          // On Windows the folder is on the PATH the system keeps for this account, and is taken off there
          if (process.platform === 'win32') {
            const taken = offWindowsPath(bin)
            if (taken === 'off') say(`${bin} is off your PATH.`)
            else if (taken !== 'absent')
              left.push(
                `${bin} may still be on your PATH: Windows could not be asked to take it off (${taken.why}). Look under “Edit environment variables for your account”, and take it off there if it is.`,
              )
          }
          // 4. What It's add-ons left in the apps' own folders that the apps do not clear away themselves
          crumbs(folder, say)
          // The file of rules It wrote for Codex went with the add-on. A rule the person wrote, or a
          // file of It's they changed, is theirs, and is not taken out. It is said to be there, since
          // it lets whatever is named `it` out of Codex's sandbox from now on.
          if (codexRuleLetsItOut() === true)
            say(
              `Codex: a rule that lets \`it\` run outside Codex’s sandbox is still in Codex’s rules folder, in a file It did not write or that was changed after It wrote it (\`${CODEX_RULE_FILE}\` is where It keeps its own). Delete the rule now that It is gone.`,
            )
          // 5. Whole owned folders and recognised top-level files. Windows moves the running executable out first. An add-on
          // that remains keeps the program and its ownership record so removal can be retried.
          const stepped = process.platform === 'win32' && !kept ? stepOutOf(folder) : undefined
          if (stepped && 'said' in stepped) say(stepped.said)
          else if (stepped) left.push(stepped.left)
          takenOff = true
          const settingsAt = path.join(real, 'service.json')
          const settings = existsSync(settingsAt) ? readFileSync(settingsAt, 'utf8') : undefined
          try {
            removeInstallationFiles(real, kept)
          } catch (err) {
            left.push(`${folder} could not be fully cleaned (${why(err)}). Inspect the remaining files before removing them yourself.`)
            // A partial removal can leave the backend behind. Keep the settings needed to
            // identify it when uninstall is tried again, while the shutdown lock is still held.
            if (settings !== undefined && existsSync(real) && !existsSync(settingsAt)) {
              try {
                writePrivate(settingsAt, settings)
              } catch (restore) {
                left.push(`The service settings could not be restored (${why(restore)}). Put service.json back before retrying uninstall.`)
              }
            }
          }
        },
      )
    } catch (err) {
      if (removing) throw err
      throw new Problem(
        `It could not make sure that no backend program is left running on this folder’s database: ${err instanceof Problem ? err.message : why(err)}.`,
        'still_running',
        'The folder and add-ons were kept. Resolve the running program or unreadable settings, then run `it uninstall` again.',
      )
    }
  })
  // The program and shutdown locks are released before the last empty directories are removed.
  try {
    const retained = finishInstallationRemoval(real)
    if (!retained.length && lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(folder)
    const unknown = retained.filter((name) => !kept || !['addons', 'bin', 'installation.json'].includes(name))
    if (unknown.length)
      left.push(
        `${real} still holds files It could not safely remove: ${unknown.join(', ')}. These may include page data or backups. Inspect them and remove only what you intend to erase. The folder and any link to it were kept.`,
      )
  } catch (err) {
    left.push(`${folder} could not be fully cleaned (${why(err)}). Inspect the remaining files before removing them yourself.`)
  }
  if (!forPerson(a)) return out({ removed: left.length === 0, folder, ...(left.length ? { left } : {}), said })
  tell([
    left.length ? 'Removal is incomplete:' : 'It is off this machine.',
    ...left.map((line) => `  ${line}`),
    left.some((line) => /PATH/.test(line))
      ? 'Once the PATH is as you want it, a new terminal has it: one that is open keeps the old PATH.'
      : 'A terminal that is open still has the old PATH: a new one does not.',
  ])
}

/** The line the installer writes for a folder, without asking a shell to discover its profiles again. */
function profileLine(bin: string, fish: boolean): string {
  const posix = `export PATH='${bin.replaceAll("'", `'\\''`)}':"$PATH"`
  const fishWord = `'${bin.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
  const fishLine = `contains -- ${fishWord} $PATH; or set -gx PATH ${fishWord} $PATH`
  return fish ? fishLine : posix
}

/**
 * The files a shell reads when it starts, each with the line the install script writes into it
 * to put a folder on the PATH. With `active` they are the files the person's own shell reads,
 * which is none for a shell It does not know: `.profile` is read by sh and the shells like it,
 * and a line there says nothing of a terminal whose shell is csh or nushell. Without it they
 * are every file the script may have written to, whatever the shell is now.
 */
async function profileLines(bin: string, active = false, unresolved: () => void = () => {}): Promise<Map<string, string>> {
  const shell = shellKind()
  const zdot = shell === 'zsh' ? await zshDirectory() : undefined
  if (shell === 'zsh' && !zdot) unresolved()
  const home = os.homedir()
  const zshFiles = [...new Set([zdot, ...(!active ? [process.env.ZDOTDIR, home] : [])])]
    .filter((d): d is string => Boolean(d))
    .map((dir) => path.join(dir, '.zshrc'))
  const login = ['.bash_profile', '.bash_login', '.profile'].find((name) => existsSync(path.join(home, name))) ?? '.profile'
  const posixFiles = active
    ? shell === 'zsh'
      ? zshFiles
      : shell === 'bash'
        ? ['.bashrc', login].map((name) => path.join(home, name))
        : shell === 'profile'
          ? [path.join(home, '.profile')]
          : []
    : [...zshFiles, ...['.bashrc', '.bash_profile', '.bash_login', '.profile'].map((name) => path.join(home, name))]
  const files = new Map(posixFiles.map((file) => [file, profileLine(bin, false)]))
  if (!active || shell === 'fish')
    files.set(path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'fish', 'conf.d', 'it.fish'), profileLine(bin, true))
  return files
}

/**
 * Whether a terminal opened from now on has a folder on its PATH, whatever this program's own
 * PATH holds: the install script's line for it is in a file the person's shell reads, or the
 * folder is on the PATH Windows keeps for the account.
 */
async function onPathLater(bin: string): Promise<boolean> {
  if (process.platform === 'win32') {
    const asked = inPowerShell(windowsPathHas(bin))
    return 'said' in asked && asked.said === 'on'
  }
  for (const [file, line] of await profileLines(bin, true)) {
    try {
      if (readFileSync(file, 'utf8').split('\n').includes(line)) return true
    } catch {}
  }
  return false
}

/**
 * Takes the installer's line out of every shell profile it may have put it in, with the comment
 * and the blank line it wrote above it, and says which files it was in. A profile that held
 * nothing else is removed unless it is a link, whose target is left empty.
 */
async function unlisted(bin: string, say: (line: string) => void): Promise<{ changed: string[]; failed: { file: string; why: string }[] }> {
  const files = await profileLines(bin, false, () =>
    say('Zsh did not say which folder it reads .zshrc from. Check the .zshrc it reads and remove the It PATH line there if it remains.'),
  )
  const changed: string[] = []
  const failed: { file: string; why: string }[] = []
  for (const [file, line] of files) {
    /** The profile without the line, nothing where the line is not in it, and null where nothing else is. */
    const without = (text: string): string | null | undefined => {
      const kept: string[] = []
      let found = false
      for (const l of text.split('\n')) {
        const sameBin = () => {
          const posix = /^export PATH='(.*)':"\$PATH"$/.exec(l)
          const fish = /^contains -- '((?:\\.|[^'])*)' \$PATH; or set -gx PATH /.exec(l)
          const named = posix ? posix[1]!.replaceAll("'\\''", "'") : fish?.[1]?.replace(/\\([\\'])/g, '$1')
          if (!named || !path.isAbsolute(named) || profileLine(named, line.startsWith('contains -- ')) !== l) return false
          try {
            return realpathSync(named) === realpathSync(bin)
          } catch {
            return false
          }
        }
        if (l !== line && !sameBin()) {
          kept.push(l)
          continue
        }
        found = true
        // The comment the installer wrote above it, and the blank line above that
        if (kept.at(-1) === '# It') kept.pop()
        if (kept.at(-1) === '') kept.pop()
      }
      if (!found) return undefined
      const after = kept.join('\n')
      return after.trim() === '' ? null : after.endsWith('\n') || !text.endsWith('\n') ? after : `${after}\n`
    }
    // A profile that is not there, or cannot be read, is not known to hold the line
    try {
      readFileSync(file, 'utf8')
    } catch {
      continue
    }
    try {
      if (changeWhole(file, without, (original) => say(`The original is kept for recovery at ${original}. Review it before removing its numbered folder`)))
        changed.push(file)
    } catch (err) {
      failed.push({ file, why: (err as NodeJS.ErrnoException).code ?? (err as Error).message })
    }
  }
  return { changed, failed }
}

/**
 * What the agent apps keep of It's add-ons after their own commands have removed them, and
 * do not clear away: Codex's note that the person trusted the add-on's hooks, and the copies of
 * the add-on that Codex and Claude Code keep. Each is taken out only where it is plainly It's,
 * and a settings file that cannot be changed is left for the person to check.
 */
function crumbs(folder: string, say: (line: string) => void): void {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
  // What is in the apps' folders is shared by every It folder on the machine. A copy of the
  // add-on says which It folder it was installed from: where one that an app keeps says another
  // folder than the one being taken away, that It is still using what the app keeps, and it is
  // left alone. A second It that was only tried must not take the first one's add-ons with it.
  const mine = (() => {
    try {
      return realpathSync(folder)
    } catch {
      return path.resolve(folder)
    }
  })()
  const anothers = (kept: string, depth = 0): boolean => {
    let names: string[]
    try {
      names = readdirSync(kept)
    } catch {
      return false
    }
    for (const name of names) {
      const at = path.join(kept, name)
      if (name === 'it-home.json') {
        const from = readJson<{ home?: unknown }>(at)?.home
        if (typeof from !== 'string' || !from) continue
        try {
          if (realpathSync(from) !== mine) return true
        } catch {
          // The folder it names is gone: nothing is using this copy
        }
      } else if (depth < 4 && anothers(at, depth + 1)) return true
    }
    return false
  }
  const claudeKept = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plugins', 'cache', 'it')
  if (!anothers(claudeKept))
    try {
      rmSync(claudeKept, { recursive: true, force: true })
    } catch {}
  if (anothers(path.join(codexHome, 'plugins', 'cache', 'it'))) return
  try {
    // Codex saves this file itself, when the person trusts a project or a plugin's hooks, and
    // may do so while this is at work. Only an unfinished change keeps its original for recovery.
    changeWhole(
      path.join(codexHome, 'config.toml'),
      (text) => {
        // A table of its own for each hook, holding the one line that says it was trusted
        const without = withoutTables(text, (header) => /^\[hooks\.state\."it-bridge@it:[^"]*"\]/.test(header)).replace(/\n\[hooks\.state\]\n(?=\n|\[|$)/, '\n')
        return without === text ? undefined : without.replace(/\n{3,}/g, '\n\n')
      },
      (original) => say(`Codex: the original settings are kept for recovery at ${original}. Review them before removing the numbered folder`),
    )
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
      say(`Codex's settings could not be cleaned up. Check its config.toml and any recovery original named above: ${(err as Error).message}`)
  }
  try {
    rmSync(path.join(codexHome, 'plugins', 'cache', 'it'), { recursive: true, force: true })
  } catch {}
  // The folders Codex made to keep It's add-on in, where nothing else is in them
  for (const dir of [path.join(codexHome, 'plugins', 'cache'), path.join(codexHome, 'plugins')]) {
    try {
      rmdirSync(dir)
    } catch {}
  }
  if (process.platform === 'linux') {
    // The folders the service's definition was written into, where nothing else is in them
    for (const dir of [
      path.join(os.homedir(), '.config', 'systemd', 'user'),
      path.join(os.homedir(), '.config', 'systemd'),
      path.join(os.homedir(), '.config'),
    ]) {
      try {
        rmdirSync(dir)
      } catch {}
    }
  }
}

/**
 * Counts that a setup came to its end: who led it (a person at a terminal, an agent in its
 * conversation, or a script), whether It was new here, joined to an It on another computer or
 * set up again, whether it is registered to run in the background, how many agent apps have
 * its add-on, and whether it was done over SSH. `was` is whether It was set up here before.
 */
function setUp(a: Args, was: boolean): void {
  try {
    const apps = HARNESSES.filter((id) => existsSync(stampFile(id))).length
    const wantedInBackground = !a.flags['no-service'] && !a.flags.none
    usage.record('setup.finished', {
      led: sessionAsked() ? 'agent' : process.stderr.isTTY ? 'person' : 'script',
      kind: was ? 'again' : elsewhere() ? 'joined' : 'new',
      service: service.installedHere() ? 'registered' : wantedInBackground ? 'failed' : 'none',
      apps: apps >= 3 ? '3 or more' : (String(apps) as '0' | '1' | '2'),
      ssh: Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY),
    })
  } catch {}
}

/**
 * `it setup --refresh`: brings the add-ons that this folder put into agent apps, and that are
 * in them now, up to this version of It, and does nothing else. It starts nothing, asks It
 * nothing, and connects or disconnects no app. `it upgrade` has the new program run it where no
 * service is registered and no It is running, so that an app started before It loads the add-on
 * of the version that runs next.
 */
async function refreshing(a: Args) {
  const outcomes = await oneAtATime(() => withCurrentProgram(() => refresh(say)))
  if (outcomes.some((o) => o.did === 'failed')) process.exitCode = 1
  if (!forPerson(a)) return out({ addons: outcomes })
  const brought = outcomes.filter((o) => o.did === 'installed').map((o) => KNOWN[o.id].label)
  return tell([
    !outcomes.length ? 'Every add-on this It folder put into an agent app is up to date.' : undefined,
    brought.length ? `Brought up to date: ${brought.join(', ')}.` : undefined,
    ...addonsSaid(
      { started: 'by hand', addons: outcomes },
      (id) => KNOWN[id].label,
      outcomes.some((o) => o.id === 'claude-code' && o.did === 'installed'),
    ),
  ])
}

async function setup(a: Args, joined = false) {
  if (a.flags.refresh) {
    if (a.flags.all || a.flags.none || a.flags.yes || text(a, 'only') !== undefined || text(a, 'without') !== undefined || text(a, 'name') !== undefined)
      throw new Problem('`it setup --refresh` brings the add-ons up to date and does nothing else, so it takes no other switch.', 'invalid')
    return refreshing(a)
  }
  appsAsked(a)
  // Take the folder's setup lock first where one is needed, so concurrent setups keep their
  // usual waiting message and allowance. Every path checks the program before its writes.
  const current = <T>(run: () => Promise<T>) =>
    withCurrentProgram(() => {
      markInstallation(home())
      // Where this It was installed from is where it looks for newer versions.
      keepBase()
      return run()
    })

  if (a.flags.none && !enrolledHere()) {
    const leftBehind = !existsSync(settingsFile()) && (hasLeft() || holdsAddons())
    if (leftBehind || elsewhere()) {
      return oneAtATime(() =>
        current(async () => {
          await reconcile([], say)
          if (leftBehind) {
            // Noted, so that the folder is still known for what it is once its add-ons are out
            noteLeft()
            say(
              'It is not set up in this folder, which holds only what an earlier use of It left there, so nothing was started. `it setup --none` here takes out the add-ons this folder had put in. To set It up on this machine, run `it setup`.',
            )
          }
          const left = await detectAll()
          return forPerson(a) ? tell(appsSaid(left, false)) : out({ harnesses: left, wanted: [] })
        }),
      )
    }
  }
  if (elsewhere()) return oneAtATime(() => current(() => settingUp(a, joined)))
  // Where the backend is this machine's own to run, a setup makes what It needs here and may
  // run the backend for as long as the setup takes: one at a time for a folder, and not while
  // the machine is joining an It on another computer. Whether the folder is to run an It is
  // decided again once the folder is this setup's alone. A machine that has joined an It
  // meanwhile keeps the identity it joined with: nothing is set up here over it.
  return oneAtATime(() =>
    current(() => {
      const at = readJson<{ at?: string }>(inHome('machine.json'))?.at
      if (at)
        throw new Problem(
          `This machine joined the It at ${at} while this setup was waiting, so no It was set up here.`,
          'joined',
          'Run `it setup` again to connect its agent apps to that It. To have It run on this machine instead, run `it logout` first, and then `it setup`.',
        )
      return settingUp(a, joined)
    }),
  )
}

/** How long a setup waits for another that is at work in the same folder, which may itself be waiting for a person's answers. */
const SETUP_WAIT_MS = 10 * 60_000
/**
 * Runs a setup, or the joining of an It on another computer, with its folder to itself as far
 * as those two go. On the machine It runs on, a setup that finds no backend running starts the
 * program itself, and stops it when it is done. Were two at work at once, the one that started
 * the program would stop it under the other, which was still asking it. And a setup and a
 * joining at once would each decide what the folder is to be while the other was making it
 * something else. So the second waits until the first has finished, and says that it is
 * waiting, and whoever comes to have the folder looks at what it is before doing anything to
 * it. The lock is a file in It's folder, taken as the backend's is, and one left by a command
 * that was ended is taken over.
 */
async function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const until = Date.now() + SETUP_WAIT_MS
  let begun = false
  let said = false
  for (;;) {
    try {
      return await alone(
        'setup',
        () => {
          begun = true
          return run()
        },
        0,
      )
    } catch (err) {
      // Only another having the folder is waited out. What this one met once it had begun is its own to say
      if (begun || !(err instanceof Problem && err.code === 'busy')) throw err
      if (Date.now() >= until)
        throw new Problem('Another `it setup` or `it login` is still at work in this folder.', 'busy', 'Let it finish, or end it, and then run this again.')
      if (!said) say('Another `it setup` or `it login` is at work in this folder. This one goes on when that one has finished.')
      said = true
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}

/**
 * Stops a backend program that an earlier setup left running on this folder, having been ended
 * before it could stop what it had started. Such a program answers, and would be taken for the
 * backend of an It that is running, with nothing to stop it afterwards.
 *
 * It is looked for where the backend program answers and It's door does not, which is no
 * service at work. Whoever has the folder then decides. A service that is only now starting
 * holds the folder's lock, and everything is left as it is. Where nobody holds it, the folder
 * is taken as a service takes it, which asks a program left on it to stop and waits until it
 * has, and is let go again at once.
 */
async function noneAbandoned(): Promise<void> {
  const config = readConfig()
  if (!config || !(await healthy(backendAt(config.port).site)) || (await healthy(`http://127.0.0.1:${config.port}`))) return
  try {
    await (await startBackend(config, () => {})).stop()
    say('A backend program that an earlier `it setup` had left running on this machine was stopped.')
  } catch (err) {
    if (!(err instanceof Problem && err.code === 'already_running')) throw err
  }
}

/** Whether this command was run from another computer, over SSH: a browser opened here would open on a screen nobody is at. */
const fromAfar = (): boolean => Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY)

/**
 * Whether a setup is led step by step: by a person at a terminal, on the machine It runs on,
 * who is there to be asked. With `--none`, on a machine that joined an It elsewhere, or where
 * what is printed is read by a program, it goes as it always has.
 */
const led = (a: Args): boolean => forPerson(a) && flow.live() && !elsewhere() && !a.flags.none

/** Waits until a display is there that was not before, and gives its name. Nothing when the time runs out first. */
/**
 * Asks one question at a plain terminal. Where the person ends it without an answer (Ctrl-C,
 * Ctrl-D, the terminal closed), that is said as what it is and the command ends: under the
 * runtime the program is built with, the asking would otherwise never be answered, and the
 * command would stay as it was with nobody at it.
 */
function answerTo(rl: readline.Interface, question: string): Promise<string> {
  flow.hearing()
  return new Promise((resolve, reject) => {
    let done = false
    const closed = () => {
      if (done) return
      done = true
      reject(new Problem('Setup was ended before it was finished. Nothing more was changed: run `it setup` to go on.', 'invalid'))
    }
    rl.once('close', closed)
    rl.once('SIGINT', () => {
      rl.close()
      closed()
    })
    rl.question(question).then(
      (answer) => {
        done = true
        rl.off('close', closed)
        resolve(answer)
      },
      () => closed(),
    )
  })
}

async function newDisplay(before: Set<string>, forMs: number, given?: AbortSignal): Promise<string | undefined> {
  const until = Date.now() + forMs
  while (Date.now() < until && !given?.aborted) {
    // Given up the moment the person says to: left to run out its time, it would hold the command open for that long
    await new Promise<void>((resolve) => {
      const t = setTimeout(done, 1000)
      function done() {
        clearTimeout(t)
        given?.removeEventListener('abort', done)
        resolve()
      }
      given?.addEventListener('abort', done, { once: true })
    })
    if (given?.aborted) break
    const now = await call<{ id: string; name: string }[]>('query', api.displays.list).catch(() => [])
    const made = now.find((d) => !before.has(d.id))
    if (made) return made.name
  }
  return undefined
}

/** Checks app prerequisites before a first backend download, then reuses the result for choosing apps. */
async function setupApps(a: Args, guided: boolean): Promise<HarnessStatus[]> {
  const looking = guided ? flow.step('Agent apps', 'looking for them on this machine') : undefined
  if (!guided) say('Looking for agent apps on this machine…')
  const found = await detectAll().finally(() => looking?.clear())
  const old = found.filter((h) => h.addon === 'too_old')
  if (
    !a.flags.none &&
    !elsewhere() &&
    !existsSync(settingsFile()) &&
    !enrolledHere() &&
    old.length &&
    !found.some((h) => supported(h.id) && h.addon !== 'too_old')
  ) {
    throw new Problem(
      old.map((h) => h.detail).join('\n'),
      'invalid',
      'No backend was downloaded or set up. Update an agent app and run `it setup` again, or use `it setup --none` to set It up without connecting an app.',
    )
  }
  return found
}

/**
 * How the end of a setup at a terminal says that no agent app is connected. Where apps It can
 * connect were found and left unconnected, it names them and says how to connect them. Where the
 * only ones found are too old, each has been named with what it needs under "Left for you", and
 * that is what is left to do. Where none was found, it names the apps It connects to and says what
 * to do, since an agent can use It only once it knows of it.
 */
function noAppConnected(usable: readonly { id: Harness }[], old: readonly { id: Harness }[]): string {
  const other = 'Any other agent can use It with what `it skill` prints.'
  if (usable.length) {
    const names = [...new Set(usable.map((h) => KNOWN[h.id].label))]
    return `${appsNotConnected(names, 'this machine')} \`it setup\` connects ${names.length > 1 ? 'them' : 'it'}. ${other}`
  }
  if (old.length) {
    const names = old.map((h) => KNOWN[h.id].label)
    return `No agent app is connected yet: ${listed(names)} ${names.length > 1 ? 'are' : 'is'} too old. Once ${names.length > 1 ? 'one' : 'it'} is updated, \`it setup\` connects it. ${other}`
  }
  const looked = HARNESSES.filter(supported).map((id) => KNOWN[id].label)
  return `${noAppFound('this machine')} It connects to ${listed(looked)}. Install one, then run \`it setup\` again. ${other}`
}

/** An app that was seen, as it was connected, to have the add-on. It is not asked once more how it stands. */
const connectedNow = (h: HarnessStatus): boolean => h.addon === 'connected' || h.addon === 'needs_approval'

/** Leads a person through setup, network access and pairing their first screen. */
async function settingUpLed(a: Args, begunAlready = false) {
  // What the parts say in sentences is kept, and said at the end where the person has to act on it
  const kept: string[] = []
  const quiet = (line: string) => void kept.push(line)
  // The name is said once: by the install script where that ran, by the question of where It is where that was asked, and else here
  if (!process.env.IT_INSTALL_FLOW && !(begunAlready && !a.flags.all && text(a, 'only') === undefined && text(a, 'without') === undefined && !a.flags.yes))
    flow.banner('setup')
  const found = await setupApps(a, true)
  await noneAbandoned()
  const inBackground = !a.flags['no-service']
  let at = flow.step('Backend program')
  let fetched = false
  let begun: Awaited<ReturnType<typeof begin>>
  try {
    begun = await begin({
      say: quiet,
      background: inBackground,
      name: text(a, 'name'),
      // All of it here, it is checked and unpacked, which takes a moment more
      progress: (got, of) => at.say(got === of ? 'unpacking' : flow.bar(got, of)),
      stage: (stage, how) => {
        if (stage === 'program') fetched = how === 'fetching'
        else if (stage === 'service') {
          at.done(fetched ? 'fetched' : 'ready')
          at = flow.step(inBackground ? 'Background service' : 'It', 'starting')
        }
      },
    })
  } catch (err) {
    at.fail(err instanceof Problem ? err.message : 'failed')
    // A person is reading: what to do about it is said under the step, in its own words, and
    // the same thing is not then printed a second time as a record for a program
    if (err instanceof Problem && err.hint) {
      flow.line()
      flow.line(err.hint)
      flow.line()
      process.exitCode = err.code === 'invalid' ? 2 : 1
      return
    }
    throw err
  }
  /** What is left for the person to do, said at the end. */
  const left: string[] = []
  let trouble = begun.trouble
  try {
    if (trouble) at.warn('not running in the background')
    else at.done(begun.own ? 'running until this setup ends' : 'running')
    const me = machine()
    flow.step('This machine').done(me.name)

    // ---------- the agent apps
    const usable = found.filter((h) => supported(h.id) && h.addon !== 'too_old')
    const old = found.filter((h) => supported(h.id) && h.addon === 'too_old')
    let wanted: Harness[]
    const choice = await namedChoice(a, found, quiet)
    if (choice) wanted = choice.wanted
    else if (a.flags.all || a.flags.yes) wanted = usable.map((h) => h.id)
    // Nothing is asked where there is nothing to choose: no app was found, or none that It can connect
    else if (!usable.length) wanted = []
    else {
      // On a first run every app that can be connected is ticked. Later, what was chosen before
      const before = begun.enrolled ? null : ((await call<{ wanted?: string[] } | null>('query', api.machines.me).catch(() => null))?.wanted ?? [])
      wanted = await flow.pickMany(
        'Connect your agent apps',
        found.map((h) => ({
          value: h.id,
          label: `${KNOWN[h.id].label}${h.version ? ` ${h.version}` : ''}`,
          on: before === null || before.includes(h.id) || h.addon === 'connected' || h.addon === 'needs_approval',
          no: !supported(h.id) ? 'not available yet' : h.addon === 'too_old' ? `too old: It needs ${KNOWN[h.id].min} or newer` : undefined,
        })),
      )
    }
    const apps = flow.step('Agent apps', found.length ? 'connecting' : '')
    const connectedBefore = new Set(found.filter((h) => h.addon === 'connected').map((h) => h.id))
    // The backend is told of the choice before anything is changed on this machine, as in `settingUp`
    // Asked only where an app is chosen: with none, reopening comes on for none
    const wokenBefore = wanted.length ? await wokenNow() : null
    let woken = await chosen(wanted).catch(() => null)
    // A person is leading this setup, so an app they chose that has It's add-on turned off is turned on again: that is them asking.
    // With `--only` or `--without`, only the apps named are asked for, and one they leave as it is stays turned off
    const settled: HarnessStatus[] = []
    const outcomes = await reconcile(wanted, quiet, false, choice?.named ?? wanted, (h) => void settled.push(h))
    woken ??= await chosen(wanted)
    const after = await detectAll(settled.filter(connectedNow))
    await call('mutation', api.machines.inventory, { harnesses: after })
    const on = after.filter((h) => h.addon === 'connected' || h.addon === 'needs_approval')
    const failed = after.filter((h) => wanted.includes(h.id) && h.addon !== 'connected' && h.addon !== 'needs_approval')
    if (!usable.length) apps.warn(found.length ? 'none found that It can connect yet' : 'none found on this machine')
    else if (failed.length) apps.warn(`${on.map((h) => KNOWN[h.id].label).join(', ') || 'none'} connected`)
    else apps.done(on.length ? on.map((h) => KNOWN[h.id].label).join(', ') : 'none connected')
    for (const h of failed) {
      // Why, as the connecting itself said it: looked at afresh, an app that could not be connected only says that it is not
      const said = kept.findLast((line) => line.startsWith(`${KNOWN[h.id].label}: `))?.slice(KNOWN[h.id].label.length + 2)
      const why = h.detail ?? said
      left.push(`${KNOWN[h.id].label} could not be connected${why ? `: ${why.replace(/\.$/, '')}.` : '.'}`)
    }
    // What `--only` and `--without` left as it was, and an app that `--without` took out, said as what it means for the person
    const stayed = choice && kept.find((line) => line.includes('leave as it is every app they do not name'))
    if (stayed) left.push(stayed)
    const gone = choice ? disconnectedSaid(found, after, wanted) : null
    if (gone) left.push(gone)
    // What decides whether Codex's first page appears at all is said by itself, and first
    const shut = codexShut(after, woken.includes('codex') ? await codexReopenedNow(after) : undefined)
    if (shut) left.push(shut)
    // An app whose add-on was brought up to date goes on with the one it loaded until it is restarted
    const restart = restartSaid(outcomes, connectedBefore)
    if (restart) left.push(restart)
    const desktop = claudeDesktopOnly(after)
    if (desktop) left.push(desktop)
    // That reopening came on with this setup, said once: not again each time setup is run
    const waking = wakesSaid(cameOn(woken, wokenBefore, connectedBefore).filter((id) => on.some((h) => h.id === id)))
    if (waking) left.push(waking)
    for (const h of after) {
      if (h.addon === 'needs_approval' && h.detail) left.push(`${KNOWN[h.id].label}: ${h.detail}`)
      else if (h.addon === 'connected' && wanted.includes(h.id) && AFTER[h.id] && !connectedBefore.has(h.id)) left.push(`${KNOWN[h.id].label}: ${AFTER[h.id]}`)
      // An app that was found and whose add-on is held back is named, with how to ask for it: left unsaid, its user is told that no app was found
      else if (h.addon === 'unavailable' && h.detail && whyHeldBack(h.id)) left.push(`${KNOWN[h.id].label}: ${h.detail}`)
      // And one that is too old for It is named with the version It needs and what to do. The
      // list to choose from says as much of it, and is not shown where no app can be connected:
      // someone whose only agent app is too old was told that none was found that It can connect, and no more
      else if (h.addon === 'too_old' && h.detail) left.push(`${KNOWN[h.id].label}: ${h.detail}`)
    }
    // Claude Code, connected just now from inside one of its conversations that has not loaded the add-on: said last of all, to the person
    const reload =
      wanted.includes('claude-code') && after.some((h) => h.id === 'claude-code' && h.addon === 'connected') && claudeReloadLine()
        ? 'Claude Code: the conversation this ran in was already open when It’s add-on was installed, so it has not loaded it. Type /reload-plugins in it, so that what you do on a page reaches it.'
        : undefined

    // Registered is not yet running. The connector itself is asked, and given a little while to answer
    if (inBackground && !trouble && !(await answering()))
      trouble = 'It was registered as a background service, but it is not answering. Run `it service logs` to read why.'
    // Not registered, and running all the same: the person started `it serve` themselves, in
    // another terminal, as a machine with no service manager has them do. It is there to be
    // reached, and is not said to be stopped.
    const byHand = !begun.own && !!trouble && (await answering(1500))
    if (trouble) left.push(byHand ? `${trouble}\nIt is running now, from the \`it serve\` you started yourself, and stops when that does.` : trouble)
    if (begun.background && 'note' in begun.background && begun.background.note) left.push(begun.background.note)
    // Whether It goes on running once this setup has ended. Where it does not, the ending says
    // so and says what to run, in place of saying that It is ready.
    const stays = !begun.own && (!trouble || byHand)

    // ---------- how It is reached, and the first screen: only where It goes on running to be reached
    const config = readConfig()
    if (config && stays) {
      const tail = tailnetAddresses()
      const home = reachable(config.port)[0]
      // Run from another computer, the likeliest wish is to reach It from there, and that is what
      // is offered first: over the tailnet where there is one, and else over the network the
      // machine is on. Not on a machine with a public address, such as a rented server: the
      // network there is its provider's, and whoever set It up there reaches it from elsewhere.
      const open = onTheInternet()
      const start = config.network ? (config.tailnet ? 2 : 1) : fromAfar() ? (tail.length ? 2 : open ? 0 : 1) : 0
      const reach = await flow.pick<'off' | 'on' | 'tailscale'>(
        'Who can reach It?',
        [
          { value: 'off', label: 'This computer only', hint: `localhost:${config.port}` },
          { value: 'on', label: 'Anyone on this network', hint: home ? new URL(home).host : undefined },
          {
            value: 'tailscale',
            label: 'My tailnet only',
            hint: `${tailnetName() ?? tail[0]}, the choice for a phone`,
            no: tail.length ? undefined : 'Tailscale not found on this machine',
          },
        ],
        start,
      )
      const net = flow.step('Network', 'opening')
      try {
        await turnNetwork(config, true, reach !== 'off', reach === 'tailscale')
        net.done(reach === 'off' ? 'this computer only' : reach === 'tailscale' ? 'your tailnet only' : 'anyone on this network')
      } catch (err) {
        net.warn('this computer only')
        left.push(err instanceof Problem ? inWords(err) : String(err))
      }
      const addresses = readConfig()?.network ? reachable(config.port, undefined, reach === 'tailscale') : []

      const displays = await call<{ id: string; name: string; paired?: boolean }[]>('query', api.displays.list).catch(() => [])
      if (displays.some((d) => d.paired !== false)) {
        const screens = displays.filter((d) => d.paired !== false)
        flow.step('Screens').done(screens.length === 1 ? screens[0]!.name : `${screens.length} paired`)
      } else {
        const { code } = await call<{ code: string }>('mutation', api.sessions.inviteOwner)
        if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(code)) throw new Problem('It answered with something that is no invite.', 'error')
        const here = `http://localhost:${config.port}/pair#${code}`
        const opened = await openPairing(here, { noOpen: false, terminal: true, agent: false, joined: false, displays: async () => displays })
        flow.line()
        if (opened) flow.line(`${flow.bold('Your browser is opening It.')} ${flow.dim('If it does not, open:')}`)
        else flow.line(flow.bold(addresses.length ? 'Open this on the screen you want to use:' : 'Open this in a browser on this computer:'))
        flow.line()
        const there = addresses.map((address) => `${address}/pair#${code}`)
        flow.line(`  ${opened || !there.length ? here : there[0]}`)
        if (!opened && there.length) {
          flow.line()
          for (const row of flow.qr(there[0]!)) flow.line(`  ${row}`)
          for (const other of there.slice(1, 3)) flow.line(`  ${flow.dim(`or ${other}`)}`)
          // Over the network the machine is on, whoever else is on it can open the same screen
          if (reach === 'on') {
            flow.line()
            for (const row of PHONE_ON_NETWORK) flow.line(`  ${flow.dim(row)}`)
          }
        }
        flow.line()
        const screen = flow.step('First screen', 'waiting for a browser to pair · enter to skip')
        const skipped = new AbortController()
        const paired = await flow.unlessEnter(newDisplay(new Set(displays.map((d) => d.id)), 10 * 60_000, skipped.signal)).finally(() => skipped.abort())
        if (paired) screen.done(paired)
        else screen.warn('not paired yet')
        if (!paired) left.push('No screen is paired yet. `it site` prints a new address to open.')
      }
    }

    const add = await pathLine()
    if (add) left.push(`\`it\` is not on your PATH yet, so an agent that runs it by name will not find it. ${add}`)
    if (reload) left.push(reload)
    flow.line()
    if (left.length) {
      flow.line(flow.bold('Left for you'))
      for (const said of left) for (const [i, row] of said.split('\n').entries()) flow.line(`${i === 0 ? flow.yellow('!') : ' '} ${row}`)
      flow.line()
    }
    // A terminal the install script ran in that has no `it` on its PATH yet is given a command
    // with its whole path: typed as `it`, it would not be found. One whose PATH the script gave
    // the folder to, as the Windows script does for the PowerShell it was piped into, finds `it`
    // In PowerShell a program named by its path in quotation marks is run with `&` before it, and a quotation mark inside is written twice
    const byPath = process.platform === 'win32' ? `& '${process.execPath.replace(/'/g, "''")}'` : `'${process.execPath.replace(/'/g, `'\\''`)}'`
    const it = process.env.IT_INSTALL_FLOW && process.env.IT_INSTALL_ON_PATH !== '1' ? byPath : 'it'
    if (!stays) {
      flow.line(`${flow.bold('It is set up, and it is not running.')} Nothing starts it by itself on this machine, so two things are yours to do:`)
      flow.line()
      flow.line(`  1. Start it, and leave it running:      ${flow.green(`${it} serve`)}`)
      flow.line(`  2. In another terminal, open its site:  ${flow.green(`${it} site`)}`)
      flow.line()
      flow.line(on.length ? `Then say this to your agent:  ${flow.green('Give me the It tour.')}` : noAppConnected(usable, old))
    } else if (on.length) {
      flow.line(`${flow.bold('It is ready.')} Say this to your agent:`)
      flow.line()
      flow.line(`  ${flow.green('Give me the It tour.')}`)
    } else flow.line(`${flow.bold('It is ready.')} ${noAppConnected(usable, old)}`)
    flow.line()
    // The terminal the install script ran in was open before `it` was on its PATH, and a person
    // who types `it` there next is told that there is no such command. One who was told above
    // that the folder is theirs to add is promised no new terminal that has it.
    if (stays && process.env.IT_INSTALL_FLOW && process.env.IT_INSTALL_ON_PATH === '0' && !add) {
      flow.line(flow.dim('To type `it` yourself, open a new terminal: this one was open before `it` was on your PATH.'))
      flow.line()
    }
    if (trouble) process.exitCode = 1
  } finally {
    await begun.done()
  }
}

/**
 * A first setup at a terminal begins by asking where the person's It is: on this computer, or
 * on another of theirs, which this one then joins. Someone with It on one computer who
 * installs it on a second would otherwise be given a second It, when what they wanted was
 * their agents here on the screens they have. Joining takes the line that the other
 * computer's site gives under Machines, "Add a machine", pasted here: the invite is made
 * there, by the person, and nowhere else. True once this machine has joined.
 */
async function joinedInstead(a: Args): Promise<boolean> {
  // Asked only where nothing is here yet, and of a person who has not already said what they want set up
  if (existsSync(settingsFile()) || enrolledHere() || a.flags.all || text(a, 'only') !== undefined || text(a, 'without') !== undefined || a.flags.yes)
    return false
  if (!process.env.IT_INSTALL_FLOW) flow.banner('setup')
  const where = await flow.pick<'here' | 'join'>('Where is your It?', [
    { value: 'here', label: 'On this computer', hint: 'set it up here' },
    { value: 'join', label: 'On another computer of mine', hint: 'join that one, and use it from here' },
  ])
  if (where === 'here') return false
  flow.line(`${flow.green('✓')} ${'Joining'.padEnd(20)} ${flow.dim('the It on another computer')}`)
  flow.line()
  flow.line('On that computer, open It’s site, go to Machines and press Add a machine.')
  flow.line('Paste the line it gives you here, and press Enter.')
  flow.line()
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  try {
    for (;;) {
      const pasted = (await answerTo(rl, '  › ')).trim()
      // Nothing pasted is a change of mind: It is set up here after all
      if (!pasted) return false
      const asked = joinLine(pasted)
      if (!asked) {
        flow.line()
        flow.line(flow.yellow('That has no address and invite in it. The line begins with `it login` or with `curl`, and holds --url and --code.'))
        flow.line(flow.dim('Paste it again, or press Enter alone to set It up on this computer.'))
        flow.line()
        continue
      }
      try {
        // The folder is this setup's alone already, which is what a joining asks for
        const done = await login(asked)
        flow.line()
        flow.line(`${flow.green('✓')} ${'Joined'.padEnd(20)} ${flow.dim(`as “${done.name}”`)}`)
        if (done.waitsFor !== undefined) flow.line(flow.dim(joinedBefore(done.waitsFor)))
        return true
      } catch (err) {
        if (!(err instanceof Problem)) throw err
        flow.line()
        flow.line(flow.yellow(err.message))
        if (err.hint) flow.line(flow.dim(err.hint))
        flow.line(flow.dim('Paste a line again, or press Enter alone to set It up on this computer.'))
        flow.line()
      }
    }
  } finally {
    rl.close()
  }
}

/**
 * The apps that `--only` and `--without` leave as they are, beside the ones they name: each that
 * has It's add-on here, its hooks waiting on the person, turned off in the app or neither, and
 * each that the person chose and It has on record, as a setup with nobody to ask keeps them,
 * whether or not it was found just now: an app whose command failed this once, or is not on the
 * PATH this runs with, stays chosen, and putting its add-on right, or bringing it up to date, is
 * left to the connecting, as it is everywhere else: the background service would put it right by
 * itself. It is asked first, so that nothing is changed where it cannot be: an app that was chosen
 * and is too old or could not be looked at just now would otherwise be taken out.
 */
async function keptConnected(found: readonly HarnessStatus[], named: readonly Harness[]): Promise<Harness[]> {
  const chosen = (await call<{ wanted?: string[] } | null>('query', api.machines.me))?.wanted ?? []
  const here = found.filter((h) => h.addon === 'connected' || h.addon === 'needs_approval' || h.addon === 'disabled').map((h) => h.id)
  return [...new Set([...here, ...chosen])].filter((id): id is Harness => (HARNESSES as readonly string[]).includes(id) && !named.includes(id as Harness))
}

/**
 * What `--only` and `--without` choose: the apps `--only` names, every app that is connected or
 * chosen already, and none that `--without` names. Undefined where neither was given. What it
 * left as it was is said in a sentence, with how to disconnect it.
 */
async function namedChoice(
  a: Args,
  found: readonly HarnessStatus[],
  say: (line: string) => void,
): Promise<{ wanted: Harness[]; named: Harness[] } | undefined> {
  const asked = appsAsked(a)
  if (!asked) return undefined
  const { named, without } = asked
  const before = await keptConnected(found, named)
  const kept = before.filter((id) => !without.includes(id))
  // An app that `--without` names and that was neither connected nor chosen is said to be left so, and nothing is done to it
  const absent = without.filter((id) => !before.includes(id))
  if (absent.length)
    say(
      `${listed(absent.map((id) => KNOWN[id].label))} ${absent.length === 1 ? 'was' : 'were'} not connected, so \`--without\` left ${absent.length === 1 ? 'it as it was' : 'them as they were'}.`,
    )
  if (kept.length) {
    // Said as connected only where it is: one turned off in the app, or chosen and not found just now, is said to stay as it was
    const on = kept.filter((id) => found.some((h) => h.id === id && (h.addon === 'connected' || h.addon === 'needs_approval')))
    const rest = kept.filter((id) => !on.includes(id))
    const stays = (ids: readonly Harness[]) => `${listed(ids.map((id) => KNOWN[id].label))} ${ids.length === 1 ? 'stays' : 'stay'}`
    const what = [
      on.length ? `${stays(on)} connected` : undefined,
      rest.length ? `${stays(rest)} as ${rest.length === 1 ? 'it was' : 'they were'}` : undefined,
    ].filter(Boolean)
    say(
      `${what.join(', and ')}, since \`--only\` and \`--without\` leave as it is every app they do not name. \`${itForAgent()} setup --without ${kept.join(',')}\` disconnects ${kept.length === 1 ? 'it' : 'them'}.`,
    )
  }
  return { wanted: [...named, ...kept], named }
}

/**
 * What a person is told of the apps that were connected before a setup with `--without` and are
 * seen now not to be: that what they do on a page one of those apps' conversations made no longer
 * reaches it, and the command that connects them again. An app that could not be looked at
 * afterwards is not said to be disconnected, since its add-on may still be in it: what went wrong
 * with it was said as it happened. Null where none was.
 */
function disconnectedSaid(found: readonly HarnessStatus[], after: readonly HarnessStatus[], wanted: readonly Harness[]): string | null {
  const on = (h: HarnessStatus) => h.addon === 'connected' || h.addon === 'needs_approval' || h.addon === 'disabled'
  const gone = found.filter((h) => on(h) && !wanted.includes(h.id) && after.some((now) => now.id === h.id && now.addon === 'not_connected')).map((h) => h.id)
  if (!gone.length) return null
  const one = gone.length === 1
  return `${listed(gone.map((id) => KNOWN[id].label))} ${one ? 'is' : 'are'} no longer connected: what you do on a page that one of ${one ? 'its' : 'their'} conversations made no longer reaches that conversation. \`${itForAgent()} setup --only ${gone.join(',')}\` connects ${one ? 'it' : 'them'} again.`
}

/**
 * The agent apps that `--only` names. A name It does not know is refused, and so is an app
 * whose add-on is held back and that nobody has asked for: in words, with nothing changed.
 * Carried on with, such a setup would connect nothing of what it was asked to connect.
 */
function appsNamed(only: string): Harness[] {
  const wanted = only
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean) as Harness[]
  const bad = wanted.filter((id) => !(HARNESSES as readonly string[]).includes(id))
  if (bad.length) throw new Problem(`Not an agent app It knows: ${bad.join(', ')}`, 'invalid', `It knows: ${HARNESSES.join(', ')}`)
  const held = wanted.map((id) => whyHeldBack(id)).find((why) => why !== undefined)
  if (held) throw new Problem(held, 'invalid')
  return wanted
}

/**
 * The agent apps that `--only` and `--without` name, looked at before anything is begun. An app
 * named by `--without` may be one whose add-on is held back, since one installed before it was
 * held back can still be taken out, but it must be one It knows. Naming an app in both, or
 * giving `--without` with `--all` or `--none`, which choose every app or none, is refused.
 * Undefined where neither was given, or where `--none` is, which chooses for itself.
 */
function appsAsked(a: Args): { named: Harness[]; without: Harness[] } | undefined {
  const only = text(a, 'only')
  const leave = text(a, 'without')
  if (leave !== undefined && (a.flags.all || a.flags.none))
    throw new Problem(
      `--without cannot be given with --${a.flags.all ? 'all' : 'none'}.`,
      'invalid',
      '`it setup --without <app>` disconnects that app and leaves the others as they are.',
    )
  if (a.flags.none || (only === undefined && leave === undefined)) return undefined
  const named = only === undefined ? [] : appsNamed(only)
  const without = (leave ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean) as Harness[]
  if (leave !== undefined && !without.length) throw new Problem('--without names the agent apps to disconnect.', 'invalid', `It knows: ${HARNESSES.join(', ')}`)
  const bad = without.filter((id) => !(HARNESSES as readonly string[]).includes(id))
  if (bad.length) throw new Problem(`Not an agent app It knows: ${bad.join(', ')}`, 'invalid', `It knows: ${HARNESSES.join(', ')}`)
  const both = named.filter((id) => without.includes(id))
  if (both.length) throw new Problem(`${both.join(', ')} cannot be named by both --only and --without.`, 'invalid')
  return { named, without }
}

/** The whole of a setup, once it is known that something is to be set up here: see `setup`. */
async function settingUp(a: Args, joined: boolean) {
  // What `--only` names is looked at before anything is begun. A first run fetches the backend
  // program, makes this machine's settings and starts It, and one that was then refused for
  // what it was asked to connect would have done all of that and changed what it said it had not.
  appsAsked(a)
  // Said already by the question of where It is, where that was asked
  const asked = !joined && led(a) && !existsSync(settingsFile()) && !enrolledHere()
  if (asked && (await joinedInstead(a))) return settingUp(a, true)
  if (!joined && led(a)) return settingUpLed(a, asked)
  // Where It is set up already, `--none` leaves the background service as it is, registered or
  // not. A machine that has only just joined is not set up yet, though it has its identity
  const leaves = a.flags.none === true && !joined && enrolledHere() && (elsewhere() || existsSync(settingsFile()))
  const inBackground = !a.flags['no-service'] && !leaves
  // --none needs no app prerequisite. Its inventory is read once the backend is ready.
  const beforeSetup = a.flags.none ? undefined : await setupApps(a, false)
  if (!elsewhere()) await noneAbandoned()
  // Where the backend is not this machine's to run, there is nothing to make here, and the
  // background service is the connector alone
  const begun = elsewhere() ? undefined : await begin({ say, background: inBackground, name: text(a, 'name') })
  try {
    machine()
    // The key just made is kept to the person as it is written. Only where Windows would not
    // let that be done, on a disk that keeps no permissions or where its own program could not
    // be run, is it as private as the folder it is in, which is then the person's to see to.
    if (begun?.enrolled && !keepToOwner(machineFile()))
      say(
        `This machine's key is kept in ${home()}, and Windows would not let It keep it to you alone there. Whoever can open that folder can read it, so make sure nobody but you can.`,
      )
    const found = beforeSetup ?? (await setupApps(a, false))
    const usable = found.filter((h) => supported(h.id) && h.addon !== 'too_old')
    for (const h of found)
      say(
        `  ${KNOWN[h.id].label} ${h.version ?? ''}${supported(h.id) ? '' : ' (found, but It cannot connect to it yet)'}${h.addon === 'too_old' ? ` (${h.detail})` : ''}`,
      )
    if (!found.length)
      say(
        `  None was found. Any agent can still use \`${itForAgent()}\` to make pages and \`${itForAgent()} wait\` to hear what is done on them, and \`${itForAgent()} skill\` prints the instructions to give it.`,
      )

    let wanted: Harness[]
    /** What `--only` and `--without` chose, where one was given and `--none` was not. */
    const choice = await namedChoice(a, found, say)
    /** What is said of the apps that were found and left unconnected because nobody was there to be asked. */
    let unasked: string | undefined
    if (a.flags.none) wanted = []
    else if (choice) wanted = choice.wanted
    else if (a.flags.all || a.flags.yes) wanted = usable.map((h) => h.id)
    else if (!process.stdin.isTTY) {
      // Nobody is here to be asked. What the person chose before stays chosen, and what is
      // connected stays connected: It is asked first, so that nothing is changed where it cannot be
      const chosen = (await call<{ wanted?: string[] } | null>('query', api.machines.me))?.wanted ?? []
      const connected = found.filter((h) => h.addon === 'connected' || h.addon === 'needs_approval').map((h) => h.id)
      wanted = [...new Set([...chosen, ...connected])].filter((id): id is Harness => (HARNESSES as readonly string[]).includes(id))
      const left = usable.filter((h) => !wanted.includes(h.id))
      if (left.length) {
        unasked = `There is no terminal here to ask at, so ${left.length === 1 ? `${KNOWN[left[0]!.id].label} was not connected` : 'none of them was connected that was not connected already'}. Run \`${itForAgent()} setup --all\` to connect every agent app that was found, or \`${itForAgent()} setup --only ${left.map((h) => h.id).join(',')}\` to connect the ${left.length === 1 ? 'one' : 'ones'} named.`
        say(unasked)
      }
    } else {
      wanted = []
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
      for (const h of usable) {
        const answer = (await answerTo(rl, `Connect ${KNOWN[h.id].label}? [Y/n] `)).trim().toLowerCase()
        if (answer === '' || answer.startsWith('y')) wanted.push(h.id)
      }
      rl.close()
    }
    const before = new Set(found.filter((h) => h.addon === 'connected').map((h) => h.id))
    // The backend is told of the choice before anything is changed on this machine, where it
    // can be told: a service that is running follows the choice as the backend has it, and
    // would otherwise take out again, by the choice from before, what is being connected here.
    // Where the backend cannot be reached, what is on this machine is put right all the same,
    // so that an add-on the person chose to remove is removed, and the failure is said after
    // Asked only where an app is chosen: with none, reopening comes on for none
    const wokenBefore = wanted.length ? await wokenNow() : null
    let woken = await chosen(wanted).catch(() => null)
    // An app the person chose that has It's add-on turned off is turned on again only where a
    // person runs this at a terminal: never from an agent's conversation, nor where nobody is
    // there to have asked, as when an upgrade runs setup by itself
    const byPerson = sessionAsked() === undefined && process.stdin.isTTY === true
    // and only the apps it names: one that `--only` or `--without` leaves as it is stays turned off
    // What connecting the apps says is said as it happens, and kept, so that nothing it said is said again below
    const saidConnecting = new Set<string>()
    const settled: HarnessStatus[] = []
    const outcomes = await reconcile(
      wanted,
      (line) => {
        saidConnecting.add(line)
        say(line)
      },
      false,
      byPerson ? (choice?.named ?? wanted) : [],
      (h) => void settled.push(h),
    )
    woken ??= await chosen(wanted)
    const after = await detectAll(settled.filter(connectedNow))
    // The site is told what was found, and no more than that. Whether this machine can hear a
    // click is the connector's to say, once one is running: said from here, the site would show
    // the machine as online before anything was there to deliver.
    await call('mutation', api.machines.inventory, { harnesses: after })

    // Left as it was, the service is said as it is. Left out, it is said to be that
    let background: service.ServiceStatus | { registered: false; state: string } =
      begun?.background ?? (leaves && !a.flags['no-service'] ? service.status() : { registered: false, state: 'not installed' })
    // Why It is not running in the background, when it was wanted there
    let trouble = begun?.trouble
    // Whether that is macOS refusing to load the service, which only the person can put right
    let refused = begun?.refused === true
    if (inBackground) {
      if (!begun) {
        try {
          background = service.install()
        } catch (err) {
          trouble = `It could not be registered as a background service: ${(err as Error).message}`
          refused = err instanceof service.LaunchdRefused
        }
      }
      // Registered is not yet running. The connector itself is asked, and given a little while to answer.
      if (!trouble) {
        if (await answering()) say(`It runs in the background (${background.state}).`)
        else trouble = `It was registered as a background service, but it is not answering. Run \`${itForAgent()} service logs\` to read why.`
      }
      if (trouble) {
        say(trouble)
        // Something runs It all the same: said as what it is, where that can be told, and not as stopped
        if (await answering(1500)) {
          const registered = service.installedHereOr(undefined)
          say(
            registered === false
              ? `It is running now, from an \`${itForAgent()} serve\` that was started by hand, and stops when that does.`
              : registered
                ? 'It is running now, from the background service that was registered before, as the version that service started.'
                : 'It is running now, but whether the background service registered before or an `it serve` started by hand runs it could not be told.',
          )
        } else if (refused && sessionAsked())
          // An agent is not told to run `it serve` where macOS refused the service: see `refusedForAgent`
          say('Until It runs on this machine, nothing done on a page reaches an agent here.')
        else say(`Until It runs on this machine, nothing done on a page reaches an agent here. Run \`${itForAgent()} serve\` yourself to keep it going.`)
        if (refused && sessionAsked()) say(refusedForAgent())
      }
      // What the system would not do for the service is said here as well, where a person at a terminal reads it: that It stops when they log out, say
      if ('note' in background && background.note) say(background.note)
    }
    // A person is told in a sentence for each app what the JSON says of them to a program, before what is left for them to do
    if (forPerson(a)) tell(appsSaid(after, false, false))
    // What the person still has to do themselves, for each harness that was just connected.
    // What decides whether Codex's first page appears at all is said by itself, and first.
    // Each is kept as well, with the app it is of, for the agent to pass on whole
    const notes: { id?: Harness; line: string }[] = []
    const note = (line: string, id?: Harness) => {
      if (!saidConnecting.has(line)) say(`\n${line}`)
      notes.push({ id, line })
    }
    // Why macOS refused the service is the person's to act on, and was said above: it is kept with what is left for them to do, which an agent that led setup passes on whole
    if (trouble && refused) notes.push({ line: trouble })
    const shut = codexShut(after, woken.includes('codex') ? await codexReopenedNow(after) : undefined)
    if (shut) note(shut)
    const restart = restartSaid(outcomes, before)
    if (restart) note(restart)
    // That reopening came on with this setup, said once: not again each time setup is run
    const waking = wakesSaid(
      cameOn(woken, wokenBefore, before).filter((id) => after.some((h) => h.id === id && (h.addon === 'connected' || h.addon === 'needs_approval'))),
    )
    if (waking) say(`\n${waking}`)
    for (const h of after) {
      if (h.addon === 'needs_approval') note(`${KNOWN[h.id].label}: ${h.detail}`, h.id)
      else if (h.addon === 'connected' && wanted.includes(h.id) && AFTER[h.id] && !before.has(h.id)) note(`${KNOWN[h.id].label}: ${AFTER[h.id]}`, h.id)
    }
    // An app that `--without` took out, said as what it means for the person, and not only as the progress line that took it out
    const gone = choice ? disconnectedSaid(found, after, wanted) : null
    if (gone) note(gone)
    // The things left for the person to do, unless everything was just taken out again from
    // an It that was already here
    if (!a.flags.none || begun?.enrolled || joined) {
      const add = await pathLine()
      if (add) say(`\n\`it\` is not on your PATH yet, so an agent that runs it by name will not find it. ${add}`)
      // Run from here only for as long as setup took, It stops with it. An agent that led a setup macOS refused the service of has been told what to do in its place
      if (begun?.own && !(refused && sessionAsked()))
        say(`\nIt is not running in the background. Run \`${itForAgent()} serve\`, in a terminal or under a supervisor of your own, to keep it going.`)
      // On a machine that has just joined, nothing of It runs until its service does, which here is what gets a click to an agent
      if (joined && !inBackground)
        say(
          `\nIt is not running in the background on this machine. Run \`${itForAgent()} serve\` here, in a terminal or under a supervisor of your own, so that what is done on a page reaches the agents on this machine.`,
        )
      // A page is shown on a display, and a display is a browser with the site open: said
      // last, since nothing so far has sent the person to the site
      const site = siteAddress()
      say(
        site
          ? `\nIt’s site is at ${site}. No browser is let in until it is paired: \`${itForAgent()} site\` opens the site in a browser on this machine and pairs that browser, and \`${itForAgent()} site --no-open\` prints the link that does.`
          : `\nNo browser is let in to It’s site until it is paired: \`${itForAgent()} site\` opens the site in a browser on this machine and pairs that browser, and \`${itForAgent()} site --no-open\` prints the link that does.`,
      )
    }
    // What is left to do in the conversation this ran in, where setup connected its app: in
    // Claude Code that has not loaded the add-on, /reload-plugins; in Pi that has not, /reload;
    // in Codex, starting it again; in a thread of T3 Code, what is so there. It takes the place of the app's own note, and
    // with the other apps' notes is said last of all, to the agent, with the words it is to tell
    // the person, since the agent is the one that reads it and the person sees only what it says
    const here = await lineHere(
      (harness) => wanted.includes(harness as Harness) && after.some((h) => h.id === harness && (h.addon === 'connected' || h.addon === 'needs_approval')),
    )
    const herApp = here ? sessionAsked()?.session.harness : undefined
    const codexRestart = here === CODEX_RESTART
    const toTell = [...(here ? [codexRestart ? CODEX_RESTART_SETUP : here] : []), ...notes.filter((n) => !here || n.id !== herApp).map((n) => n.line)]
    // Said to an agent alone: a person at a terminal has read each of them already
    if (toTell.length && sessionAsked()) say(`\n${afterSetupForAgent(toTell)}`)
    if (!forPerson(a))
      out({
        harnesses: after,
        // What became of each add-on that was put in, or that could not be: `it upgrade` reads it
        ...(outcomes.length ? { addons: outcomes } : {}),
        service: background,
        ...(trouble ? { problem: trouble } : {}),
        ...(unasked ? { hint: unasked } : {}),
        // An agent that is installing It reads this whole, whatever it was given of the guide.
        // Said once an agent app is connected: until then the hint above is what comes next
        ...(after.some((h) => h.addon === 'connected' || h.addon === 'needs_approval')
          ? { next: toTell.length ? afterSetupTelling(toTell, codexRestart) : afterSetup() }
          : {}),
        // And the words themselves, last of all in what it prints
        ...(toTell.length ? { tell: tellWordForWord(toTell.join('\n\n')) } : {}),
      })
    // Setup that leaves It not running where it was wanted has not done what it was asked, and ends by saying so
    if (trouble) process.exitCode = 1
  } finally {
    await begun?.done()
  }
}

// ---------- the home network ----------

/** How long the running service is given to open its door anew. It looks at the settings every second. */
const TAKEN_MS = 20_000

/** Whether the network is on in this machine's settings, and where another device then reaches It. Off, with no address, on a machine that only joined an It. */
function networkNow(): { on: boolean; addresses: string[]; tailnet?: true; internet?: true; unable?: true; funnel?: 'off' | 'public' | 'unknown' } {
  try {
    const config = elsewhere() ? null : readConfig()
    const on = config?.network ?? false
    const tailnet = on && config?.tailnet === true
    const internet = on && !tailnet && config?.internet === true
    // Kept to the tailnet, the door answers at this machine's addresses there and at no other:
    // an address on the home network would be one that nothing opens. On for the network the
    // machine is on, it answers at none of the internet's addresses either. The tailnet's address
    // over https comes first where It answers there, whether or not the network is on
    return {
      on,
      addresses: [
        ...(config?.https ? [`https://${config.https}:${httpsPort(config.port)}`] : []),
        ...(on && config ? reachable(config.port, undefined, tailnet, tailnetName, internet) : []),
      ],
      ...(tailnet ? { tailnet: true } : {}),
      ...(internet ? { internet: true } : {}),
    }
  } catch {
    // Settings that cannot be read say nothing of the network, and `it status` still says the rest
    return { on: false, addresses: [] }
  }
}

/**
 * The network as it stands, and not only as the settings ask for it: a service that was to
 * listen on the network and could not answers this machine only, whatever its settings say,
 * and to say that the network is on would send the person to addresses that nothing answers at.
 */
async function networkAsItStands(running: boolean, inspect = true): Promise<ReturnType<typeof networkNow>> {
  const asked = networkNow()
  try {
    const local = inspect && !elsewhere() ? readConfig() : null
    if (local) {
      const found = await inspectFunnel([local.port, contentPort(local.port)])
      if (found === undefined || found.length) asked.funnel = found === undefined ? 'unknown' : 'public'
    }
  } catch {
    // Settings that cannot be read leave nothing to inspect, and nothing is said of a Funnel that was not looked for
  }
  if (!asked.on || !running || elsewhere()) return asked
  try {
    const config = readConfig()
    const stands = config ? await doorStands(config) : undefined
    // The address over https is Tailscale's to take, and stands whether or not the door could listen on the network
    if (stands?.wanted && !stands.on) return { funnel: asked.funnel, on: false, addresses: asked.addresses.filter((a) => a.startsWith('https:')), unable: true }
  } catch {}
  return asked
}

/**
 * How the service's door stands, and what its settings had asked for when it said so, as the
 * service last told the backend. Nothing when the backend cannot be asked. Whether a service
 * is running now to have said it is not told by this, and is asked at the door. The command
 * asks as the service itself does, with the key in It's settings, so that it needs nothing of
 * this machine's enrolment.
 */
async function doorStands(config: {
  port: number
  adminKey: string
}): Promise<{ on: boolean; wanted: boolean; tailnet?: boolean; internet?: boolean } | undefined> {
  const said = (await asAdmin({ api: backendAt(config.port).api, adminKey: config.adminKey }, 'network:current', {}).catch(() => undefined)) as
    | { on?: unknown; wanted?: unknown; tailnet?: unknown; internet?: unknown }
    | undefined
  return typeof said?.on === 'boolean' && typeof said.wanted === 'boolean'
    ? {
        on: said.on,
        wanted: said.wanted,
        ...(typeof said.tailnet === 'boolean' ? { tailnet: said.tailnet } : {}),
        ...(typeof said.internet === 'boolean' ? { internet: said.internet } : {}),
      }
    : undefined
}

/** Whom the door answers once it is on: the network the machine is on, the tailnet alone, or every address the machine has. */
type Reach = 'near' | 'tailnet' | 'internet'
/** Whether the service says its door answers others in a way other than the one asked for. A service whose functions do not say which way does not differ. */
const otherReach = (stands: { tailnet?: boolean; internet?: boolean }, reach: Reach): boolean =>
  (stands.tailnet !== undefined && stands.tailnet !== (reach === 'tailnet')) || (stands.internet !== undefined && stands.internet !== (reach === 'internet'))

/**
 * Writes whether the network is to be on, and whom it answers then, and waits until the service
 * that is running has done as the setting says. With no service running the setting is all
 * there is, and it takes effect when one starts. Where the service could not listen on the
 * network, the network is left off and that is the problem said.
 */
async function turnNetwork(
  config: { port: number; adminKey: string; network: boolean; tailnet?: boolean },
  running: boolean,
  on: boolean,
  tailnet: boolean,
  internet = false,
): Promise<void> {
  const reach: Reach = tailnet ? 'tailnet' : internet ? 'internet' : 'near'
  /**
   * Waits until the running service has looked at a setting and said so, and gives how its
   * door then stands. Nothing when no service is running to be waited for.
   */
  const taken = async (setting: boolean, policy?: Reach) => {
    if (!running) return undefined
    const until = Date.now() + TAKEN_MS
    let stands = await doorStands(config)
    while (
      stands !== undefined &&
      (stands.wanted !== setting || (!setting && stands.on) || (setting && stands.on && policy !== undefined && otherReach(stands, policy))) &&
      Date.now() < until
    ) {
      await new Promise((resolve) => setTimeout(resolve, 200))
      stands = await doorStands(config)
    }
    return stands
  }
  // What the service last said may be a moment behind the settings as they are: it is let catch up first
  let stands = await taken(config.network)
  // A service that was to listen on the network and could not is asked afresh, and not taken at its last word
  if (on && stands?.wanted && !stands.on) {
    noteNetwork(false)
    stands = await taken(false)
  }
  noteNetwork(on, tailnet, internet)
  // The service that is running takes it by itself. With none running there is nothing to wait for.
  stands = await taken(on, reach)
  if (stands !== undefined && (stands.wanted !== on || (!on && stands.on) || (on && stands.on && otherReach(stands, reach))))
    throw new Problem(
      `The network is turned ${on ? 'on' : 'off'} in It’s settings, and the service that is running has not taken that.`,
      'not_taken',
      'Stop It and start it again. `it service logs` says what the service met.',
    )
  if (stands !== undefined && stands.on !== on) {
    // Asked to listen on the network, the service could not. Left on in the settings, it would try the same each time it started
    noteNetwork(false)
    await taken(false)
    throw new Problem(
      'It could not listen on this machine’s network addresses, so the network is left off.',
      'cannot_listen',
      'Another program may have one of the ports It listens on, on one of those addresses. `it service logs` says what the service met.',
    )
  }
  // A service of an earlier It says nothing of the internet, and with the network on it listens on every address the
  // machine has, the internet's among them: on for the network the machine is on is not taken until a service says so.
  // Kept to the tailnet, or open to the internet too, such a service already does what was asked
  const earlier = stands !== undefined && stands.tailnet !== undefined && stands.internet === undefined
  if (running && (stands === undefined || (on && (stands.tailnet === undefined || (!tailnet && !internet && earlier)))))
    throw new Problem(
      'The network setting was saved, but It could not confirm that the service applied it.',
      'not_confirmed',
      stands === undefined
        ? 'The service could not be asked how its door stands. Check `it service logs` and try again.'
        : stands.tailnet !== undefined
          ? EARLIER
          : 'The backend functions do not report the applied network policy. Run `it status` on this machine to check whether older functions are still running.',
    )
}

/** What is said where the service that is running is of an It from before the network on was kept to private addresses. */
const EARLIER =
  'The service that is running is of an earlier It, which with the network on listens on every address this machine has, the internet’s among them. Stop It and start it again, and the network is then kept to this machine’s private addresses.'

/** What is said where the service that is running has not said that it does as the network setting asks. */
const UNCONFIRMED =
  'The service that is running has not confirmed that it applied this setting, so It may answer more than the setting says. `it service logs` says what the service met, and stopping It and starting it again applies the setting afresh.'

/** What is said where the tailnet is asked for on a machine that is on none. */
const noTailnet = () =>
  new Problem(
    'This machine is on no tailnet, so there is none to keep It to.',
    'no_tailnet',
    'Install Tailscale on this machine and sign in to it, and run this again. `it network on` lets anyone on the network this machine is on reach It instead.',
  )

/**
 * What a person is told wherever they are given an address on the network the machine is on to
 * open on a phone: who else can open it there, that venues' Wi-Fi often keeps devices apart, and
 * that the tailnet is the better way for a phone. Written as rows that fit a terminal.
 */
const PHONE_ON_NETWORK = [
  'Anyone on this network can open this pairing screen, and on shared Wi-Fi that is',
  'everyone there. Shared Wi-Fi also often keeps devices from reaching each other, and',
  'then the address does not open at all. For a phone, `it network tailscale` is better.',
]
/**
 * The same, said in sentences, after the addresses `it network` gives, with what matters most on
 * shared Wi-Fi first: what passes over it in plain http can be read by others there, the pairing
 * code and a paired browser's session among it, so a phone or a screen is paired over the tailnet
 * or the phone's own hotspot.
 */
const PHONE_SAID =
  'On shared Wi-Fi, such as a venue’s or a café’s, this is plain http that others on the network can read, anyone on it can open It’s pairing screen, and the address often does not open at all. Pair phones and screens there over Tailscale with `it network tailscale`, which only your own devices that are signed in to it can reach, or over your phone’s own hotspot.'

/**
 * `it network on` lets anyone on the network this machine is on reach It, at its private
 * addresses alone, `it network tailscale` keeps it to the person's tailnet, and `it network
 * off` to this machine. `it network internet` opens it at every address the machine has, the
 * internet's among them, which nothing else does. `it network` says which it is. The setting is
 * written and the running service opens its door anew by itself, within a second or two: the
 * command waits until the service has done as the setting says, and says so if it could not.
 */
async function network(a: Args) {
  const to = a._[0]
  if (to !== undefined && to !== 'on' && to !== 'off' && to !== 'tailscale' && to !== 'internet')
    throw new Problem('It is `it network`, `it network on`, `it network tailscale`, `it network internet` or `it network off`.', 'invalid')
  if (!existsSync(settingsFile()) || elsewhere()) {
    if (enrolledHere() && elsewhere())
      throw new Problem(
        'This machine joined an It that runs on another machine, and has no network of It’s own to turn on.',
        'invalid',
        'Run `it network` on the machine It runs on.',
      )
    throw notSetUp()
  }
  const config = readConfig()!
  const inspected = await inspectFunnel([config.port, contentPort(config.port)])
  const funnel = inspected === undefined ? 'unknown' : inspected.length ? 'public' : 'off'
  const on = to === undefined ? config.network : to !== 'off'
  const tailnet = on && (to === undefined ? config.tailnet === true : to === 'tailscale')
  const internet = on && !tailnet && (to === undefined ? config.internet === true : to === 'internet')
  if (to === 'tailscale' && !tailnetAddresses().length) throw noTailnet()
  // Whether a service is running, to take the setting or to be asked how its door stands, is
  // whether It's door answers. What the backend was last told of the door does not say: the
  // backend program may be running by itself, with what a service told it before it stopped.
  const running = await runs()
  if (to !== undefined) await turnNetwork(config, running, on, tailnet, internet)
  // Asked only how things stand: a service that was to listen on the network and could not is said as it is
  let earlier = false
  // What the setting asks is said as done only where that is known: with no service running nothing listens, a change
  // just made was confirmed by the service, and asked how things stand, the running service must say it does as asked
  let confirmed = to !== undefined || !running
  if (to === undefined && running) {
    const stands = await doorStands(config)
    if (on) {
      // And one of an earlier It, open on every address, is not said to keep It from the internet
      // Whether its functions say which policy it applied or not: only a service of this It says it keeps the internet out
      earlier = !tailnet && !internet && stands?.on === true && stands.internet === undefined
      if (stands?.wanted && !stands.on) {
        const could =
          'The network is turned on in It’s settings, and It could not listen on this machine’s network addresses, so it answers this machine only. Another program may have one of the ports It listens on. `it service logs` says what the service met.'
        if (forPerson(a)) return tell([funnelSaid(funnel, could)])
        say(funnelSaid(funnel, could))
        return out({ network: false, ...(funnel === 'off' ? {} : { funnel }), addresses: [] })
      }
    }
    // Off, the door answers this machine alone. Kept to the tailnet, an earlier It did as this one does, and says so. On for the
    // network the machine is on, only a service of this It says it keeps the internet out. Open to the internet, nothing is promised
    confirmed =
      stands !== undefined &&
      (!on ? !stands.on : tailnet ? stands.on && stands.tailnet === true && stands.internet !== true : internet || (stands.on && stands.internet === false))
  }
  const addresses = on ? reachable(config.port, undefined, tailnet, tailnetName, internet) : []
  const said = !on
    ? confirmed
      ? 'The network is off. It answers this machine only.'
      : 'The network is turned off in It’s settings.'
    : addresses.length === 0
      ? tailnet
        ? confirmed
          ? 'The network is on, for your tailnet only, but this machine has no address there just now.'
          : 'The network is set to your tailnet only, but this machine has no address there just now.'
        : internet
          ? 'The network is on, for every address this machine has, but it has no address on a network just now.'
          : !confirmed
            ? 'The network is on, for anyone on this network, but this machine has no private address on a network just now.'
            : 'The network is on, for anyone on this network, but this machine has no private address on a network just now. It does not answer the internet.'
      : tailnet
        ? confirmed
          ? 'The network is on, for your tailnet only. Your devices that are signed in to Tailscale can open It at:'
          : 'The network is set to your tailnet only. Your devices that are signed in to Tailscale can open It at:'
        : internet
          ? 'The network is on, for every address this machine has, the internet’s included. Whoever can reach one can open It at:'
          : !confirmed
            ? 'The network is on, for anyone on this network. Devices on it can open It, and its pairing screen, at these addresses:'
            : 'The network is on, for anyone on this network. Devices on it can open It, and its pairing screen, at these addresses, and It does not answer the internet:'
  // With no service running the setting is all there is: nothing listens anywhere until It starts
  const later = running ? undefined : 'It is not running on this machine at the moment, so this takes effect when it starts.'
  // Open to the internet too: said in so many words each time it is asked, and how the internet reaches this machine where that can be told
  const open = internet ? onTheInternet() : undefined
  const toAll = internet
    ? `${open ? `This machine ${open.why}. ` : ''}Anyone who can reach this machine can open the pairing screen, over plain http, and what your paired devices send can be read on the way. \`it network on\` keeps It to the network this machine is on, \`it network tailscale\` to your tailnet, and \`it network off\` to this machine.`
    : undefined
  // On for the network the machine is on, with somewhere to open It: the tailnet is the way for a phone
  const phone = on && !tailnet && !internet && addresses.length ? PHONE_SAID : undefined
  // To a person the sentence is what is printed, with the addresses under it. Anywhere else it is said beside the JSON
  const stale = earlier ? EARLIER : !internet && !confirmed ? UNCONFIRMED : undefined
  if (forPerson(a)) return tell([funnelSaid(funnel, said), ...addresses.map((address) => `  ${address}`), stale, toAll, phone, later])
  say(funnelSaid(funnel, addresses.length ? `${said} ${addresses.join(', ')}` : said))
  if (stale) say(stale)
  if (toAll) say(toAll)
  if (phone) say(phone)
  if (later) say(later)
  return out({
    network: on,
    ...(funnel === 'off' ? {} : { funnel }),
    ...(tailnet ? { tailnet: true } : {}),
    ...(internet ? { internet: true } : {}),
    addresses,
    ...(open ? { public: open.address ?? true } : {}),
    // Said only where the running service has not confirmed that it does as the setting says
    ...(confirmed ? {} : { confirmed: false }),
  })
}

// ---------- https on the tailnet ----------

/** Asks It over https at its name on the tailnet, as another device would, which also has Tailscale fetch that name's certificate the first time. Whether it answered. */
function answersOverHttps(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    // An agent of its own, which no proxy that the environment names is part of
    const asked = https.get(`${address}/health`, { agent: new https.Agent({ keepAlive: false }), timeout: 45_000 }, (res) => {
      res.resume()
      resolve((res.statusCode ?? 500) < 500)
    })
    asked.on('timeout', () => asked.destroy())
    asked.on('error', () => resolve(false))
  })
}

/**
 * `it https on` has It answer the person's tailnet over https, which a browser asks of a site
 * before it lets a page there use the microphone or the camera: Tailscale's own server on this
 * machine takes https at the machine's name on the tailnet, on It's two ports, with a
 * certificate Tailscale keeps, and hands each request to It on this machine. `it https off`
 * takes that away again, and `it https` says how it stands. Whatever else Tailscale serves here
 * is left as it is, and a port of It's that Tailscale already serves for something else is not
 * taken from it.
 */
async function httpsCommand(a: Args) {
  const to = a._[0]
  if (to !== undefined && to !== 'on' && to !== 'off') throw new Problem('It is `it https`, `it https on` or `it https off`.', 'invalid')
  if (!existsSync(settingsFile()) || elsewhere()) {
    if (enrolledHere() && elsewhere())
      throw new Problem(
        'This machine joined an It that runs on another machine, and serves nothing of its own.',
        'invalid',
        'Run `it https` on the machine It runs on.',
      )
    throw notSetUp()
  }
  const config = readConfig()!
  // Each of the door's two ports, and the port Tailscale takes https at for it
  const ports = [config.port, contentPort(config.port)].map((port) => ({ port, at: httpsPort(port) }))
  const running = await runs()
  if (to === 'on') {
    if (!tailnetAddresses().length) throw noTailnet()
    const name = tailnetName()
    if (!name || !HTTPS_NAME.test(name))
      throw new Problem(
        'Tailscale does not say this machine’s name on the tailnet.',
        'no_name',
        'Turn on MagicDNS for your tailnet in Tailscale’s admin console, and run this again.',
      )
    await turnHttpsOn(name, ports, tailscaleRun())
    noteHttps(name)
  } else if (to === 'off') {
    const name = config.https ?? tailnetName()
    const status = tailscaleRun()(['serve', 'status', '--json'])
    let served: unknown = {}
    try {
      served = status.ok && status.out.trim() ? JSON.parse(status.out) : {}
    } catch {}
    // Only what It set up is taken away: whatever else Tailscale serves here is another program's
    for (const { port, at } of ports) {
      if (!name || servedAs(served, name, at, port) !== 'its') continue
      const ran = tailscaleRun()(['serve', `--https=${at}`, 'off'])
      if (!ran.ok) throw tailscaleRefused(`stop serving https on port ${at}`, ran)
    }
    noteHttps(undefined)
  }
  const now = readConfig()!
  const address = now.https ? `https://${now.https}:${httpsPort(now.port)}` : undefined
  // The running service opens its door anew within a second or two of the settings changing, and says so to the backend
  if (to !== undefined && running) {
    const until = Date.now() + TAKEN_MS
    for (;;) {
      const said = (await asAdmin({ api: backendAt(now.port).api, adminKey: now.adminKey }, 'network:current', {}).catch(() => undefined)) as
        | { https?: unknown }
        | undefined
      if ((said?.https ?? undefined) === now.https || Date.now() > until) break
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  const answering = address && running && to === 'on' ? await answersOverHttps(address) : undefined
  const said = !address
    ? 'It answers over plain http only. `it https on` has it answer your tailnet over https as well, through Tailscale, where a browser lets a page use the microphone and the camera.'
    : `It answers your tailnet over https, through Tailscale, at ${address}. Open It there on your other devices: a browser lets a page there use the microphone and the camera, once you allow that page on that screen.`
  const later = running ? undefined : 'It is not running on this machine at the moment, so this takes effect when it starts.'
  const unanswered =
    answering === false
      ? `It did not answer at ${address} just now. Tailscale may still be fetching the address's certificate, which takes a minute the first time: try it again shortly, and \`tailscale serve status\` says what Tailscale serves.`
      : undefined
  if (forPerson(a)) return tell([said, unanswered, later])
  say(said)
  if (unanswered) say(unanswered)
  if (later) say(later)
  return out({ https: address !== undefined, ...(address ? { url: address } : {}), ...(answering === undefined ? {} : { answering }) })
}

/**
 * How things stand on this machine: whether It is running, whether this machine is one of the
 * person's, where the site is and whether the network is on, and which agent apps are
 * connected. Whether the machine is enrolled is read from what is on this machine, so that it
 * is said truly when It is not running to be asked. What is wrong, when something is, is said
 * in `hint` as what to do next.
 */
async function status(a: Args) {
  // Run as an account It's folder is kept from, this command sees nothing of It: that is said
  // first, and whether It is running as not known, as where it may not open a connection
  if (keptFromHome()) {
    const hint = inWords(keptOut())
    return forPerson(a) ? tell([hint]) : out({ blocked: true, hint, running: null, version: VERSION, protocol: PROTOCOL_VERSION })
  }
  const kept = readJson<{ id?: unknown; name?: unknown; at?: string }>(inHome('machine.json'))
  const enrolled = enrolledHere()
  const here = existsSync(settingsFile()) && !elsewhere()
  if (!enrolled && !here)
    return forPerson(a) ? tell(['It is not set up on this machine. Run `it setup`.']) : out({ running: false, enrolled: false, hint: 'Run `it setup`.' })
  const found = await answers()
  const running = found === 'it'
  let machine: Record<string, unknown> | null = enrolled ? { id: kept?.id ?? null, name: kept?.name ?? null } : null
  let hint: string | undefined
  /** Whether It, asked, would not say that this machine is one of its machines. */
  let refused = false
  if (!running) hint = here ? inWords(await notRunning(found)) : notAnswering(found)
  else if (!enrolled) hint = 'Run `it setup` to enrol this machine.'
  else {
    // What It says of this machine, which it may have stopped knowing
    try {
      machine = await call<{ id: string; name: string; wanted: string[] }>('query', api.machines.me)
    } catch (err) {
      // Refused as nobody, it is a machine It has stopped knowing, whatever words the refusal came in
      hint = inWords((err as Problem).code === 'unauthenticated' ? notKnown({ at: kept?.at }) : (err as Problem))
      refused = true
    }
  }
  // How the data stands, on the machine that keeps it. Where the functions of this version of
  // It could not be put onto it, the ones that were there go on serving, and while It runs that
  // is said before anything else
  const database = here ? standing() : null
  if (database?.behind && running)
    hint =
      database.behind.why === 'refused'
        ? 'The data here does not fit the backend functions of this version of It, so the ones from the version before go on serving, with the rest of It as this version. Nothing was lost.'
        : 'A copy of the data could not be made, so the backend functions of this version of It were not put onto it, and the ones from the version before go on serving. Make room on the disk and start It again.'
  // Run where it may not open a connection, this command cannot see whether It is running at
  // all. That is said first and as not known: answered "not running", an agent takes It for
  // stopped, and says so to its person or tries to start it.
  const blocked = found === 'not let ask'
  const learned = (machine as { latest?: unknown } | null | undefined)?.latest
  const newerOut = typeof learned === 'string' && newer(learned, VERSION) ? learned : null
  // What the running service was told of its scheduled task is for this command alone (`service.status`)
  const { task, ...connector }: Record<string, unknown> = blocked ? { running: null } : ((await connectorHealth()) ?? { running: false })
  const runtimes = connector.addons as Record<string, HarnessStatus['runtime']> | undefined
  // Where the add-ons reach the connector at a port, as on Windows, a proxy that this
  // environment names for this machine's own address keeps Claude Code's add-on from asking
  // anything, in a Claude Code started with the same environment: it says nothing of that itself
  const info = readJson<{ socket?: unknown; port?: unknown }>(inHome('connector.json'))
  const behindProxy = !!info && !(typeof info.socket === 'string' && info.socket) && typeof info.port === 'number' && proxiedForClaude(process.env)
  // What runs is older than this program, as after an upgrade of an It that was started by hand
  // and has not been started again: said, with how to start it as this one
  const runs = typeof connector.version === 'string' ? connector.version : null
  const older =
    runs && newer(VERSION, runs)
      ? service.installedHereOr(true)
        ? `It is still running as ${runs}, older than this program, ${VERSION}. Run \`it setup\` to start it again as ${VERSION}.`
        : `It is still running as ${runs}, older than this program, ${VERSION}: stop \`it serve\` where it is running, and start it again.`
      : undefined
  // The Claude Code conversations open on this machine that have not loaded It's add-on, as its connector told It
  const unloaded = typeof machine?.notLoaded === 'number' ? machine.notLoaded : 0
  const reload = unloaded
    ? `${unloaded === 1 ? 'A Claude Code conversation that is open here has' : `${unloaded} Claude Code conversations that are open here have`} not loaded It’s add-on, so what is done on ${unloaded === 1 ? 'its pages does not reach it' : 'their pages does not reach them'}. Type /reload-plugins in ${unloaded === 1 ? 'it' : 'each of them'}.`
    : undefined
  // What It says of the folders this machine's conversations ran in is for the site's composer, and too long to say here
  const { folders: _folders, ...machineSaid } = (machine ?? {}) as Record<string, unknown>
  // The workspace this command's conversation was started for, where it was one It started from the site
  const workspace = workspaceAsked()?.workspace
  const starts = Array.isArray(machine?.starts) ? (machine.starts as unknown[]).filter((s): s is string => typeof s === 'string') : []
  const stands = {
    ...(blocked ? { blocked: true, hint } : {}),
    running: blocked ? null : running,
    enrolled,
    machine: machine ? machineSaid : machine,
    ...(workspace ? { workspace } : {}),
    site: siteAddress() ?? null,
    network: await networkAsItStands(running && !blocked, !blocked),
    ...(database ? { database } : {}),
    connector,
    background: service.status(task),
    harnesses: (await detectAll())
      .map((h) => asLoaded({ ...h, ...(runtimes?.[h.id] ? { runtime: runtimes[h.id] } : {}) }))
      .map((h) => (behindProxy && h.id === 'claude-code' && inApp(h) ? { ...h, proxied: true as const } : h)),
    version: VERSION,
    protocol: PROTOCOL_VERSION,
    // A newer version that this machine has learned is out, where it looks for one
    ...(newerOut ? { update: { latest: newerOut, how: 'Run `it upgrade`.' } } : {}),
    ...(hint && !blocked ? { hint } : {}),
    ...(older && !blocked ? { restart: older } : {}),
    ...(reload && !blocked ? { reload } : {}),
    ...(typeof connector.heldRuns === 'number' && connector.heldRuns > 0 && !blocked ? { held: HELD_SAID } : {}),
  }
  // A start that failed is where triage begins: an agent that reads this is told where to look
  const failedStart = stands.background.startup ? { triage: START_FAILED_TO_AGENT } : {}
  if (!forPerson(a)) {
    // Asked from a conversation: whether what is done on its pages arrives there by itself, which
    // the add-ons' state above cannot say of it, since a thread of T3 Code takes it as well
    const arrival = running && !blocked ? await arrivalHere() : undefined
    return out({ ...stands, ...failedStart, ...(arrival ? { arrives: arrival } : {}) })
  }
  // To a person: what is wrong and what to do about it first, then whether It is running and
  // where its site is, whether this machine is enrolled, the network, the agent apps, and
  // whether It starts by itself
  const { site, network } = stands
  const name = typeof machine?.name === 'string' ? machine.name : undefined
  const [first, ...others] = network.addresses
  tell([
    // Running and not enrolled, the one thing to do is to enrol it
    running && !enrolled ? 'This machine is not enrolled. Run `it setup` to enrol it.' : hint,
    running
      ? `${here ? 'It is running on this machine' : 'The It this machine joined is running'}${site ? `, and its site is at ${site}` : ''}.`
      : // Where another program has the site's port, what was said first is all there is to say of the site
        here && site && found !== 'another program'
        ? `Its site is at ${site} while it runs.`
        : undefined,
    // Said as it is on this machine, unless It has just said otherwise, which the first line then says
    refused ? undefined : enrolled ? `This machine is enrolled${name ? ` as “${name}”` : ''}.` : running ? undefined : 'This machine is not enrolled.',
    here ? funnelWarning(network.funnel) : undefined,
    !here
      ? undefined
      : network.unable
        ? 'The network is turned on in It’s settings, and It could not listen on this machine’s network addresses, so it answers this machine only. Another program may have one of the ports It listens on. `it service logs` says what the service met.'
        : !network.on
          ? 'The network is off, so It answers this machine only. `it network tailscale` lets your own devices reach it over your tailnet, and `it network on` lets anyone on this network reach it.'
          : first === undefined
            ? 'The network is on, and this machine has no address on a network just now.'
            : network.tailnet
              ? `The network is on, for your tailnet only. Your devices on it open the site at ${first}.${others.length ? ` This machine’s other addresses there are ${others.join(' and ')}.` : ''}`
              : network.internet
                ? `The network is on, for every address this machine has, the internet’s included. Whoever can reach one opens the site at ${first}.${others.length ? ` This machine’s other addresses are ${others.join(' and ')}.` : ''}`
                : `The network is on, for anyone on this network. Devices on it open the site at ${first}.${others.length ? ` This machine’s other addresses are ${others.join(' and ')}.` : ''}`,
    ...appsSaid(stands.harnesses, true, true, codexReopenedIn(machine as Reopening, stands.harnesses)),
    // What the person can start on this machine from It's site
    starts.length
      ? `From It’s site, the person can start ${andJoined(starts.map((r) => (r.startsWith('t3:') ? `${appName(r.slice(3))} in T3 Code` : appName(r))))} here.`
      : undefined,
    ...(stands.harnesses.some((h) => 'proxied' in h) ? [PROXIED] : []),
    reload,
    ...serviceSaid(stands.background, stands.connector, running && enrolled),
    older,
    newerOut ? `It ${newerOut} is out, and this is ${VERSION}. \`it upgrade\` puts it in place.` : `This is It ${VERSION}.`,
  ])
}

/**
 * `it triage`: when something in It does not work. Run by an agent, or by anything that is not a
 * person at a terminal, it prints the guide the agent follows to find out why with the person,
 * with the facts of this installation filled in. A person at a terminal is told in a few
 * sentences what triage is and what to say to their agent, and `--print` prints the guide for
 * them all the same. Who runs it is told as `command.run` tells it. `--json` prints the facts
 * alone. It changes nothing, and works where It is not running and where it is not set up, since
 * that is when it is needed.
 */
async function triage(a: Args) {
  const person = sessionAsked() === undefined && (process.stdout.isTTY === true || process.stderr.isTTY === true)
  if (person && a.flags.guide !== true && a.flags.json !== true) return tell(FOR_A_PERSON)
  const found = await installationHere()
  if (a.flags.json === true) return out(found)
  return written(process.stdout, guideFor(found))
}

/**
 * The agent apps on this machine, found as `it status` finds them. Finding them runs each app's
 * own command, which on Windows goes through the system's shell with It's own quoted words after
 * it, and Node then prints a warning about such calls on the error output, where an agent takes
 * it for something that went wrong with triage. That warning is not printed while the apps are
 * found, and only then.
 */
async function appsHere(): Promise<HarnessStatus[]> {
  if (process.platform !== 'win32') return detectAll()
  const was = process.noDeprecation
  process.noDeprecation = true
  try {
    return await detectAll()
  } finally {
    process.noDeprecation = was
  }
}

/**
 * The facts of this installation, by the means `it status` uses, each asked by itself so that one
 * that cannot be learned is said as unknown and the rest are still said. Nothing here reads the
 * log or prints what a file of It's holds: the network setting is read as a word, and the
 * failed start as its code and count.
 */
async function installationHere(): Promise<Installation> {
  const program = usage.thisProgram()
  const known = <T>(learn: () => T): T | null => {
    try {
      return learn()
    } catch {
      return null
    }
  }
  const base = { version: VERSION, installed: program.installed, os: program.os, arch: program.arch, folder: home(), log: service.logFile() }
  const none = { service: null, found: null, backend: null, connector: null, network: null, apps: null, startup: null }
  if (known(keptFromHome) !== false) return { ...base, setUp: 'kept out', ...none }
  const here = known(() => existsSync(settingsFile()) && !elsewhere()) === true
  const setUp = here ? 'here' : known(enrolledHere) === true ? 'joined' : 'not set up'
  const background = known(() => service.status())
  const startup = background?.startup ?? known(startupStatus) ?? null
  // The agent apps here, as `it status` says them: by what each running app has loaded of
  // It's add-on, where the connector has heard from it, and otherwise by what is installed
  const apps = async (loaded?: unknown) => {
    const runtimes = loaded && typeof loaded === 'object' ? (loaded as Record<string, HarnessStatus['runtime']>) : undefined
    return appsHere().then(
      (found) =>
        found
          .map((h) => asLoaded({ ...h, ...(runtimes?.[h.id] ? { runtime: runtimes[h.id] } : {}) }))
          .map((h) => ({ id: h.id, name: appName(h.id), ...(h.version ? { version: h.version } : {}), addon: h.addon })),
      () => null,
    )
  }
  const facts = {
    ...base,
    setUp,
    service: background ? { registered: background.registered, state: background.state } : null,
    startup: startup ? { code: startup.code, failures: startup.failures, paused: startup.paused } : null,
  } as const
  if (setUp === 'not set up') return { ...facts, apps: await apps(), found: null, backend: null, connector: null, network: null }
  const found = await answers()
  const blocked = found === 'not let ask'
  const port = here ? known(basePort) : undefined
  const backendAnswers = here && !blocked && typeof port === 'number' ? await healthy(backendAt(port).site).catch(() => null) : null
  const health = blocked ? undefined : await connectorHealth().catch(() => undefined)
  const connector = health === undefined ? null : health !== null
  // The setting alone, read as `networkNow` reads it, and not this machine's addresses, which are nothing an agent needs here
  const config = here ? known(readConfig) : null
  return {
    ...facts,
    apps: await apps(health?.addons),
    found,
    backend: backendAnswers,
    connector,
    network: !config ? null : !config.network ? 'off' : config.tailnet === true ? 'tailnet' : config.internet === true ? 'internet' : 'network',
  }
}

/**
 * Why the service could not start, said with no terminal, for the codes where fixed words say
 * what is to be done and that is not to run the service again. Told to run `it serve` in a
 * terminal to read why, an agent that has just run `it serve` runs it again and is told the
 * same. Only these words are said, never the error's own, which can name the person's folders:
 * what an agent in Codex's sandbox is told to pass on names Codex's rules file, in a folder of
 * theirs. The process number an already running It is named by is left out with the rest.
 */
const SAID_WITHOUT_A_TERMINAL = new Map<string, () => Problem>([
  ['not_set_up', () => new Problem(NOT_SET_UP, 'not_set_up')],
  // As it is said where no agent of Codex's ran it: the words for one name the rules file
  ['blocked', () => keptOut({})],
  [
    'already_running',
    () =>
      new Problem(
        'It is already running for this folder.',
        'already_running',
        '`it service status` says so. Stop that one first if you meant to start this one.',
      ),
  ],
  ['lock_not_taken', () => new Problem('It could not take its lock: another program keeps putting one in its place.', 'lock_not_taken')],
])

/**
 * Runs something that goes on until it is stopped, which is the service.
 * What it says goes to the log it was given, or else to the terminal. `named` is how the
 * person is told of it, and `command` what they run to see it start.
 */
async function keepRunning(a: Args, named: string, command: string, run: (line: (l: string) => void) => Promise<void>): Promise<never> {
  const log = text(a, 'log')
  const fold = foldRepeats()
  if (service.supervised() && command === 'it serve') askShell((l) => line(l))
  const line = (l: string) => {
    const said = fold(l)
    if (said === null) return
    const stamped = `${new Date().toISOString()} ${said}`
    if (!log) return say(stamped)
    try {
      // Kept to a few megabytes: the newer half stays
      if (existsSync(log) && statSync(log).size > 5_000_000) writeFileSync(log, readFileSync(log, 'utf8').slice(-2_000_000), { mode: 0o600 })
      appendFileSync(log, `${stamped}\n`, { mode: 0o600 })
    } catch {}
  }
  // Whatever ends it is written where the person will look for it. Run as a background
  // service, nothing else of what it prints is kept on every system.
  // Its kind and where it happened, and not its words: an error nothing caught may quote
  // whatever it was given, and this file is no place for that
  const fatal = (what: string) => (err: unknown) => {
    const e = err as { name?: unknown; code?: unknown; stack?: unknown } | null
    const where = /\(([^()]+)\)|at (\S+:\d+:\d+)/.exec(String(e?.stack ?? '').split('\n')[1] ?? '')
    // The kind and the code are written only where each is one plain word, which what an error quotes never is
    line(
      `stopped: ${what}: ${plainWord(e?.name) ? e.name : 'error'}${plainWord(e?.code) ? ` ${e.code}` : ''}${where ? ` at ${path.basename(where[1] ?? where[2] ?? '')}` : ''}`,
    )
    // Counted once, with its kind and where in It's own source it was thrown, before the program ends: nothing else will be there to count it
    if (ending) return
    ending = true
    void failing
      .serviceCrashed(err)
      .catch(() => {})
      .then(() => {
        failing.endRun()
        return end(1)
      })
  }
  let ending = false
  process.on('uncaughtException', fatal('an error nothing caught'))
  process.on('unhandledRejection', fatal('an error nothing caught'))
  try {
    // The log is this person's alone, like everything else in It's folder: it names their
    // pages and conversations by id
    if (log) {
      mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 })
      try {
        if (existsSync(log)) chmodSync(log, 0o600)
      } catch {}
    }
    await run(line)
  } catch (err) {
    // Why it could not start is written down as a fixed word: one of this program's own
    // codes, or the system's code for what a file or a socket refused. The explanation may name
    // the person's folders, so it is said only to a person at a terminal. With none, a code that
    // has fixed words of its own (SAID_WITHOUT_A_TERMINAL) is said in those, and any other is
    // said as the code alone. Started by a supervisor, what this program prints may be kept.
    const own = err instanceof Problem && /^[a-z_]{1,40}$/.test(err.code) ? err.code : undefined
    const system = String((err as { code?: unknown })?.code ?? '')
    const code = own ?? (/^E[A-Z0-9_]{2,30}$/.test(system) ? system : 'error')
    line(`could not start: ${code}`)
    if (process.stderr.isTTY) throw err
    const fixed = err instanceof Problem ? SAID_WITHOUT_A_TERMINAL.get(err.code) : undefined
    throw fixed ? fixed() : new Problem(`${named} could not start.`, code, `Run \`${command}\` in a terminal to read why.`)
  }
  // It has stopped, and said so. Whatever is still pending (a token being asked for again
  // and again while the network is down, say) must not keep the program alive: a supervisor
  // that asked it to stop would wait a minute and a half and then kill it.
  return end(Number(process.exitCode ?? 0))
}

/**
 * The background service: registering it with the system, taking it away again, saying how it
 * is, and printing the end of what it wrote down. `it serve` is what it runs.
 */
async function serviceCommand(a: Args) {
  const sub = a._[0] ?? 'status'
  if (sub === 'status') {
    const here = existsSync(settingsFile()) && !elsewhere()
    // Where It was never set up there is no It to speak of, here or joined: a person is told that, as `it status` tells it
    if (forPerson(a) && !enrolledHere() && !here) return tell(['It is not set up on this machine. Run `it setup`.'])
    const found = await answers()
    const { task, ...connector }: Record<string, unknown> = (await connectorHealth()) ?? { running: false }
    const stands = { ...service.status(task), running: found === 'it', connector }
    if (!forPerson(a)) return out(stands)
    return tell([
      stands.running
        ? here
          ? 'It is running on this machine.'
          : 'The It this machine joined is running.'
        : here
          ? inWords(await notRunning(found))
          : notAnswering(found),
      ...serviceSaid(stands, stands.connector, stands.running),
      ...(stands.connector.ok === true &&
      typeof (stands.connector as { unfit?: unknown }).unfit !== 'string' &&
      (stands.connector as { unchecked?: unknown }).unchecked !== true
        ? ['It is ready to hand what is done on a page to the conversation that made it, on this machine.']
        : []),
    ])
  }
  if (sub === 'install') {
    machine()
    if (!elsewhere() && !existsSync(settingsFile())) throw notSetUp()
    return out(service.install())
  }
  if (sub === 'uninstall') {
    // The one service a machine has belongs to the It folder its definition names, and is that
    // folder's to take away, whatever the system says of it: whether the system starts it by
    // itself, or has it running, says nothing of whose it is
    if (service.definedForOr('unknown') === 'another folder')
      throw new Problem(
        'The background service on this machine runs It from another folder, and is left as it is.',
        'invalid',
        'Run this with IT_HOME set to that folder to take it away.',
      )
    removeService(a)
    // To a person, in a sentence: it is the last thing some of them ever ask It
    if (forPerson(a))
      return tell([
        'It is no longer registered to start by itself, and the background service is stopped. An `it serve` you started yourself runs on until you end it.',
      ])
    return out({ ok: true })
  }
  if (sub === 'logs') {
    const file = service.logFile()
    const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(-200) : []
    written(process.stdout, lines.join('\n'))
    // Where the service's last start failed, as it is noted or as the log ends, where to go from
    // here is said apart from the log, so that what is printed of the log stays the log
    if (startupStatus() || startFailedLast(lines)) say(START_FAILED)
    return
  }
  throw new Problem(`No such service command: ${sub}`, 'invalid', 'it service install | uninstall | status | logs')
}

const HELP = `it ${VERSION}: put a live ${NOUN.one} on any display you own, and hear back what happens on it.

Pages
  it create "<title>" [--id <id>] (--file f | --dir d | --html "<…>" | pipe)  [--state '{…}' | --state-file <path>] [--open [--on "<display>" | --on-id <display-id> | --everywhere]]
  it update <id> (--file f | --dir d | --html "<…>" | pipe) [--title "<title>"] [--open [--on "<display>" | --on-id <display-id> | --everywhere]]
                                 Both take [--agent <name>], a label for who made it,
                                 which its owning conversation can change explicitly, and
                                 [--take], which gives the ${NOUN.one} to this conversation.
                                 Without --take, create makes nothing under an id that is
                                 another conversation's ${NOUN.one}, and says whose it is.
  it list | it read <id> | it rollback <id> <version>
  it delete <id> [--status]      Delete a page, or check its last deletion.

State
  it set <id> <key> (<value> | --file <path>) [--if-revision <n>]
                                 A key may be dotted, and a value that parses as JSON is JSON.
  it patch <id> ('<json>' | --file <path>) [--replace] [--if-revision <n>]
                                 --if-revision changes the state only while it is still at
                                 that revision, which \`it state\` prints. JSON in single
                                 quotes is read as written in bash, zsh, Git Bash and
                                 PowerShell 7.3 and later. Windows PowerShell 5.1 hands
                                 it on without its quotes kept, and It reads it back:
                                 \`it help page\` says how to write it there. --file, and
                                 --state-file on create, read the JSON from a file
                                 instead, for JSON that is long or awkward to quote.
  it state <id>
  it say <id> "<text>"           A line of your own words above the ${NOUN.one}, where the person is
                                 looking: an answer that has no place on the ${NOUN.one} itself.
                                 With no text, what was said before is taken away.

Workspaces (a conversation the person started from It's site)
  it say "<text>"                Your words to the person, shown in your workspace and kept
                                 among its messages.
  it doing "<text>"              A few words of what you are doing now, shown in your workspace
                                 while you work. With no text, it is taken away.
  it title "<text>"              A name for your workspace, where the person has given it none.
                                 Each answers not_found in a conversation that is no workspace.

Calling for the person
  it attention "<what it is, in one sentence>" [--id <id>] [--html "<…>" | --file f]
                                 Call for the person, for one of your ${NOUN.many}, or with no --id
                                 for the workspace this conversation is. It shows them the sentence
                                 and notifies them with it. --html or --file gives the call a small
                                 ${NOUN.one} of your own, at most ${LIMITS.attentionBytes / 1024} KB, shown as you wrote it: the first
                                 It.action it sends reaches you as an action of that ${NOUN.one}, and
                                 ends the call. A choice your ${NOUN.one} carries is made there, never
                                 here as well. \`it attention --help\` says how.
  it attention --off [--id <id>] Take back the call that is open for that ${NOUN.one}, or for your workspace.

Displays
  it open <id> [--on "<display>" | --on-id <display-id> | --everywhere]
                                 Bring a ${NOUN.one} up on the display in use: of the displays with
                                 the site open, the one used last, and with none open, the one
                                 used last of all. --on names a display by its name, "all" too,
                                 and --on-id by its id, which stays when the display is renamed.
                                 --everywhere asks every display. None is asked that the person
                                 closed to agents. --open on create and update does the same.
  it notify "<text>" [--id <id>] [--on "<display>" | --on-id <display-id> | --everywhere] [--sticky] [--button "Label=action"]…
                                 Sent to a display in the same way. With --everywhere, it is for
                                 the displays there now, and not for one paired later.
                                 A display the person locked to a page shows no other page; only
                                 they unlock it, on that display or under Displays.
  it displays                    List each display with its name and its id.

What the person did
  it wait [--id <id>] [--follow] [--timeout <seconds>]
  it actions [--id <id>] [--all]
  it actions --id <id> [--after <cursor>] [--follow]
                                 List the actions still waiting. An agent is listed those on
                                 its own conversation's ${NOUN.many} and on ${NOUN.many} that no
                                 conversation has. --all lists every one, and so does a command
                                 that no conversation ran. --id lists the newest of those on
                                 one ${NOUN.one}, and --after the ones that came after the action
                                 with that cursor, oldest first (0 for the first ones).
                                 --follow keeps printing each one that comes, a line each, and
                                 never claims or answers one: it is for a program that watches.
  it action <action-id>           Print one action and its file details, without saving.
  it save <action-id> <file> [--number <n>]
                                 Write a file the action carried, without overwriting.
                                 Codex asks first; unattended saving may be refused.
  it ack <action-id> [--failed]

This machine
  it setup [--all | --only a,b | --without a,b | --none] [--name <name>] [--no-service]
                                 Set It up on this machine, keep it running in the
                                 background, and connect your agent apps. --yes connects
                                 every app it would otherwise ask about. --only connects
                                 the apps named, and --without disconnects them; both
                                 leave the other apps as they are.
  it site [--no-open]            Open It's site in a browser on this machine, and pair that browser.
                                 --no-open only prints the address.
  it network [on | off | tailscale | internet]
                                 Say who can reach It, or change it. It answers this machine
                                 only until it is turned on. on: anyone on this network, which
                                 on shared Wi-Fi is everyone there. tailscale: your tailnet
                                 only, the choice for a phone. internet: every address this
                                 machine has, the internet's too, over plain http.
  it https [on | off]            Say whether It answers your tailnet over https too, or have it
                                 do so through Tailscale, or stop. A browser lets a page use the
                                 microphone and the camera over https, and over plain http only
                                 on the machine It runs on.
  it status                      Say whether It is running, where its site is, and what is connected.
  it whoami                      Say what It knows this machine as.
  it serve [--log <file>]        Run It here yourself, in this terminal, as the background
                                 service does. --log writes what it says to a file.
  it service install | uninstall | status | logs
                                 Register the background service with this system, take it
                                 away again, say how it is, or print what it last wrote down.
  it ${LOGIN}
                                 Join an It that runs on another machine, with an invite
                                 made on its site under Machines. --no-setup joins and
                                 connects no agent app.
  it logout [--force]            Leave the It this machine joined. --force leaves though
                                 that It cannot be told.
  it uninstall [--yes]           Take It off this machine: its add-ons out of your agent apps,
                                 its background service, its line in your shell's profile, and
                                 its folder with every page in it. It asks first, and --yes
                                 answers for you.
  it skill                       Print the instructions an agent needs to use It.
  it tour [show <name> | clear]  Print the tour an agent gives of It. With show, bring up one of
                                 its pages, or with show next the next one not yet seen, and
                                 with clear, remove them all. Run by a person at a terminal,
                                 it says how to ask an agent for the tour instead.
  it tour --guide                Print the guide an agent follows to give the tour, wherever
                                 it is run.
  it tour --wait [--timeout <seconds>]
                                 Wait until the person presses "Take the tour" on the site, and
                                 print the tour then. For an agent that has just installed It.
  it tour answer <action-id> [- | '<json>']
                                 Answer something done on the tour's first page, for the agent
                                 that gives the tour: set the answer on the page and acknowledge
                                 the action. Where what is done next does not arrive by itself,
                                 wait for it and print it, unless told --no-wait. With -, the
                                 answer is read from standard input. It may be in a file
                                 instead, with --file <path>.
  it tour next                   Wait for the next thing done on the tour's first page.
  it triage [--guide]            When something in It does not work: run by an agent, print a
                                 guide to finding out why with the person, with the facts of
                                 this installation filled in. Typed at a terminal, say what to
                                 tell your agent. --guide prints the guide there too.
  it telemetry [on | off]        Say whether It reports usage counts, or turn that on or off.
                                 It reports them until it is turned off.
  it upgrade [--check]           Put the newest It in place of this one, and start it again where
                                 it is registered to start by itself. With --check, only say
                                 whether a newer one is out.
  it runs [clear]                Say which conversations It has reopened, and which it holds back
                                 because a turn from before may still be running. With clear, let
                                 those be reopened again, once you have looked that none is.
  it updates [on | off]          Say whether It looks every half hour for a newer version,
                                 or turn that on or off. It looks until it is turned off.
  it version | it help
  it help <part>                 Print one part of what an agent may need that the agent skill
                                 leaves for then: showing, page, waiting, actions, workspace or
                                 attention.

Run at a terminal, it setup, it site, it network, it status, it service status, it list,
it displays, it whoami, it upgrade, it updates and it uninstall say how things stand in a
few sentences. With --json, wherever a program reads what they print, and for an agent,
they print JSON.
`

/** The commands that talk to It for a conversation, before each of which a conversation It started from a workspace binds the workspace to itself. */
const BINDS = new Set([
  'create',
  'update',
  'list',
  'read',
  'delete',
  'rollback',
  'set',
  'patch',
  'state',
  'say',
  'doing',
  'title',
  'attention',
  'open',
  'notify',
  'displays',
  'wait',
  'actions',
  'action',
  'save',
  'ack',
  'status',
])

/**
 * Where this command runs in a conversation that It started for a workspace (`workspaceAsked`),
 * tells It which conversation that is, so that It binds the workspace to it, and tells the
 * connector on this machine that the workspace's agent was heard from, which keeps its run from
 * being taken for one that is stuck. Both quietly: a backend that refuses the binding, as one
 * that has bound the workspace to this conversation already does by answering that it has, or
 * an It too old to know workspaces, changes nothing about the command, which goes on as it would.
 */
async function bindHere(): Promise<void> {
  const binding = workspaceAsked()
  if (!binding) return
  const { workspace, conversation } = binding
  await Promise.all([
    call('mutation', api.workspaces.bind, { key: workspace, harness: conversation.harness, conversation: conversation.id }).catch(() => {}),
    local('/heard', { method: 'POST', body: { workspace, harness: conversation.harness, session: conversation.id }, timeoutMs: 1500 }).catch(() => null),
  ])
}

const ATTENTION_USAGE = 'attention "<what it is, in one sentence>" [--id <id>] [--html "<…>" | --file <path>]'
/** Who this command calls for: the page it names, or with none named the workspace this conversation is. */
function whomCalled(a: Args): { args: Record<string, unknown>; none: () => Problem } {
  const binding = workspaceAsked()
  const conversation = binding?.conversation ?? sessionAsked()?.session
  const none = () =>
    new Problem(
      'This conversation is not one that It started from a workspace, so there is no workspace to call for.',
      'not_found',
      `Call for one of your ${NOUN.many}: \`it attention "<what it is>" --id <id>\`.`,
    )
  const id = text(a, 'id')
  if (id !== undefined) return { args: { slug: id, ...(conversation ? { conversation } : {}) }, none }
  if (!conversation) throw none()
  return { args: { ...(binding ? { key: binding.workspace } : {}), conversation }, none }
}

/**
 * `it attention`: calls for the person, or with `--off` takes the open call back. The sentence
 * and the small page are checked as It checks them before anything is sent. A small page is
 * declared with the call, uploaded under the grant It answers with, and the call is open once It
 * has said that the page arrived whole.
 */
async function attention(a: Args): Promise<Record<string, unknown>> {
  const usage = `Usage: it ${ATTENTION_USAGE}`
  const html = text(a, 'html')
  const file = text(a, 'file')
  if (a.flags.off) {
    if (a._.length || html !== undefined || file !== undefined)
      throw new Problem('`it attention --off` takes back the open call, and takes nothing but --id.', 'invalid', usage)
  } else if (html !== undefined && file !== undefined)
    throw new Problem('The small page of a call is given once, with --html or with --file, and this command was given both.', 'invalid', usage)
  // An It that does not take calls is told so in a sentence, where it says so at its door
  if ((await backendTakes(TAKES.attention)) === false)
    throw new Problem(
      'The It this machine asks is of an earlier version than this command, and takes no calls.',
      'invalid',
      `Ask on your ${NOUN.one} instead, or update that It with \`it upgrade\` on the machine it runs on.`,
    )
  const whom = whomCalled(a)
  /** In a conversation that is no workspace, a call with no page named has nowhere to go: said as that, and not as It says it. */
  const asked = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work()
    } catch (err) {
      const unknown = (err instanceof Problem && err.code === 'not_found') || /could not find/i.test(String((err as Error)?.message ?? err))
      if (unknown && !('slug' in whom.args)) throw whom.none()
      throw err
    }
  }
  if (a.flags.off) return asked(() => call<Record<string, unknown>>('mutation', api.attention.off, whom.args))
  const sentence = need(a._.join(' ') || undefined, 'what the call is, in one sentence', ATTENTION_USAGE)
  // A file is looked at before it is read: one too large to be a call's small page is never read
  if (file !== undefined) {
    const stat = existsSync(file) ? statSync(file) : null
    if (!stat?.isFile()) throw new Problem(`No such file: ${file}`, 'invalid')
    const fault = attentionFault(sentence, stat.size)
    if (fault) throw new Problem(fault, stat.size > LIMITS.attentionBytes ? 'limit' : 'invalid', usage)
  }
  const small = html !== undefined ? gather({ html })[0] : file !== undefined ? gather({ file })[0] : undefined
  const fault = attentionFault(sentence, small?.entry.size)
  if (fault) throw new Problem(fault, small && small.entry.size > LIMITS.attentionBytes ? 'limit' : 'invalid', usage)
  type Begun = { call: string; open: boolean; replaced: boolean; id?: string; workspace?: string; upload?: { url: string; grant: string } }
  const begun = await asked(() =>
    call<Begun>('action', api.attention.call, { ...whom.args, sentence, ...(small ? { html: { size: small.entry.size, sha256: small.entry.sha256 } } : {}) }),
  )
  let { replaced } = begun
  if (small && begun.upload) {
    await sendSmallPage(begun.upload.url, begun.upload.grant, { ...small, entry: { ...small.entry, path: ATTENTION.file } })
    // The call may have opened even if the door lost the reply. Finishing the same call again
    // leaves it open without notifying twice. Never repeat the start or the upload.
    const finish = () => call<{ replaced: boolean }>('action', api.attention.finish, { call: begun.call })
    const confirmed = await finish().catch((err) => {
      if (err instanceof Problem && err.code === 'unavailable') return finish()
      throw err
    })
    replaced = confirmed.replaced
  }
  // The answer to a workspace's own call reopens its conversation. The answer to a page's call
  // reaches this conversation by itself only where what is done on that page does, so the agent
  // is told to end its turn only where It knows that, by what `it create` says as `arrives`
  const wait = begun.id !== undefined && (await arrivalHere(begun.id))?.byItself !== true
  const ends = small
    ? 'What they choose on its small page ends the call'
    : `The call is its sentence, and ends once they have seen it with the ${NOUN.one} open`
  return {
    call: begun.call,
    ...(begun.id !== undefined ? { id: begun.id } : {}),
    ...(begun.workspace !== undefined ? { workspace: begun.workspace } : {}),
    replaced,
    next: wait
      ? `${ends}. It does not know that what they do on that ${NOUN.one} arrives here by itself, so do not end your turn without waiting for it: \`${itForAgent()} wait --id ${begun.id} --timeout 100\`, run again when it prints {"timedOut": true}.`
      : `${ends}${small ? ', and reaches this conversation as a message that begins [It]' : ''}. End your turn, and do not wait for it.`,
  }
}

/** What a workspace's agent may say of it: its words to the person, its line of what it is doing now, and the name it gives the workspace. */
type Spoken = 'say' | 'doing' | 'title'
/**
 * Says something for the workspace this command's conversation is bound to, or was started for:
 * the agent's words (`it say "<text>"`), its line of what it is doing (`it doing`, which empty
 * takes away) or a name for the workspace (`it title`). In a conversation that is no workspace
 * It started, `not_found`, with a sentence that says so and what to do instead.
 */
async function workspaceSpeaks(kind: Spoken, words: string): Promise<Record<string, unknown>> {
  const binding = workspaceAsked()
  const conversation = binding?.conversation ?? sessionAsked()?.session
  const none = () =>
    new Problem(
      kind === 'say'
        ? 'This conversation is not one that It started from a workspace, so there is no workspace to say that in.'
        : kind === 'doing'
          ? 'This conversation is not one that It started from a workspace, so there is no workspace to say what you are doing in.'
          : 'This conversation is not one that It started from a workspace, so there is no workspace to name.',
      'not_found',
      kind === 'say' ? `To say something above a ${NOUN.one}, name it: \`it say <id> "<text>"\`.` : undefined,
    )
  if (!conversation) throw none()
  const args = {
    ...(binding ? { key: binding.workspace } : {}),
    conversation,
    ...(kind === 'title' ? { title: words } : { text: words }),
  }
  const fn = { say: api.workspaces.say, doing: api.workspaces.doing, title: api.workspaces.title }[kind]
  try {
    const said = await call<Record<string, unknown>>('mutation', fn, args)
    return { ...(binding ? { workspace: binding.workspace } : {}), ...said }
  } catch (err) {
    // An It too old to know workspaces has no such function, and knows of none
    if (err instanceof Problem && err.code === 'not_found') throw none()
    if (/could not find/i.test(String((err as Error)?.message ?? err))) throw none()
    throw err
  }
}

async function main(given: string[]): Promise<void> {
  // On Windows, JSON that Windows PowerShell 5.1 spoilt on its way in is read whole from the command line, before anything is done with it
  const argv = await recoveredArgs(given)
  const [cmd, ...rest] = argv
  // What is said where It is not running names the background service where this folder registered one,
  // and `it serve` where nothing on the machine could keep It running
  askRegisteredWith(() => service.installedHereOr('unknown'), service.reachable)
  // Run as a script, it is held to the Node it needs before anything else is done. The standalone program has its own runtime.
  if (!('Bun' in globalThis)) {
    const old = nodeTooOld(process.versions.node)
    if (old) throw old
    quietAboutItsDatabase()
    lenientAboutServiceMarks()
  }
  if (cmd === 'hook') {
    usage.heed()
    return hook(rest[0] ?? '', {
      told: async () => (process.stdin.isTTY ? '' : textOf(process.stdin)),
      local,
      handed: (said) => handed(process.stdout, said),
    })
  }
  // What the background service has the person's shell run, to learn what it gives a program
  if (cmd === 'shell-env') {
    usage.heed()
    return printEnv()
  }
  if (cmd === 'shell-profile') {
    const dir = await zshDirectory()
    if (!dir)
      throw new Problem('Zsh did not say which folder it reads .zshrc from, within five seconds and without running a .zshrc. Its PATH file was left alone.')
    process.stdout.write(`${dir}\n`)
    return
  }
  if (cmd === 'action' && rest.some((word) => /^--(?:save|number)(?:=|$)/.test(word)))
    throw new Problem('`it action` only reads actions. Use `it save <action-id> <file> [--number <n>]` to save a file.', 'invalid')
  if ((cmd === 'action' || cmd === 'save') && rest.includes('--'))
    throw new Problem('`it action` and `it save` do not take --. Use `it save <action-id> <file> [--number <n>]` to save a file.', 'invalid')
  const a = parse(rest, cmd)
  optionsFor(cmd, a)
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h' || a.flags.help) {
    // An explicit opt-out must reach the background service even when this command only prints help.
    usage.heed()
    // `it help <word>` prints one of the parts the agent skill leaves for when it is needed.
    // Any other word after it, a command's name among them, prints the whole help as before
    const more = cmd === 'help' && a._[0] !== undefined && Object.hasOwn(MORE, a._[0]) ? MORE[a._[0]] : undefined
    // How to call for the person, for `it attention --help`, which the note a started agent is given points to: the part `it help attention` prints
    const calling = cmd === 'attention' ? MORE.attention : undefined
    written(process.stdout, more ?? calling ?? HELP)
    return
  }
  // A word that names no command is refused before anything is written, the files that count usage among them
  // The table also names a command with its subcommand, as `tour show`, which is no word a command line can name
  if (!Object.hasOwn(OPTIONS, cmd) || cmd.includes(' ')) throw noSuchCommand(cmd)
  noMore(cmd, a)
  noHelpAsText(cmd, a)
  if (cmd === 'setup' || cmd === 'login') checkInstallationFolder(home())
  // A rejected command changes no reporting setting either.
  usage.heed()
  // Counting begins with the first command, whoever runs it, and nothing is said of it here: the
  // first screen of the site says it. Not by a command that only prints what it was asked for,
  // nor by `it telemetry`, which is how a person turns it off before it has begun. The service
  // begins it for itself as it starts.
  if (!['serve', 'service', 'version', '--version', '-v', 'skill', 'telemetry', 'triage'].includes(cmd)) usage.begin()
  // A conversation It started from a workspace says so first, once, and is the workspace's from then on
  if (BINDS.has(cmd)) await bindHere()
  switch (cmd) {
    case 'version':
    case '--version':
    case '-v':
      return out({ version: VERSION, protocol: PROTOCOL_VERSION })
    case 'telemetry': {
      const to = a._[0]
      if (to !== undefined && to !== 'on' && to !== 'off' && to !== 'status')
        throw new Problem('It is `it telemetry`, `it telemetry on` or `it telemetry off`.', 'invalid')
      if (to !== 'on' && to !== 'off') return out(usage.status())
      return out(usage.set(to === 'on'))
    }
    case 'upgrade': {
      // Asked only whether a newer one is out
      if (a.flags.check) {
        const is = await latest()
        if (!forPerson(a)) return out({ version: VERSION, latest: is, newer: newer(is, VERSION) })
        return tell([
          is === null
            ? 'The newest version of It could not be learned just now. Check that this machine is online.'
            : newer(is, VERSION)
              ? `It ${is} is out, and this is ${VERSION}. \`it upgrade\` puts it in place.`
              : `This is the newest It there is (${VERSION}).`,
        ])
      }
      // Counted as asked for, and then by how it went, each under the reporting id there was
      // when it was asked for: what happened under one id is never counted under one made since
      const counting = usage.generation()
      const from = usage.three(VERSION)
      usage.recordUnder(counting, 'upgrade.requested', { by: 'command', from })
      let done: Awaited<ReturnType<typeof fetchNewer>>
      try {
        done = await fetchNewer({ say })
      } catch (err) {
        // Nothing was put in place: why, in a few words and never the error's own
        usage.recordUnder(counting, 'upgrade.failed', { by: 'command', from, reason: usage.upgradeFailureOf(err) })
        throw err
      }
      if (!done) {
        usage.recordUnder(counting, 'upgrade.current', { by: 'command', version: from })
        return forPerson(a) ? tell([`This is the newest It there is (${VERSION}).`]) : out({ version: VERSION, upgraded: false })
      }
      // The program is in place. What runs is still the one that was started: the service is
      // started again by the new program, which also writes the service's definition as its
      // version has it and brings the add-ons in the agent apps up to it. It is given what the
      // definition that is there gives the service, so that a setting this terminal does not
      // name is in the one written next. Where nothing starts It by itself, whoever started it
      // does so again, and the add-ons are brought up to date as `afterUpgrade` says.
      // Where Windows cannot be asked, the new program's setup is what asks again, and says why if it cannot
      const registered = service.installedHereOr(true)
      if (registered) say('Starting It again as the new version…')
      const after = await afterUpgrade(done.program, {
        service: registered,
        againWith: registered ? service.againWith() : process.env,
        env: process.env,
        running: async () => (await connectorHealth())?.ok === true,
      })
      const { started, why } = after
      const failedAddons = (after.addons ?? []).filter((o) => o.did === 'failed')
      // The new program is in place either way, and that is said. That It is not running as it,
      // or that an add-on could not be brought up to date, is said too, and by how this ends:
      // whoever asked for the upgrade from a script goes by that
      if (started === 'failed' || failedAddons.length) process.exitCode = 1
      // Counted: from which version to which, now installed, and whether starting It again as it
      // failed. That It then runs as the new version is said by its next `service.started`
      usage.recordUnder(counting, 'upgrade.done', {
        from: usage.three(done.from),
        to: usage.three(done.to),
        by: 'command',
        result: started === 'failed' ? 'failed' : 'ok',
      })
      // Where Claude Code has It's add-on here, what becomes of its conversations that were open is said
      const claude = claudeFolders().length > 0
      // And what whoever reads this is to do: start It again where it was started by hand and runs the old version still
      const byHand =
        started === 'by hand' && after.running ? 'It is still running as the old version: stop `it serve` where it is running, and start it again.' : undefined
      const reload = claude ? RELOAD_OPEN : undefined
      const hint = [byHand, reload].filter(Boolean).join(' ')
      // Where T3 Code is on this machine the connector is asked of the way to the conversation this ran in, since in a thread
      // of T3 Code what is so there is said instead. Where it is not, no thread can hold it, and nothing is waited for
      const inClaude = claude && sessionAsked()?.session.harness === 'claude-code'
      const here = !inClaude ? undefined : t3Here() ? await lineHere((harness) => harness === 'claude-code') : claudeReloadLine()
      const result = {
        upgraded: true,
        from: done.from,
        to: done.to,
        started,
        ...(why ? { problem: why } : {}),
        ...(after.addons ? { addons: after.addons } : {}),
        ...(after.addonsLater ? { addonsLater: true } : {}),
        ...(hint ? { hint } : {}),
        // An agent that upgraded It from a Claude Code conversation that never loaded the add-on tells the person, word for word.
        // One that loaded it goes on with it, as every open conversation does, and has nothing to tell
        ...(here ? { tell: tellWordForWord(here) } : {}),
      }
      if (!forPerson(a)) return out(result)
      return tell([
        `It ${done.to} is installed in place of ${done.from}.`,
        started === 'again'
          ? 'It was started again, and is running as the new version.'
          : started === 'failed'
            ? `It could not be started again${why ? `: ${why}` : ''}. Run \`it setup\` to see why.`
            : after.running
              ? 'It runs as the new version once it is started again: stop `it serve` where it is running, and start it.'
              : 'It runs as the new version the next time it is started, with `it serve`.',
        ...addonsSaid(after, (id) => KNOWN[id].label, claudeFolders().length > 0),
      ])
    }
    case 'runs': {
      // Where a person looks at what is running on this machine
      const LOOK_AT_PROCESSES =
        process.platform === 'win32'
          ? 'in Task Manager, or with `Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CreationDate, CommandLine`'
          : '`ps -u "$USER" -o pid,lstart,args`'
      // The conversations It is not reopening, because a turn of theirs from before could not be checked on or ended
      type Held = {
        unread: boolean
        held: { key?: string; agent: string; conversation: string; pid: number; since: string }[]
        running: { agent: string; conversation: string }[]
      }
      const sub = a._[0]
      if (sub !== undefined && sub !== 'clear') throw new Problem('It is `it runs` or `it runs clear`.', 'invalid')
      const now = await local<Held>('/runs')
      // Only the system's refusing this command the network altogether says that it is shut in: the connector's not answering does not
      if (!now && (await closedToNetwork())) throw shutIn()
      if (!now) throw new Problem('It is not running on this machine, so there is nothing to ask about what it reopened.', 'offline', notRunningHint())
      if (sub === 'clear') {
        if (!now.unread && !now.held.length) return forPerson(a) ? tell(['Nothing is held back: there is nothing to clear.']) : out({ cleared: 0 })
        if (!a.flags.yes && !flow.live())
          throw new Problem(
            'This lets It reopen conversations that it is holding back because a turn of theirs from before may still be running, and is not done without being asked for twice.',
            'invalid',
            'Look first that no agent It started is still running on this machine. Then run `it runs clear` at a terminal, where it asks, or `it runs clear --yes`.',
          )
        if (!a.flags.yes) {
          const go = await flow.pick('Have you looked that no agent It started is still running on this machine?', [
            { value: false, label: 'No, leave them held' },
            { value: true, label: 'Yes, let It reopen them again' },
          ])
          if (!go) return tell(['Nothing was changed.'])
        }
        // What is let go of is what was just shown, and nothing that came to be held since
        const done = await local<{ cleared: number; unkept?: boolean }>('/runs', {
          method: 'POST',
          body: { clear: true, of: now.held.map((r) => r.key ?? `${r.agent}:${r.conversation}`), unread: now.unread },
        })
        if (done?.unkept)
          throw new Problem(
            'Nothing was let go of: It could not write down that those turns were cut off, which each conversation is to be told when it is next reopened.',
            'unavailable',
            'See that the disk It’s folder is on is not full, then run this again.',
          )
        if (!forPerson(a)) return out({ cleared: done?.cleared ?? 0 })
        return tell([
          `It reopens them again. Each is told, the next time, that a turn of its was cut off, that what the turn started may still be running, and to look before it does anything twice.`,
        ])
      }
      if (!forPerson(a)) return out(now)
      return tell([
        now.running.length
          ? `Reopened and running now: ${now.running.map((r) => `${appName(r.agent)} (${r.conversation})`).join(', ')}.`
          : 'It has no conversation reopened at the moment.',
        ...(now.unread ? ['It could not read its own note of which conversations were running when it last stopped, so it reopens none of them for now.'] : []),
        ...now.held.map(
          (r) =>
            `${appName(r.agent)} conversation ${r.conversation} is held back: a turn of it from before (process ${r.pid}${/^[A-Z][a-z]{2} /.test(r.since) ? `, started ${r.since} UTC` : ''}) may still be running, and could not be checked on or ended.`,
        ),
        ...(now.unread || now.held.length
          ? [
              now.unread
                ? `To let them be reopened again, look that no agent It started is still running here (${LOOK_AT_PROCESSES}), and then run \`it runs clear\`. Starting this machine again does not do it where the note could not be read.`
                : `They are reopened again once It sees that nothing of those turns is left, which it looks for every minute, or once this machine has been started again. To let them be reopened sooner, look that no agent It started is still running here (${LOOK_AT_PROCESSES}), and then run \`it runs clear\`.`,
            ]
          : ['Nothing is held back.']),
      ])
    }
    case 'updates': {
      const to = a._[0]
      if (to !== undefined && to !== 'on' && to !== 'off') throw new Problem('It is `it updates`, `it updates on` or `it updates off`.', 'invalid')
      const now = to === undefined ? watched() : watch(to === 'on')
      if (!forPerson(a)) return out(now)
      return tell([
        now.on
          ? 'It looks every half hour for a newer version of itself, and says so on its site and in `it status` when one is out. Nothing about this installation is sent to ask. `it updates off` stops it looking.'
          : now.because === 'IT_UPDATE_CHECK'
            ? 'It does not look for a newer version of itself, since IT_UPDATE_CHECK says not to where It is started. Take that variable away there and start It again to have it look. `it upgrade --check` asks once.'
            : 'It does not look for a newer version of itself. `it upgrade --check` asks once, and `it updates on` has it look every half hour.',
      ])
    }
    case 'skill':
      written(process.stdout, SKILL)
      return
    case 'tour':
      return tour(a, counted)
    case 'login': {
      /** What a folder is that has nothing to join, or has joined already. */
      const refused = () => {
        if (existsSync(settingsFile())) throw runsItsOwn()
        if (enrolledHere()) throw new Problem('This machine has already joined an It.', 'invalid', 'Run `it logout` to leave it first.')
      }
      // A person at a terminal ran the line that It's site gave them. Why this machine did not
      // join, and what to do about it, is said to them in sentences: the record a program reads
      // is printed everywhere else.
      const said = async (err: unknown): Promise<never> => {
        if (!(err instanceof Problem) || !forPerson(a)) throw err
        say(`\n${err.message}`)
        if (err.hint) say(`\n${err.hint}\n`)
        return end(err.code === 'invalid' ? 2 : 1)
      }
      try {
        refused()
      } catch (err) {
        return said(err)
      }
      const asked = {
        url: need(text(a, 'url'), 'where the It to join is', LOGIN),
        code: need(text(a, 'code'), 'the invite made on its site', LOGIN),
        name: text(a, 'name'),
      }
      // The folder is this command's alone while it joins, as it is a setup's while that sets It
      // up here. What the folder is, is looked at again once it is: a setup that was at work in
      // the meantime has made it the folder of an It that runs on this machine
      // The installer and program locks also keep uninstall out until the network replies
      // and the joined machine's records have been written.
      const done = await oneAtATime(() =>
        withInstallerLock(home(), () =>
          withCurrentProgram(async () => {
            refused()
            checkInstallationRecord(home())
            const joined = await login(asked)
            markInstallation(home())
            return joined
          }, 'login'),
        ),
      ).catch(said)
      say(`\nThis machine has joined as "${done.name}".`)
      if (done.waitsFor !== undefined) say(joinedBefore(done.waitsFor))
      // The key just made is kept to the person as it is written, unless Windows would not let it be (see above)
      if (!keepToOwner(machineFile()))
        say(
          `This machine's key is kept in ${home()}, and Windows would not let It keep it to you alone there. Whoever can open that folder can read it, so make sure nobody but you can.`,
        )
      if (a.flags['no-setup']) return out({ machine: done.machine, name: done.name })
      return setup(a, true)
    }
    case 'logout': {
      // There is nothing to leave on the machine It runs on: what is there is It itself
      if (existsSync(settingsFile()))
        throw new Problem(
          'This machine is the one It runs on, so it cannot leave.',
          'invalid',
          '`it setup --none` takes the add-ons out of your agent apps, and `it service uninstall` stops It running in the background.',
        )
      // The machine is taken off the person's machines first. If It cannot be told, the key
      // is kept: a key thrown away here would leave the machine among them with nobody able
      // to use it, and its pages with nowhere to send their clicks.
      // What this machine was at the It it joined is written down before It is told that it
      // leaves: where that cannot be written, nothing has been done yet, and this can be run again
      noteWas()
      if (enrolledHere() && !a.flags.force) {
        try {
          await call('mutation', api.machines.leave)
        } catch (err) {
          if ((err as Problem).code !== 'unauthenticated')
            throw new Problem(
              'This machine could not be taken off your machines, so it is still one of them.',
              (err as Problem).code ?? 'error',
              'Try again when It can be reached, or revoke the machine on the site and then run `it logout --force`.',
            )
        }
      }
      // Only the service this folder set up: another folder's is not this one's to remove
      try {
        if (service.definedFor() === 'this folder') removeService(a)
      } catch (err) {
        say(`The background service could not be removed (${String((err as Error).message).slice(0, 200)}). Run \`it service uninstall\` to try again.`)
      }
      // The add-ons this folder installed come out too. Left in, they would go on asking for a
      // connector that is gone. One that could not be taken out now keeps its note,
      // and `it setup --none` in this folder takes it out later.
      const was = enrolledHere()
      await reconcile([], say).catch(() => {})
      forgetMachine()
      if (was) noteLeft()
      return out({ ok: true })
    }
    case 'site': {
      // The address is the site's, so on the machine It runs on the site has to be there: the
      // backend program by itself would make an invite for an address that nothing answers at
      if (existsSync(settingsFile()) && !elsewhere()) {
        const found = await answers()
        if (found !== 'it') throw await notRunning(found)
      }
      // An invite that signs one browser in as the person themselves. Only one of their
      // machines can ask for it, and it is good once, for a few minutes.
      const { code } = await call<{ code: string }>('mutation', api.sessions.inviteOwner)
      const site = siteAddress()
      if (!site) throw notSetUp()
      if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(code)) throw new Problem('It answered with something that is no invite.', 'error')
      // After the mark that begins it, nothing of an address is sent to a server or kept in its logs
      const url = `${site}/pair#${code}`
      // Where the network is on, the same code pairs a browser on another device, at each address this machine is reached by
      // As the network stands, and not only as the settings ask for it: an address the door could not listen at is no address to give
      const stands = await networkAsItStands(true)
      const elsewhereToo = stands.addresses.map((address) => `${address}/pair#${code}`)
      // An agent ran this: one whose app marked it, or an OpenCode that has not loaded It's add-on yet, as in the conversation that installs It
      const asking = sessionAsked()
      const byAgent = asking !== undefined || inUnloadedOpenCode(asking)
      const opening = await openPairing(url, {
        noOpen: a.flags['no-open'] === true,
        terminal: process.stdout.isTTY === true,
        agent: byAgent,
        joined: joinedAnother(),
        displays: () => call('query', api.displays.list),
      })
      if (!forPerson(a))
        return out({
          url,
          ...(elsewhereToo.length ? { urls: elsewhereToo } : {}),
          ...(opening ? { opened: true } : {}),
          ...(await linkToTell(opening, byAgent)),
        })
      if (opening) return tell(['It’s site is opening in your browser, and this link pairs it:', `  ${url}`])
      // No browser was opened here: nobody is at this machine's own screen, or it has none, or
      // it was asked not to. The address to open is then the one another device can reach,
      // with the one for this machine after it.
      const there = elsewhereToo
      // Over the network the machine is on, whoever else is on it can open the same screen
      const onNetwork = there.length > 0 && stands.tailnet !== true
      return tell([
        there.length ? 'Open this on the screen you want to pair:' : `Open this in a browser${existsSync(settingsFile()) ? ' on this machine' : ''}:`,
        `  ${there[0] ?? url}`,
        ...(there.length && flow.live() ? ['', ...flow.qr(there[0]!).map((row) => `  ${row}`), ''] : []),
        ...there.slice(1).map((other) => `  or ${other}`),
        ...(there.length ? [`  or, on this machine, ${url}`] : []),
        'It pairs one browser, once, within ten minutes.',
        onNetwork ? PHONE_ON_NETWORK.join(' ') : undefined,
        !there.length && existsSync(settingsFile())
          ? 'No other device can open that: `it network tailscale` or `it network on` lets one, and this then prints an address for it.'
          : undefined,
      ])
    }
    case 'network':
      return network(a)
    case 'https':
      return httpsCommand(a)
    case 'serve':
      return keepRunning(a, 'It', 'it serve', serve)
    case 'whoami': {
      const me = await call<{ name?: string; harnesses?: { id: string; addon: string }[]; wakes?: { harness: string }[] } | null>('query', api.machines.me)
      if (!forPerson(a) || !me) return out(me)
      const on = (me.harnesses ?? []).filter((h) => h.addon === 'connected' || h.addon === 'needs_approval').map((h) => appName(h.id))
      const woken = (me.wakes ?? []).map((w) => appName(w.harness))
      return tell([
        `It knows this machine as “${me.name ?? ''}”.`,
        on.length ? `Connected here: ${on.join(', ')}.` : 'No agent app is connected here.',
        woken.length
          ? `Closed conversations are reopened for: ${woken.join(', ')}.`
          : 'No closed conversation is reopened here: Auto-wake is off for every agent app.',
      ])
    }
    case 'status':
      return status(a)
    case 'triage':
      return triage(a)
    case 'setup': {
      const was = enrolledHere() || existsSync(settingsFile())
      await setup(a)
      return setUp(a, was)
    }
    case 'uninstall':
      return uninstall(a)
    case 'service':
      return serviceCommand(a)
    case 'create':
      return create(a)
    case 'update':
      return update(a)
    case 'list': {
      const pages = (await call<Record<string, unknown>[]>('query', api.artifacts.list)).map(page)
      if (!forPerson(a)) return out(pages)
      if (!pages.length) return tell([`No ${NOUN.many} yet. An agent makes one with \`it create\`.`])
      return tell([
        `${pages.length} ${pages.length === 1 ? NOUN.one : NOUN.many}, the newest first:`,
        ...columns(
          pages.map((p) => [
            `  ${String(p.id)}`,
            // By the name the person sees it under on the site, where a workspace shows it
            String(p.shownAs ?? p.title ?? ''),
            [appName(p.agent), p.machine].filter(Boolean).join(' on ') + (p.workspace ? ', in a workspace' : ''),
            ago(p.updatedAt),
            Number(p.pending) > 0 ? `${p.pending} waiting` : '',
          ]),
        ),
      ])
    }
    case 'read': {
      const slug = need(a._[0], `which ${NOUN.one}`, 'read <id>')
      const [found, state, actions] = await Promise.all([
        call('query', api.artifacts.get, { slug }),
        call('query', api.state.get, { slug }),
        call('query', api.actions.forArtifact, { slug }),
      ])
      return out({
        ...page(found),
        state: parseJson(state.json) ?? {},
        stateRevision: state.revision,
        recentActions: (actions as Record<string, unknown>[]).map(({ payload, ...rest }) => ({
          ...rest,
          data: typeof payload === 'string' ? (parseJson(payload) ?? null) : null,
        })),
      })
    }
    case 'delete': {
      const slug = need(a._[0], `which ${NOUN.one}`, 'delete <id> [--status]')
      return out(await deletePage(slug, a.flags.status === true))
    }
    case 'rollback': {
      const slug = need(a._[0], `which ${NOUN.one}`, 'rollback <id> <version>')
      const version = Number(need(a._[1], 'which version', 'rollback <id> <version>'))
      if (!Number.isInteger(version) || version < 1) throw new Problem('A version is a whole number.', 'invalid')
      return out({ id: slug, ...(await call('mutation', api.artifacts.rollback, { slug, version })) })
    }

    case 'set': {
      const slug = need(a._[0], `which ${NOUN.one}`, SET_USAGE)
      const key = need(a._[1], 'which key', SET_USAGE)
      // The value is the words after the key, or the JSON in a file, which reads the same in every shell
      const file = text(a, 'file')
      const words = a._.slice(2).join(' ')
      if (file !== undefined && words)
        throw new Problem('The value is given once, after the key or with --file, and this command was given both.', 'invalid', `Usage: it ${SET_USAGE}`)
      const value =
        file === undefined
          ? setValue(need(words || undefined, 'the value', SET_USAGE), `it set ${slug} ${key} --file <path>`)
          : json(fileText(file, 'the value'), `The value in ${file}`)
      // Held to the revision it was read at, where one is given, as `it patch` is: taken and
      // passed over, the write would go over a change the agent had not seen, and say nothing
      const base = text(a, 'if-revision')
      return out(
        await call('mutation', api.state.patch, {
          slug,
          patch: JSON.stringify(nested(key, value)),
          ...(base === undefined ? {} : { baseRevision: Number(base) }),
        }),
      )
    }
    case 'patch': {
      const slug = need(a._[0], `which ${NOUN.one}`, PATCH_USAGE)
      // The patch is given on the command line, where JSON that Windows PowerShell 5.1 spoilt was
      // read back whole before the command began, piped in, which that PowerShell writes in ASCII,
      // or in a file, which reads the same in every shell
      const file = text(a, 'file')
      if (file !== undefined && a._[1] !== undefined)
        throw new Problem(
          'The patch is given once, on the command line or with --file, and this command was given both.',
          'invalid',
          `Usage: it ${PATCH_USAGE}`,
        )
      const body = object(
        file === undefined
          ? json(need(a._[1] ?? (await piped()), 'the patch', PATCH_USAGE), 'The patch', `it patch ${slug} --file <path>`)
          : json(fileText(file, 'the patch'), `The patch in ${file}`),
        'A patch',
      )
      const base = text(a, 'if-revision')
      return out(
        await call('mutation', api.state.patch, {
          slug,
          patch: JSON.stringify(body),
          ...(a.flags.replace ? { replace: true } : {}),
          ...(base === undefined ? {} : { baseRevision: Number(base) }),
        }),
      )
    }
    case 'say': {
      const slug = need(a._[0], `which ${NOUN.one}, or your words for your workspace`, 'say [<id>] "<text>"')
      // Words with no page before them, which no id could be, are said to the workspace this conversation is
      if (a._.length === 1 && !isSlug(slug)) return out(await workspaceSpeaks('say', slug))
      // Everything after the id is what is said, as `it set` reads its value. With nothing after
      // it, what was said before is taken away
      try {
        return out({ id: slug, ...(await call('mutation', api.artifacts.say, { slug, text: a._.slice(1).join(' ') })) })
      } catch (err) {
        // One word that is no page's id, said in a workspace's conversation, is said to the workspace
        if (a._.length === 1 && err instanceof Problem && err.code === 'not_found' && (workspaceAsked() || sessionAsked()))
          return out(await workspaceSpeaks('say', slug).catch(() => Promise.reject(err)))
        throw err
      }
    }
    case 'doing':
      // Everything after the command is the line, and with nothing it is taken away
      return out(await workspaceSpeaks('doing', a._.join(' ')))
    case 'title':
      return out(await workspaceSpeaks('title', need(a._.join(' ') || undefined, 'the name to give your workspace', 'title "<text>"')))
    case 'attention':
      return out(await attention(a))
    case 'state': {
      const slug = need(a._[0], `which ${NOUN.one}`, 'state <id>')
      const s = await call<{ json: string; revision: number }>('query', api.state.get, { slug })
      return out({ state: parseJson(s.json) ?? {}, revision: s.revision })
    }

    case 'open': {
      const slug = need(a._[0], `which ${NOUN.one}`, 'open <id> [--on "<display>" | --on-id <display-id> | --everywhere]')
      aimedAt(a)
      // A conversation that brings a page up for its person is the one they are talking to: the
      // page is its page from now on, also where another conversation made it. Someone who says
      // "show me the board again" the next day gets an agent that opens what is there, and what
      // they then do on it went to a conversation that was closed.
      const asked = sessionAsked()
      const mine = asked?.session
      // Which conversation this is was a choice among the apps that had marked this command: said, so that an agent that is another one knows
      const guessed = sessionNote(asked, `This ${NOUN.one} was shown for`, `run \`it open ${slug}\` again with IT_HARNESS and IT_SESSION set to your own.`)
      const result = await show(slug, a, mine ? { session: mine, agent: mine.harness } : {})
      // Noted only once It has answered, since it is as the page is shown that it becomes this
      // conversation's: a page It refuses to show leaves no note of the conversation
      if (mine) await noteConversation(mine)
      const took = result.took === true
      const shown = shownAs(result)
      const taken = `This ${NOUN.one} was another conversation’s, and is this one’s now: what is done on it comes here.`
      return out({
        id: slug,
        ...addressOf(result),
        ...shown,
        ...(took ? { note: taken } : {}),
        ...(guessed ? { session: guessed } : {}),
      })
    }
    case 'notify': {
      const where = aimedAt(a)
      const body = need(a._.join(' ') || (await piped()), 'what to say', 'notify "<text>"')
      const buttons = (a.many.button ?? []).map((b) => {
        const eq = b.lastIndexOf('=')
        if (eq < 1) throw new Problem('A button is "Label=action".', 'invalid')
        return { label: b.slice(0, eq), action: b.slice(eq + 1) }
      })
      const sent = await onDisplay(
        a,
        (where) =>
          call<{ id: string } & Partial<Shown>>('mutation', api.notifications.send, {
            text: body,
            ...(text(a, 'id') ? { slug: text(a, 'id') } : {}),
            ...where,
            ...(a.flags.sticky ? { sticky: true } : {}),
            ...(buttons.length ? { buttons } : {}),
          }),
        NOTIFY_FORMS,
      )
      // Counted: which agent app sent it, whether it had buttons, stays up, or is about a page, and whether it went to one display or to all. Never what it says
      usage.record('notification.sent', {
        agent: usage.agentOf(sessionAsked()?.session.harness),
        buttons: buttons.length > 0,
        sticky: a.flags.sticky === true,
        page: text(a, 'id') !== undefined,
        to: where.everywhere ? 'all' : 'one',
      })
      return out(notified(sent))
    }
    case 'displays': {
      const shown = await call<{ id: string; name: string; paired?: boolean; lastSeenAt?: number; agents?: boolean; lockedTo?: { title: string } | null }[]>(
        'query',
        api.displays.list,
      )
      if (!forPerson(a)) return out(shown)
      if (!shown.length) return tell(['No display is paired. `it site` opens the site in a browser on this machine and pairs that browser.'])
      return tell([
        `${shown.length} display${shown.length === 1 ? '' : 's'}:`,
        ...columns(
          shown.map((d) => [
            `  ${d.name}`,
            `${d.paired === false ? 'not paired any more' : 'paired'}${d.agents === false ? ', closed to agents' : ''}${d.lockedTo ? `, locked to ${named(d.lockedTo.title)}` : ''}`,
            d.lastSeenAt ? `seen ${ago(d.lastSeenAt)}` : 'never seen',
            d.id,
          ]),
        ),
        'A display is named with --on "<name>", or by the id beside it with --on-id <id>.',
      ])
    }

    case 'wait':
      return wait(a, counted)
    case 'actions': {
      const slug = text(a, 'id')
      const after = text(a, 'after')
      // Only watched: nothing is claimed or answered by it, so whatever else delivers the person's actions goes on as before
      if (a.flags.follow) {
        if (!slug || a.flags.all) throw new Problem('A read-only action stream needs exactly one --id.', 'invalid', `it actions --id <id> --follow`)
        return watchActions(slug, after, say)
      }
      if (after !== undefined && !slug)
        throw new Problem(`--after pages through what waits on one ${NOUN.one}: name it with --id.`, 'invalid', `it actions --id <id> --after <cursor>`)
      if (slug && a.flags.all) throw new Problem(`--id lists what waits on one ${NOUN.one}, and --all what waits on every one: give one of them.`, 'invalid')
      if (slug) {
        const { list, notes } = await listActions(slug, after)
        for (const line of notes) say(JSON.stringify({ note: line }))
        return out(list)
      }
      // An agent is listed what waits on its own conversation's pages, under every id the
      // conversation has had, and on pages no conversation has: what is done on another
      // conversation's page is that conversation's to answer. The backend reads each
      // conversation's by itself, so no number of others' stands in front of one of its own.
      const asked = sessionAsked()
      const ids = asked ? conversationIds(asked.session) : []
      /** What waits for this conversation and for none, newest first, and whether It could list all of it. */
      const own = async (): Promise<{ clicks: Listed[]; whole: boolean }> => {
        try {
          const each = await Promise.all(ids.map((s) => call<Listed[]>('query', api.delivery.allWaiting, { for: s })))
          return { clicks: [...new Map(each.flat().map((c) => [c.id, c])).values()].sort((x, y) => y.at - x.at).slice(0, 50), whole: true }
        } catch (err) {
          // This machine may be a version ahead of the It it asks, whose list takes no
          // conversation. Such an It fails the call and keeps why to itself, so it is asked what
          // it takes. Only on its word that it does not take this is the newest of everyone's read
          // here for this conversation's. Any other failure is said as it is.
          if ((await backendTakes(TAKES.conversationsWaiting)) !== false) throw err
          const ours = (c: Listed) => !c.session || ids.some((s) => s.harness === c.session!.harness && s.id === c.session!.id)
          return { clicks: (await call<Listed[]>('query', api.delivery.allWaiting, {})).filter(ours), whole: false }
        }
      }
      if (ids.length && !a.flags.all) {
        // Whose pages these are was a choice among the apps that had marked this command: said apart from what is printed
        const unsure = sessionNote(asked, 'These are the actions on the pages of', 'run it again with IT_HARNESS and IT_SESSION set to your own.')
        if (unsure) say(JSON.stringify({ note: unsure }))
        const { clicks, whole } = await own()
        if (!whole)
          say(
            JSON.stringify({
              note: `The It this machine asked is of an earlier version than this command, and lists only the newest 50 actions across every conversation. These are the ones among them on this conversation’s ${NOUN.many} and on ${NOUN.many} that no conversation has, so they may not be all of them until that It is updated: with \`it upgrade\` on the machine it runs on, or the Update button on its Machines page.`,
            }),
          )
        return out(clicks.map(printed))
      }
      // A person at a terminal or a script, with no conversation, is listed everything, and so is
      // whoever asks for it with --all. An agent is told which are another conversation's by the
      // page each is on, and never by that conversation's own id.
      const [clicks, mine] = await Promise.all([call<Listed[]>('query', api.delivery.allWaiting, {}), ids.length ? own().then((o) => o.clicks) : null])
      const theirs = (c: Listed) => mine !== null && !mine.some((m) => m.id === c.id)
      return out(clicks.map((c) => ({ ...printed(c), ...(theirs(c) ? { forAnotherConversation: true } : {}) })))
    }
    case 'action':
    case 'save': {
      // Not said to another agent app known to have been started from inside a Codex conversation, which carries Codex's mark too
      const askedInCodex = () => Boolean(process.env.CODEX_THREAD_ID) && codexMayAsk(sessionAsked())
      // One action in full, by the id an agent was given: for data too long to have been shown, or to check a repeat
      const id = need(a._[0], 'which action', 'action <action-id>')
      const c = await call<Listed & { delivery: string; route: string | null; outcome: string | null }>('query', api.delivery.get, { id }).catch((err) => {
        // Codex asks the person before every `it save`, and runs what they approve inside its
        // sandbox unless the agent asked for it outside: told so, the agent asks that way from then on
        if (cmd === 'save' && askedInCodex() && err instanceof Problem && err.code === 'blocked')
          throw new Problem(err.message, err.code, `${CODEX_SAVE_ESCALATE} ${err.hint ?? ''}`.trim())
        throw err
      })
      const click = {
        id: c.id,
        artifact: c.artifact,
        title: c.title,
        name: c.name,
        payload: parseJson(c.payload) ?? null,
        at: c.at,
        ...(c.attended === null ? {} : { attended: c.attended }),
        ...(c.version === undefined ? {} : { version: c.version }),
        ...(c.nowVersion === undefined ? {} : { nowVersion: c.nowVersion }),
        ...(c.stateRevision === undefined ? {} : { stateRevision: c.stateRevision }),
        ...(c.nowStateRevision === undefined ? {} : { nowStateRevision: c.nowStateRevision }),
        ...(c.files?.length ? { files: c.files } : {}),
        ...(c.workspace ? { workspace: c.workspace } : {}),
        ...(c.call ? { call: { sentence: c.call.sentence } } : {}),
      }
      const all = { ...printed(c), delivery: c.delivery, route: c.route, outcome: c.outcome, text: describeClick(click, Number.MAX_SAFE_INTEGER) }
      // In Codex, how to save what it carried with one approval, said where there is something to save
      const carries = Boolean(c.files?.length) || firstFile(click.payload) !== undefined
      if (cmd === 'action') return out(carries && askedInCodex() ? { ...all, saveInCodex: CODEX_SAVE_ESCALATE } : all)
      const to = a._[1]!
      const number = text(a, 'number') === undefined ? 1 : Number(text(a, 'number'))
      if (c.files?.length) return out({ ...all, saved: await saveAttached(id, number, to) })
      // An action from a page that wrote a picture into what it carried, as text
      if (number !== 1) throw new Problem('That action carried no files but a picture written into what it carried, which is number 1.', 'invalid')
      const file = firstFile(click.payload)
      if (!file) throw new Problem('This action carried no picture or other file to save.', 'invalid', `Run \`it action ${id}\` to read what it carried.`)
      const bytes = Buffer.from(file.base64, 'base64')
      const at = path.resolve(to)
      try {
        // Made anew or not at all: a file of that name that is there is the person's, and is not written over
        writeFileSync(at, bytes, { flag: 'wx' })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST')
          throw new Problem(
            `${at} is there already, and It does not write over a file.`,
            'invalid',
            'Give a name that no file has, and delete the file you made when you have read it.',
          )
        throw new Problem(
          `${at} could not be written (${(err as NodeJS.ErrnoException).code ?? 'an error'}).`,
          'invalid',
          'Give a file in a folder you may write to, such as the one you are in.',
        )
      }
      // Printed without the picture's text, which is what the file is for
      return out({ ...all, data: withoutFiles(click.payload).payload, saved: { file: at, type: file.type, bytes: bytes.length } })
    }
    case 'ack': {
      const id = need(a._[0], 'which action', 'ack <action-id> [--failed]')
      const done = await call<{ already: boolean; at: number; harness: string | null } | null>('mutation', api.delivery.handedOff, { id, route: 'manual' })
      // Nothing had delivered it: the agent came and took it from what was waiting
      if (done && !done.already)
        usage.record('answer.delivered', { path: 'waited', after: usage.timeBand(Date.now() - done.at), agent: usage.agentOf(done.harness) })
      await call('mutation', api.delivery.settle, { id, outcome: a.flags.failed ? 'failed' : 'succeeded' })
      return out({ id, outcome: a.flags.failed ? 'failed' : 'succeeded' })
    }
    default:
      throw noSuchCommand(cmd)
  }
}

// The program is there for as long as the command takes. A command waits for things that a
// runtime does not count as work still to be done: the making of this machine's proof is one,
// in the runtime's own cryptography, and under the standalone program's runtime on a busy
// machine nothing else is being waited for at that moment. A runtime with nothing it counts
// ends the program there, in the middle of the command, with nothing printed and as though all
// had gone well. So something it does count is held from before the command begins until the
// command has settled.
//
// And however a command ends, the process does not end before what it printed has left it: into
// a pipe, what was written is still on its way for a moment after it was written.
const whileItRuns = setInterval(() => {}, 1000)
const began = Date.now()
const words = commandLine(process.argv.slice(2))
/**
 * Counts that a command was run: which of It's commands, who ran it (a person at a terminal, an
 * agent app in a conversation, or a script), how it ended and how long it took, in bands. Never
 * what was typed after the command. What an agent app runs as a hook, what the service has the
 * shell run, and the service itself are not commands anyone gave.
 */
function counted(code?: string): void {
  try {
    const cmd = words[0]
    if (cmd === 'hook' || cmd === 'shell-env' || cmd === 'shell-profile' || cmd === 'serve' || takenOff) return
    const harness = sessionAsked()?.session.harness
    const by = harness
      ? (HARNESSES as readonly string[]).includes(harness)
        ? (harness as Harness)
        : 'other'
      : process.stdout.isTTY || process.stderr.isTTY
        ? 'person'
        : 'script'
    usage.record('command.run', { command: usage.commandOf(cmd), by, result: usage.resultOf(code), took: usage.timeBand(Date.now() - began) })
  } catch {}
}
/**
 * Counts where a command was ended by an error that is no problem of It's own, or by a problem
 * It has no word for: the kind of error and the place in It's own source, and never its words.
 * The service counts its own, and what `counted` leaves out is left out here.
 */
function crashed(err: unknown): void {
  try {
    const cmd = words[0]
    if (cmd === 'hook' || cmd === 'shell-env' || cmd === 'shell-profile' || cmd === 'serve' || takenOff) return
    if (err instanceof Problem ? err.code !== 'error' : writeRefused(err)) return
    failing.commandCrashed(cmd, err)
  } catch {}
}
main(words).then(
  () => {
    clearInterval(whileItRuns)
    // A command that did a part of what it was asked, said which part it did not, and set how it
    // ends has not ended well: it is counted by how it ends, and not by its having come back
    counted(process.exitCode ? (process.exitCode === 2 ? 'invalid' : 'error') : undefined)
    if (!['wait', 'serve'].includes(words[0] ?? '')) process.exitCode ??= 0
    return left()
  },
  (err) => {
    clearInterval(whileItRuns)
    // A write into It's folder that the system refused is a sandbox's doing, and is said as that, never in the system's own words
    const p = err instanceof Problem ? err : writeRefused(err) ? readOnlyHere() : new Problem(String((err as Error)?.message ?? err))
    counted(p.code)
    crashed(err)
    // A problem It did not foresee names triage, except in what an agent app or the system runs, which no one reads, and in triage itself
    failure(p, outputArgs(words.slice(1)), p.code === 'error' && !['hook', 'shell-env', 'shell-profile', 'triage'].includes(words[0] ?? ''))
    return end(p.code === 'invalid' ? 2 : 1)
  },
)
