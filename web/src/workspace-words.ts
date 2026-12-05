// What a workspace says of itself, worked out from what the backend gives: the words of its
// state, the steps It knows of its start, what became of each thing the person typed, why a
// start failed and what to do, the command that continues its conversation in a terminal, and
// what each screen may do with it. Nothing here draws anything, so that all of it can be tested.

import {
  ALIVE,
  type MessageFate,
  type StartFailure,
  startModeOf,
  startModes,
  type WorkspaceAsk,
  type WorkspaceFacts,
  type WorkspaceStatus,
  type WorkspaceWaitsOn,
  workspaceStatus,
} from '@it/protocol'
import { appChoiceName as appName } from './appmark'

/** A question the agent asked that has no place on its page, with its answers. */
export type Ask = WorkspaceAsk

/** When each step of a start first happened, and how its run ended, with the app's exit code. */
export interface Milestones {
  asked: number
  claimed: number | null
  began: number | null
  bound: number | null
  heard: number | null
  ended: { at: number; outcome: 'ok' | 'failed' | 'stopped'; failure: string | null; code: number | null } | null
}

/** What the view of a workspace goes by, as `workspaces.get` gives it. */
export interface Workspace {
  key: string
  title: string
  harness: string
  via: string | null
  machine: { id: string; name: string | null }
  folder: string
  folderPath: string
  mode: string | null
  status: WorkspaceStatus
  failure: StartFailure | null
  stopping: boolean
  facts: WorkspaceFacts
  said: { text: string; at: number } | null
  doing: { text: string; at: number } | null
  /** The agent's last lines of what it is doing, the oldest first. */
  doings: { text: string; at: number }[]
  asking: boolean
  waitsOn: WorkspaceWaitsOn | null
  ask: Ask | null
  pinned: boolean
  milestones: Milestones
  face: { slug: string; title: string; version: number } | null
  bound: boolean
  /** The agent app's own id for the conversation, which resumes it in a terminal. */
  conversation: string | null
  machineSeenAt: number | null
  machineGone: boolean
  messages: {
    id: string
    who: 'person' | 'agent'
    text: string
    at: number
    actionId: string | null
    fate: MessageFate | null
    handedAt: number | null
    answers: { ask: string; question: string; value: string } | null
  }[]
  turn: { since: number; endedAt: number | null } | null
  run: { since: number; stopping: boolean; identity: string } | null
  startedOn: string | null
  stoppedAt: number | null
  createdAt: number
  updatedAt: number
  archivedAt: number | null
}

/** The status as it stands now, by the clock of this browser: a machine that goes quiet says nothing of it, so it is worked out again as time passes. */
export const statusNow = (w: Pick<Workspace, 'facts'>, now: number) => workspaceStatus(w.facts, now)

/** Whether the workspace's machine has been heard from lately. */
export const machineOnline = (w: Pick<Workspace, 'machineSeenAt'>, now: number): boolean => w.machineSeenAt !== null && now - w.machineSeenAt < ALIVE.onlineMs

/** The name of the mode it was started in, as the app calls it, or null for an app that has none. */
export function modeLabel(harness: string, mode: string | null): string | null {
  const id = startModeOf(harness, mode)
  if (id === null) return null
  return startModes(harness).find((m) => m.id === id)?.label ?? id
}

/** A folder as a person reads it: the home folder of the person who runs It written as `~`. */
export function folderSaid(path: string): string {
  return path.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~')
}

