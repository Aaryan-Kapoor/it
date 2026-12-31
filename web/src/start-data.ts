// What the person's workspaces, machines and pages are, as the backend lists them, and what is
// worked out from that apart from how anything is drawn: how a workspace stands by the clock now,
// what the composer may offer on each machine (its apps, models, efforts, modes and folders), how
// a refusal reads, and what this browser remembers of the choices the person made. Everything here
// is worked out from what the backend gave, and nothing from what an agent printed, which It never
// reads.
import {
  ALIVE,
  type AttentionCall,
  appsNotConnected,
  EFFORT_WITH_MODEL,
  MODELS_WHY,
  noAppFound,
  type StartModel,
  type StartModelOffer,
  type StartModels,
  startModes,
  startRoute,
  WAKE_MODES,
  type WorkspaceFacts,
  type WorkspaceFailure,
  type WorkspaceStatus,
  wakeModeOf,
  workspaceStatus,
} from '@it/protocol'
import { ConvexError } from 'convex/values'
import { appChoiceName, appName } from './appmark'
import { refusal } from './lib'
import { theirs } from './theirs'

// ---------- what the backend gives ----------

/** One workspace as `workspaces.list` gives it. */
export interface WorkspaceRow {
  key: string
  title: string
  harness: string
  via: string | null
  machine: { id: string; name: string | null }
  folder: string
  status: WorkspaceStatus
  failure: WorkspaceFailure | null
  stopping: boolean
  facts?: WorkspaceFacts
  said: { text: string; at: number } | null
  doing: { text: string; at: number } | null
  face: { slug: string; title: string; version: number } | null
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  /** The call its agent has open for the person, for the workspace or for the page it shows, where the backend gives one. */
  call?: AttentionCall | null
  /** The mode it was started in, where the backend gives it. */
  mode?: string | null
  /** What it waits on the person for, as the backend judges it: a call, its page, or words with no page. */
  waitsOn?: 'call' | 'page' | 'words' | null
  /** The agent's last lines of work, oldest first. */
  doings?: { text: string; at: number }[]
  pinned?: boolean
  folderPath?: string
  /** The steps of its start, each when it first happened, and how its run ended with the app's exit code. */
  milestones?: {
    asked: number
    claimed: number | null
    began: number | null
    bound: number | null
    heard: number | null
    ended: { at: number; outcome: string; failure: string | null; code: number | null } | null
  }
}

/** One agent app on a machine, as `machines.list` gives it. */
export interface AppOnMachine {
  id: string
  version?: string
  addon: string
  detail?: string
}

/** One machine as `machines.list` gives it, as far as the site reads it here. */
export interface MachineRow {
  id: string
  name: string
  lastSeenAt: number
  connectorVersion: string | null
  system?: string | null
  paused?: string | null
  off?: boolean
  runsIt?: boolean
  latest?: string | null
  upgrade?: { at: number; state: string; version?: string } | null
  harnesses: AppOnMachine[]
  wanted: string[]
  wakeModes?: { harness: string; mode: string }[]
  starts?: string[]
  folders?: { path: string; name?: string; at: number }[]
  /** The models and efforts it offers a start, where the backend gives them (`modelsOffered`). */
  startModels?: StartModels
}

/** One screen as `displays.screens` gives it. */
export interface ScreenRow {
  id: string
  name: string
  here: boolean
  kind: 'phone' | 'tablet' | 'tv' | 'computer' | null
  viewport: { width: number; height: number } | null
  paired: boolean
  lastSeenAt: number
  awakeUntil: number | null
  shows: { slug: string; title: string; workspace: string | null } | null
  lockedTo: { slug: string; title: string; workspace: string | null } | null
}

/** Whether a screen would show something now. One that sleeps shows it the next time it wakes, and is said to be asleep wherever a screen is chosen. */
export const awake = (screen: Pick<ScreenRow, 'awakeUntil'>, now: number): boolean => screen.awakeUntil !== null && screen.awakeUntil > now

/** One page as `artifacts.list` gives it. */
export interface PageRow {
  id: string
  slug: string
  title: string
  version: number | null
  updatedAt: number
  agent: string | null
  machine: string | null
  pending: number
  pinned: boolean
  workspace?: string | null
  tour?: string | null
}

// ---------- how a workspace stands ----------

/** A workspace's status by the clock now: the backend's facts worked out again, since a machine that goes quiet says nothing of it. */
export function standing(w: WorkspaceRow, now: number): { status: WorkspaceStatus; failure: WorkspaceFailure | null; stopping: boolean } {
  if (!w.facts) return { status: w.status, failure: w.failure, stopping: w.stopping }
  return workspaceStatus(w.facts, now)
}

