// A workspace's view: the words for its state and its failures, the steps of its start, where
// each thing the person typed has got to, what each screen may do with it, its menu, the command
// that continues its conversation in a terminal, and what is typed kept until It has it.
import { ALIVE, START_FAILURES, type WorkspaceFacts } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { appChoiceName, appName } from './appmark'
import { admit, endingOf, kindOf } from './attach'
import { connectionIs } from './lib'
import { messageWorkspace, outboxBelongsTo, pendingMessages, workspaceOutbox } from './outbox'
import { fillComposer, isStartFill, takeStartFill } from './startfill'
import {
  allowedFor,
  conversationOf,
  deliveryOf,
  deliverySaid,
  failureWords,
  foldedSteps,
  folderSaid,
  heldBy,
  menuFor,
  modeLabel,
  modeNote,
  modeRan,
  promptAgain,
  resumeCommand,
  seatLine,
  shortened,
  startCommand,
  stateWord,
  stepsOf,
  stepTime,
  stoppable,
  toneOf,
  typingStartsAgain,
  type Workspace,
  waitsForYou,
} from './workspace-words'

const NOW = 1_800_000_000_000
const FACTS: WorkspaceFacts = {
  start: 'handed_off',
  startStopped: false,
  bound: true,
  via: null,
  run: { since: NOW - 60_000, stopping: false },
  turn: null,
  ended: null,
  stoppedAt: null,
  machine: { seenAt: NOW - 1000, off: false, revoked: false },
}
/** A workspace as `workspaces.get` gives it, at work in Claude Code on studio, which each test changes. */
function ws(over: Partial<Workspace> = {}): Workspace {
  return {
    key: 'wabcdefghijklmnop',
    title: 'Q4 numbers',
    harness: 'claude-code',
    via: null,
    machine: { id: 'm1', name: 'studio' },
    folder: 'money',
    folderPath: '/home/sam/notes/money',
    mode: 'auto',
    status: 'working',
    failure: null,
    stopping: false,
    facts: FACTS,
    said: null,
    doing: null,
    doings: [],
    waitsOn: null,
    call: null,
    pinned: false,
    milestones: { asked: NOW - 62_000, claimed: NOW - 61_800, began: NOW - 60_600, bound: NOW - 61_700, heard: null, ended: null },
    face: null,
    bound: true,
    conversation: '6f1c2a9e-0b1d-4c2e-9f00-1234567890ab',
    machineSeenAt: NOW - 1000,
    machineGone: false,
    messages: [
      { id: 'm0', who: 'person', text: 'Make me a dashboard', at: NOW - 62_000, actionId: 'a0', fate: 'handed', handedAt: NOW - 61_000, answers: null },
    ],
    turn: null,
    run: null,
    startedOn: null,
    stoppedAt: null,
    createdAt: NOW - 62_000,
    updatedAt: NOW - 1000,
    archivedAt: null,
    ...over,
  }
}

describe('what a workspace says of its state', () => {
  test('an agent that runs and has said nothing yet is starting, and one that has said something is working', () => {
    expect(stateWord('working', false, false)).toBe('is starting')
    expect(stateWord('working', false, true)).toBe('is working')
    expect(stateWord('waiting', false)).toBe('is starting')
    expect(stateWord('idle', false)).toBe('has finished its turn')
  })

  test('one that failed is said as its failure has it, and not as one the person stopped', () => {
    expect(stateWord('stopped', false)).toBe('stopped')
    expect(stateWord('failed', false)).toBe('could not start')
    const words = failureWords('exited', { app: 'Codex', machine: 'studio', folder: '~/x', mode: null, ranMs: 9000, code: 101, spoken: true })
    expect(stateWord('failed', false, true, words)).toBe('stopped with an error')
    expect(toneOf('failed', false)).toBe('failed')
  })

  test('what It cannot know of the agent is said as that: its machine not answering, or It stopping while it worked', () => {
    // In the words its card on Pages has for it
    expect(stateWord('unreachable', false)).toBe('is not answering')
    expect(stateWord('cut', false)).toBe('was cut off when It stopped')
    // Neither is amber, and neither is at work; Stop is kept for a machine that is not answering
    expect([toneOf('unreachable', false), toneOf('cut', false)]).toEqual(['idle', 'stopped'])
    expect([stoppable('unreachable'), stoppable('cut')]).toEqual([true, false])
  })

  test('a start that waits its turn or its machine, and a run being stopped, are not at work, and are said to be what they are', () => {
    const pending = { ...FACTS, start: 'pending' as const, bound: false, run: null }
    const held = (over: Partial<WorkspaceFacts>, status = 'waiting') => heldBy({ ...pending, ...over }, status as never, NOW)
    expect(held({ ahead: 3 })).toBe('waits')
    expect(held({ machine: { seenAt: NOW - ALIVE.onlineMs, off: false, revoked: false } })).toBe('waits')
    expect(held({ machine: { seenAt: NOW, off: true, revoked: false } })).toBe('waits')
    // Its machine is there and has room: it is on its way
    expect(held({ ahead: 2 })).toBeNull()
    expect(heldBy(FACTS, 'working', NOW)).toBeNull()
    const run = { since: NOW - 60_000, stopping: true }
    expect(heldBy({ ...FACTS, run }, 'working', NOW)).toBe('stopping')
    // A stop asked in the workspace makes it one that was stopped at once, and it is stopping until its machine has ended the run
    expect(heldBy({ ...FACTS, run, stoppedAt: NOW }, 'stopped', NOW)).toBe('stopping')
    // Over, or on a machine that is not there to say, it is said as that
    expect([
      heldBy({ ...FACTS, run: null, stoppedAt: NOW }, 'stopped', NOW),
      heldBy({ ...FACTS, run }, 'unreachable', NOW),
      heldBy(undefined, 'working', NOW),
    ]).toEqual([null, null, null])
    expect([stateWord('waiting', false, false, null, 'waits'), stateWord('working', false, true, null, 'stopping')]).toEqual([
      'is waiting to start',
      'is stopping',
    ])
    expect([toneOf('waiting', false, 'waits'), toneOf('working', false, 'stopping'), toneOf('working', true, 'stopping')]).toEqual(['idle', 'idle', 'needs'])
    // The seat says so whatever its agent said last
    for (const status of ['working', 'stopped'] as const)
      expect(seatLine(ws({ facts: { ...FACTS, run }, stopping: true, doing: { text: 'Matching rows', at: NOW } }), status, NOW)).toEqual({
        kind: 'stopping',
        text: 'Stopping',
      })
  })

  test('it waits for the person on a call alone, and says so first: one that finished its turn has finished', () => {
    expect(waitsForYou(ws({ waitsOn: 'call' }))).toBe(true)
    expect(waitsForYou(ws({ waitsOn: 'page' }))).toBe(false)
    expect(waitsForYou(ws({ waitsOn: 'words' }))).toBe(false)
    expect(waitsForYou(ws({ waitsOn: null }))).toBe(false)
    expect(stateWord('working', true)).toBe('is waiting for you')
    expect(toneOf('working', true)).toBe('needs')
    expect(toneOf('starting', false)).toBe('working')
    expect(toneOf('failed', false)).toBe('failed')
    expect(toneOf('stopped', false)).toBe('stopped')
  })

  test('a folder in the home folder of whoever runs It is written with ~', () => {
    expect(folderSaid('/home/sam/notes/money')).toBe('~/notes/money')
    expect(folderSaid('/Users/sam')).toBe('~')
    expect(folderSaid('/srv/data')).toBe('/srv/data')
  })

  test('the folder that everyone on a Mac or on Windows shares is nobody’s home', () => {
    expect(folderSaid('/Users/Shared/site')).toBe('/Users/Shared/site')
    expect(folderSaid('C:\\Users\\Public\\site')).toBe('C:\\Users\\Public\\site')
    expect(folderSaid('/Users/Sharedan/site')).toBe('~/site')
  })
})

