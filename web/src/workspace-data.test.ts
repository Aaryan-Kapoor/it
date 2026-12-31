// How the site reads the workspace it shows: its conversation by itself where the backend takes
// that, and as one with the rest where it does not. The client is Convex's own, and what it is
// connected to is a stand-in that answers as the backend does: every query it was asked for, as of
// one moment, in one message. Each thing the view is given is written down, since what must never
// happen is that it is given, for one drawing, what the backend never had.
import { TAKES } from '@it/protocol'
import { ConvexProvider, ConvexReactClient, useQuery } from 'convex/react'
import { act, Component, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, refusal } from './lib'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The backend's workspace as it stands: the step its agent is on, and what has been said. */
let kept: { step: number; said: number; gone?: true }
const NAMES = ['workspaces:get', 'workspaces:standing', 'workspaces:messages']
const answer = (path: string) => {
  const standing = { key: 'wsteps', step: kept.step, saidBy: kept.said }
  const messages = Array.from({ length: kept.said }, (_, i) => ({ id: `m${i}`, who: 'agent', text: `Line ${i}`, actionId: null }))
  if (path === 'workspaces:messages') return messages
  return path === 'workspaces:get' ? { ...standing, messages } : { ...standing, newest: messages.at(-1)?.id ?? null }
}
/** Eight bytes, the least first, as the backend writes a moment. */
const ts = (n: number) => btoa(String.fromCharCode(...Array.from({ length: 8 }, (_, i) => (i === 0 ? n : 0))))

/** The sockets the client opened, the newest last, and everything it asked for by them. */
let lines: Line[] = []
let asked: string[] = []
/** Which queries are answered: one that is not is as one that takes long the first time. */
let answers = (_path: string) => true
/** What the backend fails to answer, with no reason of It's own: what functions from before the two do not have, or anything while it is too busy. */
let fails = (_path: string) => false
const NOT_THE_TWO = (path: string) => path !== 'workspaces:get'
class Line {
  static readonly OPEN = 1
  readyState = 0
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: (e: { code: number; reason: string }) => void
  onerror?: () => void
  queries = new Map<number, string>()
  sent = new Map<number, string>()
  at = { querySet: 0, identity: 0, ts: ts(0) }
  asks = 0
  constructor() {
    lines.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.onopen?.()
    })
  }
  send(data: string) {
    const m = JSON.parse(data)
    if (m.type !== 'ModifyQuerySet') return
    for (const x of m.modifications) {
      if (x.type === 'Add') {
        this.queries.set(x.queryId, x.udfPath)
        asked.push(x.udfPath)
      } else this.queries.delete(x.queryId)
    }
    this.asks = m.newVersion
    queueMicrotask(() => this.tell())
  }
  /** Answers all it has been asked for as of now, sending only what is another than was sent before. */
  tell() {
    if (this.readyState !== 1) return
    moment++
    const modifications = [...this.queries].flatMap(([queryId, path]): object[] => {
      if (!answers(path)) return []
      if (fails(path)) {
        if (this.sent.get(queryId) === 'none') return []
        this.sent.set(queryId, 'none')
        return [{ type: 'QueryFailed', queryId, errorMessage: 'Server Error', logLines: [], journal: null }]
      }
      const value = kept.gone ? 'gone' : JSON.stringify(answer(path))
      if (this.sent.get(queryId) === value) return []
      this.sent.set(queryId, value)
      if (kept.gone) {
        const errorData = { code: 'not_found', message: 'No such workspace.' }
        return [{ type: 'QueryFailed', queryId, errorMessage: 'Refused', errorData, logLines: [], journal: null }]
      }
      told.push(path)
      return [{ type: 'QueryUpdated', queryId, value: JSON.parse(value), logLines: [], journal: null }]
    })
    const next = { querySet: this.asks, identity: 0, ts: ts(moment) }
    this.onmessage?.({ data: JSON.stringify({ type: 'Transition', startVersion: this.at, endVersion: next, modifications }) })
    this.at = next
  }
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code: 1006, reason: '' })
  }
}
let moment = 0
/** What was sent to the client, by its query. */
let told: string[] = []
/** Each thing the view was given: nothing yet, or the step and how many messages, with how many the backend had at that step. */
let given: ({ step: number; saidBy: number; messages: number } | null)[] = []

