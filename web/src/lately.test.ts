// @vitest-environment jsdom
// The list of pages joined with which agents are at work and which said something: a card says of
// both what it said when the list held them itself, and a backend that does not tell them apart is
// asked as before.
import { TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'

/** What is asked now, each by its name and what it is asked with, and what is answered. */
const asked = new Set<string>()
const data: Record<string, unknown> = {}
vi.mock('convex/react', () => ({
  useQuery: (fn: unknown, args: unknown) => {
    if (args === 'skip') return undefined
    const name = `${getFunctionName(fn as never)} ${JSON.stringify(args)}`
    asked.add(name)
    if (data[name] instanceof Error) throw data[name]
    return data[name]
  },
}))
const { joined, usePageList } = await import('./lately')
const { useUnanswered } = await import('./quietly')
const { api } = await import('./lib')
const { cardOfPage } = await import('./grid-data')
const { learnTakes } = await import('./lib')

const NOW = 10_000_000
const page = (id: string, stoppedAt: number | null = null) =>
  ({
    id,
    slug: id,
    title: id,
    version: 1,
    updatedAt: 5,
    saidAt: null,
    agent: null,
    machine: 'laptop',
    pending: 0,
    pinned: false,
    work: { turn: null, machineSeenAt: null, stoppedAt },
  }) as never

/** At work since then, on a machine that is there. */
const at = (since: number) => ({ since, machineSeenAt: NOW })

afterEach(() => {
  learnTakes([])
  asked.clear()
  for (const k of Object.keys(data)) delete data[k]
})

test('a card says that its agent is at work, and that it said something, as when the list says so itself', () => {
  const card = (p: never) => cardOfPage(p, [], NOW, { since: 7, at: {} })
  const rest = page('rest')
  const [a, b, c, d] = joined([page('a'), page('b'), page('c', NOW), rest], { a: at(NOW - 1), c: at(NOW - 1) }, { b: 9 })
  expect(card(a as never)).toMatchObject({ state: 'working', mark: 'Working' })
  expect(card(b as never)).toMatchObject({ state: 'rest', unseen: true })
  // Stopped since that turn began
  expect(card(c as never)).toMatchObject({ state: 'rest', unseen: false })
  expect(card(d as never)).toMatchObject({ state: 'rest', unseen: false })
  expect(d).toBe(rest)
  // A list that neither changes is the very one it was
  const all = [rest]
  expect(joined(all, {}, {})).toBe(all)
})

const LIST = 'artifacts:list {"lately":false}'
const WHOLE = 'artifacts:list {}'
const AT_WORK = 'artifacts:atWork {}'
const SPOKEN = 'artifacts:spoken {}'

/** Draws what the site has of the pages, and gives what it asks for now. */
function view() {
  const got: { pages?: unknown[]; unknown?: boolean } = {}
  const View = () => {
    Object.assign(got, { pages: usePageList(true), unknown: useUnanswered(api.artifacts.list, {}) })
    return null
  }
  const root = createRoot(document.createElement('div'))
  const draw = () => {
    asked.clear()
    act(() => root.render(h(View)))
    return [...asked].sort()
  }
  return { draw, got, end: () => act(() => root.unmount()) }
}

test('the list is asked for apart from them only where the backend tells them, and is there once all of it is', () => {
  const v = view()
  data[WHOLE] = [page('a')]
  expect(v.draw()).toEqual([WHOLE])
  expect(v.got.pages).toBe(data[WHOLE])
  act(() => learnTakes([TAKES.lately]))
  data[LIST] = [page('a')]
  data[AT_WORK] = { a: at(3) }
  expect(v.draw()).toEqual([AT_WORK, LIST, SPOKEN])
  // What was there stays until all of it is there in the new way
  expect(v.got.pages).toBe(data[WHOLE])
  data[SPOKEN] = {}
  expect(v.draw()).toEqual([AT_WORK, LIST, SPOKEN])
  expect(v.got.pages).toMatchObject([{ id: 'a', work: { turn: { since: 3, endedAt: null }, machineSeenAt: NOW } }])
  v.end()
})

test('the list is asked for whole where the backend fails to tell either, at once or after it had', () => {
  vi.useFakeTimers()
  act(() => learnTakes([TAKES.lately]))
  const fails = new Error('Your request took too long')
  data[LIST] = [page('a')]
  data[WHOLE] = [{ ...(page('a') as object), saidAt: 9 }]
  data[AT_WORK] = {}
  data[SPOKEN] = fails
  const never = view()
  never.draw()
  expect(never.draw()).toContain(WHOLE)
  expect(never.got).toEqual({ pages: data[WHOLE], unknown: false })
  // Nothing at all is answered: whoever waits for the pages is told so, and goes on without them
  data[WHOLE] = fails
  never.end()
  const nothing = view()
  for (let i = 0; i < 3; i++) nothing.draw()
  expect(nothing.got).toEqual({ pages: undefined, unknown: true })
  nothing.end()

  data[WHOLE] = [{ ...(page('a') as object), saidAt: 9 }]
  data[SPOKEN] = { a: 8 }
  const once = view()
  expect(once.draw()).not.toContain(WHOLE)
  data[SPOKEN] = fails
  once.draw()
  expect(once.got.pages).toMatchObject([{ saidAt: 8 }])
  for (let i = 0; i < 4; i++) act(() => vi.advanceTimersByTime(3_000))
  expect(once.draw()).toContain(WHOLE)
  expect(once.got.pages).toMatchObject([{ saidAt: 9 }])
  once.end()
  vi.useRealTimers()
})

test('the list is asked for whole where not every agent at work is told of, and in parts again once each is', () => {
  act(() => learnTakes([TAKES.lately]))
  const working = { ...(page('a') as object), work: { turn: { since: 3, endedAt: null }, machineSeenAt: NOW, stoppedAt: null } }
  Object.assign(data, { [LIST]: [page('a')], [AT_WORK]: null, [SPOKEN]: {} })
  const v = view()
  expect(v.draw()).toEqual([AT_WORK, WHOLE, LIST, SPOKEN].sort())
  // Not a page is drawn at rest meanwhile
  expect(v.got.pages).toBeUndefined()
  data[WHOLE] = [working]
  v.draw()
  expect(v.got.pages).toBe(data[WHOLE])
  data[AT_WORK] = { a: at(4) }
  v.draw()
  expect(v.draw()).toEqual([AT_WORK, LIST, SPOKEN])
  expect(v.got.pages).toMatchObject([{ id: 'a', work: { turn: { since: 4 } } }])
  // Nor as there come to be too many of them while it is open
  data[AT_WORK] = null
  delete data[WHOLE]
  v.draw()
  expect(v.got.pages).toMatchObject([{ id: 'a', work: { turn: { since: 4 } } }])
  v.end()
})

test('the pages stay as the service goes back to an older version and on to a newer', () => {
  vi.useFakeTimers()
  const gone = new Error('Could not find public function')
  act(() => learnTakes([TAKES.lately]))
  Object.assign(data, { [LIST]: [page('a')], [AT_WORK]: { a: at(3) }, [SPOKEN]: {} })
  const v = view()
  v.draw()
  const working = [{ id: 'a', work: { turn: { since: 3 } } }]
  expect(v.got.pages).toMatchObject(working)
  Object.assign(data, { [LIST]: gone, [AT_WORK]: gone, [SPOKEN]: gone })
  v.draw()
  expect(v.got.pages).toMatchObject(working)
  act(() => learnTakes([]))
  expect(v.draw()).toEqual([WHOLE])
  expect(v.got.pages).toMatchObject(working)
  data[WHOLE] = [page('b')]
  v.draw()
  expect(v.got.pages).toBe(data[WHOLE])
  for (const k of [LIST, AT_WORK, SPOKEN]) delete data[k]
  act(() => learnTakes([TAKES.lately]))
  v.draw()
  expect(v.got.pages).toMatchObject([{ id: 'b' }])
  v.end()
  vi.useRealTimers()
})