describe('how it asks', () => {
  test('goes by the name it is chosen by in the composer, in the steps, in the open seat and in a failure alike', () => {
    expect(modeLabel('claude-code', 'bypassPermissions')).toBe('Never asks')
    expect(modeLabel('codex', 'read-only')).toBe('Asks first')
    // One the composer has no name of its own for keeps the app's, and an app with no modes has none
    expect(modeLabel('codex', null)).toBe('Approve for me')
    expect(modeLabel('pi', null)).toBeNull()
    expect(stepsOf(ws({ mode: 'bypassPermissions' }), 'working', NOW)[1]!.text).toBe('Claude Code started in ~/notes/money · Never asks')
    // One that ran in less than was chosen is said to run in what it ran in, and why by the same names, for as long as the run is its latest
    const less = ws({ mode: 'bypassPermissions', note: 'refused:bypassPermissions:auto:start' })
    expect(modeRan(less)).toBe('Auto')
    expect(stepsOf(less, 'working', NOW)[1]!.text).toBe('Claude Code started in ~/notes/money · Auto')
    expect(modeNote(less.harness, less.note)).toBe('Claude Code would not run in “Never asks” here, so It started it in “Auto”, which allows less.')
    // Functions from before it was kept say nothing of it, and nothing is said
    expect([modeRan(ws({ mode: 'bypassPermissions' })), modeNote('claude-code', undefined)]).toEqual(['Never asks', null])
    const ctx = { app: 'Codex', machine: 'studio', folder: '~/x', mode: modeLabel('codex', 'full-access'), ranMs: null }
    expect(failureWords('t3_mode', ctx).happened).toBe('T3 Code would not run the thread in “Never asks”.')
  })
})

describe('how long a run took', () => {
  test('is seconds under a minute, and after it the clock for a step and minutes with their unit for the lines folded into one row, and never 60 seconds', () => {
    const lines = (ms: number) => [
      { text: 'Reading', at: NOW },
      { text: 'Writing', at: NOW + ms },
    ]
    expect([stepTime(1400), stepTime(59_960), stepTime(133_000)]).toEqual(['1.4 s', '59.9 s', '2:13'])
    // That row stands among the times of the messages, one of which `11:24` would be taken for
    expect([42_000, 59_600, 119_600, 684_000, 7_500_000].map((ms) => foldedSteps(lines(ms)))).toEqual([
      '2 steps · 42 s',
      '2 steps · 1 min',
      '2 steps · 2 min',
      '2 steps · 11 min 24 s',
      '2 steps · 2 h 5 min',
    ])
  })
})

