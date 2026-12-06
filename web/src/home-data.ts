// What the home is made of, apart from how it is drawn: the person's workspaces as the backend
// lists them, how each stands by the clock now, the order of the one list and what each row says,
// what the start box may offer on each machine (its apps, models, efforts, modes and folders), how
// a refusal reads, and what this browser remembers of the choices the person made. Everything here
// is worked out from what the backend gave, and nothing from what an agent printed, which It never
// reads.
import {
  ALIVE,
  type StartFailure,
  type StartModel,
  type StartModelOffer,
  type StartModels,
  startModes,
  startRoute,
  WAKE_MODES,
  type WorkspaceFacts,
  type WorkspaceStatus,
  wakeModeOf,
  workspaceStatus,
} from '@it/protocol'
import { appChoiceName, appName } from './appmark'

// ---------- what the backend gives ----------

/** A question an agent asked of the person for its workspace, with the answers it offers, where it has no place on a page. */
export interface Ask {
  id: string
  question: string
  detail: string | null
  code: string | null
  options: { value: string; label: string; primary?: boolean }[]
  at: number
}

/** One workspace as `workspaces.list` gives it. */
export interface WorkspaceRow {
  key: string
  title: string
  harness: string
  via: string | null
  machine: { id: string; name: string | null }
  folder: string
  status: WorkspaceStatus
  failure: StartFailure | null
  stopping: boolean
  facts?: WorkspaceFacts
  said: { text: string; at: number } | null
  doing: { text: string; at: number } | null
  asking: boolean
  face: { slug: string; title: string; version: number } | null
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  /** A question with its answers, where the backend gives one. */
  ask?: Ask | null
  /** The mode it was started in, where the backend gives it. */
  mode?: string | null
  /** What it waits on the person for, as the backend judges it: a question, its page, or words with no page. */
  waitsOn?: 'ask' | 'page' | 'words' | null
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

/** One machine as `machines.list` gives it, as far as the home reads it. */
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

/** One display as `displays.list` gives it, as far as the switcher reads it. */
export interface DisplayRow {
  id: string
  name: string
  lastSeenAt: number
  paired?: boolean
  lockedTo: { id: string; slug: string; title: string } | null
  /** What it shows now, and how large its window is, where the backend gives them. */
  showing?: { slug: string; title: string; workspace?: string | null } | null
  viewport?: { width: number; height: number } | null
  /** The device its window makes it, whether it is this browser, and until when it is taken to be open, where the backend gives them. */
  kind?: 'phone' | 'tablet' | 'tv' | 'computer' | null
  here?: boolean
  awakeUntil?: number | null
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
/** A screen as the home draws it, from `displays.screens`. */
export const screenOf = (s: ScreenRow): DisplayRow => ({
  id: s.id,
  name: s.name,
  lastSeenAt: s.lastSeenAt,
  paired: s.paired,
  lockedTo: s.lockedTo ? { id: s.lockedTo.slug, slug: s.lockedTo.slug, title: s.lockedTo.title } : null,
  showing: s.shows,
  viewport: s.viewport,
  kind: s.kind,
  here: s.here,
  awakeUntil: s.awakeUntil,
})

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
export function standing(w: WorkspaceRow, now: number): { status: WorkspaceStatus; failure: StartFailure | null; stopping: boolean } {
  if (!w.facts) return { status: w.status, failure: w.failure, stopping: w.stopping }
  return workspaceStatus(w.facts, now)
}

export const atWork = (status: WorkspaceStatus): boolean => status === 'working' || status === 'starting' || status === 'waiting'

/**
 * What a workspace waits on the person for, where it does: a question with its answers that has
 * no place on a page (`ask`), a choice its page carries (`page`), something its agent said and
 * has had no answer to (`said`), or a start that failed (`failed`). One answer has one place: a
 * workspace whose page carries the choice is only pointed to.
 */
export type Waiting = 'ask' | 'page' | 'said' | 'failed'
export function waitingOf(w: WorkspaceRow, status: WorkspaceStatus): Waiting | null {
  if (status === 'failed') return 'failed'
  // A question is open until it is answered or withdrawn, whatever the agent does meanwhile
  if (w.ask && w.ask.options.length > 0) return 'ask'
  if (w.waitsOn !== undefined) return w.waitsOn === 'page' && status === 'idle' ? 'page' : w.waitsOn === 'words' && status === 'idle' ? 'said' : null
  if (!w.asking || status !== 'idle') return null
  return w.face ? 'page' : 'said'
}

/** Since when a workspace has waited on the person, for "waited 4 min" and to put the longest waiting first. */
export function waitingSince(w: WorkspaceRow, waiting: Waiting): number {
  if (waiting === 'failed') return w.milestones?.ended?.at ?? w.facts?.ended?.at ?? w.updatedAt
  if (waiting === 'ask') return w.ask?.at ?? w.updatedAt
  return w.said?.at ?? w.updatedAt
}

/** When a workspace's agent began what it is doing now, for the clock beside it. */
export function runningSince(w: WorkspaceRow): number {
  const f = w.facts
  const turn = f?.turn && f.turn.endedAt === null ? f.turn.since : null
  return turn ?? f?.run?.since ?? w.createdAt
}

export interface Seen {
  w: WorkspaceRow
  status: WorkspaceStatus
  failure: StartFailure | null
  stopping: boolean
  waiting: Waiting | null
}
/** Every workspace with how it stands now. */
export const seeAll = (list: readonly WorkspaceRow[], now: number): Seen[] =>
  list.map((w) => {
    const s = standing(w, now)
    return { w, ...s, waiting: waitingOf(w, s.status) }
  })

// ---------- the one list ----------

/** A length of time as short as the list's column of times has room for, in one form everywhere: "16s", "11m", "3h", "2d". */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86_400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86_400)}d`
}

/** A length of time in words, for the sentence a row says when the pointer rests on it: "11 minutes", "a day". */
export function spell(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const [n, word] =
    s < 60 ? [s, 'second'] : s < 3600 ? [Math.floor(s / 60), 'minute'] : s < 86_400 ? [Math.floor(s / 3600), 'hour'] : [Math.floor(s / 86_400), 'day']
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/**
 * How a row draws its workspace's state, in the one way each state is drawn on the home and in the
 * switcher: a failed start and what needs the person in words of their colour, a running one as a
 * green dot alone, a stopped one in grey, and a finished one by its time only. `since` is when it
 * came into the state it shows, which its time counts from, and `rank` is its part of the list.
 */
export interface RowState {
  tone: 'red' | 'amber' | 'live' | 'off' | 'rest'
  word: string | null
  since: number
  rank: 0 | 1 | 2
}
export function rowState(s: Seen): RowState {
  if (s.waiting === 'failed') return { tone: 'red', word: 'Could not start', since: waitingSince(s.w, 'failed'), rank: 0 }
  if (s.waiting) return { tone: 'amber', word: 'Needs you', since: waitingSince(s.w, s.waiting), rank: 0 }
  if (atWork(s.status)) return { tone: 'live', word: null, since: runningSince(s.w), rank: 1 }
  if (s.status === 'stopped') return { tone: 'off', word: 'Stopped', since: s.w.updatedAt, rank: 2 }
  return { tone: 'rest', word: null, since: s.w.updatedAt, rank: 2 }
}

/** The sentence a row says of its state when the pointer rests on it. */
export function stateSaid(s: Seen, now: number): string {
  const r = rowState(s)
  const long = spell(now - r.since)
  if (r.tone === 'red') return `Could not start, ${long} ago`
  if (r.tone === 'amber') return `Has waited for you ${long}`
  if (r.tone === 'live') return s.status === 'working' ? `Has worked for ${long}` : `Starting, for ${long}`
  if (r.tone === 'off') return `Stopped ${long} ago`
  return `Finished ${long} ago`
}

/**
 * The one list, in its order: what needs the person first, a start that failed before the rest
 * and then the longest waiting; then what is at work, the newest first; then everything else, what
 * the person pinned first and then the most lately active.
 */
export function ordered(seen: readonly Seen[]): { s: Seen; r: RowState }[] {
  return seen
    .map((s) => ({ s, r: rowState(s) }))
    .sort((a, b) => {
      if (a.r.rank !== b.r.rank) return a.r.rank - b.r.rank
      if (a.r.rank === 0) return Number(b.r.tone === 'red') - Number(a.r.tone === 'red') || a.r.since - b.r.since
      if (a.r.rank === 1) return b.r.since - a.r.since
      return Number(b.s.w.pinned === true) - Number(a.s.w.pinned === true) || b.s.w.updatedAt - a.s.w.updatedAt
    })
}

/** The label over a title: the folder, and the machine only where it is not the one It runs on. */
export const contextOf = (w: Pick<WorkspaceRow, 'folder' | 'machine'>, home: string | null): { folder: string; machine: string | null } => ({
  folder: w.folder,
  machine: w.machine.id === home ? null : (w.machine.name ?? null),
})

/** What a machine's agent app has gone wrong with, as a few words after its name, where it needs the person. */
const TROUBLE: Record<string, string> = {
  needs_approval: 'needs your approval',
  too_old: 'is too old to connect',
  error: 'could not connect',
  disabled: 'is turned off',
}

/** The agent apps that need a look, on the machines that are on: the sidebar's one line about them, and what it says when the pointer rests on it. */
export function troubleOf(machines: readonly MachineRow[], now: number): { line: string; tip: string; byMachine: Map<string, number> } | null {
  const names: string[] = []
  const said: string[] = []
  const byMachine = new Map<string, number>()
  for (const m of machines) {
    if (!machineOnline(m, now)) continue
    const bad = m.harnesses.filter((h) => m.wanted.includes(h.id) && TROUBLE[h.addon])
    if (!bad.length) continue
    byMachine.set(m.id, bad.length)
    for (const h of bad) if (!names.includes(appName(h.id))) names.push(appName(h.id))
    said.push(`On ${m.name}, ${andList(bad.map((h) => `${appName(h.id)} ${TROUBLE[h.addon]}`))}.`)
  }
  if (!names.length) return null
  return {
    line: `${andList(names)} need${names.length === 1 ? 's' : ''} a look`,
    tip: `${said.join(' ')}\nOpen Machines to see to ${names.length === 1 ? 'it' : 'them'}.`,
    byMachine,
  }
}

/** How long ago, as short as a line has room for: "4 min", "2 h", "yesterday", "3 days". */
export function shortAge(at: number, now: number): string {
  const s = Math.max(0, (now - at) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)} min`
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0)
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  if (days <= 0) return `${Math.floor(s / 3600)} h`
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days`
  if (days < 28) return `${Math.floor(days / 7)} wk`
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** How long ago, in a sentence: "just now", "4 min ago", "yesterday", "3 days ago". */
export function whenAgo(at: number, now: number): string {
  const short = shortAge(at, now)
  if (short === 'now') return 'just now'
  if (short === 'yesterday' || !/\d/.test(short)) return short
  return /min|h|days|wk$/.test(short) ? `${short} ago` : short
}

/** A system as a person calls it. */
export const systemName = (s: string | null | undefined): string =>
  s ? (({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' } as Record<string, string>)[s] ?? s) : ''

/** Words joined as a sentence joins them: "a", "a and b", "a, b and c". */
export const andList = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''))

/** A refusal from `workspaces.start`, in the sentence the start box says. */
export function startRefusal(
  said: {
    code: string
    message?: string
    notConnected?: unknown
    cannotStart?: unknown
    off?: unknown
    paused?: unknown
    retryAfterMs?: unknown
    filesGone?: unknown
  },
  app: string,
  machine: string,
): string {
  if (said.code === 'invalid' && said.notConnected)
    return `${app} is not connected to It on ${machine} any more. Choose another app, or connect it under Machines.`
  if (said.code === 'invalid' && said.cannotStart) return `It on ${machine} is too old to start ${app} from here. Update It there, or choose another machine.`
  if (said.code === 'unavailable' && said.paused) return `${machine} hands nothing to an agent for now. Update It there, or choose another machine.`
  if (said.code === 'unavailable' && said.off) return `${machine} is off. Start It there, or choose another machine.`
  if (said.code === 'conflict' && said.filesGone) return 'The files sent with this start are not kept any more. Attach them again, and start it again.'
  if (said.code === 'unavailable')
    return 'It could not be reached for long enough to finish the start. Press Start again, and it goes on from where it stopped.'
  if (said.code === 'rate_limited') return 'Starts came too fast. Try again in a moment.'
  if (said.code === 'forbidden') return 'Only a browser paired as yours can start an agent.'
  if (said.code === 'not_found') return `${machine} is not one of your machines any more. Choose another.`
  return said.message || 'That did not start. Try again in a moment.'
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

// ---------- the quick switcher ----------

/** Where typed letters are found in a name: a score, higher for a better match, and the stretches to underline. Null where they are not. */
export function matchText(text: string, typed: string): { score: number; marks: [number, number][] } | null {
  const q = typed.trim().toLowerCase()
  if (!q) return { score: 1, marks: [] }
  const t = text.toLowerCase()
  const at = t.indexOf(q)
  if (at >= 0) {
    const wordStart = at === 0 || /[\s\-_./:]/.test(t[at - 1] ?? '')
    return { score: at === 0 ? 100 : wordStart ? 80 : 60, marks: [[at, at + q.length]] }
  }
  // Each letter in turn, as the start of a word where it can be: "rln" finds "Release notes"
  const marks: [number, number][] = []
  let from = 0
  for (const c of q) {
    if (c === ' ') continue
    const i = t.indexOf(c, from)
    if (i < 0) return null
    const last = marks.at(-1)
    if (last && last[1] === i) last[1] = i + 1
    else marks.push([i, i + 1])
    from = i + 1
  }
  return { score: 20 - Math.min(15, marks.length), marks }
}

export interface Found<T> {
  item: T
  marks: [number, number][]
  score: number
}
/** What of a list matches what was typed, by its name and then by its other words, best first. */
export function findIn<T>(items: readonly T[], typed: string, name: (t: T) => string, also: (t: T) => string[] = () => [], most = 6): Found<T>[] {
  const out: Found<T>[] = []
  for (const item of items) {
    const m = matchText(name(item), typed)
    if (m) {
      out.push({ item, marks: m.marks, score: m.score })
      continue
    }
    const q = typed.trim().toLowerCase()
    if (q && also(item).some((a) => a.toLowerCase().includes(q))) out.push({ item, marks: [], score: 10 })
  }
  // A stable sort keeps the list's own order, the most lately active first, among matches as good as each other
  return out.sort((a, b) => b.score - a.score).slice(0, most)
}

// ---------- what the start box offers ----------

/** Whether a machine is there to take a start now, as the backend judges it. */
export const machineOnline = (m: MachineRow, now: number): boolean => m.connectorVersion !== null && !m.off && !m.paused && now - m.lastSeenAt < ALIVE.onlineMs

/**
 * How one agent app stands on a machine, for the app picker and the machines panel: in the words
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

const isConnected = (m: MachineRow, h: AppOnMachine) => m.wanted.includes(h.id) && (h.addon === 'connected' || h.addon === 'needs_approval')

/** One app's standing on a machine, as the machines panel shows it. */
export function appStanding(m: MachineRow, h: AppOnMachine): AppChoice {
  const name = appName(h.id)
  const base = { harness: h.id, via: null, name, version: h.version }
  const wanted = m.wanted.includes(h.id)
  if (h.addon === 'too_old')
    return { ...base, word: 'Version too old', tone: 'bad', startable: false, detail: h.detail, fix: { kind: 'machines', label: `How to update ${name}` } }
  if (h.addon === 'unavailable') return { ...base, word: 'Not available yet', tone: 'off', startable: false, detail: h.detail }
  if (h.addon === 'error')
    return { ...base, word: 'Could not connect', tone: 'bad', startable: false, detail: h.detail, fix: { kind: 'machines', label: 'Open Machines' } }
  if (wanted && h.addon === 'disabled')
    return {
      ...base,
      word: 'Turned off',
      tone: 'off',
      startable: false,
      detail: `It’s add-on is turned off in ${name} on ${m.name}.`,
      fix: { kind: 'turnOn', label: 'Turn back on' },
    }
  if (wanted && h.addon === 'needs_approval')
    return { ...base, word: 'Needs your approval', tone: 'wait', startable: true, detail: h.detail ?? `${name} is waiting for your approval of It’s add-on.` }
  if (wanted && h.addon === 'connected') return { ...base, word: 'Connected', tone: 'ok', startable: true }
  if (wanted) return { ...base, word: 'Connecting…', tone: 'wait', startable: false }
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
      return { ...s, startable: false, word: s.startable ? 'Not started from It' : s.word, detail: 'OpenClaw runs in its gateway, and is not started from It.' }
    if (s.startable && !starts.includes(startRoute(h.id)))
      return {
        ...s,
        startable: false,
        word: 'Update It there',
        tone: 'wait',
        detail: `It on ${m.name} is too old to start ${s.name} from here.`,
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

export const choiceId = (harness: string, via: string | null): string => (via ? `${via}:${harness}` : harness)

/** Whether any machine has an app connected, which is what tells a first visit from the rest. */
export const anyConnected = (machines: readonly MachineRow[]): boolean => machines.some((m) => m.harnesses.some((h) => isConnected(m, h)))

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

/** Whether what is typed in the folder picker is a path of its own, to be offered as the folder to use. */
export const looksLikePath = (typed: string): boolean => /^(~|\/|[A-Za-z]:[\\/]|\\\\)/.test(typed.trim())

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
        }))
    : []
  const efforts = Array.isArray(offered.efforts) ? offered.efforts.filter((x): x is string => typeof x === 'string') : []
  return models.length || efforts.length ? { models, efforts } : null
}

/** The efforts a start may choose with this model: the model's own where it has a list, else the app's. */
export const effortsFor = (offered: StartModelOffer | null, model: StartModel | null): string[] => model?.efforts ?? offered?.efforts ?? []

const EFFORTS: Record<string, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
/** An effort as a person reads it: the app's own word, written out. */
export const effortLabel = (id: string): string => EFFORTS[id] ?? id.charAt(0).toUpperCase() + id.slice(1)

/** A model's name made short for the chip, where the app's own name already stands beside it: "Opus 5.5" for "Claude Opus 5.5". */
export const modelShort = (label: string): string => label.replace(/^Claude /, '')

// ---------- what this browser remembers ----------

const CHOICES = 'it.start.choices'

/** The choices the person last made here: the machine, the app on each machine, the folder on each machine, the mode of each app, and the model and effort of each way of starting one. */
export interface Remembered {
  machine?: string
  app?: Record<string, string>
  folder?: Record<string, string>
  mode?: Record<string, string>
  model?: Record<string, string>
  effort?: Record<string, string>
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
 * Where the start box begins: the machine chosen last if it is still there, or else the one It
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

// ---------- screens ----------

/** How long a display may go unheard from and still be taken to be open. A display says it is there every minute. */
export const AWAKE_MS = 150_000
export const awake = (d: DisplayRow, now: number): boolean =>
  d.awakeUntil !== undefined ? d.awakeUntil !== null && now < d.awakeUntil : now - d.lastSeenAt < AWAKE_MS