export const atWork = (status: WorkspaceStatus): boolean => status === 'working' || status === 'starting' || status === 'waiting'

/** A refusal from `workspaces.start`, in the sentence a person is told, whichever way they started it: with the app and the machine named, which the backend leaves to the site. */
export function startRefusal(
  said: {
    code: string
    message?: string
    notConnected?: unknown
    cannotStart?: unknown
    off?: unknown
    paused?: unknown
    notPaired?: unknown
    retryAfterMs?: unknown
    filesGone?: unknown
  },
  app: string,
  machine: string,
): string {
  if (said.code === 'invalid' && said.notConnected)
    return `${app} is not connected to It on ${theirs(machine)} any more. Choose another app, or connect it under Machines.`
  if (said.code === 'invalid' && said.cannotStart)
    return `It on ${theirs(machine)} is too old to start ${app} from here. Update It there, or choose another machine.`
  if (said.code === 'unavailable' && said.paused) return `${theirs(machine)} hands nothing to an agent for now. Update It there, or choose another machine.`
  if (said.code === 'unavailable' && said.off) return `${theirs(machine)} is off. Start It there, or choose another machine.`
  // The screen it was to be shown on, which the backend's own sentence is about
  if (said.code === 'unavailable' && said.notPaired && said.message) return said.message
  if (said.code === 'conflict' && said.filesGone) return 'The files sent with this start are not kept any more. Attach them again, and start it again.'
  if (said.code === 'unavailable') return 'It could not be reached for long enough to finish the start. Start it again, and it goes on from where it stopped.'
  if (said.code === 'rate_limited') return 'Starts came too fast. Try again in a moment.'
  if (said.code === 'forbidden') return 'Only a browser paired as yours can start an agent.'
  if (said.code === 'not_found') return `${theirs(machine)} is not one of your machines any more. Choose another.`
  // Trouble of the backend's own, which says nothing of the start: none was made
  return (said.code !== 'error' && said.message) || 'That did not start. Try again in a moment.'
}

/** A start that was refused, told in those words wherever the refusal is said, as `renaming` has a display's name in it (lib.ts). */
export function startRefused(err: unknown, app: string, machine: string): Error {
  const said = refusal(err)
  return new ConvexError({ ...said, message: startRefusal(said, app, machine) })
}

// ---------- another way to start what failed ----------

/**
 * Another way to start what failed, as both its cards offer it: another app on the same machine,
 * which can start there now, and the same app on another machine that is on.
 */
export function alternativesFor(
  w: { harness: string; via: string | null; machine: { id: string } },
  machines: readonly MachineRow[],
  now: number,
): { app: AppChoice | null; machine: MachineRow | null } {
  const here = machines.find((m) => m.id === w.machine.id)
  const app = here && machineOnline(here, now) ? (appChoices(here).find((a) => a.startable && (a.harness !== w.harness || a.via !== w.via)) ?? null) : null
  const machine =
    machines.find(
      (m) => m.id !== w.machine.id && machineOnline(m, now) && appChoices(m).some((a) => a.startable && a.harness === w.harness && a.via === w.via),
    ) ?? null
  return { app, machine }
}

// ---------- what a machine can start ----------

/** Whether a machine is there to take a start now, as the backend judges it. */
export const machineOnline = (m: MachineRow, now: number): boolean => m.connectorVersion !== null && !m.off && !m.paused && now - m.lastSeenAt < ALIVE.onlineMs

/**
 * How one agent app stands on a machine, for the composer's menus: in the words
 * the Machines page uses, with the tone of its dot, whether a start can be made in it, what is in
 * the way where one cannot, and the one thing that would put that right.
 */
export interface AppChoice {
  harness: string
  via: string | null
  name: string
  version?: string
  word: string
  tone: 'ok' | 'wait' | 'bad' | 'off'
  startable: boolean
  detail?: string
  fix?: { kind: 'connect' | 'turnOn' | 'machines'; label: string }
}

