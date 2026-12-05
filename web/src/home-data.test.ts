// What the home works out from what the backend gives: how each workspace stands as time passes,
// what needs the person and in what order, the words of the headline and of each row, the rail's
// groups for a few workspaces and for fifty, what the switcher finds, what the start box may offer
// on each machine and where it begins, and how a refusal reads.
import { ALIVE, type WorkspaceFacts } from '@it/protocol'
import { describe, expect, test } from 'vitest'
import {
  appChoices,
  askedBefore,
  byDay,
  byFolder,
  clock,
  completePath,
  countWord,
  defaultMode,
  deviceOf,
  failureWords,
  findIn,
  groupingFor,
  headline,
  type MachineRow,
  machineOnline,
  matchText,
  modeChoices,
  noteAsked,
  railLine,
  railMatches,
  remember,
  remembered,
  seeAll,
  shortAge,
  shortPath,
  sortOut,
  standing,
  startingChoices,
  startRefusal,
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

  test('what needs the person comes longest waiting first, and what is at work newest first', () => {
    const a = ws({ title: 'a', asking: true, said: { text: 'a', at: NOW - 4 * MIN } })
    const b = ws({ title: 'b', asking: true, said: { text: 'b', at: NOW - 11 * MIN } })
    const failed = ws({
      title: 'failed',
      status: 'failed',
      facts: facts({ bound: false, ended: { at: NOW - 25 * MIN, outcome: 'failed', failure: 'exited' } }),
    })
    const older = ws({ title: 'older', facts: facts({ turn: { since: NOW - MIN, endedAt: null } }), createdAt: NOW - 20 * MIN })
    const newer = ws({ title: 'newer', facts: facts({ turn: { since: NOW - MIN, endedAt: null } }), createdAt: NOW - 2 * MIN })
    const { needs, working, rest } = sortOut(seeAll([a, b, failed, older, newer, ws({ title: 'idle' })], NOW))
    expect(needs.map((s) => s.w.title)).toEqual(['failed', 'b', 'a'])
    expect(working.map((s) => s.w.title)).toEqual(['newer', 'older'])
    expect(rest.map((s) => s.w.title)).toEqual(['idle'])
  })
})

