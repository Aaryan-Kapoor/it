// What the home is made of, apart from how it is drawn: the person's workspaces as the backend
// lists them, how each stands by the clock now, what needs the person and what is at work, the
// words the headline and each row say, the groups the rail puts them in, what the start box may
// offer on each machine, how a refusal reads, and what this browser remembers of the choices the
// person made. Everything here is worked out from what the backend gave, and nothing from what an
// agent printed, which It never reads.
import {
  ALIVE,
  type StartFailure,
  startModes,
  startRoute,
  WAKE_MODES,
  type WakeModeChoice,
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
}

/** One display as `displays.list` gives it. */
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

/** What needs the person, the longest waiting first, and what is at work, the newest first. */
export function sortOut(seen: readonly Seen[]): { needs: Seen[]; working: Seen[]; rest: Seen[] } {
  const needs = seen.filter((s) => s.waiting !== null).sort((a, b) => waitingSince(a.w, a.waiting!) - waitingSince(b.w, b.waiting!))
  const working = seen.filter((s) => s.waiting === null && atWork(s.status)).sort((a, b) => b.w.createdAt - a.w.createdAt)
  const rest = seen.filter((s) => s.waiting === null && !atWork(s.status))
  return { needs, working, rest }
}

// ---------- words ----------

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
/** A count as a word at the start of a sentence, up to ten, and in figures after that. */
export const countWord = (n: number): string => WORDS[n] ?? String(n)

/** The sentence at the top of the home: what is at work and what needs the person, in that order. */
export function headline(atWorkCount: number, needsCount: number, firstVisit: boolean): { lead: string; tail: string | null; tone: 'wait' | 'muted' } {
  if (firstVisit) return { lead: 'Connect an agent app, and start it from here.', tail: null, tone: 'muted' }
  const lead = atWorkCount > 0 ? `${countWord(atWorkCount)} at work.` : 'Nothing is running.'
  if (needsCount > 0) return { lead, tail: `${countWord(needsCount)} need${needsCount === 1 ? 's' : ''} you.`, tone: 'wait' }
  return { lead, tail: atWorkCount > 0 ? 'Nothing needs you.' : 'What should we make?', tone: 'muted' }
}

/** How long ago, as short as a row has room for: "4 min", "2 h", "yesterday", "3 days". */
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

/** How long ago, as a picker says it: "just now", "4 min ago", "yesterday", "3 days ago". */
export function whenAgo(at: number, now: number): string {
  const short = shortAge(at, now)
  if (short === 'now') return 'just now'
  if (short === 'yesterday' || !/\d/.test(short)) return short
  return /min|h|days|wk$/.test(short) ? `${short} ago` : short
}

