// What the home works out from what the backend gives: how each workspace stands as time passes,
// the order of the one list and how each row draws its state, the one line about an agent app in
// trouble, what the switcher finds, what the start box may offer on each machine (its apps, models,
// efforts and modes) and where it begins, and how a refusal reads.
import { ALIVE, type WorkspaceFacts } from '@it/protocol'
import { describe, expect, test } from 'vitest'
import {
  appChoices,
  clock,
  contextOf,
  defaultMode,
  effortLabel,
  findIn,
  type MachineRow,
  machineOnline,
  matchText,
  modelShort,
  modelsOffered,
  ordered,
  remember,
  remembered,
  rowState,
  seeAll,
  shortAge,
  shortPath,
  standing,
  startingChoices,
  startRefusal,
  stateSaid,
  troubleOf,
  type WorkspaceRow,
  waitingOf,
} from './home-data'

const NOW = new Date(2026, 11, 5, 18, 42).getTime()
const MIN = 60_000

const facts = (over: Partial<WorkspaceFacts> = {}): WorkspaceFacts => ({
  start: 'handed_off',
  startStopped: false,
  bound: true,
  via: null,
  run: null,
  turn: null,
  ended: null,
  stoppedAt: null,
  machine: { seenAt: NOW - 5_000, off: false, revoked: false },
  ...over,
})
let n = 0
const ws = (over: Partial<WorkspaceRow> = {}): WorkspaceRow => ({
  key: `w${String(n++).padStart(16, 'a')}`,
  title: 'A workspace',
  harness: 'claude-code',
  via: null,
  machine: { id: 'm1', name: 'studio' },
  folder: 'it',
  status: 'idle',
  failure: null,
  stopping: false,
  facts: facts(),
  said: null,
  doing: null,
  asking: false,
  face: null,
  createdAt: NOW - 60 * MIN,
  updatedAt: NOW - 30 * MIN,
  archivedAt: null,
  ...over,
})
const machine = (over: Partial<MachineRow> = {}): MachineRow => ({
  id: 'm1',
  name: 'studio',
  lastSeenAt: NOW - 5_000,
  connectorVersion: '0.2.0',
  harnesses: [
    { id: 'claude-code', version: '2.1.4', addon: 'connected' },
    { id: 'codex', version: '0.167.0', addon: 'connected' },
  ],
  wanted: ['claude-code', 'codex'],
  starts: ['claude-code', 'codex'],
  folders: [
    { path: '~/code/it', name: 'it', at: NOW - 4 * MIN },
    { path: '~/code/it-site', name: 'it-site', at: NOW - 12 * MIN },
  ],
  ...over,
})