/** One app's standing on a machine, by what the machine says of its add-on there. */
export function appStanding(m: MachineRow, h: AppOnMachine): AppChoice {
  const name = appName(h.id)
  const base = { harness: h.id, via: null, name, version: h.version }
  const wanted = m.wanted.includes(h.id)
  if (h.addon === 'too_old')
    return {
      ...base,
      word: 'Version too old',
      tone: 'bad',
      startable: false,
      detail: h.detail ?? `${name} on ${theirs(m.name)} is too old for It. Update it, then run \`it setup\` again.`,
      fix: { kind: 'machines', label: `How to update ${name}` },
    }
  if (h.addon === 'unavailable')
    return { ...base, word: 'Not available yet', tone: 'off', startable: false, detail: h.detail ?? `It cannot connect to ${name} on ${theirs(m.name)} yet.` }
  if (h.addon === 'error')
    return {
      ...base,
      word: 'Could not connect',
      tone: 'bad',
      startable: false,
      detail: h.detail ?? `It could not connect to ${name} on ${theirs(m.name)}.`,
      fix: { kind: 'machines', label: 'Open Machines' },
    }
  if (wanted && h.addon === 'disabled')
    return {
      ...base,
      word: 'Turned off',
      tone: 'off',
      startable: false,
      // Not for every app can it be turned on from the site, and Machines says how for each
      detail: `It’s add-on is turned off inside ${name} on ${theirs(m.name)}. Machines says how to turn it back on.`,
      fix: { kind: 'turnOn', label: 'Turn back on' },
    }
  if (wanted && h.addon === 'needs_approval')
    return { ...base, word: 'Needs your approval', tone: 'wait', startable: true, detail: h.detail ?? `${name} is waiting for your approval of It’s add-on.` }
  if (wanted && h.addon === 'connected') return { ...base, word: 'Connected', tone: 'ok', startable: true }
  if (wanted)
    return {
      ...base,
      word: 'Connecting…',
      tone: 'wait',
      startable: false,
      detail: `${name} is turned on for It, and is not connected on ${theirs(m.name)} yet.`,
    }
  return { ...base, word: 'Found, not connected', tone: 'off', startable: false, fix: { kind: 'connect', label: `Connect ${name}` } }
}

/**
 * Every way a start can be made on a machine, and those that cannot with why: each app found
 * there, by its own command, and then Claude Code and Codex in a T3 Code thread where the
 * machine says it can start those. An app is startable only where the backend would take the
 * start: connected there, and named among the starts the machine says it can make. OpenClaw is
 * never startable from It.
 */
export function appChoices(m: MachineRow): AppChoice[] {
  const starts = m.starts ?? []
  const own = m.harnesses.map((h): AppChoice => {
    const s = appStanding(m, h)
    if (h.id === 'openclaw')
      return {
        ...s,
        startable: false,
        word: s.startable ? 'Not started from It' : s.word,
        detail: 'OpenClaw runs in its gateway, and is not started from It.',
        fix: undefined,
      }
    if (s.startable && !starts.includes(startRoute(h.id)))
      return {
        ...s,
        startable: false,
        word: 'Update It there',
        tone: 'wait',
        detail: `It on ${theirs(m.name)} is too old to start ${s.name} from here. Update It there.`,
        fix: { kind: 'machines', label: 'Open Machines' },
      }
    return s
  })
  const t3 = (['claude-code', 'codex'] as const)
    .filter((h) => starts.includes(startRoute(h, 't3')))
    .map(
      (h, i): AppChoice => ({
        harness: h,
        via: 't3',
        name: appChoiceName(h, 't3'),
        word: 'Connected',
        tone: 'ok',
        startable: true,
        ...(i === 0 ? { detail: 'The conversation is a T3 Code thread, which you can open there too.' } : {}),
      }),
    )
  return [...own, ...t3]
}

/** What is in the way where the person has no agent app that can do what they came for, and what is said of it. */
export interface NoApp {
  /** What puts it right: connecting an app that was found, what each app that was found says is in its way, or installing one. */
  way: 'connect' | 'held' | 'install'
  /** The apps to connect, by name. */
  names: string[]
  /** The sentences for it, one for each thing that is in the way, in which what is between backticks is a command. */
  said: string[]
  /** Whether `it setup` is to be run once the person has done what is said, since it is what looks for the apps again. */
  setup: boolean
}
/**
 * What is said where no agent app can be asked for anything, by what these machines say of the
 * apps found there. Every place that says it goes by this, so that an app is offered to be
 * connected only where it can be, and one that is too old is never said not to have been found.
 * `standing` is what a place goes by: how each app is connected, or whether it can be started.
 */
