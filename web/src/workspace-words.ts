// What a workspace says of itself, worked out from what the backend gives: the words of its
// state, the steps It knows of its start, what became of each thing the person typed, why a
// start failed and what to do, the command that continues its conversation in a terminal, and
// what each screen may do with it. Nothing here draws anything, so that all of it can be tested.

import {
  ALIVE,
  type AttentionCall,
  type MessageFate,
  STARTS_AT_ONCE,
  startModeOf,
  type WorkspaceFacts,
  type WorkspaceFailure,
  type WorkspaceStatus,
  type WorkspaceWaitsOn,
  wakeNoteMode,
  wakeNoteText,
  workspaceStatus,
} from '@it/protocol'
import { appName } from './appmark'
import { askingOf } from './composer-data'
import { ago, heardBy } from './lib'
import { theirs } from './theirs'

/** A call the agent made for the person with `it attention`, for the workspace or for the page it shows. */
export type Call = AttentionCall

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
  /** Its machine, with the system that runs there where the backend says it. */
  machine: { id: string; name: string | null; system?: string | null }
  folder: string
  folderPath: string
  mode: string | null
  /** How its latest run differed from the mode chosen, where it ran in one that allows less. (Functions from before they said so say nothing) */
  note?: string | null
  status: WorkspaceStatus
  failure: WorkspaceFailure | null
  stopping: boolean
  facts: WorkspaceFacts
  said: { text: string; at: number } | null
  doing: { text: string; at: number } | null
  /** The agent's last lines of what it is doing, the oldest first. */
  doings: { text: string; at: number }[]
  waitsOn: WorkspaceWaitsOn | null
  call: Call | null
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
    answers: { call: string; sentence: string } | null
    /** The files that went with it, where any did and the backend says so. */
    files?: { name: string; type: string; size: number }[] | null
  }[]
  turn: { since: number; endedAt: number | null } | null
  run: { since: number; stopping: boolean; identity: string } | null
  startedOn: string | null
  /** The screen it is to appear on once its agent opens a page, while that choice still waits. */
  showOn?: string | null
  stoppedAt: number | null
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  /** The workspace it was started again as, where it was. (Functions from before they said so say nothing) */
  again?: string | null
}

/** The status as it stands now, by the clock of this browser: a machine that goes quiet says nothing of it, so it is worked out again as time passes. */
export const statusNow = (w: Pick<Workspace, 'facts'>, now: number) => workspaceStatus(w.facts, now)

/** What a workspace says while It cannot be reached from this browser: what it shows is what It last said. */
export const OUT_OF_REACH = 'Can’t reach It. This may be out of date'

/**
 * Whether its start waits for its machine to take it because as many starts as the machine runs at
 * once run already or come before it: it begins once there is room for it.
 */
export const queued = (facts: Pick<WorkspaceFacts, 'ahead'> | null | undefined): boolean => (facts?.ahead ?? 0) >= STARTS_AT_ONCE

/**
 * Why a start or a run that is not over is not at work all the same: its start `waits`, for one of
 * its machine's other starts to end or for the machine to be back; or it is `stopping`, as the
 * person asked and its machine has not said yet that it has. Null where it is at work, or is over.
 * Its card, the counts and its own view all go by this, so that they say the same of it.
 */
export type Held = 'waits' | 'stopping'
export function heldBy(facts: WorkspaceFacts | null | undefined, status: WorkspaceStatus, now: number): Held | null {
  if (!facts) return null
  const { seenAt, off } = facts.machine
  if (status === 'waiting' && (queued(facts) || off || seenAt === null || now - seenAt >= ALIVE.onlineMs)) return 'waits'
  // A stop asked in the workspace is noted at once, and it is one that was stopped from then on; the run is there until its machine has ended it
  return (status === 'working' || status === 'starting' || status === 'stopped') && facts.run?.stopping === true ? 'stopping' : null
}

/** Whether the workspace's machine has been heard from lately. */
export const machineOnline = (w: Pick<Workspace, 'machineSeenAt'>, now: number): boolean => w.machineSeenAt !== null && now - w.machineSeenAt < ALIVE.onlineMs

/** The mode it was started in, by the name it is chosen by in the composer (`askingOf`), or null for an app that has none. */
export function modeLabel(harness: string, mode: string | null): string | null {
  const id = startModeOf(harness, mode)
  return id === null ? null : (askingOf(harness, id)?.name ?? id)
}

/** The mode its agent really ran in last, by the same names: the one chosen, but where its app would not run in that. */
export const modeRan = (w: Pick<Workspace, 'harness' | 'mode' | 'note'>): string | null => modeLabel(w.harness, wakeNoteMode(w.harness, w.note) ?? w.mode)
/** Why its agent ran in a lesser mode than the one chosen, by the same names, or null where it did not. */
export const modeNote = (harness: string, note: string | null | undefined): string | null =>
  wakeNoteText(harness, note, (mode) => `“${modeLabel(harness, mode) ?? mode}”`)

