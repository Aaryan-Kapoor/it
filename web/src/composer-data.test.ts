// What the composer offers, worked out apart from how it is drawn: how each app's modes are named,
// which apps can be started and where, the models of each and the favourites, the machines and the
// screens with what is true of each, and what this browser keeps beside the choices.
import { startModes } from '@it/protocol'
import { describe, expect, test } from 'vitest'
import {
  appRows,
  askingOf,
  askings,
  effortsOf,
  favouriteRows,
  favourites,
  folderShort,
  isFavourite,
  keepStay,
  machineChoices,
  modelRows,
  modelsFound,
  routeFor,
  screenChoices,
  stayKept,
  toggleFavourite,
} from './composer-data'
import { appChoices, type MachineRow, type ScreenRow } from './start-data'

const NOW = 1_800_000_000_000
const studio: MachineRow = {
  id: 'm1',
  name: 'studio',
  lastSeenAt: NOW,
  connectorVersion: '0.2.0',
  runsIt: true,
  harnesses: [
    { id: 'claude-code', version: '2.1.4', addon: 'connected' },
    { id: 'codex', version: '0.167.0', addon: 'needs_approval' },
    { id: 'pi', version: '0.31', addon: 'too_old' },
    { id: 'hermes', version: '0.24.0', addon: 'connected' },
    { id: 'openclaw', version: '1', addon: 'connected' },
  ],
  wanted: ['claude-code', 'codex', 'pi', 'openclaw'],
  starts: ['claude-code', 'codex', 't3:claude-code'],
  folders: [],
  startModels: {
    'claude-code': { models: [{ id: 'opus', label: 'Claude Opus 5.5' }], efforts: ['low', 'high'] },
    't3:claude-code': { models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }], efforts: ['high'] },
    codex: { models: [{ id: 'sol', label: 'GPT-6.1 Sol', efforts: ['low'] }], efforts: ['low', 'high'] },
  },
}
const laptop: MachineRow = {
  id: 'm2',
  name: 'laptop',
  lastSeenAt: NOW,
  connectorVersion: '0.2.0',
  harnesses: [{ id: 'opencode', version: '1.4', addon: 'connected' }],
  wanted: ['opencode'],
  starts: ['opencode'],
  folders: [],
}
const tower: MachineRow = { ...laptop, id: 'm3', name: 'tower', lastSeenAt: NOW - 3_600_000 }
const store = () => {
  const held = new Map<string, string>()
  return { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v) }
}

describe('how it asks', () => {
  test('Claude Code’s modes are named for what they are, from the one that asks first to the one that never asks', () => {
    expect(askings('claude-code').map((a) => [a.id, a.name])).toEqual([
      ['default', 'Asks first'],
      ['dontAsk', 'Don’t Ask'],
      ['acceptEdits', 'Asks to run'],
      ['auto', 'Auto'],
      ['bypassPermissions', 'Never asks'],
    ])
  })

  test('Codex’s likewise, and as a T3 Code thread without the one T3 Code has nothing as narrow as', () => {
    expect(askings('codex').map((a) => [a.id, a.name])).toEqual([
      ['read-only', 'Asks first'],
      ['ask', 'Asks to run'],
      ['approve-for-me', 'Approve for me'],
      ['full-access', 'Never asks'],
    ])
    expect(askings('codex', 't3').map((a) => a.name)).toEqual(['Asks to run', 'Approve for me', 'Never asks'])
    expect(askings('claude-code', 't3')).toHaveLength(5)
  })

  test('every mode an app can be started in is offered once, none of them plans only, and only the one that never asks is marked so', () => {
    for (const harness of ['claude-code', 'codex']) {
      const all = askings(harness)
      expect(all.map((a) => a.id).sort()).toEqual(
        startModes(harness)
          .map((c) => c.id)
          .sort(),
      )
      expect(all.filter((a) => a.never).map((a) => a.name)).toEqual(['Never asks'])
      expect(all.some((a) => /plan/i.test(a.name) || /plan/i.test(a.id))).toBe(false)
    }
    expect(askings('hermes')).toEqual([])
    expect(askingOf('codex', 'ask')?.name).toBe('Asks to run')
    expect(askingOf('codex', 'read-only', 't3')).toBeNull()
  })
})