describe('how a workspace stands', () => {
  test('is worked out again by the clock now: a machine that has gone quiet takes a running turn with it', () => {
    const w = ws({ status: 'working', facts: facts({ turn: { since: NOW - MIN, endedAt: null } }) })
    expect(standing(w, NOW).status).toBe('working')
    expect(standing(w, NOW + ALIVE.onlineMs + 10_000).status).toBe('idle')
  })

  test('a choice on its page is waited on there, a question with answers and no page is asked on the home, and a failed start needs the person', () => {
    expect(waitingOf(ws({ asking: true, face: { slug: 'looks', title: 'Looks', version: 1 } }), 'idle')).toBe('page')
    expect(waitingOf(ws({ asking: true }), 'idle')).toBe('said')
    const ask = { id: 'n1', question: 'May I?', detail: null, code: null, options: [{ value: 'yes', label: 'Yes' }], at: NOW }
    expect(waitingOf(ws({ ask }), 'idle')).toBe('ask')
    // As the backend says it
    expect(waitingOf(ws({ waitsOn: 'page', face: { slug: 'looks', title: 'Looks', version: 1 } }), 'idle')).toBe('page')
    expect(waitingOf(ws({ waitsOn: 'words' }), 'idle')).toBe('said')
    expect(waitingOf(ws({ waitsOn: null, asking: true }), 'idle')).toBeNull()
    expect(waitingOf(ws(), 'failed')).toBe('failed')
    // A workspace whose agent is at work again waits on nobody, whatever it said before
    expect(waitingOf(ws({ asking: true }), 'working')).toBeNull()
    expect(waitingOf(ws({ waitsOn: 'words' }), 'working')).toBeNull()
    // A question is open until it is answered or withdrawn, whatever its agent does meanwhile
    expect(waitingOf(ws({ ask }), 'working')).toBe('ask')
  })

  test('the one list puts what needs the person first, a failed start before the longest wait, then what is at work newest first, then the rest', () => {
    const a = ws({ title: 'a', asking: true, said: { text: 'a', at: NOW - 4 * MIN } })
    const b = ws({ title: 'b', asking: true, said: { text: 'b', at: NOW - 11 * MIN } })
    const failed = ws({
      title: 'failed',
      status: 'failed',
      facts: facts({ bound: false, ended: { at: NOW - 2 * MIN, outcome: 'failed', failure: 'exited' } }),
    })
    const older = ws({ title: 'older', facts: facts({ turn: { since: NOW - 20 * MIN, endedAt: null } }) })
    const newer = ws({ title: 'newer', facts: facts({ turn: { since: NOW - 2 * MIN, endedAt: null } }) })
    const idle = ws({ title: 'idle', updatedAt: NOW - 5 * MIN })
    const pinned = ws({ title: 'pinned', pinned: true, updatedAt: NOW - 3 * 24 * 60 * MIN })
    const stopped = ws({ title: 'stopped', facts: facts({ stoppedAt: NOW - MIN }), updatedAt: NOW - 60 * MIN })
    const list = ordered(seeAll([a, idle, b, stopped, failed, older, pinned, newer], NOW))
    expect(list.map((x) => x.s.w.title)).toEqual(['failed', 'b', 'a', 'newer', 'older', 'pinned', 'idle', 'stopped'])
    expect(list.map((x) => x.r.rank)).toEqual([0, 0, 0, 1, 1, 2, 2, 2])
  })
})