describe('the steps of a start', () => {
  test('before its machine takes it, it waits for the machine, and says so of a machine that is off', () => {
    const waiting = ws({ milestones: { asked: NOW - 5000, claimed: null, began: null, bound: null, heard: null, ended: null } })
    expect(stepsOf(waiting, 'waiting', NOW)).toEqual([{ kind: 'now', text: 'Waiting for studio to take the start', since: NOW - 5000 }])
    const off = stepsOf({ ...waiting, machineSeenAt: NOW - 2 * 3_600_000 }, 'waiting', NOW)
    expect(off[0]!.kind).toBe('wait')
    expect(off[0]!.text).toBe('studio is off, seen 2 h ago. The start waits until it is back')
  })

  test('once it runs, each step says how long after the person asked it came, and the agent is waited for', () => {
    const steps = stepsOf(ws(), 'working', NOW)
    expect(steps.map((s) => s.text)).toEqual([
      'Asked studio to start Claude Code',
      'Claude Code started in ~/notes/money · Auto',
      'Waiting for Claude Code to say what it is doing',
    ])
    expect(steps[0]!.at).toBe('0.2 s')
    expect(steps[1]!.at).toBe('1.4 s')
    expect(steps[2]!.since).toBe(NOW - 60_600)
  })

  test('they fold into one line once the agent has said something', () => {
    const w = ws({ milestones: { ...ws().milestones, heard: NOW - 50_000 }, doing: { text: 'Reading', at: NOW - 50_000 } })
    expect(stepsOf(w, 'working', NOW)).toEqual([{ kind: 'done', text: 'Started on studio in ~/notes/money · Auto', at: '1.4 s' }])
  })

  test('a start that failed says how, with the app’s exit code where it gave one', () => {
    const ended = { at: NOW - 58_600, outcome: 'failed' as const, failure: 'exited', code: 1 }
    const w = ws({ status: 'failed', failure: 'exited', milestones: { ...ws().milestones, ended } })
    const last = stepsOf(w, 'failed', NOW).at(-1)!
    expect(last.kind).toBe('bad')
    expect(last.text).toBe('Claude Code stopped two seconds later, with code 1, before it said anything')
  })

  test('a run that has ended waits for nothing: no step goes on counting', () => {
    const ended = { at: NOW - 59_000, outcome: 'ok' as const, failure: null, code: 0 }
    const w = ws({ milestones: { ...ws().milestones, ended } })
    const steps = stepsOf(w, 'idle', NOW)
    expect(steps.map((s) => s.kind)).toEqual(['done', 'done'])
    expect(steps.some((s) => s.since !== undefined)).toBe(false)
  })

  test('a folder that could not be used is not said to have had the app started in it', () => {
    const ended = { at: NOW - 60_000, outcome: 'failed' as const, failure: 'folder_gone', code: null }
    const w = ws({ status: 'failed', failure: 'folder_gone', milestones: { ...ws().milestones, ended } })
    expect(stepsOf(w, 'failed', NOW).map((s) => s.text)).toEqual(['Asked studio to start Claude Code', 'That folder could not be used on studio'])
  })

  test('a machine not answering, and It stopping while the agent worked, are steps of their own, after what the agent said too', () => {
    const spoken = ws({ milestones: { ...ws().milestones, heard: NOW - 50_000 }, doing: { text: 'Reading', at: NOW - 50_000 } })
    const away = stepsOf({ ...spoken, facts: { ...FACTS, machine: { seenAt: NOW - 180_000, off: false, revoked: false } } }, 'unreachable', NOW)
    expect(away.map((s) => [s.kind, s.text])).toEqual([
      ['done', 'Started on studio in ~/notes/money · Auto'],
      ['wait', 'studio is not answering, seen 3 min ago. Whether Claude Code is still at work there is not known'],
    ])
    expect(stepsOf(spoken, 'cut', NOW).at(-1)).toEqual({
      kind: 'bad',
      text: 'It stopped on studio while Claude Code was at work, which ended it there. What you type carries the conversation on',
    })
  })

  test('a start that waits for the others its machine runs at once says so, and the time it has waited', () => {
    const waiting = ws({ milestones: { asked: NOW - 5000, claimed: null, began: null, bound: null, heard: null, ended: null } })
    expect(stepsOf({ ...waiting, facts: { ...FACTS, start: 'pending', ahead: 2 } }, 'waiting', NOW)[0]!.text).toBe('Waiting for studio to take the start')
    expect(stepsOf({ ...waiting, facts: { ...FACTS, start: 'pending', ahead: 3 } }, 'waiting', NOW)[0]).toEqual({
      kind: 'wait',
      text: 'Waiting for studio, which starts three agents at a time. This one begins as soon as there is room for it',
      others: true,
      since: NOW - 5000,
    })
    expect(seatLine({ ...waiting, facts: { ...FACTS, start: 'pending', ahead: 3 } }, 'waiting', NOW).text).toBe(
      'Waiting for one of studio’s other starts to end',
    )
  })

  test('a T3 Code start is asked of T3 Code', () => {
    expect(stepsOf(ws({ via: 't3' }), 'working', NOW)[0]!.text).toBe('Asked studio to open a T3 Code thread for Claude Code')
  })
})