describe('which app, and where', () => {
  test('the side list has the chosen machine’s apps with what is true of one that cannot be started, and then what only another machine that is on can start', () => {
    expect(appRows([studio, laptop, tower], studio, NOW).map((r) => [r.name, r.here, r.elsewhere?.name ?? null, r.state])).toEqual([
      ['Claude Code', true, null, null],
      ['Codex', true, null, null],
      ['Pi', false, null, 'too old'],
      ['Hermes Agent', false, null, 'off'],
      ['OpenClaw', false, null, 'not from It'],
      ['OpenCode', false, 'laptop', null],
    ])
    // A machine that is not on offers nothing
    expect(appRows([studio, tower], studio, NOW).map((r) => r.name)).not.toContain('OpenCode')
    // From the laptop, the studio's apps are the studio's
    expect(appRows([studio, laptop], laptop, NOW).map((r) => [r.name, r.here, r.elsewhere?.name ?? null])).toEqual([
      ['OpenCode', true, null],
      ['Claude Code', false, 'studio'],
      ['Codex', false, 'studio'],
    ])
  })

  test('an app is started by its own command unless a T3 Code thread was wanted and the machine can, or only a thread is there', () => {
    expect(routeFor(studio, 'claude-code', false)?.via).toBeNull()
    expect(routeFor(studio, 'claude-code', true)?.via).toBe('t3')
    expect(routeFor(studio, 'codex', true)?.via).toBeNull()
    const threadsOnly = { ...studio, harnesses: [], wanted: [] }
    expect(appChoices(threadsOnly).map((a) => a.via)).toEqual(['t3'])
    expect(routeFor(threadsOnly, 'claude-code', false)?.via).toBe('t3')
    expect(routeFor(studio, 'pi', false)).toBeNull()
  })
})

describe('the models', () => {
  const rows = appRows([studio, laptop], studio, NOW)
  const claude = rows.find((r) => r.harness === 'claude-code')!

  test('are the app’s own default and then what its machine offers for the way it would be started', () => {
    expect(modelRows(claude, studio, false)).toEqual([
      { harness: 'claude-code', id: '', name: 'Claude Code’s default' },
      { harness: 'claude-code', id: 'opus', name: 'Opus 5.5' },
    ])
    expect(modelRows(claude, studio, true).map((x) => x.id)).toEqual(['', 'claude-opus-5-5'])
    // One on another machine is that machine's to offer
    expect(modelRows(rows.find((r) => r.harness === 'opencode')!, studio, false)).toEqual([{ harness: 'opencode', id: '', name: 'OpenCode’s default' }])
  })

  test('are found across every app that can be started, by the model’s name or its app’s', () => {
    expect(modelsFound(rows, studio, false, 'sol').map((x) => x.name)).toEqual(['GPT-6.1 Sol'])
    expect(modelsFound(rows, studio, false, 'Codex').map((x) => x.name)).toEqual(['Codex’s default', 'GPT-6.1 Sol'])
    // Not of an app that cannot be started
    expect(modelsFound(rows, studio, false, 'pi')).toEqual([])
  })

  test('the efforts are the model’s own where it has a list, and else the app’s', () => {
    const codex = routeFor(studio, 'codex', false)
    expect(effortsOf(studio, codex, 'sol')).toEqual(['low'])
    expect(effortsOf(studio, codex, null)).toEqual(['low', 'high'])
    expect(effortsOf(laptop, routeFor(laptop, 'opencode', false), null)).toEqual([])
    expect(effortsOf(studio, null, null)).toEqual([])
  })

  test('the favourites are kept in this browser in the order they were starred, and listed only while they can be started', () => {
    const kept = store()
    expect(favourites(kept)).toEqual([])
    toggleFavourite({ harness: 'codex', id: 'sol' }, kept)
    toggleFavourite({ harness: 'claude-code', id: '' }, kept)
    toggleFavourite({ harness: 'pi', id: 'x' }, kept)
    const all = toggleFavourite({ harness: 'claude-code', id: 'gone' }, kept)
    expect(all).toEqual(['codex:sol', 'claude-code:', 'pi:x', 'claude-code:gone'])
    expect(isFavourite(all, { harness: 'codex', id: 'sol' })).toBe(true)
    expect(favouriteRows(all, rows, studio, false).map((x) => x.name)).toEqual(['GPT-6.1 Sol', 'Claude Code’s default'])
    expect(toggleFavourite({ harness: 'codex', id: 'sol' }, kept)).toEqual(['claude-code:', 'pi:x', 'claude-code:gone'])
    // What was kept by something else is taken for nothing
    expect(favourites({ getItem: () => '{"not":"a list"}' })).toEqual([])
    expect(favourites({ getItem: () => 'not json' })).toEqual([])
  })
})