describe('the words', () => {
  test('each state is drawn one way, and its time counts from when it came into that state', () => {
    const state = (w: WorkspaceRow) => rowState(seeAll([w], NOW)[0]!)
    expect(state(ws({ status: 'failed', facts: facts({ bound: false, ended: { at: NOW - 25 * MIN, outcome: 'failed', failure: 'exited' } }) }))).toEqual({
      tone: 'red',
      word: 'Could not start',
      since: NOW - 25 * MIN,
      rank: 0,
    })
    expect(state(ws({ asking: true, said: { text: 'Pick one', at: NOW - 7 * MIN } }))).toMatchObject({ tone: 'amber', word: 'Needs you', since: NOW - 7 * MIN })
    // Working says nothing in words: the dot is the sign, and its time counts the turn
    expect(state(ws({ facts: facts({ turn: { since: NOW - 16_000, endedAt: null } }) }))).toMatchObject({ tone: 'live', word: null, since: NOW - 16_000 })
    expect(state(ws({ facts: facts({ stoppedAt: NOW - MIN }), updatedAt: NOW - MIN }))).toMatchObject({ tone: 'off', word: 'Stopped' })
    expect(state(ws({ updatedAt: NOW - 40 * MIN }))).toMatchObject({ tone: 'rest', word: null, since: NOW - 40 * MIN })
  })

  test('every time is written the same short way, and said in full when the pointer rests on a row', () => {
    expect([16_000, 11 * MIN, 3 * 60 * MIN, 2 * 24 * 60 * MIN].map(clock)).toEqual(['16s', '11m', '3h', '2d'])
    expect(stateSaid(seeAll([ws({ asking: true, said: { text: 'x', at: NOW - 11 * MIN } })], NOW)[0]!, NOW)).toBe('Has waited for you 11 minutes')
    expect(stateSaid(seeAll([ws({ facts: facts({ turn: { since: NOW - MIN, endedAt: null } }) })], NOW)[0]!, NOW)).toBe('Has worked for 1 minute')
    expect(stateSaid(seeAll([ws({ updatedAt: NOW - 24 * 60 * MIN })], NOW)[0]!, NOW)).toBe('Finished 1 day ago')
  })

  test('the label over a title is the folder, and the machine only where it is not the one It runs on', () => {
    expect(contextOf(ws(), 'm1')).toEqual({ folder: 'it', machine: null })
    expect(contextOf(ws({ machine: { id: 'm2', name: 'tower' } }), 'm1')).toEqual({ folder: 'it', machine: 'tower' })
  })

  test('ages are as short as a line has room for', () => {
    expect(shortAge(NOW - 30_000, NOW)).toBe('now')
    expect(shortAge(NOW - 7 * MIN, NOW)).toBe('7 min')
    expect(shortAge(NOW - 3 * 60 * MIN, NOW)).toBe('3 h')
    expect(shortAge(NOW - 24 * 60 * MIN, NOW)).toBe('yesterday')
    expect(shortAge(NOW - 3 * 24 * 60 * MIN, NOW)).toBe('3 days')
  })

  test('a start that could not finish with its files says so plainly, and what to do', () => {
    expect(startRefusal({ code: 'conflict', filesGone: true }, 'Codex', 'tower')).toBe(
      'The files sent with this start are not kept any more. Attach them again, and start it again.',
    )
    expect(startRefusal({ code: 'unavailable' }, 'Codex', 'tower')).toBe(
      'It could not be reached for long enough to finish the start. Press Start again, and it goes on from where it stopped.',
    )
  })

  test('a refused start reads as what to do about it', () => {
    expect(startRefusal({ code: 'unavailable', off: true }, 'Codex', 'tower')).toBe('tower is off. Start It there, or choose another machine.')
    expect(startRefusal({ code: 'invalid', notConnected: true }, 'Codex', 'tower')).toContain('not connected to It on tower')
    expect(startRefusal({ code: 'invalid', cannotStart: true }, 'Codex', 'tower')).toContain('too old to start Codex')
    expect(startRefusal({ code: 'rate_limited' }, 'Codex', 'tower')).toBe('Starts came too fast. Try again in a moment.')
    expect(startRefusal({ code: 'limit', message: 'You have 500 workspaces.' }, 'Codex', 'tower')).toBe('You have 500 workspaces.')
  })

  test('an agent app in trouble on a machine that is on gives the sidebar one line, and nothing is said when all is well', () => {
    const studio = machine({
      harnesses: [
        { id: 'claude-code', addon: 'connected' },
        { id: 'opencode', addon: 'needs_approval' },
        { id: 'pi', addon: 'too_old' },
        { id: 'hermes', addon: 'not_connected' },
      ],
      wanted: ['claude-code', 'opencode', 'pi'],
    })
    const t = troubleOf([studio], NOW)
    expect(t?.line).toBe('OpenCode and Pi need a look')
    expect(t?.tip).toBe('On studio, OpenCode needs your approval and Pi is too old to connect.\nOpen Machines to see to them.')
    expect(t?.byMachine.get('m1')).toBe(2)
    expect(troubleOf([machine()], NOW)).toBeNull()
    // A machine that is off says nothing of its apps here: Machines says it is off
    expect(troubleOf([{ ...studio, off: true }], NOW)).toBeNull()
    expect(troubleOf([machine({ harnesses: [{ id: 'pi', addon: 'error' }], wanted: ['pi'] })], NOW)?.line).toBe('Pi needs a look')
  })
})

describe('the quick switcher', () => {
  test('underlines where the letters were found, best match first', () => {
    expect(matchText('A chair for the reading nook', 'ch')).toEqual({ score: 80, marks: [[2, 4]] })
    expect(matchText('Checklist', 'ch')?.score).toBe(100)
    expect(matchText('Release notes', 'rln')?.marks).toEqual([
      [0, 1],
      [2, 3],
      [8, 9],
    ])
    expect(matchText('Evening chess', 'xyz')).toBeNull()
    const found = findIn(['Evening chess', 'Checklist for the release', 'Tax documents'], 'ch', (t) => t)
    expect(found.map((f) => f.item)).toEqual(['Checklist for the release', 'Evening chess'])
    // Found by another of its words, with nothing to underline
    expect(
      findIn(
        [{ name: 'Q4', folder: 'money' }],
        'mon',
        (t) => t.name,
        (t) => [t.folder],
      ),
    ).toEqual([{ item: { name: 'Q4', folder: 'money' }, marks: [], score: 10 }])
  })
})