let root: Root
let client: ConvexReactClient
let failed: string | null
class Caught extends Component<{ children: ReactNode }, { gone: boolean }> {
  override state = { gone: false }
  static getDerivedStateFromError() {
    return { gone: true }
  }
  override componentDidCatch(e: Error) {
    failed = refusal(e).message
  }
  override render() {
    return this.state.gone ? null : this.props.children
  }
}
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))))
async function open() {
  const { useWorkspace } = await import('./workspace-data')
  const View = () => {
    const { w } = useWorkspace('wsteps')
    const got = w as unknown as { step: number; saidBy: number; messages: unknown[] } | undefined
    given.push(got ? { step: got.step, saidBy: got.saidBy, messages: got.messages.length } : null)
    return null
  }
  client = new ConvexReactClient('https://backend.test', { webSocketConstructor: Line as never, unsavedChangesWarning: false })
  await act(async () => root.render(createElement(ConvexProvider, { client } as never, createElement(Caught, null, createElement(View)))))
  await settle()
}
/** The agent goes on, and the backend sends what that changed. */
const goesOn = (over: Partial<typeof kept>) =>
  act(async () => {
    kept = { ...kept, ...over }
    lines.at(-1)!.tell()
  })
/** Whether every drawing was given a conversation as long as it was at that step, and nothing was taken away once shown. */
const whole = () => {
  const from = given.findIndex((g) => g !== null)
  return from >= 0 && given.slice(from).every((g) => g !== null && g.messages === g.saidBy)
}

beforeEach(async () => {
  lines = []
  asked = []
  told = []
  given = []
  moment = 0
  failed = null
  kept = { step: 1, said: 3 }
  answers = () => true
  fails = () => false
  vi.resetModules()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  await client.close()
  vi.restoreAllMocks()
})
vi.mock('./workspace-words', async (real) => ({ ...((await real()) as object), statusNow: () => ({ status: 'working', failure: null, stopping: false }) }))
const named = async (takes: string[]) => {
  const { learnTakes } = await import('./lib')
  await act(async () => learnTakes(takes))
}
const last = () => given.at(-1)

test('a step of the agent sends what stands of the workspace and not its conversation, and what is said sends both', async () => {
  await named([TAKES.workspaceTalk])
  await open()
  expect(asked.filter((a) => NAMES.includes(a)).sort()).toEqual(['workspaces:messages', 'workspaces:standing'])
  expect(last()).toEqual({ step: 1, saidBy: 3, messages: 3 })
  told = []
  for (let step = 2; step <= 6; step++) await goesOn({ step })
  expect(told).toEqual(Array(5).fill('workspaces:standing'))
  expect(last()).toMatchObject({ step: 6 })
  await goesOn({ step: 7, said: 4 })
  expect(told.slice(5).sort()).toEqual(['workspaces:messages', 'workspaces:standing'])
  expect(last()).toEqual({ step: 7, saidBy: 4, messages: 4 })
  expect(whole()).toBe(true)
})

test('nothing is shown until both have come, and whichever comes last, never one of a moment with the other of another', async () => {
  for (const late of ['workspaces:messages', 'workspaces:standing']) {
    given = []
    answers = (path) => path !== late
    await named([TAKES.workspaceTalk])
    await open()
    expect(given.every((g) => g === null)).toBe(true)
    // The agent says something and goes on before the other has come
    await goesOn({ step: kept.step + 1, said: kept.said + 1 })
    expect(given.every((g) => g === null)).toBe(true)
    answers = () => true
    await goesOn({ step: kept.step + 1, said: kept.said + 1 })
    expect(last()).toEqual({ step: kept.step, saidBy: kept.said, messages: kept.said })
    expect(whole()).toBe(true)
    await act(async () => root.unmount())
    await client.close()
    root = createRoot(document.createElement('div'))
  }
})