describe('why a start failed', () => {
  test('every failure code has a headline, a sentence of what happened and one of what to do, a step, and words for the seat', () => {
    for (const code of [...START_FAILURES, 'not_woken' as const]) {
      const words = failureWords(code, { app: 'Codex', machine: 'studio', folder: '~/x', mode: 'Auto', ranMs: 2000, code: 1 })
      expect(words.headline.length, code).toBeGreaterThan(10)
      // A sentence each, which may begin with a machine's own name in its own case
      expect(words.happened, code).toMatch(/^\S.{8,}\.$/)
      expect(words.todo, code).toMatch(/^[A-Z].*\.$/)
      expect(words.step, code).not.toMatch(/\.$/)
      expect(words.short.length, code).toBeGreaterThan(3)
      expect(words.state, code).toMatch(/^[a-z]/)
      expect(words.mark, code).toMatch(/^[A-Z].{3,22}$/)
    }
  })

  test('where the reason is in the app, it says that It does not read what an agent prints, and where to look', () => {
    const words = failureWords('exited', { app: 'Claude Code', machine: 'studio', folder: '~/notes/money', mode: 'Auto', ranMs: 2000, code: 1 })
    expect(`${words.happened} ${words.todo}`).toBe(
      'Claude Code started on studio and stopped two seconds later, with code 1, before it said anything through It. It does not read what an agent prints, so the reason is in Claude Code itself. Running Claude Code in that folder in a terminal on studio shows it.',
    )
    expect(words.step).toBe('Claude Code stopped two seconds later, with code 1, before it said anything')
    expect([words.headline, words.state, words.mark]).toEqual(['Claude Code could not start this workspace', 'could not start', 'Could not start'])
    expect(words.showsInTerminal).toBe(true)
    expect(words.short).toBe('its turn ended with code 1')
    expect(failureWords('not_found', { app: 'Pi', machine: 'studio', folder: '~', mode: null, ranMs: null }).remedies).toContain('machines')
  })

  test('an agent that had said something and then stopped with an error had begun, and is not said to have failed to start', () => {
    const words = failureWords('exited', { app: 'Codex', machine: 'studio', folder: '~/x', mode: null, ranMs: 9000, code: 101, spoken: true })
    expect([words.headline, words.state, words.mark]).toEqual(['Codex stopped with an error', 'stopped with an error', 'Stopped with an error'])
    expect(words.happened).toBe('Codex was at work on studio and stopped with an error, nine seconds after it began, with code 101.')
    expect(words.step).toBe('Codex stopped with an error after nine seconds of work, with code 101')
    // The seat says that it stopped with an error, and after it the code, or nothing: not the same again
    expect(words.short).toBe('its turn ended with code 101')
    expect(words.remedies).not.toContain('folder')
  })

  test('a conversation its machine could not reopen says why, in the machine’s words, and how to reach it', () => {
    const words = failureWords('not_woken', { app: 'Codex', machine: 'studio', folder: '~/x', mode: null, ranMs: null, why: 'Codex exited with 1.' })
    expect(words.happened).toBe('studio tried to reopen Codex’s conversation for what you sent, and could not: Codex exited with 1.')
    expect(words.todo).toBe('It does not try again until the conversation runs. Open it in Codex yourself, and what you sent reaches it there.')
    expect([words.state, words.mark, words.short]).toEqual(['could not be reopened', 'Could not reopen', 'Codex exited with 1'])
    // Starting it again afresh would leave its conversation behind: the command that carries it on is given instead
    expect([words.remedies, words.showsInTerminal]).toEqual([[], true])
    const w = ws({ status: 'failed', failure: 'not_woken', facts: { ...FACTS, woke: { at: NOW, why: 'Codex exited with 1' } } })
    expect(seatLine(w, 'failed', NOW)).toEqual({ kind: 'failed', text: 'Claude Code could not be reopened', after: 'Codex exited with 1' })
  })

  test('a machine that was removed, or an agent that never used It, is said as that, and not as a start that could not start', () => {
    const ctx = { app: 'Codex', machine: 'Den', folder: '~/x', mode: null, ranMs: null }
    expect([failureWords('machine_gone', ctx).headline, failureWords('machine_gone', ctx).mark]).toEqual(['Den was removed from It', 'Machine removed'])
    expect([failureWords('never_joined', ctx).headline, failureWords('never_joined', ctx).mark]).toEqual(['Codex finished without using It', 'Never used It'])
  })

  test('a start cut off as its app was being started says that it may never have begun, and offers Try again', () => {
    const words = failureWords('cut_off', { app: 'Claude Code', machine: 'studio', folder: '~/x', mode: null, ranMs: null })
    expect(words.happened).toBe('It stopped on studio just as it was starting Claude Code, so Claude Code may never have begun.')
    expect(words.todo).toBe('Try again. It never starts what you asked a second time by itself.')
    expect(words.remedies[0]).toBe('retry')
    expect(START_FAILURES).toContain('cut_off')
  })

  test('there is something to stop while a run or a turn goes on or a start is on its way, whatever the agent waits on', () => {
    expect(['working', 'starting', 'waiting', 'unreachable'].every((s) => stoppable(s as never))).toBe(true)
    expect(['idle', 'failed', 'stopped', 'cut'].some((s) => stoppable(s as never))).toBe(false)
  })

  test('a start its machine could not make as it was given points to its folder first, and to an older It only after', () => {
    const words = failureWords('invalid', { app: 'Codex', machine: 'studio', folder: 'C:', mode: null, ranMs: null })
    expect(words.happened).toBe(
      'studio could not make that start as it was given, as where its folder is not a whole path there, such as /home/ana/notes or C:\\Users\\Ana\\notes.',
    )
    expect(words.remedies[0]).toBe('folder')
  })

  test('a thread T3 Code refused to open says so, and offers the app by itself', () => {
    const words = failureWords('t3_refused', { app: 'Codex', machine: 'studio', folder: '~/x', mode: null, ranMs: null })
    expect(words.happened).toBe('T3 Code on studio refused to open a thread for Codex.')
    expect(words.remedies[0]).toBe('other-app')
  })

  test('typing to a start that never joined its conversation starts it again with what was typed added', () => {
    expect(typingStartsAgain({ bound: false }, 'failed')).toBe(true)
    expect(typingStartsAgain({ bound: true }, 'failed')).toBe(false)
    expect(typingStartsAgain({ bound: false }, 'working')).toBe(false)
    // One stopped before it began has no conversation either, and one stopped at work goes on with its own
    expect(typingStartsAgain({ bound: false }, 'stopped')).toBe(true)
    expect(typingStartsAgain({ bound: true }, 'stopped')).toBe(false)
    expect(promptAgain('Make a dashboard', '  use the June file too ')).toBe('Make a dashboard\n\nuse the June file too')
  })
})