/** A run's clock: minutes and seconds, and hours once there are any. */
export function clockOf(ms: number): string {
  const all = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(all / 3600)
  const m = Math.floor((all % 3600) / 60)
  const s = all % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

/** How long a step took, as the steps say it: tenths of a second under a minute, and minutes after. */
export function stepTime(ms: number): string {
  if (ms < 0) return ''
  if (ms < 60_000) return `${(Math.round(ms / 100) / 10).toFixed(1)} s`
  return clockOf(ms)
}

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
/** A count of seconds in words, as a sentence says it: "two seconds", "a second", "41 seconds". */
export function secondsSaid(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  if (s === 1) return 'a second'
  if (s < 60) return `${s <= 10 ? NUMBERS[s] : s} seconds`
  const m = Math.round(s / 60)
  return m === 1 ? 'a minute' : `${m <= 10 ? NUMBERS[m] : m} minutes`
}

/** Since when the agent's clock runs: the turn or run now going, or the start while it starts. */
export function clockSince(w: Workspace, status: WorkspaceStatus): number | null {
  if (status === 'working') return w.facts.turn && w.facts.turn.endedAt === null ? w.facts.turn.since : (w.facts.run?.since ?? w.createdAt)
  if (status === 'starting' || status === 'waiting') return w.createdAt
  return null
}

/** What the agent is doing, in a word, beside its name before the page: "is working", or "is starting" while it runs and has said nothing yet. */
export function stateWord(status: WorkspaceStatus, waitsForYou: boolean, spoken = true): string {
  if (waitsForYou) return 'is waiting for you'
  switch (status) {
    case 'waiting':
    case 'starting':
      return 'is starting'
    case 'working':
      return spoken ? 'is working' : 'is starting'
    case 'failed':
    case 'stopped':
      return 'stopped'
    default:
      return 'has finished its turn'
  }
}

/** The tone of a state's dot, in the one vocabulary the site uses for a workspace's state. */
export type Tone = 'working' | 'needs' | 'failed' | 'idle' | 'stopped'
export function toneOf(status: WorkspaceStatus, waitsForYou: boolean): Tone {
  if (waitsForYou) return 'needs'
  if (status === 'working' || status === 'starting' || status === 'waiting') return 'working'
  if (status === 'failed') return 'failed'
  if (status === 'stopped') return 'stopped'
  return 'idle'
}

/** Whether the agent waits for the person: on a question it asked, on its page, or on its words. Never while it works. */
export const waitsForYou = (w: Pick<Workspace, 'waitsOn'>, _status?: WorkspaceStatus): boolean => w.waitsOn !== null

/** One of the steps It knows of a start, as the conversation lists them before the agent has said anything. */
export interface Step {
  kind: 'done' | 'now' | 'bad' | 'wait'
  text: string
  /** How long after the start was asked for, where It knows. */
  at?: string
  /** For the step that is going on: since when its clock runs. */
  since?: number
}

/** Whether the agent has said anything through It: a line of what it is doing, words, or a message. */
export const hasSpoken = (w: Pick<Workspace, 'doing' | 'said' | 'messages' | 'milestones'>): boolean =>
  w.milestones.heard !== null || w.doing !== null || w.said !== null || w.messages.some((m) => m.who === 'agent')

/**
 * The steps It knows of the start, each with how long after the person asked it came: that the
 * machine took it, that the app's run began, and how it ended. Once the agent has said something
 * they fold into one line.
 */
export function stepsOf(w: Workspace, status: WorkspaceStatus, now: number): Step[] {
  const app = appName(w.harness, w.via)
  const machine = w.machine.name ?? 'its machine'
  const where = folderSaid(w.folderPath)
  const mode = modeLabel(w.harness, w.mode)
  const inMode = mode ? `, in ${mode}` : ''
  const m = w.milestones
  const after = (at: number | null) => (at !== null ? { at: stepTime(at - m.asked) } : {})
  const asked = w.via === 't3' ? `Asked ${machine} to open a T3 Code thread for ${appName(w.harness)}` : `Asked ${machine} to start ${app}`
  if (hasSpoken(w) && status !== 'failed') return [{ kind: 'done', text: `Started on ${machine} in ${where}${inMode}`, ...after(m.began) }]
  if (m.claimed === null && !m.ended && status !== 'stopped') {
    if (!machineOnline(w, now))
      return [
        {
          kind: 'wait',
          text: `${machine} is offline${w.machineSeenAt ? `, seen ${agoSaid(w.machineSeenAt, now)}` : ''}. The start waits until it is back`,
          since: m.asked,
        },
      ]
    return [{ kind: 'now', text: `Waiting for ${machine} to take the start`, since: m.asked }]
  }
  const steps: Step[] = [{ kind: 'done', text: asked, ...after(m.claimed) }]
  if (m.began !== null) steps.push({ kind: 'done', text: `${app} started in ${where}${inMode}`, ...after(m.began) })
  if (status === 'failed') {
    const ended = m.ended
    steps.push({
      kind: 'bad',
      text: failureStep(w.failure ?? 'unknown', app, machine, ended && m.began !== null ? ended.at - m.began : null, ended?.code ?? null),
      ...after(ended?.at ?? null),
    })
    return steps
  }
  if (status === 'stopped') {
    steps.push({ kind: 'bad', text: 'You stopped it before it said anything', ...after(w.stoppedAt) })
    return steps
  }
  if (m.began === null) steps.push({ kind: 'now', text: `Starting ${app} in ${where}`, since: m.claimed ?? m.asked })
  else steps.push({ kind: 'now', text: `Waiting for ${app} to say what it is doing`, since: m.began })
  return steps
}

/** How long ago something was, in a few words. */
export function agoSaid(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} days ago`
}

/** The line in the steps that says how a start failed. */
function failureStep(failure: StartFailure, app: string, machine: string, ranMs: number | null, code: number | null): string {
  const withCode = code !== null ? ` with code ${code}` : ''
  switch (failure) {
    case 'exited':
      return ranMs !== null && ranMs >= 0
        ? `${app} stopped${withCode} ${secondsSaid(ranMs)} later, before it said anything`
        : `${app} stopped${withCode} before it said anything`
    case 'not_found':
      return `${app} was not found on ${machine}`
    case 'too_old':
      return `${app} on ${machine} is too old for It to start`
    case 'folder_gone':
      return `That folder is not on ${machine}`
    case 'timed_out':
      return `${app} ran for longer than a start may, and It ended it`
    case 'never_joined':
      return `${app} finished without saying anything through It`
    case 'machine_gone':
      return `${machine} was removed from It`
    case 't3_unreachable':
      return `T3 Code could not be reached on ${machine}`
    case 't3_no_project':
      return 'T3 Code has no project for that folder'
    case 't3_no_model':
      return `T3 Code has no model for ${app}`
    case 't3_mode':
      return 'T3 Code would not run the thread in that mode'
    case 'unsupported':
      return `${machine} cannot start ${app} from It`
    case 'too_long':
      return 'What you asked is too long for the app’s command'
    case 'invalid':
      return `${machine} could not make that start`
    default:
      return `${app} could not start`
  }
}

/** What the person may do about a failure, besides typing to it. */
export type Remedy = 'retry' | 'other-app' | 'machines'

/** Why a start failed, in It's own words: a headline, what It knows in a sentence or two, and what may be done, the first of them the one to do. */
export interface FailureWords {
  headline: string
  body: string
  remedies: Remedy[]
  /** Whether a command run in a terminal on the machine would show what went wrong. */
  showsInTerminal: boolean
  /** A few words for the seat's collapsed line, after "<App> stopped". */
  short: string
}

/**
 * The words for each way a start can fail (`START_FAILURES`). It does not read what an agent app
 * prints, so where the reason is in the app, that is what is said, with where to look.
 */
export function failureWords(
  failure: StartFailure,
  ctx: { app: string; machine: string; folder: string; mode: string | null; ranMs: number | null; code?: number | null },
): FailureWords {
  const { app, machine, folder, mode } = ctx
  const headline = failure === 'machine_gone' ? `${machine} was removed from It` : `${app} could not start this workspace`
  const later = ctx.ranMs !== null && ctx.ranMs >= 0 ? ` ${secondsSaid(ctx.ranMs)} later` : ''
  const code = ctx.code !== null && ctx.code !== undefined ? ` with code ${ctx.code}` : ''
  const terminal = `It does not read what an agent prints, so the reason is in ${app} itself. Running ${app} in that folder in a terminal on ${machine} shows it.`
  switch (failure) {
    case 'exited':
      return {
        headline,
        body: `It started on ${machine} and stopped${code}${later}, before it said anything through It. ${terminal}`,
        remedies: ['retry', 'other-app'],
        showsInTerminal: true,
        short: code ? `its turn ended${code}` : 'it ended before it said anything',
      }
    case 'never_joined':
      return {
        headline,
        body: `It ran on ${machine} and finished without ever using It in that conversation, so It cannot tell what it did. ${terminal}`,
        remedies: ['retry', 'other-app'],
        showsInTerminal: true,
        short: 'it finished without using It',
      }
    case 'timed_out':
      return {
        headline,
        body: `It ran on ${machine} for longer than a start may, and It ended it. ${terminal}`,
        remedies: ['retry', 'other-app'],
        showsInTerminal: true,
        short: 'it ran too long and was ended',
      }
    case 'not_found':
      return {
        headline,
        body: `It could not find ${app} on ${machine}. It may have been removed or moved since It last looked. Machines says what ${machine} has.`,
        remedies: ['other-app', 'machines'],
        showsInTerminal: false,
        short: `it is not on ${machine}`,
      }
    case 'too_old':
      return {
        headline,
        body: `${app} on ${machine} is older than It can start. Update ${app} there, then try again.`,
        remedies: ['retry', 'other-app', 'machines'],
        showsInTerminal: false,
        short: 'it needs an update',
      }
    case 'folder_gone':
      return {
        headline,
        body: `The folder ${folder} is not on ${machine}, or it is not a folder. Start it again from the home with a folder that is there.`,
        remedies: ['retry'],
        showsInTerminal: false,
        short: 'its folder is not there',
      }
    case 'unsupported':
    case 'invalid':
      return {
        headline,
        body: `${machine} could not make that start. Its It may be older than this one: update It on ${machine}, then try again.`,
        remedies: ['retry', 'machines'],
        showsInTerminal: false,
        short: 'its machine could not start it',
      }
    case 'too_long':
      return {
        headline,
        body: `What you asked is longer than ${app}’s command can be given on ${machine}. Ask in fewer words, or put the rest in a file in the folder and name it.`,
        remedies: [],
        showsInTerminal: false,
        short: 'what you asked is too long',
      }
    case 't3_unreachable':
      return {
        headline,
        body: `T3 Code’s server could not be reached on ${machine}. Open T3 Code there, then try again.`,
        remedies: ['retry', 'other-app'],
        showsInTerminal: false,
        short: 'T3 Code could not be reached',
      }
    case 't3_no_project':
      return {
        headline,
        body: `T3 Code has no project for ${folder}, and could not make one. Add the folder as a project in T3 Code on ${machine}, then try again.`,
        remedies: ['retry', 'other-app'],
        showsInTerminal: false,
        short: 'T3 Code has no project for its folder',
      }
    case 't3_no_model':
      return {
        headline,
        body: `T3 Code on ${machine} has no model chosen for ${app}. Choose one in T3 Code, then try again.`,
        remedies: ['retry', 'other-app'],
        showsInTerminal: false,
        short: 'T3 Code has no model for it',
      }
    case 't3_mode':
      return {
        headline,
        body: `T3 Code would not run the thread${mode ? ` in ${mode}` : ''}. Start it again in another mode.`,
        remedies: ['other-app'],
        showsInTerminal: false,
        short: 'T3 Code would not run it in that mode',
      }
    case 'machine_gone':
      return {
        headline,
        body: `${machine} is no longer one of your machines, so nothing more of this workspace can run there. Start it again on another machine from the home.`,
        remedies: [],
        showsInTerminal: false,
        short: `${machine} was removed`,
      }
    default:
      return {
        headline,
        body: `It does not know why. ${terminal}`,
        remedies: ['retry', 'other-app'],
        showsInTerminal: true,
        short: 'It does not know why',
      }
  }
}

/** Where one of the person's messages has got to, as each says it under its time. */
export type Delivery =
  | { is: 'sending' }
  | { is: 'saved' }
  | { is: 'refused'; why: string }
  | { is: 'sent' }
  | { is: 'waits' }
  | { is: 'with' }
  | { is: 'dropped' }

/** The words for where a message has got to. */
export function deliverySaid(d: Delivery, app: string): string {
  switch (d.is) {
    case 'sending':
      return 'Sending…'
    case 'saved':
      return 'Saved on this browser, and sent when It can be reached'
    case 'refused':
      return `Not sent: ${d.why.replace(/[.\s]+$/, '')}`
    case 'sent':
      return 'Sent'
    case 'waits':
      return `Waits until ${app} can listen`
    case 'with':
      return `With ${app}`
    case 'dropped':
      return 'Not sent on: you stopped the agent first'
  }
}

/** How long after it was typed a message is said to be on its way, as a click on a page is. */
export const ON_ITS_WAY_MS = 4_000

/** How long something typed may wait untaken before it is said to wait for the agent to be able to listen. */
export const LISTEN_MS = 3_000

/**
 * Where one of the person's messages has got to, from what It keeps of it (`MessageFate`): sent,
 * with the agent once handed to its conversation, waiting until the agent can listen where It
 * holds it for that or its conversation is not running to take it, and dropped where a stop came
 * first. Nothing is said of one whose record It no longer keeps.
 */
export function deliveryOf(fate: MessageFate | null, w: Pick<Workspace, 'bound'>, status: WorkspaceStatus, at: number, now: number): Delivery | undefined {
  switch (fate) {
    case 'handed':
      return { is: 'with' }
    case 'dropped':
      return { is: 'dropped' }
    case 'held':
      return { is: 'waits' }
    case 'claimed':
      return { is: 'sent' }
    case 'waiting': {
      const listening = w.bound && (status === 'working' || status === 'starting')
      return !listening && now - at > LISTEN_MS ? { is: 'waits' } : { is: 'sent' }
    }
    default:
      return undefined
  }
}

/** One message of the conversation as the view lists it, the person's own with where it has got to. */
export interface Said {
  id: string
  who: 'person' | 'agent'
  text: string
  at: number
  delivery?: Delivery
  /** The first of the person's messages, which began the workspace. */
  first?: boolean
  /** The question it answers, where it is the person's answer to one. */
  answered?: string
}

/**
 * The conversation as it is to be shown: what It keeps, and after it what this browser still holds
 * of what the person typed and It has not yet taken, said at once as theirs.
 */
export function conversationOf(
  w: Workspace,
  held: { id: string; text: string; at: number; refused?: string; sending: boolean }[],
  status: WorkspaceStatus,
  now: number,
  connected: boolean,
): Said[] {
  const out: Said[] = w.messages.map((m, i) => {
    const delivery = m.who === 'person' && i > 0 ? deliveryOf(m.fate, w, status, m.at, now) : undefined
    return {
      id: m.id,
      who: m.who,
      text: m.text,
      ...(m.answers ? { answered: m.answers.question } : {}),
      at: m.at,
      ...(delivery ? { delivery } : {}),
      ...(i === 0 && m.who === 'person' ? { first: true } : {}),
    }
  })
  for (const h of held) {
    out.push({
      id: `held-${h.id}`,
      who: 'person',
      text: h.text,
      at: h.at,
      // A connection can say it is there and carry nothing, so one not taken within a few seconds is said to be kept here, until it is taken
      delivery: h.refused ? { is: 'refused', why: h.refused } : h.sending && connected && now - h.at < ON_ITS_WAY_MS ? { is: 'sending' } : { is: 'saved' },
    })
  }
  return out
}

/**
 * The agent's lines of what it is doing that came between two of the person's messages, folded
 * into one row of the open seat: how many, and how long from the first to the last.
 */
export function foldedSteps(lines: { text: string; at: number }[]): string {
  if (!lines.length) return ''
  const span = lines[lines.length - 1]!.at - lines[0]!.at
  const n = lines.length
  const time = span < 60_000 ? `${Math.max(1, Math.round(span / 1000))} s` : `${Math.floor(span / 60_000)} min ${Math.round((span % 60_000) / 1000)} s`
  return `${n === 1 ? '1 step' : `${n} steps`} · ${time}`
}

/** What the collapsed seat shows: which of its looks, and its line. */
export type SeatKind = 'working' | 'needs' | 'approve' | 'failed' | 'idle' | 'stopped'
export interface SeatLine {
  kind: SeatKind
  /** The main words, said first and in full weight. */
  text: string
  /** What follows them after a dot, in the muted ink. */
  after?: string
}

/**
 * The collapsed seat's look and line. A question with no place on the page comes first, with its
 * answers; then a failure; then the agent at work, with its line; then a turn that ended waiting
 * for the person on the page, which says so in the agent's own words and repeats no button of the
 * page's; then the agent's last words.
 */
export function seatLine(w: Workspace, status: WorkspaceStatus, now: number): SeatLine {
  const app = appName(w.harness, w.via)
  if (w.ask) return { kind: 'approve', text: w.ask.question }
  if (status === 'failed') {
    const words = failureWords(w.failure ?? 'unknown', {
      app,
      machine: w.machine.name ?? 'its machine',
      folder: folderSaid(w.folderPath),
      mode: modeLabel(w.harness, w.mode),
      ranMs: null,
    })
    return { kind: 'failed', text: `${app} stopped`, after: words.short }
  }
  if (status === 'working' || status === 'starting' || status === 'waiting') {
    if (w.doing) return { kind: 'working', text: w.doing.text }
    if (status === 'waiting')
      return {
        kind: 'working',
        text: machineOnline(w, now)
          ? `Waiting for ${w.machine.name ?? 'its machine'} to start ${app}`
          : `Waiting for ${w.machine.name ?? 'its machine'} to come online`,
      }
    if (status === 'starting') return { kind: 'working', text: `Starting ${app}` }
    return { kind: 'working', text: w.stopping ? 'Stopping' : `${app} is working` }
  }
  if (w.waitsOn === 'page' && w.face) return { kind: 'needs', text: 'Waiting for you on the page', ...(w.said ? { after: w.said.text } : {}) }
  if (status === 'stopped') return { kind: 'stopped', text: 'Stopped', ...(w.said ? { after: w.said.text } : {}) }
  if (w.said) return { kind: 'idle', text: w.said.text, after: agoSaid(w.said.at, now) }
  return { kind: 'idle', text: `${app} has finished its turn` }
}

/** What a screen may do with a workspace. Only the owner's own browsers type to it, stop it, rename, archive or send it elsewhere. */
export interface Allowed {
  type: boolean
  stop: boolean
  answer: boolean
  rename: boolean
  archive: boolean
  send: boolean
  terminal: boolean
  retry: boolean
  pin: boolean
}
export function allowedFor(role: 'owner' | 'screen' | null): Allowed {
  const owner = role === 'owner'
  return { type: owner, stop: owner, answer: owner, rename: owner, archive: owner, send: owner, terminal: owner, retry: owner, pin: owner }
}

/** One item of the seat's menu. */
export type MenuItem = 'all' | 'show' | 'fullscreen' | 'link' | 'terminal' | 'lock' | 'rename' | 'pin' | 'archive'
/**
 * The seat's menu for a screen and a workspace. Stop is never in it: it is always in view beside
 * the agent's state while the agent works.
 */
export function menuFor(
  w: Pick<Workspace, 'face' | 'harness' | 'via' | 'status'>,
  allowed: Allowed,
  can: { fullscreen: boolean; lock: boolean; screens: number },
): MenuItem[][] {
  const top: MenuItem[] = ['all']
  if (allowed.send && w.face && can.screens > 0) top.push('show')
  if (can.fullscreen) top.push('fullscreen')
  top.push('link')
  if (allowed.terminal) top.push('terminal')
  if (can.lock && w.face) top.push('lock')
  const edit: MenuItem[] = []
  if (allowed.rename) edit.push('rename')
  if (allowed.pin) edit.push('pin')
  if (allowed.archive) edit.push('archive')
  return edit.length ? [top, edit] : [top]
}

/** A folder put in a command so that a shell reads it as one word. */
export function quoted(path: string, system: string | null): string {
  if (system === 'win32') return /[\s&()^%!"]/.test(path) ? `"${path.replace(/"/g, '')}"` : path
  return /^[A-Za-z0-9_@%+=:,./~-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`
}

/**
 * The command that continues the workspace's conversation in a terminal on its machine, as the
 * person would type it: into its folder, and the app's own way of resuming a conversation by its
 * id. Null where the conversation is not known, and for a conversation a T3 Code thread holds,
 * which is continued in T3 Code.
 */
export function resumeCommand(harness: string, via: string | null, conversation: string | null, folder: string, system: string | null): string | null {
  if (via === 't3' || !conversation) return null
  const id = /^[A-Za-z0-9_.:-]+$/.test(conversation) ? conversation : quoted(conversation, system)
  const app: Record<string, string> = {
    'claude-code': `claude --resume ${id}`,
    codex: `codex resume ${id}`,
    pi: `pi --session ${id}`,
    opencode: `opencode --session ${id}`,
    hermes: `hermes chat --resume ${id}`,
  }
  const run = app[harness]
  if (!run) return null
  const into = system === 'win32' ? `cd /d ${quoted(folder, system)}` : `cd ${quoted(folderSaid(folder), system).replace(/^'~\//, "~/'")}`
  return `${into} && ${run}`
}

/**
 * The command that runs the app in the folder in a terminal, in the mode it was started in, for a
 * start that failed before its agent said anything: Claude Code with the conversation id It chose.
 */
export function startCommand(harness: string, folder: string, mode: string | null, system: string | null, session: string | null = null): string | null {
  const into = system === 'win32' ? `cd /d ${quoted(folder, system)}` : `cd ${quoted(folderSaid(folder), system).replace(/^'~\//, "~/'")}`
  const chosen = startModeOf(harness, mode)
  const app: Record<string, string> = {
    'claude-code': `claude${chosen ? ` --permission-mode ${chosen}` : ''}${session ? ` --session-id ${session}` : ''}`,
    codex: 'codex',
    pi: 'pi',
    opencode: 'opencode',
    hermes: 'hermes',
  }
  return app[harness] ? `${into} && ${app[harness]}` : null
}

/** A command as the view shows it, with a long conversation id shortened: the whole of it is what is copied. */
export const shortened = (command: string): string => command.replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '$1…')

/** Whether a message typed to a failed start starts it again: where It never learned its conversation, there is nothing for a message to go to. */
export const typingStartsAgain = (w: Pick<Workspace, 'bound'>, status: WorkspaceStatus): boolean => status === 'failed' && !w.bound

/** What a new start is given when the person types to a start that failed before its conversation began: what they first asked, and what they typed now. */
export const promptAgain = (first: string, typed: string): string => (typed.trim() ? `${first.trim()}\n\n${typed.trim()}` : first.trim())