test('a connection that drops as the agent goes on leaves what was shown, and shows how things are once it is back, both of one moment', async () => {
  await named([TAKES.workspaceTalk])
  await open()
  await goesOn({ step: 2 })
  await act(async () => {
    kept = { step: 3, said: 5 }
    lines.at(-1)!.close()
  })
  expect(last()).toEqual({ step: 2, saidBy: 3, messages: 3 })
  await act(async () => void (await vi.waitFor(() => expect(lines.length).toBeGreaterThan(1), 5000)))
  await vi.waitFor(async () => {
    await settle()
    expect(last()).toEqual({ step: 3, saidBy: 5, messages: 5 })
  }, 5000)
  expect(whole()).toBe(true)
})

test('an older backend is asked for the whole, and never for what it does not have', async () => {
  await named([TAKES.workspaces])
  await open()
  await goesOn({ step: 2, said: 4 })
  expect(asked.filter((a) => NAMES.includes(a))).toEqual(['workspaces:get'])
  expect(last()).toEqual({ step: 2, saidBy: 4, messages: 4 })
  expect(whole()).toBe(true)
})

test('what is shown stays as the site learns what the backend takes, and as it hears that it takes it no longer', async () => {
  await open()
  expect(asked.filter((a) => NAMES.includes(a))).toEqual(['workspaces:get'])
  answers = (path) => path !== 'workspaces:messages'
  await named([TAKES.workspaceTalk])
  await settle()
  expect(last()).toEqual({ step: 1, saidBy: 3, messages: 3 })
  answers = () => true
  await goesOn({ step: 2, said: 4 })
  expect(last()).toEqual({ step: 2, saidBy: 4, messages: 4 })
  await named([])
  await settle()
  await goesOn({ step: 3, said: 5 })
  expect(last()).toEqual({ step: 3, saidBy: 5, messages: 5 })
  expect(whole()).toBe(true)
})

test('a workspace that is deleted while it is open is said to be gone, as it is where it is read whole', async () => {
  for (const takes of [[TAKES.workspaceTalk], []]) {
    kept = { step: 1, said: 3 }
    failed = null
    given = []
    await named(takes)
    await open()
    await goesOn({ gone: true })
    expect(failed).toBe('No such workspace.')
    expect(whole()).toBe(true)
    await act(async () => root.unmount())
    await client.close()
    root = createRoot(document.createElement('div'))
  }
})

test('where It goes back to older functions with a workspace open, it stays as it was until the site hears of that, and goes on then', async () => {
  await named([TAKES.workspaceTalk])
  await open()
  await act(async () => {
    fails = NOT_THE_TWO
    lines.at(-1)!.close()
  })
  await act(async () => void (await vi.waitFor(() => expect(lines.length).toBeGreaterThan(1), 5000)))
  await settle()
  await goesOn({ step: 2, said: 4 })
  expect(last()).toEqual({ step: 1, saidBy: 3, messages: 3 })
  await named([])
  await settle()
  expect(last()).toEqual({ step: 2, saidBy: 4, messages: 4 })
  // And forward again
  await act(async () => {
    fails = () => false
    lines.at(-1)!.close()
  })
  await act(async () => void (await vi.waitFor(() => expect(lines.length).toBeGreaterThan(2), 5000)))
  await named([TAKES.workspaceTalk])
  await settle()
  await goesOn({ step: 3, said: 5 })
  expect(last()).toEqual({ step: 3, saidBy: 5, messages: 5 })
  expect(whole()).toBe(true)
  expect(failed).toBeNull()
})