describe('where what the person typed has got to', () => {
  test('each fate is said in its own words', () => {
    expect(deliveryOf('handed', ws(), 'working', NOW, NOW)).toEqual({ is: 'with' })
    expect(deliveryOf('claimed', ws(), 'working', NOW, NOW)).toEqual({ is: 'sent' })
    expect(deliveryOf('held', ws(), 'working', NOW, NOW)).toEqual({ is: 'waits' })
    expect(deliveryOf('dropped', ws(), 'working', NOW, NOW)).toEqual({ is: 'dropped' })
    expect(deliveryOf(null, ws(), 'working', NOW, NOW)).toBeUndefined()
    expect(deliverySaid({ is: 'dropped' }, 'Claude Code')).toBe('Not given to Claude Code: you stopped it first')
    expect(deliverySaid({ is: 'dropped' }, null)).toBe('Not given to your agent: you stopped it first')
  })

  test('one that a stop took can be sent again, until it was, or its agent has said something since', () => {
    const said = (id: string, who: 'person' | 'agent', text: string, more = {}) => ({
      id,
      who,
      text,
      at: NOW,
      actionId: id,
      fate: null,
      handedAt: null,
      answers: null,
      ...more,
    })
    const dropped = { fate: 'dropped' as const }
    const w = ws()
    const again = (...more: Workspace['messages']) =>
      conversationOf({ ...w, messages: [...w.messages, ...more] }, [], 'stopped', NOW, true).flatMap((m) => (m.again ? [m.text] : []))
    const pounds = said('a', 'person', 'Prices in pounds', dropped)
    const two = said('b', 'person', 'And two columns', dropped)
    expect(again(pounds, two)).toEqual(['Prices in pounds', 'And two columns'])
    expect(again(pounds, two, said('c', 'person', 'Prices in pounds', { fate: 'waiting' }))).toEqual(['And two columns'])
    expect(again(pounds, two, said('d', 'agent', 'Here it is'))).toEqual([])
    // So can one that waits for an agent that failed or was stopped before it had a conversation: it would wait for ever
    const held = conversationOf({ ...w, bound: false, messages: [...w.messages, { ...pounds, fate: 'held' }] }, [], 'stopped', NOW, true)[1]!
    expect([deliverySaid(held.delivery!, 'Codex'), held.again]).toEqual(['Not given to Codex: it never began', true])
    // Its files are in this browser no more, and an answer was to a call that the stop ended
    expect(again({ ...pounds, files: [{ name: 'a.png', type: 'image/png', size: 9 }] }, { ...two, answers: { call: 'c1', sentence: 'Which?' } })).toEqual([])
  })

  test('one that waits while its machine is off names the machine, as the bar over a page does, and not one that was removed', () => {
    const typed = {
      id: 'm1',
      who: 'person' as const,
      text: 'And a chart',
      at: NOW - 60_000,
      actionId: 'a1',
      fate: 'waiting' as const,
      handedAt: null,
      answers: null,
    }
    const said = (over: Partial<Workspace>) => {
      const w = ws(over)
      return deliverySaid(conversationOf({ ...w, messages: [...w.messages, typed] }, [], 'idle', NOW, true)[1]!.delivery!, 'Codex')
    }
    expect(said({ machineSeenAt: null })).toBe('Waits until studio is on')
    expect(said({ machineSeenAt: NOW - 200_000 })).toBe('Waits until studio is on')
    expect(said({ machineSeenAt: null, machineGone: true })).toBe('Waits until Codex can listen')
    expect(said({})).toBe('Waits until Codex can listen')
  })

  test('one offered to a conversation that is not running waits until the agent can listen, after a moment', () => {
    expect(deliveryOf('waiting', ws(), 'idle', NOW - 1000, NOW)).toEqual({ is: 'sent' })
    expect(deliveryOf('waiting', ws(), 'idle', NOW - 10_000, NOW)).toEqual({ is: 'waits' })
  })

  test('one held for a turn that is running says the agent gets it when it is free, as a click on its page does, and not that it has it', () => {
    expect(deliveryOf('waiting', ws(), 'working', NOW - 1000, NOW)).toEqual({ is: 'sent' })
    expect(deliveryOf('waiting', ws(), 'working', NOW - 10_000, NOW)).toEqual({ is: 'busy' })
    expect(deliverySaid({ is: 'busy' }, 'Claude Code')).toBe('Sent. Claude Code is busy, and gets it when it is free')
  })

  test('what this browser still holds is shown at once as the person’s, sending, saved or refused', () => {
    const said = conversationOf(
      ws(),
      [
        { id: 'x', text: 'one', at: NOW, sending: true },
        { id: 'y', text: 'two', at: NOW, sending: false },
        { id: 'z', text: 'three', at: NOW, sending: false, refused: 'A message is at most 4000 characters.' },
      ],
      'working',
      NOW,
      true,
    )
    expect(said[0]!.first).toBe(true)
    expect(said.slice(1).map((m) => m.delivery)).toEqual([{ is: 'sending' }, { is: 'saved' }, { is: 'refused', why: 'A message is at most 4000 characters.' }])
    // One that It was there for and did not take is said to wait for that, and for It only while it is away
    const full = { id: 'x', text: 'one', at: NOW - 5000, sending: true, notYet: 'Too many actions on this page are waiting for its agent' }
    const waits = (connected: boolean) => conversationOf(ws(), [full], 'working', NOW, connected)[1]!.delivery!
    expect(deliverySaid(waits(true), 'Codex')).toBe('Not sent yet. Too many actions on this page are waiting for its agent. It goes by itself once it can')
    expect(waits(false)).toEqual({ is: 'saved' })
    // Without a connection, nothing is said to be on its way, and nor is one that has not been taken after a few seconds
    expect(conversationOf(ws(), [{ id: 'x', text: 'one', at: NOW - 5000, sending: true }], 'working', NOW, true)[1]!.delivery).toEqual({ is: 'saved' })
    expect(conversationOf(ws(), [{ id: 'x', text: 'one', at: NOW, sending: true }], 'working', NOW, false)[1]!.delivery).toEqual({ is: 'saved' })
  })
})