/** A folder as a person reads it: a person's home folder written as `~`, which the one that a Mac or Windows shares among everyone is not. */
export function folderSaid(path: string): string {
  return path.replace(/^\/(?:home|Users(?!\/Shared(?:\/|$)))\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:\\Users\\(?!Public(?:\\|$))[^\\]+(?=\\|$)/, '~')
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
  // Never rounded up to 60.0 s, which is said as a minute
  if (ms < 60_000) return `${(Math.min(599, Math.round(ms / 100)) / 10).toFixed(1)} s`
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

/**
 * What the agent is doing, in a word, beside its name before the page: "is working", or "is
 * starting" while it runs and has said nothing yet. One that failed is said as its failure has
 * it (`FailureWords.state`), and one the person stopped as stopped: the two are not one word.
 * One that is `held` is not at work, and is said to be what holds it.
 */
export function stateWord(
  status: WorkspaceStatus,
  waitsForYou: boolean,
  spoken = true,
  failed: Pick<FailureWords, 'state'> | null = null,
  held: Held | null = null,
): string {
  if (waitsForYou) return 'is waiting for you'
  if (held) return held === 'waits' ? 'is waiting to start' : 'is stopping'
  switch (status) {
    case 'waiting':
    case 'starting':
      return 'is starting'
    case 'working':
      return spoken ? 'is working' : 'is starting'
    case 'failed':
      return failed?.state ?? 'could not start'
    case 'stopped':
      return 'stopped'
    case 'unreachable':
      return 'is not answering'
    case 'cut':
      return 'was cut off when It stopped'
    default:
      return 'has finished its turn'
  }
}

/** The tone of a state's dot, in the one vocabulary the site uses for a workspace's state. */
export type Tone = 'working' | 'needs' | 'failed' | 'idle' | 'stopped'
export function toneOf(status: WorkspaceStatus, waitsForYou: boolean, held: Held | null = null): Tone {
  if (waitsForYou) return 'needs'
  if (held) return 'idle'
  if (status === 'working' || status === 'starting' || status === 'waiting') return 'working'
  if (status === 'failed') return 'failed'
  if (status === 'stopped' || status === 'cut') return 'stopped'
  return 'idle'
}

/**
 * Whether there is something to stop: a run or a turn going on, or a start that is on its way,
 * whatever the seat's line says. An agent that called for the person may still be working, and
 * one whose machine has gone quiet may be too: It keeps the stop until the machine is back.
 */
export const stoppable = (status: WorkspaceStatus): boolean => status === 'working' || status === 'starting' || status === 'waiting' || status === 'unreachable'

/**
 * Whether the agent waits for the person: on a call it made, and on nothing else. An agent that
 * ended its turn without calling has finished, and is said to have, as its card on Pages says it,
 * whatever it said or put on its page before it did.
 */
export const waitsForYou = (w: Pick<Workspace, 'waitsOn'>, _status?: WorkspaceStatus): boolean => w.waitsOn === 'call'

/** One of the steps It knows of a start, as the conversation lists them before the agent has said anything. */
export interface Step {
  kind: 'done' | 'now' | 'bad' | 'wait'
  text: string
  /** How long after the start was asked for, where It knows. */
  at?: string
  /** For the step that is going on: since when its clock runs. */
  since?: number
  /** Whether it waits for other agents at work, which it leads to: one that is stopped lets it begin. */
  others?: true
}

/** Whether the agent has said anything through It: a line of what it is doing, words, or a message. */
export const hasSpoken = (w: Pick<Workspace, 'doing' | 'said' | 'messages' | 'milestones'>): boolean =>
  w.milestones.heard !== null || w.doing !== null || w.said !== null || w.messages.some((m) => m.who === 'agent')

/**
 * The steps It knows of the start, each with how long after the person asked it came: that the
 * machine took it, that the app's run began, and how it ended. Once the agent has said something
 * they fold into one line. What It cannot know of the agent now is a step of its own: that its
 * machine is not answering, or that It stopped there while the agent was at work.
 */
export function stepsOf(w: Workspace, status: WorkspaceStatus, now: number): Step[] {
  const app = appName(w.harness)
  const machine = theirs(w.machine.name ?? 'its machine')
  const where = theirs(folderSaid(w.folderPath))
  const mode = modeRan(w)
  const inMode = mode ? ` · ${mode}` : ''
  const m = w.milestones
  const after = (at: number | null) => (at !== null ? { at: stepTime(at - m.asked) } : {})
  const asked = w.via === 't3' ? `Asked ${machine} to open a T3 Code thread for ${app}` : `Asked ${machine} to start ${app}`
  const unknown = (steps: Step[]): Step[] => {
    if (status === 'unreachable') {
      const seen = w.facts.machine.seenAt
      steps.push({
        kind: 'wait',
        text: `${machine} is not answering${seen ? `, seen ${ago(seen, now)}` : ''}. Whether ${app} is still at work there is not known`,
      })
    }
    if (status === 'cut')
      steps.push({ kind: 'bad', text: `It stopped on ${machine} while ${app} was at work, which ended it there. What you type carries the conversation on` })
    return steps
  }
  if (hasSpoken(w) && status !== 'failed') return unknown([{ kind: 'done', text: `Started on ${machine} in ${where}${inMode}`, ...after(m.began) }])
  if (m.claimed === null && !m.ended && status !== 'stopped') {
    if (!machineOnline(w, now))
      return [
        {
          kind: 'wait',
          text: `${machine} is off${w.machineSeenAt ? `, seen ${ago(w.machineSeenAt, now)}` : ''}. The start waits until it is back`,
          since: m.asked,
        },
      ]
    if (queued(w.facts))
      return [
        {
          kind: 'wait',
          text: `Waiting for ${machine}, which starts ${NUMBERS[STARTS_AT_ONCE]} agents at a time. This one begins as soon as there is room for it`,
          since: m.asked,
          others: true,
        },
      ]
    return [{ kind: 'now', text: `Waiting for ${machine} to take the start`, since: m.asked }]
  }
  const steps: Step[] = [{ kind: 'done', text: asked, ...after(m.claimed) }]
  // A folder that could not be used is found after the start's run is noted, and the app was never begun in it
  if (m.began !== null && !(status === 'failed' && w.failure === 'folder_gone'))
    steps.push({ kind: 'done', text: `${app} started in ${where}${inMode}`, ...after(m.began) })
  if (status === 'failed') {
    const ended = m.ended
    steps.push({
      kind: 'bad',
      text: failureOf(w).step,
      ...after(ended?.at ?? null),
    })
    return steps
  }
  if (status === 'stopped') {
    steps.push({ kind: 'bad', text: 'You stopped it before it said anything', ...after(w.stoppedAt) })
    return steps
  }
  // Only while it is on its way: a run that has ended waits for nothing
  if (status !== 'working' && status !== 'starting' && status !== 'waiting') return unknown(steps)
  if (m.began === null) steps.push({ kind: 'now', text: `Starting ${app} in ${where}`, since: m.claimed ?? m.asked })
  else steps.push({ kind: 'now', text: `Waiting for ${app} to say what it is doing`, since: m.began })
  return steps
}

/**
 * The failure words of a workspace as the backend gives it, in its list or by itself: with how
 * long its app ran and its exit code where It knows them, whether its agent had said anything,
 * and why its machine could not reopen it, in the machine's words, where that is the failure.
 */
export function failureOf(
  w: Pick<Workspace, 'harness' | 'via' | 'machine' | 'folderPath' | 'mode' | 'failure'> & {
    milestones?: { began: number | null; heard?: number | null; ended: { at: number; code: number | null } | null } | null
    facts?: Pick<WorkspaceFacts, 'woke'> | null
  },
  failure: WorkspaceFailure | null = w.failure,
): FailureWords {
  const m = w.milestones
  return failureWords(failure ?? 'unknown', {
    app: appName(w.harness),
    machine: w.machine.name ?? 'its machine',
    folder: folderSaid(w.folderPath),
    mode: modeLabel(w.harness, w.mode),
    ranMs: m?.ended && m.began !== null ? m.ended.at - m.began : null,
    code: m?.ended?.code ?? null,
    spoken: m?.heard !== null && m?.heard !== undefined,
    why: w.facts?.woke?.why ?? null,
  })
}

/**
 * What may be done about a failed start, besides typing to it: start it again as it was; open the
 * composer filled in with what was asked, to change its folder, what was asked, its mode,
 * its machine or its app; or go to Machines.
 */
export type Remedy = 'started' | 'retry' | 'other-app' | 'folder' | 'edit' | 'mode' | 'machine' | 'machines'

/** Said of a start that failed, or was stopped, once it was started again, here or in another browser, in the place of what could be done about it. */
export const STARTED_AGAIN = 'It was started again.'

/** The words of each remedy, on the workspace's card and its seat alike. `instead` names the other app or machine where there is one. */
export function remedyLabel(r: Remedy, instead?: string): string {
  switch (r) {
    case 'started':
      return 'Open the new one'
    case 'retry':
      return 'Try again'
    case 'other-app':
      return `Start it with ${instead ?? 'another app'} instead`
    case 'folder':
      return 'Change the folder'
    case 'edit':
      return 'Change what you asked'
    case 'mode':
      return 'Choose another mode'
    case 'machine':
      return instead ? `Start on ${instead} instead` : 'Choose another machine'
    case 'machines':
      return 'Open Machines'
  }
}

/**
 * Why a start failed, in It's own words. The workspace's card and its seat say the same
 * sentences, from here: `happened` is what It knows happened, and `todo` what the person can do.
 */
export interface FailureWords {
  /** The workspace's own headline for the failure. */
  headline: string
  /** What the agent did, after the app's name, beside it in the workspace and the seat: "could not start". */
  state: string
  /** The few words in the corner of its card on Pages: "Could not start". */
  mark: string
  happened: string
  todo: string
  /** The line in the start's steps, and in the picture of its conversation. */
  step: string
  /** A few words for the seat's collapsed line, after "<App> stopped". */
  short: string
  /** What may be done, the first of them the one to do. */
  remedies: Remedy[]
  /** Whether a command run in a terminal on the machine would show what went wrong. */
  showsInTerminal: boolean
}

/**
 * The words for each way a workspace can fail (`START_FAILURES`, and `not_woken`). It does not
 * read what an agent app prints, so where the reason is in the app, that is what is said, with
 * where to look. An agent that had said something through It before its app stopped had begun,
 * and is not said to have failed to start.
 */
export function failureWords(
  failure: WorkspaceFailure,
  ctx: {
    app: string
    machine: string
    folder: string
    mode: string | null
    ranMs: number | null
    code?: number | null
    /** Whether its agent had said anything through It. */
    spoken?: boolean
    /** Why its machine could not reopen it, in the machine's words, for `not_woken`. */
    why?: string | null
  },
): FailureWords {
  const { app, mode } = ctx
  const machine = theirs(ctx.machine)
  const folder = theirs(ctx.folder)
  const ran = ctx.ranMs !== null && ctx.ranMs >= 0 ? ctx.ranMs : null
  const later = ran !== null ? ` ${secondsSaid(ran)} later` : ''
  const code = ctx.code !== null && ctx.code !== undefined ? `, with code ${ctx.code}` : ''
  const terminal = `It does not read what an agent prints, so the reason is in ${app} itself. Running ${app} in that folder in a terminal on ${machine} shows it.`
  const w = (
    happened: string,
    todo: string,
    step: string,
    short: string,
    remedies: Remedy[],
    showsInTerminal = false,
    said: { headline?: string; state?: string; mark?: string } = {},
  ): FailureWords => ({
    headline: said.headline ?? `${app} could not start this workspace`,
    state: said.state ?? 'could not start',
    mark: said.mark ?? 'Could not start',
    happened,
    todo,
    step,
    short,
    remedies,
    showsInTerminal,
  })
  switch (failure) {
    case 'exited':
      // It had begun, and said so through It: what it said stands, and the conversation goes on with what is typed
      if (ctx.spoken)
        return w(
          `${app} was at work on ${machine} and stopped with an error${ran !== null ? `, ${secondsSaid(ran)} after it began` : ''}${code}.`,
          terminal,
          `${app} stopped with an error${ran !== null ? ` after ${secondsSaid(ran)} of work` : ''}${code}`,
          // That it stopped with an error is said before it
          ctx.code !== null && ctx.code !== undefined ? `its turn ended with code ${ctx.code}` : '',
          ['retry', 'other-app'],
          true,
          { headline: `${app} stopped with an error`, state: 'stopped with an error', mark: 'Stopped with an error' },
        )
      return w(
        `${app} started on ${machine} and stopped${later}${code}, before it said anything through It.`,
        terminal,
        `${app} stopped${later}${code}, before it said anything`,
        ctx.code !== null && ctx.code !== undefined ? `its turn ended with code ${ctx.code}` : 'it ended before it said anything',
        ['retry', 'other-app', 'folder'],
        true,
      )
    case 'never_joined':
      return w(
        `${app} ran on ${machine} and finished without ever using It in that conversation, so It cannot tell what it did.`,
        terminal,
        `${app} finished without saying anything through It`,
        'it finished without using It',
        ['retry', 'other-app'],
        true,
        { headline: `${app} finished without using It`, state: 'finished without using It', mark: 'Never used It' },
      )
    case 'timed_out':
      return w(
        `${app} ran on ${machine} for longer than a start may, and It ended it.`,
        terminal,
        `${app} ran for longer than a start may, and It ended it`,
        'it ran too long and was ended',
        ['retry', 'other-app'],
        true,
        { headline: `${app} ran too long`, state: 'ran too long', mark: 'Ran too long' },
      )
    case 'not_woken':
      // Its conversation is there, and what was sent waits for it: it is opened again by hand, as the page's bar says
      return w(
        `${machine} tried to reopen ${app}’s conversation for what you sent, and could not${ctx.why ? `: ${ctx.why.replace(/[.\s]+$/, '')}` : ''}.`,
        `It does not try again until the conversation runs. Open it in ${app} yourself, and what you sent reaches it there.`,
        `${app} could not be reopened`,
        ctx.why ? ctx.why.replace(/[.\s]+$/, '') : 'it could not be reopened',
        [],
        true,
        { headline: `${app} could not be reopened`, state: 'could not be reopened', mark: 'Could not reopen' },
      )
    case 'not_found':
      return w(
        `It could not find ${app} on ${machine}. It may have been removed or moved since It last looked.`,
        `Machines says what ${machine} has. Start it with another app, or put ${app} back and try again.`,
        `${app} was not found on ${machine}`,
        `it is not on ${machine}`,
        ['other-app', 'machines'],
      )
    case 'too_old':
      return w(
        `${app} on ${machine} is older than It can start.`,
        `Update ${app} there, then try again.`,
        `${app} on ${machine} is too old for It to start`,
        'it needs an update',
        ['retry', 'other-app', 'machines'],
      )
    case 'folder_gone':
      return w(
        `Something that is not a folder is at ${folder} on ${machine}, or It could not make the folder there.`,
        'Choose another folder, and start it again.',
        `That folder could not be used on ${machine}`,
        'its folder could not be used',
        ['folder'],
      )
    case 'invalid':
      // Most often a folder that is no whole path there, which the machine's It refuses before anything runs
      return w(
        `${machine} could not make that start as it was given, as where its folder is not a whole path there, such as /home/ana/notes or C:\\Users\\Ana\\notes.`,
        `Choose the folder again, by its whole path. Where the folder is whole, the version of It on ${machine} may be older than this one: update It there, then try again.`,
        `${machine} could not make that start as it was given`,
        'it could not be made as it was given',
        ['folder', 'retry', 'machines'],
      )
    case 'unsupported':
      return w(
        `${machine} could not make that start. The version of It on that machine may be older than this one.`,
        `Update It on ${machine}, then try again.`,
        `${machine} could not make that start`,
        'its machine could not start it',
        ['retry', 'machines'],
      )
    case 'too_long':
      return w(
        `What you asked is longer than ${app}’s command can be given on ${machine}.`,
        'Ask in fewer words, or put the rest in a file in the folder and name it.',
        'What you asked is too long for the app’s command',
        'what you asked is too long',
        ['edit'],
      )
    case 't3_unreachable':
      return w(
        `T3 Code’s server could not be reached on ${machine}.`,
        'Open T3 Code there, then try again.',
        `T3 Code could not be reached on ${machine}`,
        'T3 Code could not be reached',
        ['retry', 'other-app'],
      )
    case 't3_no_project':
      return w(
        `T3 Code has no project for ${folder}, and could not make one.`,
        `Add the folder as a project in T3 Code on ${machine}, then try again.`,
        'T3 Code has no project for that folder',
        'T3 Code has no project for its folder',
        ['retry', 'other-app', 'folder'],
      )
    case 't3_no_model':
      return w(
        `T3 Code on ${machine} has no model chosen for ${app}.`,
        'Choose one in T3 Code, then try again.',
        `T3 Code has no model for ${app}`,
        'T3 Code has no model for it',
        ['retry', 'other-app'],
      )
    case 't3_mode':
      return w(
        `T3 Code would not run the thread${mode ? ` in “${mode}”` : ''}.`,
        'Start it again in another mode.',
        'T3 Code would not run the thread in that mode',
        'T3 Code would not run it in that mode',
        ['mode', 'other-app'],
      )
    case 't3_refused':
      return w(
        `T3 Code on ${machine} refused to open a thread for ${app}.`,
        `Open T3 Code there to see why, or start it with ${app} by itself.`,
        `T3 Code refused to open a thread for ${app}`,
        'T3 Code refused to open its thread',
        ['other-app', 'retry'],
      )
    case 'cut_off':
      return w(
        `It stopped on ${machine} just as it was starting ${app}, so ${app} may never have begun.`,
        'Try again. It never starts what you asked a second time by itself.',
        `It stopped on ${machine} before ${app} could begin`,
        'It stopped before it began',
        ['retry', 'other-app'],
      )
    case 'machine_gone':
      return w(
        `${machine} is no longer one of your machines, so nothing more of this workspace can run there.`,
        'Start it again on another machine.',
        `${machine} was removed from It`,
        `${machine} was removed`,
        ['machine'],
        false,
        { headline: `${machine} was removed from It`, state: 'can no longer run', mark: 'Machine removed' },
      )
    default:
      return w(`${app} could not start, and It does not know why.`, terminal, `${app} could not start`, 'It does not know why', ['retry', 'other-app'], true)
  }
}

/** Where one of the person's messages has got to, as each says it under its time. */
export type Delivery =
  | { is: 'sending' }
  | { is: 'uploading'; sent: number }
  | { is: 'saved' }
  | { is: 'notYet'; why: string }
  | { is: 'refused'; why: string }
  | { is: 'sent' }
  | { is: 'busy' }
  | { is: 'waits'; machine?: string }
  | { is: 'with' }
  | { is: 'dropped' }
  | { is: 'never' }

/** The words for where a message has got to. Above a page whose agent app is not known, there is no name for it. */
export function deliverySaid(d: Delivery, named: string | null): string {
  const app = named ?? 'your agent'
  switch (d.is) {
    case 'sending':
      return 'Sending…'
    case 'uploading':
      return d.sent >= 1 ? 'Files sent, waiting for It to take them' : `Sending the files, ${Math.floor(d.sent * 100)}%`
    case 'saved':
      return 'Saved on this browser, and sent when It is back'
    case 'notYet':
      return `Not sent yet. ${d.why}. It goes by itself once it can`
    case 'refused':
      return `Not sent: ${d.why.replace(/[.\s]+$/, '')}`
    case 'sent':
      return 'Sent'
    case 'busy':
      return `Sent. ${named ?? 'Your agent'} is busy, and gets it when it is free`
    case 'waits':
      return d.machine ? `Waits until ${theirs(d.machine)} is on` : `Waits until ${app} can listen`
    case 'with':
      return `With ${app}`
    case 'dropped':
      return `Not given to ${app}: you stopped it first`
    case 'never':
      return `Not given to ${app}: it never began`
  }
}

/** How long after it was typed a message is said to be on its way, as a click on a page is. */
export const ON_ITS_WAY_MS = 4_000
/** How long a stop, or another step, has been on its way to It before that is said. */
export const SENDING_SAID_MS = 700

/** How long something typed may wait untaken before it is said to wait for the agent to be able to listen. */
export const LISTEN_MS = 3_000

/**
 * Where one of the person's messages has got to, from what It keeps of it (`MessageFate`): sent,
 * with the agent once handed to its conversation, waiting until the agent can listen where It
 * holds it for that or its conversation is not running to take it, held for a turn that is
 * running where it has waited past a moment beside it, as a click on a page is said to, and
 * dropped where a stop came first. Nothing is said of one whose record It no longer keeps.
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
      if (now - at <= LISTEN_MS) return { is: 'sent' }
      return listening ? { is: 'busy' } : { is: 'waits' }
    }
    default:
      return undefined
  }
}

/**
 * Where a message this browser still holds has got to. A connection can say it is there and carry
 * nothing, so one not taken within a few seconds is said to be kept here, until it is taken. Where It
 * was there and answered that it does not take it yet, why is said, and not that It is away.
 */
export function heldDelivery(
  h: { at: number; refused?: string; notYet?: string; sending: boolean; progress?: number },
  now: number,
  connected: boolean,
): Delivery {
  if (h.refused) return { is: 'refused', why: h.refused }
  if (!connected) return { is: 'saved' }
  const waits: Delivery = h.notYet ? { is: 'notYet', why: h.notYet } : { is: 'saved' }
  if (!h.sending) return waits
  if (h.progress !== undefined) return { is: 'uploading', sent: h.progress }
  return now - h.at < ON_ITS_WAY_MS ? { is: 'sending' } : waits
}

/** One message of the conversation as the view lists it, the person's own with where it has got to. */
export interface Said {
  id: string
  who: 'person' | 'agent'
  text: string
  at: number
  delivery?: Delivery
  /** Whether a stop took it and it can be sent again as it is: until it was, or its agent has said something since. */
  again?: true
  /** The first of the person's messages, which began the workspace. */
  first?: boolean
  /** The call it answers, in its agent's sentence, where it is what the small page of a call sent. */
  answered?: string
  /** The files that went with it. */
  files?: { name: string; type: string; size: number }[]
  /** How far its files have got, from 0 to 1, while this tab sends them. */
  progress?: number
}

/**
 * The conversation as it is to be shown: what It keeps, and after it what this browser still holds
 * of what the person typed and It has not yet taken, said at once as theirs.
 */
export function conversationOf(
  w: Workspace,
  held: {
    id: string
    text: string
    at: number
    refused?: string
    sending: boolean
    files?: { name: string; type: string; size: number }[]
    progress?: number
  }[],
  status: WorkspaceStatus,
  now: number,
  connected: boolean,
): Said[] {
  // What waits for a machine that is off says so, as the bar over a page does: nothing its agent does would bring it
  const off = !w.machineGone && !machineOnline(w, heardBy(now)) ? (w.machine.name ?? 'its machine') : null
  const out: Said[] = w.messages.map((m, i) => {
    const got = m.who === 'person' && i > 0 ? deliveryOf(m.fate, w, status, m.at, now) : undefined
    // With no conversation, and none to come, nothing will ever take what still waits
    const never = typingStartsAgain(w, status) && got && got.is !== 'with' && got.is !== 'dropped'
    const delivery: Delivery | undefined = never ? { is: 'never' } : off && got?.is === 'waits' ? { is: 'waits', machine: off } : got
    return {
      id: m.id,
      who: m.who,
      // What the small page of a call sent is said with the call it answered: its text is the action's name
      text: m.answers ? `Answered “${theirs(m.answers.sentence)}”: ${theirs(m.text)}` : m.text,
      ...(m.answers ? { answered: m.answers.sentence } : {}),
      ...(m.files?.length ? { files: m.files } : {}),
      at: m.at,
      ...(delivery ? { delivery } : {}),
      // (Not one with files, which this browser has no more, nor an answer to a call that the stop ended with it)
      ...((delivery?.is === 'dropped' || delivery?.is === 'never') &&
      !m.answers &&
      !m.files?.length &&
      !w.messages.slice(i + 1).some((x) => x.who === 'agent' || x.text === m.text) &&
      !held.some((h) => h.text === m.text)
        ? { again: true as const }
        : {}),
      ...(i === 0 && m.who === 'person' ? { first: true } : {}),
    }
  })
  for (const h of held) {
    out.push({
      id: `held-${h.id}`,
      who: 'person',
      text: h.text,
      at: h.at,
      ...(h.files?.length ? { files: h.files } : {}),
      ...(h.progress !== undefined ? { progress: h.progress } : {}),
      delivery: heldDelivery(h, now, connected),
    })
  }
  return out
}

/** How long something took, with its units: `42 s`, `11 min 24 s`, `2 h 5 min`. Rounded to whole seconds first, so that none is said as 60 s. */
export function lengthSaid(ms: number): string {
  const all = Math.max(1, Math.round(ms / 1000))
  const h = Math.floor(all / 3600)
  const m = Math.floor((all % 3600) / 60)
  const parts = h > 0 ? [`${h} h`, m && `${m} min`] : [m && `${m} min`, all % 60 && `${all % 60} s`]
  return parts.filter(Boolean).join(' ')
}

/**
 * The agent's lines of what it is doing that came between two of the person's messages, folded
 * into one row of the open seat: how many, and how long from the first to the last. It stands among
 * the times of the messages, and so has its units: `11:24` would read as one of those.
 */
export function foldedSteps(lines: { text: string; at: number }[]): string {
  if (!lines.length) return ''
  const span = lines[lines.length - 1]!.at - lines[0]!.at
  const n = lines.length
  return `${n === 1 ? '1 step' : `${n} steps`} · ${lengthSaid(span)}`
}

/** What the collapsed seat shows: which of its looks, and its line. */
export type SeatKind = 'working' | 'stopping' | 'call' | 'failed' | 'idle' | 'stopped' | 'unreachable' | 'cut'
export interface SeatLine {
  kind: SeatKind
  /** The main words, said first and in full weight. */
  text: string
  /** What follows them after a dot, in the muted ink. */
  after?: string
  /** Whether it says that something pressed here waits in this tab, which is to be kept open. */
  waits?: true
}
/** The lines that report a fault, or what became of a stop: each is read where the seat has one place for its line and the sentence of a call it keeps. */
const BEFORE_KEPT: ReadonlySet<SeatKind> = new Set(['failed', 'unreachable', 'cut', 'stopping'])
export const beforeKept = (line: SeatLine): boolean => line.waits === true || BEFORE_KEPT.has(line.kind)

/**
 * The collapsed seat's look and line. A call its agent made comes first, in its sentence; then a
 * failure, in its own words; then the agent at work, with its line, or that it is being stopped,
 * whatever it said last; then what It cannot know of it, as the page's bar would say it; then the agent's last words, quietly, as a turn that ended
 * without a call is said everywhere. How long ago those words were said goes by the time itself, `now`,
 * as everywhere else, and only whether its machine is there by what was last heard (`heardBy`).
 */
export function seatLine(w: Workspace, status: WorkspaceStatus, now: number, failure: WorkspaceFailure | null = w.failure): SeatLine {
  const heard = heardBy(now)
  const app = appName(w.harness)
  const machine = w.machine.name && theirs(w.machine.name)
  if (w.call) return { kind: 'call', text: w.call.sentence }
  if (status === 'failed') {
    const words = failureOf(w, failure)
    return { kind: 'failed', text: `${app} ${words.state}`, after: words.short || undefined }
  }
  if (heldBy(w.facts, status, heard) === 'stopping') return { kind: 'stopping', text: 'Stopping' }
  if (status === 'working' || status === 'starting' || status === 'waiting') {
    const doing = doingNow(w)
    if (doing) return { kind: 'working', text: doing.text }
    if (status === 'waiting')
      return {
        kind: 'working',
        text: !machineOnline(w, heard)
          ? `Waiting for ${machine ?? 'its machine'} to come online`
          : queued(w.facts)
            ? `Waiting for one of ${machine ?? 'its machine'}’s other starts to end`
            : `Waiting for ${machine ?? 'its machine'} to start ${app}`,
      }
    if (status === 'starting') return { kind: 'working', text: `Starting ${app}` }
    return { kind: 'working', text: `${app} is working` }
  }
  if (status === 'unreachable')
    return {
      kind: 'unreachable',
      text: w.stopping ? 'Asked to stop' : `${machine ?? 'Its machine'} is not answering`,
      after: w.stopping ? `${machine ?? 'its machine'} is told when it is back` : `whether ${app} is still at work is not known`,
    }
  if (status === 'cut') return { kind: 'cut', text: 'Cut off when It stopped', after: 'type to carry on' }
  if (status === 'stopped') return { kind: 'stopped', text: 'Stopped', ...(w.said ? { after: w.said.text } : {}) }
  if (w.said) return { kind: 'idle', text: w.said.text, after: ago(w.said.at, now) }
  return { kind: 'idle', text: finishedSaid(app) }
}

/**
 * What the agent is doing in the turn or the run that is going on: the line it gave since that
 * began. The line stays with It until the agent gives another, and one from the turn before is not
 * what it does now.
 */
export function doingNow(w: { doing?: Workspace['doing']; facts?: WorkspaceFacts }): Workspace['doing'] {
  const turn = w.facts?.turn?.endedAt === null ? w.facts.turn.since : 0
  return w.doing && w.doing.at >= Math.max(turn, w.facts?.run?.since ?? 0) ? w.doing : null
}

/** What is said of an agent whose turn is over, where its last words are in view already, or are said by themselves. */
export const finishedSaid = (app: string): string => `${app} has finished its turn`

/**
 * How the agent stands, as it is said aloud: the seat's line, but that an agent at rest has
 * finished or was stopped, since its words are said by themselves as they come, and
 * never with how long ago that was, which would have it all read again each minute.
 */
export function standsSaid(line: SeatLine, app: string): string {
  if (line.kind === 'idle') return finishedSaid(app)
  if (line.kind === 'stopped') return line.text
  return [line.text, line.after ?? ''].filter(Boolean).map(theirs).join(' · ')
}

/**
 * Where what the person last typed has got to, as it is said aloud until the agent answers it: in
 * the words under it, but for how much of its files has gone, which changes all the while, and for
 * what was refused, which the box says.
 */
export function typedSaid(conversation: Said[], app: string): string {
  const last = conversation.at(-1)
  if (last?.who !== 'person' || !last.delivery || last.delivery.is === 'refused') return ''
  return last.delivery.is === 'uploading' ? 'Sending the files' : deliverySaid(last.delivery, app)
}

/** How long after it was done something that is settled is said in the bar over a page or a workspace. */
export const SETTLED_SAID_MS = 10 * 60_000
/**
 * The same for the bar over the workspace's page, where the eye finds it once the call that was
 * answered is gone and the seat is closed: that the agent has it, as the bar says it of what was done
 * on the page (`has`), until the agent says something, changes the page or ends its turn. Nothing of
 * what a stop or a failure took, which the seat says, nor of what was asked at the start.
 */
export function typedOver(
  conversation: Said[],
  app: string,
  since: { changed: number; ended: number },
  now: number,
): { at: number; became: string; has: boolean } | null {
  const last = conversation.at(-1)
  const became = typedSaid(conversation, app)
  if (!last || !became || last.first || last.delivery?.is === 'dropped' || last.delivery?.is === 'never') return null
  if (last.delivery?.is !== 'with') return { at: last.at, became, has: false }
  return Math.max(since.changed, since.ended) > last.at || now - last.at > SETTLED_SAID_MS ? null : { at: last.at, became: `${app} has it`, has: true }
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

/** One item of the menu at the end of the bar. */
export type MenuItem = 'all' | 'show' | 'fullscreen' | 'link' | 'terminal' | 'lock' | 'rename' | 'pin' | 'archive' | 'unarchive' | 'delete'
/**
 * The menu at the end of the bar, for a screen and what is open: a workspace, or a page that an agent
 * made from its own app (`page`), which has no conversation to go on with, goes by the name its agent
 * gives it, and is deleted where a workspace is archived, as their cards' menus have it. Stop is never in it: it is
 * always in view beside the agent's state while the agent works. One answer has one place: what is
 * in view in the bar already is not in it as well. A phone's bar may have to say something so long
 * that it takes the name's place, so the name is not counted on to be in view there.
 */
export function menuFor(
  w: Pick<Workspace, 'face' | 'harness' | 'via' | 'status'> & { archivedAt?: number | null },
  allowed: Allowed,
  /** What this browser and the backend can do: `pin` only where the backend pins (`TAKES.pins`). */
  can: { fullscreen: boolean; lock: boolean; screens: number; pin?: boolean; page?: boolean },
  /** What is in view in the bar already, which it then does not repeat: but on a phone, a name that renames when pressed and the buttons that lock, copy the link and go fullscreen. */
  inView: { title?: boolean; buttons?: boolean } = {},
): MenuItem[][] {
  const top: MenuItem[] = ['all']
  if (allowed.send && w.face && can.screens > 0) top.push('show')
  if (can.fullscreen && !inView.buttons) top.push('fullscreen')
  if (!inView.buttons) top.push('link')
  if (allowed.terminal && !can.page) top.push('terminal')
  if (can.lock && w.face && !inView.buttons) top.push('lock')
  const edit: MenuItem[] = []
  if (allowed.rename && !inView.title && !can.page) edit.push('rename')
  // Pinned while it is archived it would be under Pinned nowhere: its card under Archived offers no Pin either
  if (allowed.pin && can.pin !== false && !w.archivedAt) edit.push('pin')
  // One that is archived is brought back from where it was put away, as the list of them on Pages does
  if (allowed.archive) edit.push(can.page ? 'delete' : w.archivedAt ? 'unarchive' : 'archive')
  return edit.length ? [top, edit] : [top]
}

/** A folder put in a command so that a shell reads it as one word. */
export function quoted(path: string, system: string | null): string {
  if (system === 'win32') return /[\s&()^%!"]/.test(path) ? `"${path.replace(/"/g, '')}"` : path
  return /^[A-Za-z0-9_@%+=:,./~-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`
}

/**
 * A command that goes into a folder and then runs the app there, as the machine's shell takes it.
 * The folder is named whole: under `~` a shell looks only in the home of whoever pastes it, and the
 * site does not know whose home a folder is in.
 * On Windows the person may paste it into Windows PowerShell, PowerShell 7 or cmd, and no one line
 * runs in all three: Windows PowerShell has no `&&`, and in PowerShell `cd` takes no `/d`. So it
 * is two lines, each of which all three read alike: `pushd`, which changes the drive as well and
 * is PowerShell's name for its own Push-Location, into the folder in double quotes, which keep
 * spaces, `&` and the like from both; and then the app.
 */
function inFolder(folder: string, run: string, system: string | null): string {
  if (system === 'win32') return `pushd "${folder.replace(/"/g, '')}"\n${run}`
  return `cd ${quoted(folder, system).replace(/^'~\//, "~/'")} && ${run}`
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
  return run ? inFolder(folder, run, system) : null
}

/**
 * The command that runs the app in the folder in a terminal, in the mode it was started in, for a
 * start that failed before its agent said anything: Claude Code with the conversation id It chose.
 */
export function startCommand(harness: string, folder: string, mode: string | null, system: string | null, session: string | null = null): string | null {
  const chosen = startModeOf(harness, mode)
  const app: Record<string, string> = {
    'claude-code': `claude${chosen ? ` --permission-mode ${chosen}` : ''}${session ? ` --session-id ${session}` : ''}`,
    codex: 'codex',
    pi: 'pi',
    opencode: 'opencode',
    hermes: 'hermes',
  }
  return app[harness] ? inFolder(folder, app[harness], system) : null
}

/** A command as the view shows it, with a long conversation id shortened: the whole of it is what is copied. */
export const shortened = (command: string): string => command.replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '$1…')

/** Whether a message typed to a start that failed, or was stopped, starts it again: where It never learned its conversation, there is nothing for a message to go to. */
export const typingStartsAgain = (w: Pick<Workspace, 'bound'>, status: WorkspaceStatus): boolean => (status === 'failed' || status === 'stopped') && !w.bound

/** What a new start is given when the person types to a start that failed, or was stopped, before its conversation began: what they first asked, and what they typed now. */
export const promptAgain = (first: string, typed: string): string => (typed.trim() ? `${first.trim()}\n\n${typed.trim()}` : first.trim())