/** A running clock: "0:14", "6:15", "1:02:03". */
export function clock(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

/** The line under a workspace's title in the rail, and the state its dot shows. */
export function railLine(s: Seen): { state: 'needs' | 'working' | 'starting' | 'failed' | 'stopped' | 'idle'; text: string } {
  const app = appName(s.w.harness, s.w.via)
  if (s.waiting === 'failed') return { state: 'failed', text: 'Could not start' }
  if (s.waiting === 'ask') return { state: 'needs', text: s.w.ask!.question }
  if (s.waiting === 'page') return { state: 'needs', text: s.w.said?.text ?? `${app} is waiting on its page` }
  if (s.waiting === 'said') return { state: 'needs', text: s.w.said?.text ?? `${app} is waiting for you` }
  if (s.status === 'waiting') return { state: 'starting', text: `Waiting for ${s.w.machine.name ?? 'its machine'} to start ${app}` }
  if (s.status === 'starting') return { state: 'starting', text: s.w.doing?.text ?? `Starting ${app}` }
  if (s.status === 'working') return { state: 'working', text: s.w.doing?.text ?? `${app} is working` }
  if (s.status === 'stopped') return { state: 'stopped', text: `Stopped · ${app}` }
  return { state: 'idle', text: `${app} · ${s.w.folder}` }
}

/** Each way a start fails, in It's words: what happened, and what the person can do. */
export function failureWords(code: StartFailure | null, app: string, machine: string): { headline: string; todo: string } {
  switch (code) {
    case 'exited':
      return {
        headline: `${app} stopped soon after it started, before it said anything.`,
        todo: `Run ${app} in a terminal on ${machine} to see what it says, then try again.`,
      }
    case 'not_found':
      return { headline: `${app} is not on ${machine} any more.`, todo: 'Open Machines, or start it with another app.' }
    case 'too_old':
      return { headline: `${app} on ${machine} is older than It can start.`, todo: `Update ${app} there, then try again.` }
    case 'folder_gone':
      return { headline: `The folder is not on ${machine}, or is not a folder.`, todo: 'Choose another folder, then try again.' }
    case 'too_long':
      return {
        headline: `What you asked is longer than ${app} can be given at its start.`,
        todo: 'Say it in fewer words, and send the rest once it has started.',
      }
    case 'unsupported':
    case 'invalid':
      return { headline: `It on ${machine} cannot start ${app} this way.`, todo: `Update It on ${machine}, or start it with another app.` }
    case 't3_unreachable':
      return { headline: `T3 Code’s server could not be reached on ${machine}.`, todo: 'Open T3 Code there, then try again.' }
    case 't3_no_project':
      return {
        headline: `T3 Code has no project for that folder on ${machine}, and could not make one.`,
        todo: 'Add the folder as a project in T3 Code, then try again.',
      }
    case 't3_no_model':
      return { headline: `T3 Code has no model for ${app} on ${machine}.`, todo: `Choose a model for ${app} in T3 Code, then try again.` }
    case 't3_mode':
      return { headline: `T3 Code would not run the thread in that mode.`, todo: 'Start it in another mode.' }
    case 'timed_out':
      return { headline: `${app} ran for longer than a start may, and It stopped it.`, todo: 'Try again, or ask for something smaller.' }
    case 'never_joined':
      return {
        headline: `${app} finished, and never said which conversation it was in.`,
        todo: 'It may not have It’s skill there. Try again, or start it in its own window.',
      }
    case 'machine_gone':
      return { headline: `${machine} was removed from It.`, todo: 'Start it on another machine.' }
    default:
      return { headline: `${app} could not start, and It does not know why.`, todo: 'Try again.' }
  }
}

/** A refusal from `workspaces.start`, in the sentence the start box says. */
export function startRefusal(
  said: { code: string; message?: string; notConnected?: unknown; cannotStart?: unknown; off?: unknown; paused?: unknown; retryAfterMs?: unknown },
  app: string,
  machine: string,
): string {
  if (said.code === 'invalid' && said.notConnected)
    return `${app} is not connected to It on ${machine} any more. Choose another app, or connect it under Machines.`
  if (said.code === 'invalid' && said.cannotStart) return `It on ${machine} is too old to start ${app} from here. Update It there, or choose another machine.`
  if (said.code === 'unavailable' && said.paused) return `${machine} hands nothing to an agent for now. Update It there, or choose another machine.`
  if (said.code === 'unavailable') return `${machine} is off. Start It there, or choose another machine.`
  if (said.code === 'rate_limited') return 'Starts came too fast. Try again in a moment.'
  if (said.code === 'forbidden') return 'Only a browser paired as yours can start an agent.'
  if (said.code === 'not_found') return `${machine} is not one of your machines any more. Choose another.`
  return said.message || 'That did not start. Try again in a moment.'
}

// ---------- the rail ----------

export type Grouping = 'day' | 'folder'
/** How the rail groups workspaces where the person has not chosen: by day, and by folder once there are more than twenty. */
export const groupingFor = (count: number, chosen: string | null): Grouping =>
  chosen === 'day' || chosen === 'folder' ? chosen : count > 20 ? 'folder' : 'day'

/** The rail by day: what the person pinned, what is going on now, and then what was last active today, yesterday and before. */
export function byDay(seen: readonly Seen[], now: number): { name: string; rows: Seen[] }[] {
  const startOf = (t: number) => new Date(t).setHours(0, 0, 0, 0)
  const today = startOf(now)
  const yesterday = today - 86_400_000
  const live = (s: Seen) => s.waiting !== null || atWork(s.status)
  const order = (a: Seen, b: Seen) => b.w.updatedAt - a.w.updatedAt
  const pinned = seen.filter((s) => s.w.pinned)
  const rest = seen.filter((s) => !s.w.pinned)
  const groups = [
    { name: 'Pinned', rows: pinned },
    { name: 'Now', rows: rest.filter(live) },
    { name: 'Today', rows: rest.filter((s) => !live(s) && s.w.updatedAt >= today) },
    { name: 'Yesterday', rows: rest.filter((s) => !live(s) && s.w.updatedAt < today && s.w.updatedAt >= yesterday) },
    { name: 'Earlier', rows: rest.filter((s) => !live(s) && s.w.updatedAt < yesterday) },
  ]
  return groups.map((g) => ({ ...g, rows: [...g.rows].sort(order) })).filter((g) => g.rows.length > 0)
}

/** The rail by folder: one group for each folder on each machine, the largest first, with how many of its workspaces are going on now. */
export function byFolder(seen: readonly Seen[]): { id: string; folder: string; machine: string; rows: Seen[]; live: number }[] {
  const groups = new Map<string, { id: string; folder: string; machine: string; rows: Seen[]; live: number }>()
  for (const s of seen) {
    const id = `${s.w.machine.id}:${s.w.folder}`
    const g = groups.get(id) ?? { id, folder: s.w.folder, machine: s.w.machine.name ?? '', rows: [], live: 0 }
    g.rows.push(s)
    if (s.waiting !== null || atWork(s.status)) g.live++
    groups.set(id, g)
  }
  return [...groups.values()]
    .map((g) => ({ ...g, rows: g.rows.sort((a, b) => b.w.updatedAt - a.w.updatedAt) }))
    .sort((a, b) => b.live - a.live || b.rows.length - a.rows.length || a.folder.localeCompare(b.folder))
}

/** Whether a workspace is one the rail's filter asks for: by its name, its folder, its app or its machine. */
export function railMatches(w: WorkspaceRow, typed: string): boolean {
  const q = typed.trim().toLowerCase()
  if (!q) return true
  return [w.title, w.folder, appName(w.harness, w.via), w.machine.name ?? ''].some((t) => t.toLowerCase().includes(q))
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

/** The modes a start of this app may be made in, each with whether It works best in it and whether it is the machine's own default for the app. */
export function modeChoices(harness: string, m: MachineRow | null): (WakeModeChoice & { mine: boolean })[] {
  const kept = wakeModeOf(m?.wakeModes, harness)
  return startModes(harness).map((c) => ({ ...c, mine: c.id === kept }))
}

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

/** What Tab makes of a path being typed: the next part of it, from the machine's own folders that begin with it. */
export function completePath(typed: string, folders: readonly { path: string }[]): string {
  const starting = folders.map((f) => f.path).filter((p) => p.length > typed.length && p.toLowerCase().startsWith(typed.toLowerCase()))
  if (!starting.length) return typed
  // As far as all of them agree, and at least to the end of the next part
  let common = starting[0]!
  for (const p of starting) while (!p.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1)
  if (common.length > typed.length) return common
  const first = starting[0]!
  const next = first.slice(typed.length).search(/[\\/]/)
  return next < 0 ? first : first.slice(0, typed.length + next + 1)
}

/** Whether what is typed in the folder picker is a path of its own, to be offered as the folder to use. */
export const looksLikePath = (typed: string): boolean => /^(~|\/|[A-Za-z]:[\\/]|\\\\)/.test(typed.trim())

// ---------- what this browser remembers ----------

const CHOICES = 'it.start.choices'
const ASKED = 'it.start.asked'
/** How many of what was asked before this browser keeps. */
export const ASKED_KEPT = 30

/** The choices the person last made here: the machine, the app on each machine, the folder on each machine, and the mode of each app. */
export interface Remembered {
  machine?: string
  app?: Record<string, string>
  folder?: Record<string, string>
  mode?: Record<string, string>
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
/** What was asked before in this browser, newest first. */
export function askedBefore(store: Pick<Storage, 'getItem'> | null = safeStore()): string[] {
  try {
    const kept = JSON.parse(store?.getItem(ASKED) ?? '[]') as unknown
    return Array.isArray(kept) ? kept.filter((t): t is string => typeof t === 'string').slice(0, ASKED_KEPT) : []
  } catch {
    return []
  }
}
export function noteAsked(text: string, store: Pick<Storage, 'getItem' | 'setItem'> | null = safeStore()): void {
  const t = text.trim()
  if (!t) return
  try {
    store?.setItem(ASKED, JSON.stringify([t, ...askedBefore(store).filter((x) => x !== t)].slice(0, ASKED_KEPT)))
  } catch {}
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

/** Which device a display is drawn as, from the size of its window as it last said it: a display that has never said is drawn as a desktop. Its name is never read for this. */
export function deviceOf(d: Pick<DisplayRow, 'viewport' | 'kind'>): 'phone' | 'tablet' | 'tv' | 'desktop' {
  if (d.kind !== undefined) return d.kind === 'computer' || d.kind === null ? 'desktop' : d.kind
  const v = d.viewport
  if (!v || v.width <= 0 || v.height <= 0) return 'desktop'
  if (v.width < 600) return 'phone'
  if (v.width <= 1100) return 'tablet'
  if (v.width >= 1700 && Math.abs(v.width / v.height - 16 / 9) < 0.12) return 'tv'
  return 'desktop'
}