describe('the seat', () => {
  test('a call its agent made comes first, then a failure, then the agent at work, then what is not known, then its last words', () => {
    const call = { id: 'q', sentence: 'May I write it?', at: NOW, framed: true }
    expect(seatLine(ws({ call, waitsOn: 'call' }), 'working', NOW)).toEqual({ kind: 'call', text: 'May I write it?' })
    // A call outlives the run's failure: it can still be answered
    expect(seatLine(ws({ call, waitsOn: 'call', failure: 'exited' }), 'failed', NOW).kind).toBe('call')
    expect(seatLine(ws({ failure: 'exited' }), 'failed', NOW)).toEqual({
      kind: 'failed',
      text: 'Claude Code could not start',
      after: 'it ended before it said anything',
    })
    expect(seatLine(ws({ doing: { text: 'Matching rows', at: NOW } }), 'working', NOW)).toEqual({ kind: 'working', text: 'Matching rows' })
    expect(seatLine(ws(), 'unreachable', NOW)).toEqual({
      kind: 'unreachable',
      text: 'studio is not answering',
      after: 'whether Claude Code is still at work is not known',
    })
    expect(seatLine(ws(), 'cut', NOW)).toEqual({ kind: 'cut', text: 'Cut off when It stopped', after: 'type to carry on' })
    expect(seatLine(ws({ said: { text: 'Done', at: NOW - 240_000 } }), 'idle', NOW)).toEqual({ kind: 'idle', text: 'Done', after: '4 min ago' })
  })

  test('while It is away, the age of the agent’s last words goes on, and its machine is as it was last heard', () => {
    const LOST = NOW - 3_600_000
    connectionIs(false, LOST)
    try {
      expect(seatLine(ws({ said: { text: 'Done', at: LOST - 900_000 } }), 'idle', NOW).after).toBe('1 h ago')
      expect(seatLine(ws({ machineSeenAt: LOST - 1000 }), 'waiting', NOW).text).toBe('Waiting for studio to start Claude Code')
      // Off already when It was last heard from, it is so still
      expect(seatLine(ws({ machineSeenAt: LOST - ALIVE.onlineMs }), 'waiting', NOW).text).toBe('Waiting for studio to come online')
    } finally {
      connectionIs(true, LOST + 60_000)
    }
  })

  test('a turn that ended on its page without a call is said quietly, in the agent’s last words, and not as waiting for the person', () => {
    const face = { slug: 'looks', title: 'Three looks', version: 1 }
    expect(seatLine(ws({ face, waitsOn: 'page', said: { text: 'Pick one on the page', at: NOW } }), 'idle', NOW)).toEqual({
      kind: 'idle',
      text: 'Pick one on the page',
      after: 'just now',
    })
    expect(toneOf('idle', waitsForYou(ws({ face, waitsOn: 'page' })))).toBe('idle')
    expect(stateWord('idle', waitsForYou(ws({ waitsOn: 'words' })))).toBe('has finished its turn')
  })

  test('only the owner’s own browsers type to it, stop it, answer, rename, pin, archive or send it to a screen', () => {
    const screen = allowedFor('screen')
    expect(Object.values(screen).every((v) => v === false)).toBe(true)
    expect(Object.values(allowedFor(null)).every((v) => v === false)).toBe(true)
    expect(Object.values(allowedFor('owner')).every((v) => v === true)).toBe(true)
  })

  test('its menu holds what a page’s bar would, never Stop, and a screen is offered only what changes nothing', () => {
    const face = { slug: 'q4', title: 'Q4', version: 1 }
    const can = { fullscreen: true, lock: true, screens: 2 }
    expect(menuFor(ws({ face }), allowedFor('owner'), can)).toEqual([
      ['all', 'show', 'fullscreen', 'link', 'terminal', 'lock'],
      ['rename', 'pin', 'archive'],
    ])
    expect(menuFor(ws({ face }), allowedFor('screen'), can)).toEqual([['all', 'fullscreen', 'link', 'lock']])
    // Before a page there is nothing to show elsewhere or lock to
    expect(menuFor(ws(), allowedFor('owner'), can)[0]).toEqual(['all', 'fullscreen', 'link', 'terminal'])
    expect(menuFor(ws({ face }), allowedFor('owner'), { fullscreen: false, lock: false, screens: 0 })[0]).toEqual(['all', 'link', 'terminal'])
    expect(menuFor(ws({ face }), allowedFor('owner'), can).flat()).not.toContain('stop')
  })
})

describe('the menu of a page that an agent made from its own app', () => {
  test('pins it, shows it on a screen and deletes it, as its card does, and offers nothing of a conversation', () => {
    const page = ws({ face: { slug: 'q4', title: 'Q4', version: 1 } })
    const can = { fullscreen: true, lock: true, screens: 1, page: true }
    expect(menuFor(page, allowedFor('owner'), can, { buttons: true })).toEqual([
      ['all', 'show'],
      ['pin', 'delete'],
    ])
    // On a phone it has the buttons that the bar has no room for there, and a screen is offered only what changes nothing
    expect(menuFor(page, allowedFor('owner'), can)[0]).toEqual(['all', 'show', 'fullscreen', 'link', 'lock'])
    expect(menuFor(page, allowedFor('screen'), can)).toEqual([['all', 'fullscreen', 'link', 'lock']])
  })
})

