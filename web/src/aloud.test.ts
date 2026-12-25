// What a screen reader is told of a workspace's agent and of a call, and when: listened to in a
// stand-in browser as a screen reader listens, which reads a region's words as they change, in a
// region that was there before them. So a thing is heard here only where it would be read, twice
// where two regions say it, and again where a clock in one has turned.
import type { WorkspaceFacts } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'

const NOW = Date.now()
/** What the backend's stand-in answers, by the function's name, which each test may change before it is drawn again. */
let backend: Record<string, unknown>
let online = true
const client = {
  query: async () => null,
  mutation: async () => ({ mountId: 'a'.repeat(32), version: 1 }),
  action: async () => ({ ticket: 'a-ticket' }),
  connectionState: () => ({ isWebSocketConnected: online }),
  subscribeToConnectionState: () => () => {},
}
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useMutation: () => async () => ({}),
  useAction: () => async () => ({}),
  useQuery: (fn: unknown, args: unknown) => (args === 'skip' ? undefined : backend[getFunctionName(fn as never)]),
}))
vi.mock('./mount', async (real) => ({ ...(await real<object>()), Mounts: () => null }))
vi.mock('./session', async (real) => ({
  ...(await real<object>()),
  useSession: () => ({ user: 'user-1', role: 'owner', service: null, code: null, session: 's' }),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const FACTS: WorkspaceFacts = {
  start: 'handed_off',
  startStopped: false,
  bound: true,
  via: null,
  run: { since: NOW - 60_000, stopping: false },
  turn: null,
  ended: null,
  stoppedAt: null,
  machine: { seenAt: NOW, off: false, revoked: false },
}
const W = {
  ...{ key: 'waloudaaaaaaaaaaaaaa', title: 'Q4 numbers', harness: 'claude-code', via: null, machine: { id: 'm1', name: 'studio' } },
  ...{ folder: 'money', folderPath: '/home/sam/money', mode: null, status: 'working', failure: null, stopping: false, facts: FACTS },
  ...{ said: null, doing: null, doings: [], waitsOn: null, call: null, pinned: false, bound: true, conversation: null, showOn: null },
  ...{ milestones: { asked: NOW, claimed: NOW, began: NOW, bound: NOW, heard: NOW, ended: null }, face: null, messages: [], turn: null, run: null },
  ...{ machineSeenAt: NOW, machineGone: false, startedOn: null, stoppedAt: null, createdAt: NOW, updatedAt: NOW, archivedAt: null },
}
const FACE = { slug: 'q4', title: 'Q4 numbers', version: 1 }
const PAGE = {
  id: 'page-1',
  slug: 'q4',
  title: 'Q4 numbers',
  version: 1,
  agent: 'claude-code',
  machine: 'studio',
  machineSeenAt: NOW,
  updatedAt: NOW,
  run: null,
}
const DONE = { status: 'idle', facts: { ...FACTS, run: null, ended: { at: NOW, outcome: 'ok', failure: null } } }

let root: Root
let host: HTMLElement
const known = new Map<Element, string>()
/** What was read aloud since it was last asked. */
function heard(): string[] {
  const out: string[] = []
  for (const el of host.querySelectorAll('[role="status"], [role="alert"], [aria-live]')) {
    const words = el.textContent!.trim()
    const was = known.get(el)
    known.set(el, words)
    if (was !== undefined && was !== words && words) out.push(words)
  }
  return out
}
/** The workspace as It now has it, drawn, and what is heard for that. */
async function has(over: Record<string, unknown>) {
  const { WorkspaceView } = await import('./workspace')
  backend = { ...backend, 'workspaces:get': { ...(backend['workspaces:get'] as object), ...over } }
  await act(async () => root.render(createElement(WorkspaceView, { workspaceKey: W.key, key: 'one' })))
  await act(async () => vi.advanceTimersByTime(1_000))
  return heard()
}
const pass = async (ms: number) => {
  await act(async () => vi.advanceTimersByTime(ms))
  return heard()
}
const press = async (key: string) => {
  await act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  return heard()
}

// The view is a large part of the site, and is read in before any test is timed
beforeAll(async () => void (await import('./workspace')), 30_000)
beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  online = true
  known.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  HTMLCanvasElement.prototype.getContext = (() => null) as never
  backend = { 'workspaces:get': W, 'actions:forArtifact': [] }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** What an agent does, one thing after another, and what is heard of each. */
async function works() {
  return {
    doing: await has({ doing: { text: 'Reading the timetable', at: NOW + 1 } }),
    says: await has({ said: { text: 'The night train is cheapest.', at: NOW } }),
    calls: await has({ call: { id: 'call1', sentence: 'Shall I book it?', at: NOW, framed: false }, waitsOn: 'call' }),
    seen: await has({ call: null, waitsOn: null }),
    ends: await has({ ...DONE, doing: null }),
  }
}
const HEARD = {
  doing: ['Reading the timetable'],
  says: ['Claude Code: The night train is cheapest.'],
  calls: ['Needs you. Shall I book it?'],
  // The sentence that is kept in sight was said as the call came: what the agent is on now is said, and it is not
  seen: ['Reading the timetable'],
  ends: ['Claude Code has finished its turn'],
}

test('each thing an agent does is read aloud once, and in the same words before it has a page, with the seat closed, and with the seat open', async () => {
  await has({})
  expect(await works()).toEqual(HEARD)
  // Another workspace with its page, with the seat as it rests
  for (const open of [false, true]) {
    await act(async () => root.render(null))
    backend = { 'workspaces:get': { ...W, face: FACE }, 'artifacts:get': PAGE, 'actions:forArtifact': [] }
    await has({})
    if (open) await press('/')
    expect(host.querySelector('.ws-seat--open') !== null).toBe(open)
    expect(await works()).toEqual(HEARD)
  }
})

test('what an agent had said before the person came, and has gone on from since, is not shown in the closed seat as what it does now', async () => {
  const shown = () => host.querySelector('.ws-cap-line')!.textContent
  backend['artifacts:get'] = PAGE
  await has({ face: FACE, said: { text: 'I will compare them.', at: NOW - 3000 }, doing: { text: 'Checking train times', at: NOW - 1000 } })
  expect(shown()).toBe('Checking train times')
  await has({ said: { text: 'Both are sold out.', at: Date.now() } })
  expect(shown()).toBe('Both are sold out.')
})

test('what an agent says while it works is shown in the closed seat as it comes, and then what it does again; a line from the turn before is not said of this one', async () => {
  const shown = () => host.querySelector('.ws-cap-line')!.textContent
  backend['artifacts:get'] = PAGE
  await has({ face: FACE, doing: { text: 'Comparing the options', at: NOW - 1000 } })
  expect(shown()).toBe('Comparing the options')
  expect(await has({ said: { text: 'I need you to log in first.', at: Date.now() } })).toEqual(['Claude Code: I need you to log in first.'])
  expect(shown()).toBe('I need you to log in first.')
  expect(await pass(16_000)).toEqual([])
  expect(shown()).toBe('Comparing the options')
  // The next turn has begun, and nothing is known yet of what it does
  await has(DONE)
  expect(await has({ facts: { ...FACTS, run: null, turn: { since: NOW + 5000, endedAt: null } } })).toEqual(['Claude Code is working'])
  expect(shown()).toBe('Claude Code is working')
  expect(await has({ doing: { text: 'Booking the train', at: NOW + 6000 } })).toEqual(['Booking the train'])
})

test('opening and closing the seat reads nothing again, and neither does time passing over an agent at rest', async () => {
  backend['artifacts:get'] = PAGE
  await has({ ...DONE, face: FACE, said: { text: 'The night train is cheapest.', at: NOW } })
  expect(host.querySelector('.ws-cap-line')!.textContent).toBe('The night train is cheapest. · just now')
  expect(await press('/')).toEqual([])
  expect(await press('Escape')).toEqual([])
  expect([...(await pass(61_000)), ...(await pass(61_000))]).toEqual([])
  // The clock beside the words has turned all the same
  expect(host.querySelector('.ws-cap-line')!.textContent).toMatch(/· 2 min ago$/)
  expect(host.querySelector('[role="status"] .ws-ago, [role="status"] .ws-clock, .ws-cap-line[role], .ws-cap-line [role]')).toBeNull()
})

test('that It cannot be reached is read aloud once, before the workspace has a page and over its page', async () => {
  for (const face of [null, FACE]) {
    await act(async () => root.render(null))
    online = true
    backend = { 'workspaces:get': { ...W, face }, 'artifacts:get': PAGE, 'actions:forArtifact': [] }
    await has({})
    online = false
    const said = [...(await has({})), ...(await pass(10_000))].filter((words) => words.includes('Can’t reach It'))
    expect(said).toHaveLength(1)
  }
})

test('that a start failed is read aloud once, and what can be done about it is there to be read', async () => {
  await has({ bound: false, facts: { ...FACTS, bound: false } })
  const said = await has({
    status: 'failed',
    failure: 'exited',
    facts: { ...FACTS, bound: false, run: null, ended: { at: NOW, outcome: 'failed', failure: 'exited' } },
  })
  expect(said).toHaveLength(1)
  expect(said[0]).toMatch(/^Claude Code /)
  expect(host.querySelector('.ws-fail h3')).not.toBeNull()
})

test('where what was typed has got to is read aloud, with no share of its files, which changes all the while, until the agent answers', async () => {
  const { typedSaid } = await import('./workspace-words')
  const mine = (delivery: unknown) => [{ id: 'm1', who: 'person', text: 'Book it', at: NOW, delivery }] as never
  expect(typedSaid(mine({ is: 'sent' }), 'Codex')).toBe('Sent')
  expect(typedSaid(mine({ is: 'saved' }), 'Codex')).toBe('Saved on this browser, and sent when It is back')
  expect([0.1, 0.7].map((sent) => typedSaid(mine({ is: 'uploading', sent }), 'Codex'))).toEqual(['Sending the files', 'Sending the files'])
  // Refused, its box says so, with why
  expect(typedSaid(mine({ is: 'refused', why: 'Too many.' }), 'Codex')).toBe('')
  const answered = [...(mine({ is: 'with' }) as object[]), { id: 'm2', who: 'agent', text: 'Booked.', at: NOW + 1 }]
  expect(typedSaid(answered as never, 'Codex')).toBe('')
})

test('the bar over a workspace says it too, that its agent has it until the agent speaks, changes the page or ends its turn, and nothing of the first words or of what a stop took', async () => {
  const { typedOver } = await import('./workspace-words')
  const over = (delivery: object, more: object = {}, since = { changed: 0, ended: 0 }, now = 2000) =>
    typedOver([{ id: 'm2', who: 'person', text: 'north', at: 1000, delivery, ...more }] as never, 'Codex', since, now)
  expect(over({ is: 'with' })).toEqual({ at: 1000, became: 'Codex has it', has: true })
  expect(over({ is: 'waits', machine: 'studio' })).toEqual({ at: 1000, became: 'Waits until studio is on', has: false })
  expect([over({ is: 'with' }, {}, { changed: 1500, ended: 0 }), over({ is: 'with' }, {}, { changed: 0, ended: 1500 })]).toEqual([null, null])
  expect(over({ is: 'with' }, {}, undefined, 1000 + 11 * 60_000)).toBeNull()
  expect([over({ is: 'with' }, { first: true }), over({ is: 'dropped' }), over({ is: 'never' }), over({ is: 'refused', why: 'No.' })]).toEqual([
    null,
    null,
    null,
    null,
  ])
})

test('that a call was put away is read aloud from its card, which keeps the keyboard as the cross goes, and gives it to what it was drawn in as it goes itself', async () => {
  const { CallCard, CALL_STILL_MS } = await import('./call')
  const { learnTakes } = await import('./lib')
  const { TAKES } = await import('@it/protocol')
  learnTakes([TAKES.putAway])
  const draw = (call: unknown) => act(async () => root.render(createElement('main', null, call ? createElement(CallCard, { call } as never) : null)))
  await draw({ id: 'call1', sentence: 'Shall I book it?', at: NOW, framed: false })
  await pass(CALL_STILL_MS + 50)
  const cross = host.querySelector<HTMLButtonElement>('.call-put-away')!
  cross.focus()
  await act(async () => cross.click())
  expect(heard()).toEqual(['Put away'])
  expect([host.querySelector('.call-put-away'), document.activeElement === host.querySelector('.call')]).toEqual([null, true])
  await draw(null)
  expect(document.activeElement).toBe(host.querySelector('main'))
  learnTakes([])
})

test('that a new version took the page’s place is read aloud once for changes that follow one another, and again after a while without any', async () => {
  backend['artifacts:get'] = PAGE
  await has({ ...DONE, face: FACE })
  const changed = async (version: number) => {
    backend['artifacts:get'] = { ...PAGE, version }
    return has({ face: { ...FACE, version } })
  }
  expect(await changed(2)).toEqual(['Q4 numbers was changed'])
  expect(await changed(3)).toEqual([])
  expect(await pass(31_000)).toEqual([])
  expect(await changed(4)).toEqual(['Q4 numbers was changed'])
})

test('a workspace that is opened has the keyboard on its name, where nothing had it, and leaves it to what has it', async () => {
  backend['artifacts:get'] = PAGE
  await has({ face: FACE })
  expect(document.activeElement).toBe(host.querySelector('h1'))
  await act(async () => root.render(null))
  const field = document.body.appendChild(document.createElement('input'))
  field.focus()
  await has({})
  expect(document.activeElement).toBe(field)
  field.remove()
})

test('a conversation whose page is deleted while it changes into that page is in sight again, with its box', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} }))
  const conversation = () => host.querySelector<HTMLElement>('.ws-forming')!
  await has({})
  backend['artifacts:get'] = PAGE
  // The page never says that it is ready, so the change goes on once it has waited for it, and hides the conversation
  await has({ face: FACE })
  for (let i = 0; i < 200 && conversation().style.opacity !== '0'; i++) await pass(16)
  expect(conversation().style.opacity).toBe('0')
  // (The stand-in's timers take no timeout for a frame, as a browser does)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  await has({ face: null })
  expect([conversation().style.opacity, conversation().querySelector('textarea') !== null]).toEqual(['', true])
})
