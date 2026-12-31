// @vitest-environment jsdom
// The machines joined with when each was last heard from: one that says it is there is there, and
// one that went quiet is not. Where that is not told, is not told of every machine, or falls short of
// the list, the site asks for the list as it was before, and no machine is said to be gone for it.
import { ALIVE, TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

/** What is asked now, each by its name and what it is asked with, and what is answered. */
const asked = new Set<string>()
const data: Record<string, unknown> = {}
vi.mock('convex/react', () => ({
  useConvex: () => ({}),
  useQuery: (fn: unknown, args: unknown) => {
    if (args === 'skip') return undefined
    const name = `${getFunctionName(fn as never)} ${JSON.stringify(args)}`
    asked.add(name)
    if (data[name] instanceof Error) throw data[name]
    return data[name]
  },
}))
const { heardMachines, keepAskingMachines, useMachineList } = await import('./heard')
const { learnTakes } = await import('./lib')
const { machineOnline } = await import('./start-data')

const LIST = 'machines:list {"heard":false}'
const WHOLE = 'machines:list {}'
const HEARD = 'machines:heard {}'
const NOW = 10_000_000
const machine = (id: string, lastSeenAt: number) => ({ id, name: id, lastSeenAt, connectorVersion: '0.2.0', harnesses: [], wanted: [] }) as never

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  learnTakes([])
  asked.clear()
  for (const k of Object.keys(data)) delete data[k]
  vi.useRealTimers()
})

/** Draws what a view has of the machines, and gives what it has and what it asks for now. */
function view(without = false) {
  let got: { id: string; lastSeenAt: number }[] | undefined
  const View = ({ ask }: { ask?: boolean }) => {
    got = useMachineList(without, ask)
    return null
  }
  const root = createRoot(document.createElement('div'))
  const draw = (ask?: boolean) => {
    asked.clear()
    act(() => root.render(h(View, { ask })))
    return [...asked].sort()
  }
  return { draw, got: () => got, end: () => act(() => root.unmount()) }
}

test('a machine heard from is there, and one that went quiet is gone in time', () => {
  const [one] = heardMachines([machine('m1', NOW - 3_000_000)], { m1: NOW })!
  expect(machineOnline(one!, NOW + 1)).toBe(true)
  expect(machineOnline(one!, NOW + ALIVE.onlineMs)).toBe(false)
  // One the list says the same of is the very one it was
  const row = machine('m1', NOW)
  expect(heardMachines([row], { m1: NOW })![0]).toBe(row)
})

test('the machines are asked for apart from it only where the backend tells it, and are there once both are', () => {
  for (const without of [false, true]) {
    const v = view(without)
    data[WHOLE] = [machine('m1', 1)]
    expect(v.draw()).toEqual([WHOLE])
    expect(v.got()).toBe(data[WHOLE])
    act(() => learnTakes([TAKES.heard]))
    data[LIST] = [machine('m1', 2)]
    expect(v.draw()).toEqual([HEARD, LIST])
    // What was there stays until all of it is there in the new way
    expect(v.got()).toMatchObject([{ id: 'm1', lastSeenAt: 1 }])
    data[HEARD] = { m1: NOW }
    expect(v.draw()).toEqual([HEARD, LIST])
    expect(v.got()).toMatchObject([{ id: 'm1', lastSeenAt: NOW }])
    expect(v.draw(false)).toEqual([])
    expect(v.got()).toBeUndefined()
    v.end()
    // And one that had nothing has nothing until then
    delete data[HEARD]
    const fresh = view(without)
    fresh.draw()
    expect(fresh.got()).toBeUndefined()
    fresh.end()
    act(() => learnTakes([]))
    for (const k of Object.keys(data)) delete data[k]
  }
})

test('the list is asked for whole where it is not told of every machine, or falls short of what the list says', () => {
  act(() => learnTakes([TAKES.heard]))
  for (const wrong of [{ m1: NOW }, { m1: NOW, m2: NOW - 5 }, {}]) {
    const v = view()
    data[LIST] = [machine('m1', NOW - 9), machine('m2', NOW - 4)]
    data[HEARD] = wrong
    delete data[WHOLE]
    expect(v.draw()).toEqual([HEARD, LIST, WHOLE])
    // Nothing is said of any machine from what is known to be wrong
    expect(v.got()).toBeUndefined()
    data[WHOLE] = [machine('m1', NOW), machine('m2', NOW)]
    v.draw()
    expect(v.got()).toBe(data[WHOLE])
    // And once it is right again, no longer
    data[HEARD] = { m1: NOW, m2: NOW }
    v.draw()
    expect(v.draw()).toEqual([HEARD, LIST])
    expect(v.got()).toMatchObject([{ lastSeenAt: NOW }, { lastSeenAt: NOW }])
    v.end()
  }
})