describe('continuing in a terminal', () => {
  test('each app’s own way of resuming a conversation, in its folder', () => {
    const id = 'abc-123'
    expect(resumeCommand('claude-code', null, id, '/home/sam/notes/money', 'linux')).toBe('cd /home/sam/notes/money && claude --resume abc-123')
    expect(resumeCommand('codex', null, id, '/srv/x', 'darwin')).toBe('cd /srv/x && codex resume abc-123')
    expect(resumeCommand('pi', null, id, '/srv/x', 'linux')).toBe('cd /srv/x && pi --session abc-123')
    expect(resumeCommand('opencode', null, id, '/srv/x', 'linux')).toBe('cd /srv/x && opencode --session abc-123')
    expect(resumeCommand('hermes', null, id, '/srv/x', 'linux')).toBe('cd /srv/x && hermes chat --resume abc-123')
  })

  test('it goes into the very folder, whoever’s home that is under, and into one that was typed with ~', () => {
    expect(resumeCommand('codex', null, 'c1', '/Users/Shared/site', 'darwin')).toBe('cd /Users/Shared/site && codex resume c1')
    expect(resumeCommand('codex', null, 'c1', '/home/other/site', 'linux')).toBe('cd /home/other/site && codex resume c1')
    expect(startCommand('codex', '~/My Notes', null, 'linux')).toBe("cd ~/'My Notes' && codex")
  })

  test('a folder with spaces is quoted for the machine’s shell, and on Windows the drive goes with it', () => {
    expect(resumeCommand('codex', null, 'c1', '/home/sam/My Notes', 'linux')).toBe("cd '/home/sam/My Notes' && codex resume c1")
    expect(resumeCommand('codex', null, 'c1', "/srv/it's", 'linux')).toBe("cd '/srv/it'\\''s' && codex resume c1")
  })

  test('on Windows it is two lines that Windows PowerShell, PowerShell 7 and cmd each run alike, into the folder on its drive', () => {
    expect(resumeCommand('codex', null, 'c1', 'C:\\Work\\My Notes', 'win32')).toBe('pushd "C:\\Work\\My Notes"\ncodex resume c1')
    expect(resumeCommand('claude-code', null, 'c1', "D:\\R&D's (old)", 'win32')).toBe('pushd "D:\\R&D\'s (old)"\nclaude --resume c1')
    expect(startCommand('codex', 'C:\\x', null, 'win32')).toBe('pushd "C:\\x"\ncodex')
    // No line joins two commands in a way one of the three shells refuses
    for (const line of resumeCommand('codex', null, 'c1', 'C:\\a b', 'win32')!.split('\n')) expect(line).not.toMatch(/&&|;|\/d\b/)
  })

  test('there is none without a conversation, nor for one a T3 Code thread holds, nor for an app It does not know', () => {
    expect(resumeCommand('claude-code', null, null, '/x', 'linux')).toBeNull()
    expect(resumeCommand('claude-code', 't3', 'c1', '/x', 'linux')).toBeNull()
    expect(resumeCommand('openclaw', null, 'c1', '/x', 'linux')).toBeNull()
  })

  test('a start that said nothing is run again as It ran it, with its mode and Claude Code’s chosen id', () => {
    expect(startCommand('claude-code', '/home/sam/notes/money', 'auto', 'linux', '6f1c2a9e-0b1d-4c2e-9f00-1234567890ab')).toBe(
      'cd /home/sam/notes/money && claude --permission-mode auto --session-id 6f1c2a9e-0b1d-4c2e-9f00-1234567890ab',
    )
    expect(startCommand('codex', '/srv/x', null, 'linux')).toBe('cd /srv/x && codex')
    expect(shortened('claude --resume 6f1c2a9e-0b1d-4c2e-9f00-1234567890ab')).toBe('claude --resume 6f1c2a9e…')
  })
})

describe('what is typed to a workspace', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('it.display', 'a-display-key-000001')
    outboxBelongsTo(null)
    outboxBelongsTo('alice')
  })
  const client = (answer: () => Promise<unknown>) => {
    const calls: { name: string; args: Record<string, unknown> }[] = []
    const mutation = vi.fn((fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never)
      if (name === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
      calls.push({ name, args })
      return answer()
    })
    return { client: { mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never, calls }
  }

  test('it is sent to the workspace, under the id it was given, and nothing is kept once It has it', async () => {
    const { client: c, calls } = client(() => Promise.resolve({ actionId: 'act1' }))
    await expect(messageWorkspace(c, 'alice', 'wabcdefghijklmnop', 'typed-0001', 'Make C less loud')).resolves.toEqual({ actionId: 'act1' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.name).toBe('workspaces:message')
    expect(calls[0]!.args).toMatchObject({
      key: 'wabcdefghijklmnop',
      text: 'Make C less loud',
      clientActionId: 'typed-0001',
      displayKey: 'a-display-key-000001',
    })
    expect(pendingMessages('alice', workspaceOutbox('wabcdefghijklmnop'))).toEqual([])
  })

  test('one that could not reach It is kept in this browser, to be sent again, and shown as the person’s', async () => {
    const { client: c } = client(() => Promise.reject(new Error('the connection dropped')))
    await expect(messageWorkspace(c, 'alice', 'wabcdefghijklmnop', 'typed-0002', 'still here')).rejects.toThrow()
    const held = pendingMessages('alice', workspaceOutbox('wabcdefghijklmnop'))
    expect(held.map((h) => [h.id, h.text, h.refused])).toEqual([['typed-0002', 'still here', undefined]])
    // Another person's, and another workspace's, are not among them
    expect(pendingMessages('bob', workspaceOutbox('wabcdefghijklmnop'))).toEqual([])
    expect(pendingMessages('alice', workspaceOutbox('wzzzzzzzzzzzzzzzz'))).toEqual([])
  })

  test('one It refused for good is kept with why, for the person to read, and is not sent again', async () => {
    const { client: c, calls } = client(() => Promise.reject(new ConvexError({ code: 'invalid', message: 'There is nothing to send.' })))
    await expect(messageWorkspace(c, 'alice', 'wabcdefghijklmnop', 'typed-0003', 'x')).rejects.toBeInstanceOf(ConvexError)
    expect(pendingMessages('alice', workspaceOutbox('wabcdefghijklmnop'))[0]!.refused).toBe('There is nothing to send.')
    expect(calls).toHaveLength(1)
  })

  test('an app is named by what runs the agent where it acts, and by how it runs where that is read', () => {
    expect(appName('claude-code')).toBe('Claude Code')
    expect(appName('codex')).toBe('Codex')
    expect(appChoiceName('codex', 't3')).toBe('Codex in T3 Code')
    expect(appChoiceName('codex', null)).toBe('Codex')
    expect(appName(null)).toBe('Your agent')
    // The agent in a T3 Code thread acts as itself, wherever its words are said
    expect(seatLine(ws({ via: 't3', status: 'working', doing: null }), 'working', NOW).text).toBe('Claude Code is working')
  })
})