export function noAppSaid(machines: readonly MachineRow[], standing: (m: MachineRow) => AppChoice[]): NoApp {
  const found = machines.flatMap((m) => standing(m).map((a) => ({ ...a, on: m.name })))
  // More than one machine is not named one by one: which app is on which is what the page of them says
  const where = (names: string[]) => (new Set(names).size === 1 ? names[0]! : 'your machines')
  const off = found.filter((a) => a.fix?.kind === 'connect')
  const names = [...new Set(off.map((a) => a.name))]
  if (off.length) return { way: 'connect', names, said: [appsNotConnected(names, where(off.map((a) => a.on)))], setup: false }
  const held = found.filter((a) => !a.startable && a.detail)
  const said = [...new Set(held.map((a) => a.detail!))]
  // OpenClaw is not an app that is looked for: where it is all there is, none that is was found
  if (held.some((a) => a.harness !== 'openclaw')) return { way: 'held', names, said, setup: held.some((a) => a.word === 'Version too old') }
  return { way: 'install', names, said: [...said, noAppFound(where(machines.map((m) => m.name)))], setup: true }
}

export const choiceId = (harness: string, via: string | null): string => (via ? `${via}:${harness}` : harness)

/** The mode a start is made in where the person chose none here: the one chosen for the app on that machine, or the app's own default. */
export function defaultMode(harness: string, m: MachineRow | null): string | null {
  const modes = startModes(harness)
  if (!modes.length) return null
  const kept = wakeModeOf(m?.wakeModes, harness)
  return modes.some((c) => c.id === kept) ? kept : (WAKE_MODES[harness as keyof typeof WAKE_MODES]?.default ?? modes[0]!.id)
}

/** A folder's last part, and the rest of its path made short: "it-site" and "~/code"; "it" and "C:\…\code". */
export function shortPath(path: string): { name: string; rest: string } {
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/'
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  const name = parts.pop() || path
  if (parts.length === 0) return { name, rest: '' }
  if (parts.length <= 2) return { name, rest: parts.join(sep) || sep }
  return { name, rest: `${parts[0]}${sep}…${sep}${parts.at(-1)}` }
}

/** The folders a machine's conversations ran in, newest first, that match what is typed by name or path. */
export function folderChoices(m: MachineRow | null, typed: string): { path: string; name: string; at: number }[] {
  const q = typed.trim().toLowerCase()
  return (m?.folders ?? [])
    .map((f) => ({ path: f.path, name: f.name || shortPath(f.path).name, at: f.at }))
    .filter((f) => !q || f.path.toLowerCase().includes(q) || f.name.toLowerCase().includes(q))
}

/**
 * Whether what is typed in the folder's menu is a path of its own, to be offered as the folder to
 * use: a whole path as a machine of that system takes one (`wholePath` in the command), or one from
 * the home folder. On Windows that is from a drive or a share, since one that begins with a stroke
 * alone is on whichever drive is current; elsewhere from `/`. Where the system is not known, either.
 */