test('should the two ever be of different moments, they are not put together: what was shown stays, and the whole is asked for', async () => {
  await named([TAKES.workspaceTalk])
  await open()
  // The one has the agent's new words behind it, and the other does not have them yet
  answers = (path) => path !== 'workspaces:messages' && path !== 'workspaces:get'
  await goesOn({ step: 2, said: 4 })
  await settle()
  expect(last()).toEqual({ step: 1, saidBy: 3, messages: 3 })
  answers = (path) => path !== 'workspaces:messages'
  await goesOn({})
  expect(asked.at(-1)).toBe('workspaces:get')
  expect(last()).toEqual({ step: 2, saidBy: 4, messages: 4 })
  // The other way about: the words are there before what stands of the workspace
  answers = (path) => path !== 'workspaces:standing'
  await goesOn({ step: 3, said: 5 })
  await settle()
  answers = () => true
  await goesOn({ step: 4 })
  await settle()
  expect(last()).toEqual({ step: 4, saidBy: 5, messages: 5 })
  expect(whole()).toBe(true)
})

test('while the backend is too busy to answer, the workspace stays as it was last said to be, both parts of one moment, and goes on after', async () => {
  await named([TAKES.workspaceTalk])
  await open()
  // Of the two only one fails, and the other goes on; and the whole fails too
  fails = (path) => path !== 'workspaces:standing'
  await goesOn({ step: 2, said: 4 })
  await settle()
  await goesOn({ step: 3 })
  await settle()
  expect(last()).toEqual({ step: 1, saidBy: 3, messages: 3 })
  fails = () => false
  // What failed is asked again a few seconds on (quietly.tsx)
  await vi.waitFor(async () => {
    await settle()
    expect(last()).toEqual({ step: 3, saidBy: 4, messages: 4 })
  }, 9000)
  expect(whole()).toBe(true)
  expect(failed).toBeNull()
}, 15_000)

/**
 * What the view rests on, asked of the client itself and with nothing of the site's between: that
 * it gives all that came in one message at once, to whoever it tells and in every drawing. Another
 * version of the client that does not would fail here.
 */
test('the client gives two questions their answers of one moment, whenever it is asked and in every drawing', async () => {
  // As in a browser, where React draws when it likes
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  type Standing = { saidBy: number } | undefined
  const pairs: [number, number][] = []
  const pair = (standing: Standing, messages: unknown[] | undefined) => {
    if (standing && messages) pairs.push([standing.saidBy, messages.length])
  }
  const args = { key: 'wsteps' }
  let drawn = 0
  const Both = () => {
    pair(useQuery(api.workspaces.standing, args) as Standing, useQuery(api.workspaces.messages, args) as unknown[] | undefined)
    drawn++
    return null
  }
  try {
    client = new ConvexReactClient('https://backend.test', { webSocketConstructor: Line as never, unsavedChangesWarning: false })
    const watched = [client.watchQuery(api.workspaces.standing, args), client.watchQuery(api.workspaces.messages, args)] as const
    const stops = watched.map((w) => w.onUpdate(() => pair(watched[0].localQueryResult() as Standing, watched[1].localQueryResult() as unknown[] | undefined)))
    root.render(createElement(ConvexProvider, { client } as never, createElement(Both)))
    await vi.waitFor(() => expect(pairs.length).toBeGreaterThan(0))
    const before = drawn
    for (let said = 4; said <= 60; said++) {
      kept = { step: said, said }
      lines.at(-1)!.tell()
      if (said % 3 === 0) await new Promise((r) => setTimeout(r, 1))
    }
    await vi.waitFor(() => expect(pairs.at(-1)).toEqual([60, 60]))
    expect(drawn).toBeGreaterThan(before + 10)
    expect(pairs.length).toBeGreaterThan(110)
    expect(pairs.filter(([standing, messages]) => standing !== messages)).toEqual([])
    for (const stop of stops) stop()
  } finally {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  }
})
