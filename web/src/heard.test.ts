// @vitest-environment jsdom
// The lists joined with when each machine was last heard from: a machine that says it is there is
// there on every card, one that went quiet is not, and a backend that does not tell it apart is
// asked as before.
import { ALIVE, TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'

const asked = new Map<string, unknown>()
const data: Record<string, unknown> = {}
vi.mock('convex/react', () => ({
  useConvex: () => ({}),
  useQuery: (fn: unknown, args: unknown) => {
    const name = getFunctionName(fn as never)
    asked.set(name, args)
    return args === 'skip' ? undefined : data[name]
  },
}))
const { heardMachines, heardPages, heardWorkspaces, useMachineList, usePageList, useWorkspaceList } = await import('./heard')
const { learnTakes } = await import('./lib')
const { atWorkNow } = await import('./pages')
const { standing } = await import('./start-data')

const NOW = 10_000_000
const page = (over: object = {}) =>
  ({ slug: 'a', title: 'A', work: { turn: { since: 1, endedAt: null }, machineSeenAt: NOW - 1_000_000, machineId: 'm1', stoppedAt: null }, ...over }) as never
const workspace = (seenAt: number | null) =>
  ({
    key: 'w',
    machine: { id: 'm1', name: 'laptop' },
    facts: {
      start: null,
      startStopped: false,
      bound: true,
      via: null,
      run: null,
      turn: { since: 1, endedAt: null },
      ended: null,
      stoppedAt: null,
      machine: { seenAt, off: false, revoked: false },
    },
  }) as never

afterEach(() => {
  learnTakes([])
  asked.clear()
  for (const k of Object.keys(data)) delete data[k]
})

test('a machine heard from is there on every card of it, and one that went quiet is gone in time', () => {
  const at = (heard: number) => ({ m1: heard })
  expect(atWorkNow(heardPages([page()], at(NOW))[0]!.work!, NOW + 1)).toBe(true)
  expect(atWorkNow(heardPages([page()], at(NOW))[0]!.work!, NOW + ALIVE.onlineMs)).toBe(false)
  expect(standing(heardWorkspaces([workspace(NOW - 1_000_000)], at(NOW))[0]!, NOW + 1).status).toBe('working')
  expect(standing(heardWorkspaces([workspace(NOW - 1_000_000)], at(NOW))[0]!, NOW + ALIVE.onlineMs).status).toBe('unreachable')
  expect(heardMachines([{ id: 'm1', lastSeenAt: 5 } as never, { id: 'm2', lastSeenAt: 6 } as never], at(NOW))).toMatchObject([
    { lastSeenAt: NOW },
    { lastSeenAt: 6 },
  ])
  // The list's own is the later just after the machine said something new
  expect(heardMachines([{ id: 'm1', lastSeenAt: NOW } as never], at(5))).toMatchObject([{ lastSeenAt: NOW }])
  // One that is off, or has no connector, is not there however lately it was heard from
  const off = page({ work: { turn: { since: 1, endedAt: null }, machineSeenAt: null, machineId: 'm1', stoppedAt: null } })
  expect(heardPages([off], at(NOW))[0]).toBe(off)
})

test('the lists are asked for apart from it only where the backend tells it, and are there once both are', () => {
  const got: Record<string, unknown> = {}
  const Lists = ({ ask }: { ask?: boolean }) => {
    Object.assign(got, { pages: usePageList(ask), workspaces: useWorkspaceList(ask), machines: useMachineList(ask) })
    return null
  }
  const root = createRoot(document.createElement('div'))
  const draw = (ask?: boolean) => act(() => root.render(h(Lists, { ask })))
  Object.assign(data, { 'artifacts:list': [page()], 'workspaces:list': [workspace(1)], 'machines:list': [{ id: 'm1', lastSeenAt: 1 }] })
  draw()
  expect(Object.fromEntries(asked)).toEqual({ 'artifacts:list': {}, 'workspaces:list': {}, 'machines:list': {}, 'machines:heard': 'skip' })
  expect(got.pages).toBe(data['artifacts:list'])
  act(() => learnTakes([TAKES.heard]))
  expect(asked.get('artifacts:list')).toEqual({ heard: false })
  expect(got).toEqual({ pages: undefined, workspaces: undefined, machines: undefined })
  data['machines:heard'] = { m1: NOW }
  draw()
  expect(got).toMatchObject({
    pages: [{ work: { machineSeenAt: NOW } }],
    workspaces: [{ facts: { machine: { seenAt: NOW } } }],
    machines: [{ lastSeenAt: NOW }],
  })
  draw(false)
  expect([...asked.values()]).toEqual(['skip', 'skip', 'skip', 'skip'])
  expect(got.pages).toBeUndefined()
  act(() => root.unmount())
})