describe('the words', () => {
  test('the headline counts in words up to ten, and says what to do when nothing runs', () => {
    expect(headline(4, 3, false)).toEqual({ lead: 'Four at work.', tail: 'Three need you.', tone: 'wait' })
    expect(headline(1, 1, false).tail).toBe('One needs you.')
    expect(headline(0, 0, false)).toEqual({ lead: 'Nothing is running.', tail: 'What should we make?', tone: 'muted' })
    expect(headline(2, 0, false).tail).toBe('Nothing needs you.')
    expect(headline(0, 0, true).lead).toBe('Connect an agent app, and start it from here.')
    expect(countWord(12)).toBe('12')
  })

  test('a row says what its state is in one line', () => {
    const line = (w: WorkspaceRow) => railLine(seeAll([w], NOW)[0]!)
    expect(line(ws({ facts: facts({ turn: { since: NOW - MIN, endedAt: null } }), doing: { text: 'Reading the logs', at: NOW } }))).toEqual({
      state: 'working',
      text: 'Reading the logs',
    })
    expect(line(ws({ status: 'failed', facts: facts({ bound: false, ended: { at: NOW, outcome: 'failed', failure: 'exited' } }) }))).toEqual({
      state: 'failed',
      text: 'Could not start',
    })
    expect(line(ws({ facts: facts({ stoppedAt: NOW - MIN }) })).text).toBe('Stopped · Claude Code')
    expect(line(ws({ via: 't3' })).text).toBe('T3 Code · it')
    expect(line(ws({ facts: facts({ start: 'pending', bound: false }) })).text).toBe('Waiting for studio to start Claude Code')
  })

  test('ages and clocks are as short as a row has room for', () => {
    expect(shortAge(NOW - 30_000, NOW)).toBe('now')
    expect(shortAge(NOW - 7 * MIN, NOW)).toBe('7 min')
    expect(shortAge(NOW - 3 * 60 * MIN, NOW)).toBe('3 h')
    expect(shortAge(NOW - 24 * 60 * MIN, NOW)).toBe('yesterday')
    expect(shortAge(NOW - 3 * 24 * 60 * MIN, NOW)).toBe('3 days')
    expect(clock(14_000)).toBe('0:14')
    expect(clock(372_000)).toBe('6:12')
    expect(clock(3_723_000)).toBe('1:02:03')
  })

  test('every way a start fails has a headline and something to do, naming the app and the machine', () => {
    for (const code of [
      'exited',
      'not_found',
      'too_old',
      'folder_gone',
      'too_long',
      'unsupported',
      'invalid',
      't3_unreachable',
      't3_no_project',
      't3_no_model',
      't3_mode',
      'timed_out',
      'never_joined',
      'machine_gone',
      'unknown',
      null,
    ] as const) {
      const w = failureWords(code, 'Claude Code', 'tower')
      expect(w.headline.length, String(code)).toBeGreaterThan(10)
      expect(w.todo.length, String(code)).toBeGreaterThan(5)
      expect(w.headline.endsWith('.') && w.todo.endsWith('.'), String(code)).toBe(true)
    }
    expect(failureWords('not_found', 'Pi', 'tower').headline).toBe('Pi is not on tower any more.')
  })

  test('a refused start reads as what to do about it', () => {
    expect(startRefusal({ code: 'unavailable', off: true }, 'Codex', 'tower')).toBe('tower is off. Start It there, or choose another machine.')
    expect(startRefusal({ code: 'invalid', notConnected: true }, 'Codex', 'tower')).toContain('not connected to It on tower')
    expect(startRefusal({ code: 'invalid', cannotStart: true }, 'Codex', 'tower')).toContain('too old to start Codex')
    expect(startRefusal({ code: 'rate_limited' }, 'Codex', 'tower')).toBe('Starts came too fast. Try again in a moment.')
    expect(startRefusal({ code: 'limit', message: 'You have 500 workspaces.' }, 'Codex', 'tower')).toBe('You have 500 workspaces.')
  })
})

