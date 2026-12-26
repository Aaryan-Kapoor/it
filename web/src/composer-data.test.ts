// What the composer offers, worked out apart from how it is drawn: how each app's modes are named,
// which apps can be started and where, the models of each and the favourites, the machines and the
// screens with what is true of each, and what this browser keeps beside the choices.
import { type StartModelOffer, startModes } from '@it/protocol'
import { describe, expect, test } from 'vitest'
import {
  appRows,
  askingOf,
  askings,
  effortsOf,
  everyRow,
  FAVOURITES_KEPT,
  favouriteRows,
  favourites,
  folderShort,
  keepStay,
  machineChoices,
  modelRows,
  modelsFound,
  modelsSaid,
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
    const every = everyRow(rows, studio, false)
    const star = (harness: string, id: string) => toggleFavourite({ harness, id, name: id }, every, kept)
    star('codex', 'sol')
    star('claude-code', '')
    star('pi', 'x')
    const all = star('claude-code', 'gone')
    expect(all).toEqual(['codex:sol', 'claude-code:', 'pi:x', 'claude-code:gone'])
    expect(favouriteRows(all, rows, studio, false).map((x) => x.name)).toEqual(['GPT-6.1 Sol', 'Claude Code’s default'])
    expect(star('codex', 'sol')).toEqual(['claude-code:', 'pi:x', 'claude-code:gone'])
    // What was kept by something else is taken for nothing
    expect(favourites({ getItem: () => '{"not":"a list"}' })).toEqual([])
    expect(favourites({ getItem: () => 'not json' })).toEqual([])
  })

  test('a favourite kept under an old name is the model of that name now, also where T3 Code starts the app, and its star comes off there', () => {
    const now: MachineRow = {
      ...studio,
      startModels: {
        'claude-code': {
          models: [
            { id: 'opus', label: 'Opus 5.6', full: 'claude-opus-5-6' },
            { id: 'claude-opus-5-5', label: 'Opus 5.5' },
            { id: 'sonnet[1m]', label: 'Sonnet 5.6 (1M context)', full: 'claude-sonnet-5-6[1m]' },
          ],
          efforts: [],
        },
        't3:claude-code': {
          models: [
            { id: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
            { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
          ],
          efforts: [],
        },
      },
    }
    const kept = store()
    kept.setItem(FAVOURITES_KEPT, JSON.stringify(['claude-code:opus', 'claude-code:sonnet', 'claude-code:haiku', 'claude-code:claude-opus-5-6']))
    const named = (t3: boolean) => favouriteRows(favourites(kept), appRows([now], now, NOW), now, t3).map((x) => [x.id, x.name])
    // The old name and the whole one are of one model, which is listed once
    expect(named(false)).toEqual([
      ['opus', 'Opus 5.6'],
      ['sonnet[1m]', 'Sonnet 5.6 (1M context)'],
    ])
    expect(named(true)).toEqual([['claude-opus-5-6', 'Opus 5.6']])
    const there = everyRow(appRows([now], now, NOW), now, true)
    toggleFavourite(there.find((x) => x.id === 'claude-opus-5-6')!, there, kept)
    expect(favourites(kept)).toEqual(['claude-code:sonnet', 'claude-code:haiku'])
    expect(named(false)).toEqual([['sonnet[1m]', 'Sonnet 5.6 (1M context)']])
  })

  test('where a list is not all that the app has now, what is so is said under it, and no name is made up', () => {
    const said = (offer: StartModelOffer | null, harness = 'claude-code', t3 = false) => {
      const m: MachineRow = {
        ...studio,
        harnesses: [...studio.harnesses, { id: 'opencode', version: '2.2.5', addon: 'connected' }],
        wanted: [...studio.wanted, 'opencode', 'hermes'],
        starts: ['claude-code', 'opencode', 'hermes', 't3:claude-code'],
        startModels: offer ? { [t3 ? `t3:${harness}` : harness]: offer } : {},
      }
      const row = appRows([m], m, NOW).find((r) => r.harness === harness)!
      return [modelsSaid(row, m, t3), modelRows(row, m, t3).length - 1]
    }
    const some = { models: [{ id: 'a', label: 'A' }], efforts: [] }
    const none = { models: [], efforts: [] }
    expect(said(some)).toEqual([null, 1])
    expect(said({ ...none, why: 'late' })).toEqual([
      'Claude Code did not answer in time when it was asked which models it has. It is asked again by itself.',
      0,
    ])
    expect(said({ ...none, why: 'failed' })).toEqual(['Claude Code could not say which models it has. It is asked again by itself.', 0])
    expect(said({ ...some, why: 'late' })).toEqual(['Claude Code did not answer in time when it was last asked. These are the models it named before.', 1])
    expect(said({ ...some, why: 'failed' })).toEqual([
      'Claude Code could not say which models it has when it was last asked. These are the ones it named before.',
      1,
    ])
    expect(said({ ...none, why: 'none' }, 'opencode')).toEqual(['OpenCode lists no models on studio. Once it has one there, it is listed here.', 0])
    expect(said({ ...some, more: 1200 }, 'opencode')).toEqual(['OpenCode has 1,200 more, which are not listed here.', 1])
    expect(said({ ...none, more: 2 }, 'opencode')).toEqual([
      'The names of OpenCode’s models are ones that a start cannot give it, so they are not listed here.',
      0,
    ])
    expect(said({ ...none, why: 'late' }, 'claude-code', true)).toEqual([
      'T3 Code did not answer in time when it was asked which models it has. It is asked again by itself.',
      0,
    ])
    expect(said({ ...none, why: 'none' }, 'claude-code', true)).toEqual(['T3 Code offers no model for Claude Code on studio.', 0])
    expect(said(null, 'opencode')).toEqual(['studio has not said which models OpenCode has. Where the It there is older than this one, update it.', 0])
    expect(said(null, 'hermes')).toEqual([
      'Hermes Agent names its models only inside a conversation, so they cannot be listed here. It starts with the one set in Hermes Agent.',
      0,
    ])
  })

  test('of an app that has models of several, each is found by whom it is reached through, and takes an effort only with a model', () => {
    const m: MachineRow = {
      ...laptop,
      startModels: {
        opencode: {
          models: [
            { id: 'opencode/big-pickle', label: 'Big Pickle', from: 'opencode' },
            { id: 'openrouter/anthropic/claude-opus-5.6', label: 'Claude Opus 5.6', efforts: ['low', 'high'], from: 'openrouter' },
          ],
          efforts: ['low', 'high'],
        },
      },
    }
    const its = appRows([m], m, NOW)
    expect(modelsFound(its, m, false, 'openrouter').map((x) => [x.name, x.from])).toEqual([['Claude Opus 5.6', 'openrouter']])
    expect(modelsFound(its, m, false, 'pickle').map((x) => x.id)).toEqual(['opencode/big-pickle'])
    const app = routeFor(m, 'opencode', false)
    expect(effortsOf(m, app, null)).toEqual([])
    expect(effortsOf(m, app, 'openrouter/anthropic/claude-opus-5.6')).toEqual(['low', 'high'])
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