describe('what the start box offers', () => {
  test('only what the backend would start: connected, and named among the machine’s starts', () => {
    const m = machine({
      harnesses: [
        { id: 'claude-code', version: '2.1.4', addon: 'connected' },
        { id: 'codex', version: '0.167.0', addon: 'connected' },
        { id: 'opencode', version: '1.4.0', addon: 'needs_approval', detail: 'Open OpenCode and allow it.' },
        { id: 'pi', version: '0.31', addon: 'too_old', detail: 'Pi 0.31 is too old.' },
        { id: 'hermes', version: '0.9.0', addon: 'not_connected' },
        { id: 'openclaw', version: '1.0.0', addon: 'connected' },
      ],
      wanted: ['claude-code', 'codex', 'opencode', 'pi', 'openclaw'],
      starts: ['claude-code', 'opencode', 'pi', 'openclaw', 't3:codex'],
    })
    const by = Object.fromEntries(appChoices(m).map((a) => [a.via ? `${a.via}:${a.harness}` : a.harness, a]))
    expect(by['claude-code']).toMatchObject({ startable: true, word: 'Connected', tone: 'ok' })
    // Connected, but It there cannot start it yet
    expect(by.codex).toMatchObject({ startable: false, word: 'Update It there', fix: { kind: 'machines' } })
    // Its add-on waits for approval, and a start still reaches it, with the app's own words beside it
    expect(by.opencode).toMatchObject({ startable: true, tone: 'wait', detail: 'Open OpenCode and allow it.' })
    expect(by.pi).toMatchObject({ startable: false, word: 'Version too old', tone: 'bad', fix: { label: 'How to update Pi' } })
    expect(by.hermes).toMatchObject({ startable: false, word: 'Found, not connected', fix: { kind: 'connect' } })
    expect(by.openclaw?.startable).toBe(false)
    expect(by['t3:codex']).toMatchObject({ startable: true, name: 'Codex in T3 Code' })
    expect(by['t3:claude-code']).toBeUndefined()
  })

  test('a machine is there to take a start only while it has been heard from lately and is neither off nor paused', () => {
    expect(machineOnline(machine(), NOW)).toBe(true)
    expect(machineOnline(machine({ lastSeenAt: NOW - ALIVE.onlineMs - 1 }), NOW)).toBe(false)
    expect(machineOnline(machine({ off: true }), NOW)).toBe(false)
    expect(machineOnline(machine({ paused: 'unfit' }), NOW)).toBe(false)
    expect(machineOnline(machine({ connectorVersion: null }), NOW)).toBe(false)
  })

  test('begins with what was chosen last where it can still be started, and otherwise with the first that can', () => {
    const studio = machine()
    const tower = machine({ id: 'm2', name: 'tower', folders: [{ path: '/srv/billing', at: NOW }] })
    expect(startingChoices([studio, tower], {}, NOW)).toMatchObject({
      machine: { id: 'm1' },
      app: { harness: 'claude-code' },
      folder: '~/code/it',
      mode: 'auto',
    })
    const kept = { machine: 'm2', app: { m2: 'codex' }, folder: { m2: '/srv/elsewhere' }, mode: { codex: 'full-access' } }
    expect(startingChoices([studio, tower], kept, NOW)).toMatchObject({
      machine: { id: 'm2' },
      app: { harness: 'codex' },
      folder: '/srv/elsewhere',
      mode: 'full-access',
    })
    // An app that can no longer be started there is not begun with, nor a mode the app does not have
    const gone = { app: { m1: 'pi' }, mode: { 'claude-code': 'conversation' } }
    expect(startingChoices([studio], gone, NOW)).toMatchObject({ app: { harness: 'claude-code' }, mode: 'auto' })
    expect(startingChoices([], {}, NOW)).toEqual({ machine: null, app: null, folder: '', mode: null })
  })

  test('the mode a start begins in is the machine’s for the app, or the app’s own default, and an app It gives no mode has none', () => {
    const m = machine({ wakeModes: [{ harness: 'codex', mode: 'ask' }] })
    expect(defaultMode('codex', m)).toBe('ask')
    // The conversation's own is no mode for a conversation that is new
    expect(defaultMode('claude-code', machine({ wakeModes: [{ harness: 'claude-code', mode: 'conversation' }] }))).toBe('auto')
    expect(defaultMode('pi', null)).toBeNull()
    expect(defaultMode('hermes', null)).toBeNull()
  })

  test('a model and an effort are offered only where the machine says so for that way of starting, and Default stands for the app’s own', () => {
    const startModels = {
      'claude-code': { models: [{ id: 'opus', label: 'Claude Opus 5.5' }], efforts: ['low', 'xhigh', 'max'] },
      't3:codex': { models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }], efforts: [] },
      pi: { models: [], efforts: [] },
    }
    const m = machine({ startModels })
    expect(modelsOffered(m, 'claude-code', null)).toEqual(startModels['claude-code'])
    expect(modelsOffered(m, 'codex', 't3')).toEqual(startModels['t3:codex'])
    // Codex by its own command is not the same way as Codex in T3 Code
    expect(modelsOffered(m, 'codex', null)).toBeNull()
    // An entry that offers nothing is no choice, and neither is an app the machine names nothing for
    expect(modelsOffered(m, 'pi', null)).toBeNull()
    expect(modelsOffered(m, 'hermes', null)).toBeNull()
    expect(modelsOffered(machine(), 'claude-code', null)).toBeNull()
    expect(modelsOffered(null, 'claude-code', null)).toBeNull()
    // What is not in the shape the backend gives is left out
    expect(
      modelsOffered(machine({ startModels: { codex: { models: [{ id: 1 }, { id: 'a', label: 'A' }], efforts: ['high', 2] } } as never }), 'codex', null),
    ).toEqual({
      models: [{ id: 'a', label: 'A' }],
      efforts: ['high'],
    })
    expect(['low', 'xhigh', 'max', 'turbo'].map(effortLabel)).toEqual(['Low', 'Extra high', 'Max', 'Turbo'])
    expect(modelShort('Claude Opus 5.5')).toBe('Opus 5.5')
    expect(modelShort('GPT-6.2-Sol')).toBe('GPT-6.2-Sol')
  })

  test('a folder is said by its last part and the rest made short', () => {
    expect(shortPath('~/code/it-site')).toEqual({ name: 'it-site', rest: '~/code' })
    expect(shortPath('C:\\Users\\me\\code\\it')).toEqual({ name: 'it', rest: 'C:\\…\\code' })
    expect(shortPath('/srv')).toEqual({ name: 'srv', rest: '/' })
  })

  test('this browser remembers the choices, the model and effort of each app among them, and a browser that keeps nothing starts afresh', () => {
    const kept = new Map<string, string>()
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
    remember((r) => ({ ...r, machine: 'm2' }), store)
    remember((r) => ({ ...r, mode: { codex: 'ask' } }), store)
    remember((r) => ({ ...r, model: { 'claude-code': 'opus', 't3:codex': 'gpt-6.2-sol' }, effort: { 'claude-code': 'high' } }), store)
    expect(remembered(store)).toEqual({
      machine: 'm2',
      mode: { codex: 'ask' },
      model: { 'claude-code': 'opus', 't3:codex': 'gpt-6.2-sol' },
      effort: { 'claude-code': 'high' },
    })
    const refusing = {
      getItem: () => {
        throw new Error('no')
      },
      setItem: () => {
        throw new Error('no')
      },
    }
    expect(remembered(refusing)).toEqual({})
    expect(() => remember((r) => r, refusing)).not.toThrow()
  })
})