describe('the rail', () => {
  test('groups by day: what was pinned, what is going on now, then today, yesterday and before', () => {
    const groups = byDay(
      seeAll(
        [
          ws({ title: 'pinned', pinned: true, asking: true }),
          ws({ title: 'asks', asking: true }),
          ws({ title: 'today', updatedAt: NOW - 2 * 60 * MIN }),
          ws({ title: 'yesterday', updatedAt: NOW - 24 * 60 * MIN }),
          ws({ title: 'before', updatedAt: NOW - 5 * 24 * 60 * MIN }),
        ],
        NOW,
      ),
      NOW,
    )
    expect(groups.map((g) => [g.name, g.rows.map((s) => s.w.title)])).toEqual([
      ['Pinned', ['pinned']],
      ['Now', ['asks']],
      ['Today', ['today']],
      ['Yesterday', ['yesterday']],
      ['Earlier', ['before']],
    ])
  })

  test('fifty workspaces are grouped by folder by default, the folders with live ones first', () => {
    expect(groupingFor(20, null)).toBe('day')
    expect(groupingFor(50, null)).toBe('folder')
    // What the person chose is kept, however many there are
    expect(groupingFor(50, 'day')).toBe('day')
    const folders = ['it', 'it-site', 'money', 'film', 'garden']
    const fifty = Array.from({ length: 50 }, (_, i) => ws({ folder: folders[i % 5]!, updatedAt: NOW - i * MIN }))
    fifty[42] = ws({ folder: 'garden', facts: facts({ turn: { since: NOW - MIN, endedAt: null } }) })
    const groups = byFolder(seeAll(fifty, NOW))
    expect(groups.length).toBe(5)
    expect(groups[0]).toMatchObject({ folder: 'garden', live: 1, machine: 'studio' })
    expect(groups.reduce((sum, g) => sum + g.rows.length, 0)).toBe(50)
    // A folder of the same name on another machine is a group of its own
    expect(byFolder(seeAll([ws(), ws({ machine: { id: 'm2', name: 'tower' } })], NOW)).length).toBe(2)
  })

  test('the filter finds a workspace by its name, folder, app or machine', () => {
    const w = ws({ title: 'Q4 numbers', folder: 'money', harness: 'codex', machine: { id: 'm2', name: 'tower' } })
    expect(['q4', 'MONEY', 'codex', 'tower', ''].map((q) => railMatches(w, q))).toEqual([true, true, true, true, true])
    expect(railMatches(w, 'chair')).toBe(false)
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

  test('modes are the app’s own, marked where It works best and where the machine has its default', () => {
    const m = machine({ wakeModes: [{ harness: 'codex', mode: 'ask' }] })
    const modes = modeChoices('codex', m)
    expect(modes.map((c) => c.id)).toEqual(['full-access', 'approve-for-me', 'ask', 'read-only'])
    expect(modes.find((c) => c.mine)?.id).toBe('ask')
    expect(modes.find((c) => c.recommended)?.id).toBe('full-access')
    expect(defaultMode('codex', m)).toBe('ask')
    // The conversation's own is no mode for a conversation that is new
    expect(modeChoices('claude-code', null).some((c) => c.id === 'conversation')).toBe(false)
    expect(defaultMode('claude-code', machine({ wakeModes: [{ harness: 'claude-code', mode: 'conversation' }] }))).toBe('auto')
    expect(modeChoices('pi', null)).toEqual([])
    expect(defaultMode('pi', null)).toBeNull()
  })

  test('a folder is said by its last part and the rest made short, and Tab completes a path from the machine’s own', () => {
    expect(shortPath('~/code/it-site')).toEqual({ name: 'it-site', rest: '~/code' })
    expect(shortPath('C:\\Users\\me\\code\\it')).toEqual({ name: 'it', rest: 'C:\\…\\code' })
    expect(shortPath('/srv')).toEqual({ name: 'srv', rest: '/' })
    const folders = [{ path: '~/code/it' }, { path: '~/code/it-site' }, { path: '~/notes/money' }]
    expect(completePath('~/co', folders)).toBe('~/code/it')
    expect(completePath('~/code/it-', folders)).toBe('~/code/it-site')
    expect(completePath('~/n', folders)).toBe('~/notes/money')
    expect(completePath('/nowhere', folders)).toBe('/nowhere')
  })

  test('this browser remembers the choices and what was asked, newest first, and a browser that keeps nothing starts afresh', () => {
    const kept = new Map<string, string>()
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
    remember((r) => ({ ...r, machine: 'm2' }), store)
    remember((r) => ({ ...r, mode: { codex: 'ask' } }), store)
    expect(remembered(store)).toEqual({ machine: 'm2', mode: { codex: 'ask' } })
    noteAsked('one', store)
    noteAsked('two', store)
    noteAsked('one', store)
    expect(askedBefore(store)).toEqual(['one', 'two'])
    const refusing = {
      getItem: () => {
        throw new Error('no')
      },
      setItem: () => {
        throw new Error('no')
      },
    }
    expect(remembered(refusing)).toEqual({})
    expect(askedBefore(refusing)).toEqual([])
    expect(() => noteAsked('x', refusing)).not.toThrow()
  })
})

describe('screens', () => {
  test('are drawn as the device their window says, and as a desktop where it has never said', () => {
    expect(deviceOf({})).toBe('desktop')
    expect(deviceOf({ viewport: { width: 390, height: 844 } })).toBe('phone')
    expect(deviceOf({ viewport: { width: 1024, height: 768 } })).toBe('tablet')
    expect(deviceOf({ viewport: { width: 1920, height: 1080 } })).toBe('tv')
    expect(deviceOf({ viewport: { width: 1440, height: 900 } })).toBe('desktop')
    // As the backend says it, where it does
    expect(deviceOf({ kind: 'tv', viewport: null })).toBe('tv')
    expect(deviceOf({ kind: 'computer' })).toBe('desktop')
    expect(deviceOf({ kind: null })).toBe('desktop')
  })
})