export function looksLikePath(typed: string, system?: string | null): boolean {
  const t = typed.trim()
  const windows = /^(~(?:$|[\\/])|[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(t)
  const posix = /^(~(?:$|\/)|\/)/.test(t)
  return system === 'win32' ? windows : system ? posix : windows || posix
}

/** A whole path as a machine of that system writes one, for the person to follow: what they typed, where it is a path from nowhere in particular, put under a home folder. */
export function wholePathLike(typed: string, system?: string | null): string {
  const t = typed.trim().replace(/^\.[\\/]/, '')
  const rest = t && !/[:~]/.test(t) && !/^[\\/]/.test(t) ? t.replace(/[\\/]+$/, '') : 'projects'
  if (system === 'win32') return `C:\\Users\\you\\${rest.replace(/\//g, '\\')}`
  const posix = rest.replace(/\\/g, '/')
  return system === 'darwin' ? `/Users/you/${posix}` : system ? `/home/you/${posix}` : `~/${posix}`
}

// ---------- the model and the effort ----------

/**
 * What a start of this app may choose of a model and an effort on this machine, as the backend gives
 * it with the machine, keyed as its starts are (`startRoute`), or null where it may choose neither.
 * A model may take only some of the efforts (`effortsFor`).
 */
export function modelsOffered(m: MachineRow | null, harness: string, via: string | null): StartModelOffer | null {
  const offered = m?.startModels?.[startRoute(harness, via)]
  if (!offered) return null
  const models = Array.isArray(offered.models)
    ? offered.models
        .filter((x) => x && typeof x.id === 'string' && typeof x.label === 'string')
        .map((x) => ({
          id: x.id,
          label: x.label,
          ...(Array.isArray(x.efforts) ? { efforts: x.efforts.filter((e): e is string => typeof e === 'string') } : {}),
          ...(typeof x.full === 'string' ? { full: x.full } : {}),
          ...(typeof x.from === 'string' ? { from: x.from } : {}),
        }))
    : []
  const efforts = Array.isArray(offered.efforts) ? offered.efforts.filter((x): x is string => typeof x === 'string') : []
  const why = MODELS_WHY.find((w) => w === offered.why)
  const more = typeof offered.more === 'number' && offered.more > 0 ? offered.more : 0
  return models.length || efforts.length || why || more ? { models, efforts, ...(why ? { why } : {}), ...(more ? { more } : {}) } : null
}

/** The efforts a start may choose with this model: the model's own where it has a list, else the app's, where its command takes one with no model named. */
export const effortsFor = (offered: StartModelOffer | null, model: StartModel | null, harness: string): string[] =>
  model?.efforts ?? (model || !(EFFORT_WITH_MODEL as readonly string[]).includes(harness) ? offered?.efforts : undefined) ?? []

const EFFORTS: Record<string, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
/** An effort as a person reads it: the app's own word, written out. */
export const effortLabel = (id: string): string => EFFORTS[id] ?? id.charAt(0).toUpperCase() + id.slice(1)

/**
 * A model's name made short for the composer's control, where the app's mark already stands beside
 * it: "Opus 5.5" for "Claude Opus 5.5" in Claude Code. An app that has everybody's models gives
 * each by its whole name, which says whose it is.
 */
export const modelShort = (label: string, harness: string): string => (harness === 'claude-code' ? label.replace(/^Claude /, '') : label)

// ---------- what this browser remembers ----------

/** Where this browser keeps the choices. */
export const CHOICES = 'it.start.choices'

/** The choices the person last made here: the machine, the app on each machine, the folder on each machine, the mode of each app, and the model and effort of each way of starting one. */
export interface Remembered {
  machine?: string
  app?: Record<string, string>
  folder?: Record<string, string>
  mode?: Record<string, string>
  model?: Record<string, string>
  effort?: Record<string, string>
}
/**
 * The choices that something half written in the composer is held to: those it showed as its first
 * word or file came, and what has been chosen in it since. They are kept with the draft, and go with it.
 */
export interface Held {
  choices: Remembered
  /** The name of the machine it is held to, to say it by where that is no longer one of the person's. */
  machine: string
  /** The screen it is to be shown on, or nothing for the one the composer is on. */
  show: string | null
  /** Of what a failed start brought, whose app, machine or folder it is for and what this browser remembers there: a choice made here since goes back to that. */
  under?: Partial<Record<'folder' | 'mode' | 'model' | 'effort', { of: string; was?: string }>>
}
export function remembered(store: Pick<Storage, 'getItem'> | null = safeStore()): Remembered {
  try {
    const kept = JSON.parse(store?.getItem(CHOICES) ?? '{}') as unknown
    return kept && typeof kept === 'object' ? (kept as Remembered) : {}
  } catch {
    return {}
  }
}
export function remember(change: (r: Remembered) => Remembered, store: Pick<Storage, 'getItem' | 'setItem'> | null = safeStore()): void {
  try {
    store?.setItem(CHOICES, JSON.stringify(change(remembered(store))))
  } catch {
    // A browser that keeps nothing starts from the defaults each time
  }
}
function safeStore(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/**
 * Where a start begins: the machine chosen last if it is still there, or else the one It
 * runs on, or else the first; on it the app chosen last there if a start can still be made in it,
 * or the first that can; the folder chosen last on that machine, or its newest; and the mode
 * chosen last for that app, or the machine's default for it.
 */
export function startingChoices(
  machines: readonly MachineRow[],
  kept: Remembered,
  now: number,
): { machine: MachineRow | null; app: AppChoice | null; folder: string; mode: string | null } {
  const online = machines.filter((m) => machineOnline(m, now))
  const machine =
    machines.find((m) => m.id === kept.machine) ??
    online.find((m) => appChoices(m).some((a) => a.startable)) ??
    machines.find((m) => m.runsIt) ??
    machines[0] ??
    null
  if (!machine) return { machine: null, app: null, folder: '', mode: null }
  const apps = appChoices(machine).filter((a) => a.startable)
  const app = apps.find((a) => choiceId(a.harness, a.via) === kept.app?.[machine.id]) ?? apps[0] ?? null
  const folder = kept.folder?.[machine.id] ?? machine.folders?.[0]?.path ?? ''
  const keptMode = app ? kept.mode?.[app.harness] : undefined
  const mode = app ? (keptMode && startModes(app.harness).some((c) => c.id === keptMode) ? keptMode : defaultMode(app.harness, machine)) : null
  return { machine, app, folder, mode }
}

/** A new id for a start, which the backend takes as the same start where it is sent again. */
export function newClientId(): string {
  return `start-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`
}