describe('the machines', () => {
  test('each says what is true of it: not there, with no agent app, or without the chosen app', () => {
    const off = { ...laptop, id: 'm4', name: 'shed', off: true }
    const paused = { ...laptop, id: 'm5', name: 'barn', paused: 'unfit' }
    const bare = { ...laptop, id: 'm6', name: 'attic', harnesses: [], wanted: [], starts: [] }
    expect(machineChoices([studio, laptop, tower, off, paused, bare], 'codex', NOW).map((m) => [m.name, m.usable, m.state])).toEqual([
      ['studio', true, null],
      ['laptop', true, 'no Codex'],
      ['tower', false, 'off'],
      ['shed', false, 'off'],
      ['barn', false, 'paused'],
      ['attic', false, 'no agent app'],
    ])
    expect(machineChoices([laptop], 'opencode', NOW)[0]!.state).toBeNull()
  })

  test('one whose It is too old to start its connected apps says to update It there, not that it has no agent app', () => {
    // As an It from before starts tells it: its apps connected, and no start it can make
    const older = { ...studio, id: 'm7', name: 'den', connectorVersion: '0.1.45', starts: [] }
    const unsaid = { ...older, id: 'm8', name: 'loft', starts: undefined }
    expect(machineChoices([older, unsaid], 'codex', NOW).map((m) => [m.name, m.usable, m.state])).toEqual([
      ['den', false, 'update It there'],
      ['loft', false, 'update It there'],
    ])
    // Where it is not there at all, that is said first
    expect(machineChoices([{ ...older, lastSeenAt: NOW - 3_600_000 }], 'codex', NOW)[0]!.state).toBe('off')
  })
})

describe('the folder and the screens', () => {
  test('a folder is said on a phone by its last part', () => {
    expect(folderShort('/home/ana/programming/it')).toBe('…/it')
    expect(folderShort('~')).toBe('~')
    expect(folderShort('C:\\Users\\ana\\code')).toBe('…/code')
  })

  test('the screens are this one and the others by name, one that is locked or not paired with that said, and one that is asleep, which can be chosen all the same', () => {
    const screen = (over: Partial<ScreenRow>): ScreenRow => ({
      id: 'd',
      name: 'Desk',
      here: false,
      kind: null,
      viewport: null,
      paired: true,
      lastSeenAt: NOW,
      awakeUntil: NOW + 60_000,
      shows: null,
      lockedTo: null,
      ...over,
    })
    expect(
      screenChoices(
        [
          screen({ id: 'd1', here: true }),
          screen({ id: 'd2', name: 'TV' }),
          screen({ id: 'd3', name: 'Tablet', awakeUntil: null, lockedTo: { slug: 'brief', title: 'Brief', workspace: null } }),
          screen({ id: 'd4', name: 'Old', paired: false, awakeUntil: null }),
          screen({ id: 'd5', name: 'Phone', awakeUntil: NOW - 60_000 }),
          screen({ id: 'd6', name: 'Laptop', awakeUntil: null }),
        ],
        NOW,
      ),
    ).toEqual([
      { id: null, name: 'this screen', usable: true, state: null },
      { id: 'd2', name: 'TV', usable: true, state: null },
      { id: 'd3', name: 'Tablet', usable: false, state: 'locked' },
      { id: 'd4', name: 'Old', usable: false, state: 'not paired' },
      { id: 'd5', name: 'Phone', usable: true, state: 'asleep' },
      { id: 'd6', name: 'Laptop', usable: true, state: 'asleep' },
    ])
  })
})

describe('staying on Pages', () => {
  test('is so until it is switched off in this browser', () => {
    const kept = store()
    expect(stayKept(kept)).toBe(true)
    keepStay(false, kept)
    expect(stayKept(kept)).toBe(false)
    keepStay(true, kept)
    expect(stayKept(kept)).toBe(true)
    expect(stayKept(null)).toBe(true)
  })
})