describe('one answer, one place', () => {
  test('the menu leaves out what is in view in the bar already: a name that renames when pressed, and the buttons that lock, copy the link and go fullscreen', () => {
    const face = { slug: 'q4', title: 'Q4', version: 1 }
    const can = { fullscreen: true, lock: true, screens: 1 }
    expect(menuFor(ws({ face }), allowedFor('owner'), can, { title: true, buttons: true })).toEqual([
      ['all', 'show', 'terminal'],
      ['pin', 'archive'],
    ])
    // On a phone, where the name needs the room, the bar has none of those buttons and the menu has them all
    expect(menuFor(ws({ face }), allowedFor('owner'), can, { title: true })[0]).toEqual(['all', 'show', 'fullscreen', 'link', 'terminal', 'lock'])
    // Nor is the name there while the bar has much to say, so that the menu renames it as well
    expect(menuFor(ws({ face }), allowedFor('owner'), can).flat()).toContain('rename')
    // Pinning is offered only where the backend pins
    expect(menuFor(ws({ face }), allowedFor('owner'), { ...can, pin: false }).flat()).not.toContain('pin')
    expect(menuFor(ws({ face }), allowedFor('owner'), { ...can, pin: true }).flat()).toContain('pin')
    // One that is archived is brought back from its menu, and not archived again
    // And is not pinned meanwhile: it would be under Pinned nowhere, and its card under Archived offers no Pin either
    expect(menuFor(ws({ face, archivedAt: NOW }), allowedFor('owner'), can).at(-1)).toEqual(['rename', 'unarchive'])
  })
})

describe('files sent with what is typed', () => {
  test('each that can go is taken, and what cannot is said in a sentence: one too large, one too many, a folder', () => {
    const f = (name: string, size: number, folder = false) => ({ name, size, folder })
    expect(admit([], [f('a.png', 10), f('b.md', 20)])).toEqual({ taken: [f('a.png', 10), f('b.md', 20)], refused: null })
    const big = admit([], [f('film.mov', 2 * 1024 ** 3)])
    expect(big.taken).toEqual([])
    expect(big.refused).toBe('“film.mov” is 2 GB, and a file that goes with a message is at most 1 GB.')
    const many = admit(
      Array.from({ length: 9 }, () => ({ size: 1 })),
      [f('x', 1), f('y', 1), f('z', 1)],
    )
    expect(many.taken.map((t) => t.name)).toEqual(['x'])
    expect(many.refused).toBe('At most 10 files go with one message, so 2 were left out.')
    expect(admit([], [f('photos', 0, true)]).refused).toBe('“photos” is a folder. Add the files in it instead.')
    // Together they may come to no more than one message carries
    const whole = admit([{ size: 1.5 * 1024 ** 3 }], [f('rest.zip', 0.9 * 1024 ** 3)])
    expect(whole.taken).toEqual([])
    expect(whole.refused).toContain('the most that goes with one message')
  })

  test('a file is shown by its kind and its ending', () => {
    expect(kindOf('image/png')).toBe('Picture')
    expect(kindOf('application/pdf')).toBe('PDF')
    expect(kindOf('application/octet-stream', 'home.md')).toBe('Text')
    expect(endingOf('home.md')).toBe('MD')
    expect(endingOf('Makefile')).toBe('FILE')
  })

  test('a message with files says what it carries, and how far its files have got while this tab sends them', () => {
    const held = [{ id: 'x', text: '', at: NOW, sending: true, files: [{ name: 'q4.csv', type: 'text/csv', size: 2048 }], progress: 0.42 }]
    const said = conversationOf(ws(), held, 'working', NOW + 10_000, true)
    expect(said.at(-1)).toMatchObject({ files: [{ name: 'q4.csv', type: 'text/csv', size: 2048 }], delivery: { is: 'uploading', sent: 0.42 } })
    expect(deliverySaid({ is: 'uploading', sent: 0.42 }, 'Claude Code')).toBe('Sending the files, 42%')
    // What It keeps of a message says its files too
    const kept = ws({
      messages: [
        {
          id: 'm',
          who: 'person',
          text: 'Use these',
          at: NOW,
          actionId: 'a',
          fate: null,
          handedAt: null,
          answers: null,
          files: [{ name: 'a.png', type: 'image/png', size: 9 }],
        },
      ],
    })
    expect(conversationOf(kept, [], 'working', NOW, true)[0]!.files).toEqual([{ name: 'a.png', type: 'image/png', size: 9 }])
  })
})

describe('the composer opened filled in', () => {
  test('what it is filled in with goes with the address, is taken once, and nothing else is taken for it', () => {
    history.replaceState(null, '', '/elsewhere')
    fillComposer({ prompt: 'Lay out three looks', machineId: 'm1', harness: 'codex', pick: 'folder' })
    expect(location.pathname).toBe('/')
    expect(takeStartFill()).toEqual({ prompt: 'Lay out three looks', machineId: 'm1', harness: 'codex', pick: 'folder' })
    expect(takeStartFill()).toBeNull()
    expect(isStartFill({ prompt: 'x', pick: 'everything' })).toBe(false)
    expect(isStartFill({ prompt: 3 })).toBe(false)
    history.replaceState({ itStart: { prompt: 7 } }, '', '/')
    expect(takeStartFill()).toBeNull()
  })
})

describe('a name given to a workspace', () => {
  test('is given with the one it is given over: the one the person saw, or the one they gave a moment before that It has not answered yet', async () => {
    const { giveName } = await import('./workspace-data')
    const { learnTakes } = await import('./lib')
    const { TAKES } = await import('@it/protocol')
    const asked: unknown[] = []
    let answer = () => {}
    const rename = (args: unknown) => {
      asked.push(args)
      return new Promise<void>((r) => (answer = r))
    }
    // An older backend refuses the whole call for what it does not take
    learnTakes([])
    giveName(rename, 'w1', 'Rivers', 'Water')
    learnTakes([TAKES.renameOver])
    giveName(rename, 'w1', 'Rivers of Europe', 'Water')
    giveName(rename, 'w2', 'Hills', 'Land')
    answer()
    await new Promise((r) => setTimeout(r, 0))
    giveName(rename, 'w2', 'Mountains', 'Hills')
    expect(asked).toEqual([
      { key: 'w1', title: 'Rivers' },
      { key: 'w1', title: 'Rivers of Europe', over: 'Rivers' },
      { key: 'w2', title: 'Hills', over: 'Land' },
      { key: 'w2', title: 'Mountains', over: 'Hills' },
    ])
  })
})
