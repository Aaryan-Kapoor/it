// What is worked out from what the backend gives of workspaces and machines: how each workspace
// stands as time passes, how a refusal reads, and what a start may be offered on each
// machine (its apps, models, efforts and modes) and where it begins.
import { ALIVE, type WorkspaceFacts } from '@it/protocol'
import { describe, expect, test } from 'vitest'
import {
  appChoices,
  appStanding,
  defaultMode,
  effortLabel,
  looksLikePath,
  type MachineRow,
  machineOnline,
  modelShort,
  modelsOffered,
  noAppSaid,
  remember,
  remembered,
  shortPath,
  standing,
  startingChoices,
  startRefusal,
  type WorkspaceRow,
  wholePathLike,
} from './start-data'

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
  test('is worked out again by the clock now: a machine that has gone quiet leaves a running turn not known', () => {
    const w = ws({ status: 'working', facts: facts({ turn: { since: NOW - MIN, endedAt: null } }) })
    expect(standing(w, NOW).status).toBe('working')
    expect(standing(w, NOW + ALIVE.onlineMs + 10_000).status).toBe('unreachable')
  })
})

describe('the words', () => {
  test('a start that could not finish with its files says so plainly, and what to do', () => {
    expect(startRefusal({ code: 'conflict', filesGone: true }, 'Codex', 'tower')).toBe(
      'The files sent with this start are not kept any more. Attach them again, and start it again.',
    )
    expect(startRefusal({ code: 'unavailable' }, 'Codex', 'tower')).toBe(
      'It could not be reached for long enough to finish the start. Start it again, and it goes on from where it stopped.',
    )
  })

  test('a refused start reads as what to do about it', () => {
    // Trouble of the backend's own says nothing of the start, as where two writes to a machine's record kept clashing
    expect(startRefusal({ code: 'error', message: 'Something went wrong. Try again.' }, 'Codex', 'tower')).toBe('That did not start. Try again in a moment.')
    expect(startRefusal({ code: 'unavailable', off: true }, 'Codex', 'tower')).toBe('tower is off. Start It there, or choose another machine.')
    expect(startRefusal({ code: 'invalid', notConnected: true }, 'Codex', 'tower')).toContain('not connected to It on tower')
    expect(startRefusal({ code: 'invalid', cannotStart: true }, 'Codex', 'tower')).toContain('too old to start Codex')
    expect(startRefusal({ code: 'unavailable', notPaired: true, message: 'That screen is not paired.' }, 'Codex', 'tower')).toBe('That screen is not paired.')
    expect(startRefusal({ code: 'rate_limited' }, 'Codex', 'tower')).toBe('Starts came too fast. Try again in a moment.')
    expect(startRefusal({ code: 'limit', message: 'It has 500 workspaces, the most it keeps.' }, 'Codex', 'tower')).toBe(
      'It has 500 workspaces, the most it keeps.',
    )
  })
})

describe('what a start may be offered', () => {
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

  test('an app that did not answer on its machine is said to have not answered, and not to be connecting or unconnected', () => {
    const silent = { id: 'pi', addon: 'no_answer', detail: 'Pi did not answer.' }
    const m = (wanted: string[]) => machine({ name: 'studio', harnesses: [silent], wanted, starts: [] })
    expect(appStanding(m(['pi']), silent)).toMatchObject({ word: 'Did not answer', tone: 'wait', startable: false, detail: 'Pi did not answer.' })
    expect(appStanding(m([]), silent)).toMatchObject({ word: 'Did not answer', tone: 'off', startable: false })
  })

  test('what is said where no app can be used goes by what was found: what can be connected first, then what is in the way of each, and that none was found only where none was', () => {
    const on = (name: string, harnesses: MachineRow['harnesses'], wanted: string[] = []) => machine({ name, harnesses, wanted, starts: [] })
    const connected = (m: MachineRow) => m.harnesses.map((h) => appStanding(m, h))
    const old = { id: 'codex', addon: 'too_old', detail: 'It needs Codex 0.160.0 or newer.' }
    const held = { id: 'openclaw', addon: 'unavailable', detail: 'OpenClaw is not switched on.' }
    expect(noAppSaid([on('studio', [old, held, { id: 'pi', addon: 'not_connected' }])], connected)).toEqual({
      way: 'connect',
      names: ['Pi'],
      said: ['Pi is on studio and not connected to It.'],
      setup: false,
    })
    // On more than one machine, they are the person's machines
    expect(noAppSaid([on('studio', [{ id: 'pi', addon: 'not_connected' }]), on('attic', [{ id: 'codex', addon: 'not_connected' }])], connected).said).toEqual([
      'Pi and Codex are on your machines and not connected to It.',
    ])
    expect(noAppSaid([on('studio', [old, held], ['codex'])], connected)).toEqual({ way: 'held', names: [], said: [old.detail, held.detail], setup: true })
    expect(noAppSaid([on('studio', [held])], connected)).toMatchObject({
      way: 'install',
      said: [held.detail, 'None of the agent apps It connects to was found on studio.'],
    })
    expect(noAppSaid([], connected)).toMatchObject({ way: 'install', said: ['None of the agent apps It connects to was found on your machines.'] })
    // For a start, OpenClaw is never what is to be connected, and an It that is too old to start an app is said to be that
    expect(noAppSaid([on('studio', [{ id: 'openclaw', addon: 'not_connected' }])], appChoices).way).toBe('install')
    expect(noAppSaid([on('studio', [{ id: 'codex', addon: 'connected' }], ['codex'])], appChoices).said).toEqual([
      'It on studio is too old to start Codex from here. Update It there.',
    ])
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

  test('a path typed for a folder is a whole one as the machine’s system takes it, and one that is not is shown how to be', () => {
    const whole = (system: string | null) =>
      ['~', '~/code', '~\\code', '/srv/x', 'C:\\', 'c:/code', '\\\\nas\\share', 'projects\\lisbon', 'C:', '\\\\nas'].filter((p) => looksLikePath(p, system))
    expect(whole('win32')).toEqual(['~', '~/code', '~\\code', 'C:\\', 'c:/code', '\\\\nas\\share'])
    expect(whole('linux')).toEqual(['~', '~/code', '/srv/x'])
    expect(whole('darwin')).toEqual(['~', '~/code', '/srv/x'])
    expect(whole(null)).toEqual(['~', '~/code', '~\\code', '/srv/x', 'C:\\', 'c:/code', '\\\\nas\\share'])
    expect(wholePathLike('projects\\lisbon', 'win32')).toBe('C:\\Users\\you\\projects\\lisbon')
    expect(wholePathLike('./projects/lisbon/', 'win32')).toBe('C:\\Users\\you\\projects\\lisbon')
    expect(wholePathLike('projects\\lisbon', 'darwin')).toBe('/Users/you/projects/lisbon')
    expect(wholePathLike('lisbon', 'linux')).toBe('/home/you/lisbon')
    expect(wholePathLike('lisbon', null)).toBe('~/lisbon')
    // What is no path from nowhere in particular is not built on
    expect(wholePathLike('C:', 'win32')).toBe('C:\\Users\\you\\projects')
    expect(wholePathLike('/srv', 'win32')).toBe('C:\\Users\\you\\projects')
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