test('the list is asked for whole where the backend fails to tell it, at once or after it had', () => {
  act(() => learnTakes([TAKES.heard]))
  const fails = new Error('Your request took too long')
  data[LIST] = [machine('m1', NOW - 3_000_000)]
  data[WHOLE] = [machine('m1', NOW)]
  data[HEARD] = fails
  const never = view()
  never.draw()
  expect(never.draw()).toContain(WHOLE)
  expect(never.got()).toBe(data[WHOLE])
  never.end()

  data[HEARD] = { m1: NOW }
  const once = view()
  expect(once.draw()).toEqual([HEARD, LIST])
  data[HEARD] = fails
  once.draw()
  // For a moment what was told last stays, as every list does
  expect(once.got()).toMatchObject([{ lastSeenAt: NOW }])
  data[WHOLE] = [machine('m1', NOW + 60_000)]
  for (let i = 0; i < 4; i++) act(() => vi.advanceTimersByTime(3_000))
  expect(once.draw()).toContain(WHOLE)
  expect(once.got()).toBe(data[WHOLE])
  once.end()
})

test('the machines stay as the service goes back to an older version and on to a newer, whichever way they are asked for', () => {
  const gone = new Error('Could not find public function')
  for (const without of [false, true]) {
    act(() => learnTakes([TAKES.heard]))
    Object.assign(data, { [LIST]: [machine('m1', NOW - 9)], [HEARD]: { m1: NOW } })
    delete data[WHOLE]
    const v = view(without)
    v.draw()
    expect(v.got()).toMatchObject([{ lastSeenAt: NOW }])
    // It is back, and refuses both. The site is told only a while later what it takes, and the list as it was asked for before is on its way
    Object.assign(data, { [LIST]: gone, [HEARD]: gone })
    v.draw()
    expect(v.got()).toMatchObject([{ lastSeenAt: NOW }])
    act(() => learnTakes([]))
    expect(v.draw()).toEqual([WHOLE])
    expect(v.got()).toMatchObject([{ lastSeenAt: NOW }])
    // Nor is it lost where that is not answered at once
    data[WHOLE] = new Error('Your request took too long')
    v.draw()
    expect(v.got()).toMatchObject([{ lastSeenAt: NOW }])
    data[WHOLE] = [machine('m1', NOW + 5)]
    act(() => vi.advanceTimersByTime(6_000))
    v.draw()
    expect(v.got()).toBe(data[WHOLE])
    // And on again
    delete data[LIST]
    delete data[HEARD]
    act(() => learnTakes([TAKES.heard]))
    v.draw()
    expect(v.got()).toMatchObject([{ lastSeenAt: NOW + 5 }])
    Object.assign(data, { [LIST]: [machine('m1', NOW)], [HEARD]: { m1: NOW + 9 } })
    v.draw()
    expect(v.got()).toMatchObject([{ lastSeenAt: NOW + 9 }])
    v.end()
    act(() => learnTakes([]))
    for (const k of Object.keys(data)) delete data[k]
  }
})

test('the machines stay where nothing of them is answered any more, in whichever way, and a view that never had them is told', () => {
  act(() => learnTakes([TAKES.heard]))
  const fails = new Error('Your request took too long')
  Object.assign(data, { [LIST]: [machine('m1', NOW)], [HEARD]: { m1: NOW } })
  const v = view()
  v.draw()
  Object.assign(data, { [LIST]: fails, [HEARD]: fails, [WHOLE]: fails })
  for (let i = 0; i < 6; i++) {
    act(() => vi.advanceTimersByTime(3_000))
    v.draw()
    expect(v.got()).toMatchObject([{ lastSeenAt: NOW }])
  }
  v.end()
  const never = view()
  const spoken = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(() => {
    for (let i = 0; i < 3; i++) never.draw()
  }).toThrow('too long')
  spoken.mockRestore()
})

test('the machines are gone by as they are told apart again once that is answered, though the whole list is not', () => {
  act(() => learnTakes([TAKES.heard]))
  const fails = new Error('Your request took too long')
  Object.assign(data, { [LIST]: [machine('m1', NOW - 9)], [HEARD]: { m1: NOW } })
  const v = view()
  const wait = (ms: number) => {
    for (let gone = 0; gone < ms; gone += 3_000) act(() => vi.advanceTimersByTime(3_000))
    v.draw()
  }
  v.draw()
  // It is not told apart for longer than a moment, and the whole list is asked for and answered
  Object.assign(data, { [HEARD]: fails, [WHOLE]: [machine('m1', NOW + 5)] })
  v.draw()
  wait(9_000)
  expect(v.got()).toBe(data[WHOLE])
  // It is told apart again, and the whole list no more: what was told last is what is shown
  Object.assign(data, { [WHOLE]: fails, [HEARD]: { m1: NOW + 30_000 } })
  wait(33_000)
  expect(v.got()).toMatchObject([{ lastSeenAt: NOW + 30_000 }])
  data[HEARD] = { m1: NOW + 300_000 }
  wait(240_000)
  expect(v.got()).toMatchObject([{ lastSeenAt: NOW + 300_000 }])
  v.end()
})

test('the machines go on being asked for as they are asked for by a view, while nothing draws them', () => {
  const watched: string[] = []
  const convex = {
    watchQuery: (fn: unknown, args: unknown) => {
      const it = `${getFunctionName(fn as never)} ${JSON.stringify(args)}`
      watched.push(it)
      return { onUpdate: () => () => void watched.splice(watched.indexOf(it), 1) }
    },
  } as never
  const older = keepAskingMachines(convex, false)
  expect(watched).toEqual([WHOLE])
  older()
  const stop = keepAskingMachines(convex, true)
  expect(watched).toEqual([LIST, HEARD])
  stop()
  expect(watched).toEqual([])
})
