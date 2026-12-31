// What a page's bar says of the last thing the person did, in a stand-in browser with a stand-in
// backend. What it must get right: it speaks of the click just made the moment it is made, and
// never goes on saying what became of the one before.
import { CLAUDE_STOPPED, CODEX_INTERRUPTED, T3_CHECKING, TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Sent } from './outbox'

const NOW = Date.UTC(2026, 9, 15, 12)
const PAGE = { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, agent: 'claude-code', machine: 'the laptop', machineSeenAt: NOW }
/** What the backend last said of the page's clicks, newest first. */
let recent: {
  at: number
  delivery: string
  outcome?: string | null
  route?: string | null
  handedAt?: number | null
  settledAt?: number | null
  parked?: boolean
  expiresAt?: number | null
  madeAt?: number
  heldBack?: string | null
  sequence?: number | null
  stoppedSequence?: number | null
  answersCall?: string
}[]
/** The person's machines as the backend gives them to the owner's browser, with the agent apps chosen on each. */
let machines: { id: string; name?: string; wanted: string[]; harnesses?: { id: string; addon: string; version?: string }[] }[] | undefined
const inventoryAsked = vi.fn()
/** Whether there is a connection to the backend, and what was asked to be told when that changes. */
let connected: boolean
/** How many times in a row it has been tried again in vain. */
let tries = 0
let functions: 'current' | 'retained' | undefined
const pageQueries: unknown[] = []
/** The calls the backend says are open, where a test has any, and whose browser this is. */
let openCalls: unknown[] | undefined
let role: 'owner' | 'screen' | undefined
vi.mock('./session', () => ({ useSession: () => ({ service: functions ? { functions } : undefined, role }) }))
const told = new Set<() => void>()
/** What the backend answers each click with, in the order they were sent: nothing, until the test lets it. */
const answers: ((said: { actionId: string }) => void)[] = []
const client = {
  mutation: vi.fn((fn: unknown) =>
    getFunctionName(fn as never) === 'actions:replayGrant'
      ? Promise.resolve({ until: Date.now() + 6 * 86400_000 })
      : new Promise<{ actionId: string }>((resolve) => {
          answers.push(resolve)
        }),
  ),
  connectionState: () => ({ isWebSocketConnected: connected, connectionRetries: tries }),
  subscribeToConnectionState: (fn: () => void) => {
    told.add(fn)
    return () => void told.delete(fn)
  },
}
/** What the backend is to answer each stop with, in the order they were asked: nothing, until the test lets it. */
const stopsAsked: {
  input: { expectedRun?: string; expectedSession?: string }
  answer: (said: { stopping: boolean }) => void
  refuse: (why: unknown) => void
}[] = []
const askedToStop = (input: { expectedRun?: string; expectedSession?: string }) =>
  new Promise<{ stopping: boolean }>((answer, refuse) => void stopsAsked.push({ input, answer, refuse }))
/** What the backend is to answer each asking for what was set aside to be tried again with, in the order they were asked: nothing, until the test lets it. */
const retriesAsked: { input: { artifactId: string; expectedSession?: string }; answer: () => void; refuse: (why: unknown) => void }[] = []
const askedToRetry = (input: { artifactId: string; expectedSession?: string }) =>
  new Promise<{ retried: number }>((answer, refuse) => void retriesAsked.push({ input, answer: () => answer({ retried: 1 }), refuse }))
const queries: { name: string; args: unknown }[] = []
/** What the person changed from the page, in the order they did. */
const changed: { name: string; args: unknown }[] = []
/** Whether the backend has answered what the page is yet. */
let pageAnswered = true
vi.mock('convex/react', () => ({
  useAction: () => async () => ({ revoked: true }),
  useConvex: () => client,
  useMutation: (fn: unknown) => {
    const name = getFunctionName(fn as never)
    if (name === 'artifacts:stop') return askedToStop
    if (name === 'actions:retry') return askedToRetry
    return async (args: unknown) => {
      changed.push({ name, args })
      return null
    }
  },
  useQuery: (fn: unknown, args: unknown) => {
    const name = getFunctionName(fn as never)
    if (name === 'artifacts:get') pageQueries.push(args)
    queries.push({ name, args })
    if (name === 'machines:list' && args !== 'skip') inventoryAsked()
    return args === 'skip'
      ? undefined
      : {
          'artifacts:get': pageAnswered ? PAGE : undefined,
          'actions:forArtifact': recent,
          'machines:list': machines,
          'attention:open': openCalls,
        }[name]
  },
}))
// What is asked now or not at all goes by itself, and not over the connection: to the same stand-in backend, and to none while the connection is gone
vi.mock('./backend', async (original) => {
  const real = await original<typeof import('./backend')>()
  return {
    ...real,
    askNow: (async (client, fn, args, asker) => {
      if (!connected) return real.askNow(client, fn, args, asker)
      asker?.gone()
      changed.push({ name: getFunctionName(fn as never), args })
      return null
    }) as typeof real.askNow,
  }
})
// The frame a page is shown in has tests of its own
/** What the frame was last given: where what was done on the page has got to, as it is to tell the page, and how to say that the page's script failed. */
const mounted = vi.hoisted(() => ({
  progress: undefined as string | null | undefined,
  onFault: undefined as ((message: string, agentTold: boolean) => void) | undefined,
  /** The version the page's showings were last told is the newest, and how many times they were made anew. */
  version: undefined as number | null | undefined,
  /** The name the page asks for the microphone and the camera by. */
  title: undefined as string | undefined,
  made: 0,
}))
vi.mock('./mount', async () => {
  const { useState } = await import('react')
  return {
    Mounts: (props: { version?: number | null; title?: string; progress?: string | null; onFault?: (message: string, agentTold: boolean) => void }) => {
      useState(() => mounted.made++)
      mounted.progress = props.progress
      mounted.onFault = props.onFault
      mounted.version = props.version
      mounted.title = props.title
      return null
    },
  }
})
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const said = () => host.querySelector('.status')?.textContent ?? null
/** What the bar says of the page's agent being at work, in the look of a run It reopened, where it says so. */
const working = () => {
  const said = host.querySelector('.page-nav .working')
  // Where the bar names the agent app, which it does but on a phone's
  return said ? (said.querySelector('.working-long')?.textContent ?? said.textContent) : null
}
/** Everything the bar says beside whether the agent is working, in the order it says it. */
const allSaid = () => [...host.querySelectorAll('.status')].map((s) => s.textContent)
/** The button that stops the page's agent, named by its app, where it is offered. */
const stops = () => [...host.querySelectorAll('button')].filter((b) => /^Stop (Claude Code|Pi)$/.test(b.getAttribute('aria-label') ?? ''))
/** The buttons on the bar that have these words on them. */
const buttons = (words: string) => [...host.querySelectorAll('button')].filter((b) => b.textContent === words)
const envelope = (id: string): Sent => ({ v: 1, clientActionId: id, name: 'approve', payload: '{"n":1}', contentVersion: 1 })
const tick = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)))
/** Longer than a stop is on its way before the bar says so. */
/** The Stop that is there while one is on its way: said to be off, and not made so, which would take the keyboard from it. */
const heldStops = () => stops().filter((b) => b.ariaDisabled === 'true' && !b.disabled).length
const aWhile = () => act(async () => new Promise<void>((r) => setTimeout(r, 800)))
async function shown(owner = true, given: { name?: string; face?: boolean; display?: unknown } = {}) {
  const { PageView } = await import('./pages')
  const outbox = await import('./outbox')
  outbox.outboxBelongsTo('user-1', 'session-1')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(PageView, { slug: 'plan', user: 'user-1', owner, ...(given as object) })))
  return outbox
}
/** Draws the page again where it is, as it is drawn when the backend has something new to say of it. */
async function drawnAgain(owner = true) {
  const { PageView } = await import('./pages')
  await act(async () => root.render(createElement(PageView, { slug: 'plan', user: 'user-1', owner })))
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.resetModules()
  localStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  recent = [{ at: NOW - 5000, delivery: 'handed_off', outcome: 'succeeded' }]
  machines = [
    {
      id: 'machine-1',
      name: PAGE.machine,
      wanted: ['claude-code', 'pi'],
      harnesses: [
        { id: 'claude-code', addon: 'connected' },
        { id: 'pi', addon: 'connected' },
      ],
    },
  ]
  connected = true
  functions = undefined
  pageQueries.length = 0
  told.clear()
  answers.length = 0
  stopsAsked.length = 0
  retriesAsked.length = 0
  queries.length = 0
  client.mutation.mockClear()
  inventoryAsked.mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
/** The sentence of a call is in front of the person for as long as it takes to be seen, on a site that knows the backend's clock. */
async function sentenceSeen(): Promise<void> {
  const { learnClock, readClocks } = await import('./lib')
  const { SEEN_MS } = await import('./call')
  const asked = readClocks()
  await act(async () => void learnClock(Date.now(), { sent: asked, back: asked }))
  await act(() => new Promise<void>((r) => setTimeout(r, SEEN_MS + 100)))
}
/** Lets so much time pass, on a clock the test holds. */
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
/** The connection says that it has gone, or that it is there again, to whatever asked to be told. */
const connection = (up: boolean) =>
  act(async () => {
    connected = up
    for (const fn of told) fn()
  })

describe('what the page’s bar says of the last thing the person did', () => {
  test.each([true, false])('the live page omits version history from its subscription when owner is %s', async (owner) => {
    functions = 'current'
    await shown(owner)
    const pageQueries = () => queries.filter((q) => q.name === 'artifacts:get').map((q) => q.args)
    expect(pageQueries()).toEqual([{ slug: 'plan', history: false }])
    queries.length = 0
    recent = [{ at: NOW - 2000, delivery: 'pending', outcome: null }]
    await drawnAgain(owner)
    expect(pageQueries()).toEqual([{ slug: 'plan', history: false }])
    expect(said()).toBe('Sent. Waiting for Claude Code')
  })

  test('an answer given elsewhere to a call that the person was answering here is said to be that, and one given here is said to be sent', async () => {
    const { endedElsewhere } = await import('./call')
    recent = [{ at: NOW - 2000, delivery: 'pending', outcome: null, answersCall: 'call1' }]
    await shown()
    expect(said()).toBe('Sent. Waiting for Claude Code')
    await act(async () => void endedElsewhere('call1'))
    expect(said()).toBe('Answered elsewhere. Waiting for Claude Code')
    recent = [{ at: NOW - 1000, delivery: 'pending', outcome: null }]
    await drawnAgain()
    expect(said()).toBe('Sent. Waiting for Claude Code')
  })

  test('when It has not been reachable for a few seconds the bar says so, whatever was last done, and stops saying so when It is back', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    await shown()
    expect(said()).toBe('Done')
    await connection(false)
    // A moment without a connection is not said
    await pass(3000)
    expect(said()).toBe('Done')
    await pass(2500)
    expect(said()).toBe('Can’t reach It. What you do here is saved on this browser, and sent when It is back')
    await connection(true)
    expect(said()).toBe('Done')
  })

  test('once the agent has changed the page since, the bar says nothing more of it: the answer is on the page', async () => {
    // As It records a click an add-on has taken: handed over, and running until its agent says more
    recent = [{ at: NOW - 5000, delivery: 'handed_off', outcome: 'running' }]
    Object.assign(PAGE, { answeredAt: NOW - 9000 })
    await shown()
    expect(said()).toBe('Claude Code has it')
    await act(async () => root.unmount())
    host.remove()
    // The agent wrote the page's state three seconds after the click
    Object.assign(PAGE, { answeredAt: NOW - 2000 })
    await shown()
    expect(said()).toBeNull()
    // What the agent said became of it is still said
    await act(async () => root.unmount())
    host.remove()
    recent = [{ at: NOW - 5000, delivery: 'handed_off', outcome: 'failed' }]
    await shown()
    expect(said()).toBe('Claude Code could not do that')
    Object.assign(PAGE, { answeredAt: 0 })
  })

  test('a click nobody has taken after a few seconds is said to be that, with what it may mean; and why a conversation could not be reopened is said in words', async () => {
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'pi' })
    recent = [{ at: NOW - 2000, delivery: 'pending', outcome: null }]
    await shown()
    expect(said()).toBe('Sent. Waiting for Pi')
    await act(async () => root.unmount())
    host.remove()
    recent = [{ at: NOW - 8000, delivery: 'pending', outcome: null }]
    await shown()
    // Nothing on its machine took it: nobody was listening
    expect(said()).toBe('Sent. Pi is not listening. Open its conversation and check the add-on under Machines')
    await act(async () => root.unmount())
    host.remove()
    // A machine has it in hand and cannot give it to the agent yet, and a turn of its conversation is known to run: the agent is at work
    recent = [{ at: NOW - 8000, delivery: 'leased', outcome: null }]
    Object.assign(PAGE, { turn: { since: NOW - 60_000, endedAt: null } })
    await shown()
    expect(said()).toBe('Sent. Pi is busy, and gets it when it is free')
    await act(async () => root.unmount())
    host.remove()
    // With no turn known to run, the conversation may as well have just closed, which looks the same for a few seconds: said as either
    Object.assign(PAGE, { turn: { since: NOW - 60_000, endedAt: NOW - 30_000 } })
    await shown()
    expect(said()).toBe('Sent. Pi has not taken it yet. The agent may be busy, or its conversation may have just closed')
    await act(async () => root.unmount())
    host.remove()
    Object.assign(PAGE, { turn: null })
    await shown()
    expect(said()).toBe('Sent. Pi has not taken it yet. The agent may be busy, or its conversation may have just closed')
    await act(async () => root.unmount())
    host.remove()
    Object.assign(PAGE, { wakeFailed: { at: NOW - 1000, why: 'the folder its conversation was held in is not known on this machine, or is gone' } })
    await shown()
    // With what the person can do about it last: the app's own words are no help to act on
    expect(said()).toBe(
      'Couldn’t reopen Pi: the folder its conversation was held in is not known on this machine, or is gone. Open its conversation in Pi yourself, and what you did reaches it there',
    )
    // As a Claude Code that is not signed in said it, which sent a person to type /login on the page
    Object.assign(PAGE, {
      agent: 'claude-code',
      wakeFailed: { at: NOW - 1000, why: 'Claude Code exited with 1, and its last words were: Not logged in · Please run /login.' },
    })
    await drawnAgain()
    expect(said()).toBe(
      'Couldn’t reopen Claude Code: Claude Code exited with 1, and its last words were: Not logged in · Please run /login. Open its conversation in Claude Code yourself, and what you did reaches it there',
    )
    Object.assign(PAGE, { agent: 'pi', wakeFailed: null })
  })

  test('a click its machine holds back is said to be that, with why, for as long as it waits, whatever the machine’s last failure was', async () => {
    const WHY =
      'its conversation is open without It’s add-on, as when it was open before It was installed, so It did not start a second copy of it: type /reload-plugins in it, or open it again if you closed it, and what you did reaches it'
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'claude-code', wakeFailed: null })
    recent = [{ at: NOW - 2000, delivery: 'pending', outcome: null, heldBack: WHY }]
    await shown()
    expect(said()).toBe(`Couldn’t reopen Claude Code: ${WHY}`)
    await act(async () => root.unmount())
    host.remove()
    // Long after, with the machine's own failures for other conversations gone, it is still said, and counted
    recent = [
      { at: NOW - 3_600_000, delivery: 'pending', outcome: null, heldBack: WHY },
      { at: NOW - 3_700_000, delivery: 'pending', outcome: null, heldBack: WHY },
    ]
    Object.assign(PAGE, { pending: 2 })
    await shown()
    expect(said()).toBe(`Couldn’t reopen Claude Code (2): ${WHY}`)
    await act(async () => root.unmount())
    host.remove()
    // Taken by an agent, it is on its way, and is not said to be held back
    recent = [{ at: NOW - 8000, delivery: 'leased', outcome: null, heldBack: null }]
    Object.assign(PAGE, { pending: 0, turn: { since: NOW - 60_000, endedAt: null } })
    await shown()
    expect(said()).toBe('Sent. Claude Code is busy, and gets it when it is free')
    Object.assign(PAGE, { agent: 'pi', turn: null })
  })

  test('a click whose machine is asking T3 Code whether a thread holds its conversation is said to wait for that, and not that Claude Code could not be woken', async () => {
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'claude-code', wakeFailed: null })
    recent = [{ at: NOW - 6000, delivery: 'pending', outcome: null, heldBack: T3_CHECKING }]
    await shown()
    expect(said()).toBe(`Not handed to Claude Code yet: ${T3_CHECKING}`)
    expect(host.querySelector('.status')?.getAttribute('data-tone')).toBe('wait')
    expect(T3_CHECKING.length).toBeLessThanOrEqual(300)
    Object.assign(PAGE, { agent: 'pi' })
  })

  test('a click held for a Claude Code conversation whose last turn was stopped is said to wait for Claude Code, with what brings it on', async () => {
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'claude-code', wakeFailed: null })
    recent = [{ at: NOW - 2000, delivery: 'pending', outcome: null, heldBack: CLAUDE_STOPPED }]
    await shown()
    expect(said()).toBe(`Not handed to Claude Code yet: ${CLAUDE_STOPPED}`)
    expect(host.querySelector('.status')?.getAttribute('data-tone')).toBe('wait')
    Object.assign(PAGE, { agent: 'pi' })
  })

  test('a click held for a Codex conversation whose last turn was interrupted is said to wait for Codex, and not that Codex could not be woken', async () => {
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'codex', wakeFailed: null })
    recent = [{ at: NOW - 2000, delivery: 'pending', outcome: null, heldBack: CODEX_INTERRUPTED }]
    await shown()
    expect(said()).toBe(`Not handed to Codex yet: ${CODEX_INTERRUPTED}`)
    // Nothing failed, so it is not said in the colour of a failure
    expect(host.querySelector('.status')?.getAttribute('data-tone')).toBe('wait')
    await act(async () => root.unmount())
    host.remove()
    recent = [
      { at: NOW - 2000, delivery: 'pending', outcome: null, heldBack: CODEX_INTERRUPTED },
      { at: NOW - 3000, delivery: 'pending', outcome: null, heldBack: CODEX_INTERRUPTED },
    ]
    Object.assign(PAGE, { pending: 2 })
    await shown()
    expect(said()).toBe(`Not handed to Codex yet (2): ${CODEX_INTERRUPTED}`)
    Object.assign(PAGE, { pending: 0, agent: 'pi' })
  })

  test('a click its machine set aside is said to be that, with when it is deleted, and is said to be waiting again once it is no longer set aside', async () => {
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'pi' })
    const MONTH = 30 * 86_400_000
    // The day as the person's browser writes it: the middle of the day, so that no time zone moves it
    const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
    recent = [{ at: NOW - 8000, delivery: 'pending', outcome: null, parked: true, expiresAt: NOW - 8000 + MONTH }]
    await shown()
    expect(day(NOW - 8000 + MONTH)).toContain('14')
    expect(said()).toBe(
      `Couldn’t hand it to Pi. It does not try again until its conversation next runs, and deletes it on ${day(NOW - 8000 + MONTH)} if that has not happened by then`,
    )
    expect(host.querySelector('.status')?.getAttribute('data-tone')).toBe('bad')
    // The conversation was heard from again (or its page changed hands), and its machine has the click back to try
    recent = [{ at: NOW - 8000, delivery: 'pending', outcome: null, parked: false, expiresAt: NOW - 8000 + MONTH }]
    await drawnAgain()
    expect(said()).toBe('Sent. Pi is not listening. Open its conversation and check the add-on under Machines')
    // A backend from before it said which clicks were set aside says nothing of it, and the bar is as it was
    recent = [{ at: NOW - 8000, delivery: 'pending', outcome: null }]
    await drawnAgain()
    expect(said()).toBe('Sent. Pi is not listening. Open its conversation and check the add-on under Machines')
  })

  test('clicks set aside after a conversation could not be reopened say why, how many there are, and the first day one of them is deleted', async () => {
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'pi', wakeFailed: { at: NOW - 1000, why: 'its command ended with an error' } })
    const MONTH = 30 * 86_400_000
    const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
    recent = [
      { at: NOW - 8000, delivery: 'pending', outcome: null, parked: true, expiresAt: NOW - 8000 + MONTH },
      { at: NOW - 3 * 86_400_000, delivery: 'pending', outcome: null, parked: true, expiresAt: NOW - 3 * 86_400_000 + MONTH },
      { at: NOW - 4 * 86_400_000, delivery: 'handed_off', outcome: 'succeeded', parked: false, expiresAt: null },
    ]
    // Put back however the test ends, so that no other test finds a failed reopening it was never given
    try {
      await shown()
      expect(said()).toBe(
        `Couldn’t reopen Pi (2): its command ended with an error. It does not try again until its conversation next runs, and starts deleting them on ${day(NOW - 3 * 86_400_000 + MONTH)} if that has not happened by then. Open its conversation in Pi yourself, and what you did reaches it there`,
      )
    } finally {
      Object.assign(PAGE, { wakeFailed: null })
    }
  })

  test('what was set aside is offered to be tried again in place of Wake, to the owner’s browser alone, and only where It runs this program’s own functions', async () => {
    const MONTH = 30 * 86_400_000
    // Under a day old, its app connected, and Auto-wake off: what is offered Wake when it is not set aside
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'pi', wake: { machineId: 'machine-1', harness: 'pi', on: false }, pending: 1 })
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null, parked: false, expiresAt: NOW - 60_000 + MONTH }]
    functions = 'current'
    try {
      await shown()
      expect(buttons('Wake it')).toHaveLength(1)
      expect(buttons('Try again')).toHaveLength(0)
      // Set aside: Auto-wake would bring back nothing that no machine is offered, and Try again is what does
      recent = [{ ...recent[0]!, parked: true }]
      await drawnAgain()
      expect(said()).toMatch(/^Couldn’t hand it to Pi\. It does not try again until its conversation next runs/)
      expect(buttons('Try again')).toHaveLength(1)
      expect(buttons('Wake it')).toHaveLength(0)
      // A paired screen is told the same, and offered neither
      await drawnAgain(false)
      expect(said()).toMatch(/^Couldn’t hand it to Pi\./)
      expect(buttons('Try again')).toHaveLength(0)
      // Nor is it offered where It runs older functions, kept while this program's would not load, or where the door does not say which
      for (const which of ['retained', undefined] as const) {
        await act(async () => root.unmount())
        host.remove()
        functions = which
        await shown()
        expect(said()).toMatch(/^Couldn’t hand it to Pi\./)
        expect(buttons('Try again')).toHaveLength(0)
      }
    } finally {
      Object.assign(PAGE, { agent: 'claude-code', wake: null, pending: 0 })
    }
  })

  test('Try again asks first, says once it has been on its way a moment that it is, is not offered twice meanwhile, and goes once what was set aside is back', async () => {
    const MONTH = 30 * 86_400_000
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'pi', pending: 1 })
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null, parked: true, expiresAt: NOW - 60_000 + MONTH }]
    functions = 'current'
    /** The site's own question, as it reads, and its answer: the button named for the step, or Cancel. */
    const question = () => document.querySelector('.modal-panel.asking')?.textContent ?? null
    const answer = (yes: boolean) =>
      act(async () =>
        [...document.querySelectorAll<HTMLButtonElement>('.modal-panel.asking .modal-actions button')]
          .find((b) => (b.textContent === 'Cancel') !== yes)!
          .click(),
      )
    try {
      await shown()
      // Not asked of It until the person says yes
      await act(async () => buttons('Try again')[0]!.click())
      expect(question()).toMatch(/Try again to hand this to Pi\?the laptop tries it/)
      await answer(false)
      expect(retriesAsked).toHaveLength(0)
      await act(async () => buttons('Try again')[0]!.click())
      await answer(true)
      expect(retriesAsked.map((r) => r.input)).toEqual([{ artifactId: 'page-1', expectedSession: 'session-1' }])
      // Said to be off meanwhile, and not made so, which would take the keyboard from it: pressed, it asks for nothing
      expect(buttons('Try again').map((b) => [b.ariaDisabled, b.disabled])).toEqual([['true', false]])
      await act(async () => buttons('Try again')[0]!.click())
      expect(question()).toBeNull()
      // For the moment an answer usually takes, nothing more is said
      expect(allSaid()).toHaveLength(1)
      await aWhile()
      expect(allSaid().at(-1)).toBe('Asking to try again. Keep this tab open until it is sent')
      await act(async () => retriesAsked[0]!.answer())
      expect(allSaid()).toHaveLength(1)
      // It has them back to try: the bar says what it says of anything waiting, with nothing to try again
      recent = [{ ...recent[0]!, parked: false }]
      await drawnAgain()
      expect(said()).toBe('Sent. Pi is not listening. Open its conversation and check the add-on under Machines')
      expect(buttons('Try again')).toHaveLength(0)
    } finally {
      Object.assign(PAGE, { agent: 'claude-code', pending: 0 })
    }
  })

  test('Try again is offered beside Couldn’t reopen where an earlier click was set aside, and not while a run It reopened is working, where Stop is', async () => {
    const MONTH = 30 * 86_400_000
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'pi', pending: 2, wakeFailed: { at: NOW - 1000, why: 'its command ended with an error' } })
    functions = 'current'
    try {
      // The last click is being tried and could not be reopened for; the one before it was set aside after its tries
      recent = [
        { at: NOW - 5000, delivery: 'pending', outcome: null, parked: false, expiresAt: NOW - 5000 + MONTH },
        { at: NOW - 3_600_000, delivery: 'pending', outcome: null, parked: true, expiresAt: NOW - 3_600_000 + MONTH },
      ]
      await shown()
      expect(said()).toBe('Couldn’t reopen Pi (2): its command ended with an error. Open its conversation in Pi yourself, and what you did reaches it there')
      expect(buttons('Try again')).toHaveLength(1)
      // With nothing set aside, It is still trying by itself, and there is nothing to try again
      recent = [recent[0]!]
      await drawnAgain()
      expect(said()).toBe('Couldn’t reopen Pi (2): its command ended with an error. Open its conversation in Pi yourself, and what you did reaches it there')
      expect(buttons('Try again')).toHaveLength(0)
      // Set aside after it could not be reopened for, it is said so, and can be tried again
      recent = [{ ...recent[0]!, parked: true }]
      await drawnAgain()
      expect(said()).toMatch(/^Couldn’t reopen Pi: its command ended with an error\. It does not try again/)
      expect(buttons('Try again')).toHaveLength(1)
      // A run of its conversation is working: the bar is about that, with Stop
      Object.assign(PAGE, { run: { stopping: false } })
      await drawnAgain()
      expect(host.querySelector('.working')?.textContent).toContain('Working')
      expect(stops()).toHaveLength(1)
      expect(buttons('Try again')).toHaveLength(0)
    } finally {
      Object.assign(PAGE, { agent: 'claude-code', pending: 0, wakeFailed: null, run: null })
    }
  })

  test('a waiting page gives the loaded add-on’s repair advice instead of diagnosing a closed conversation', async () => {
    Object.assign(PAGE, {
      machineSeenAt: NOW,
      agent: 'opencode',
      addonRuntime: { state: 'active', idle: false, detail: 'Open the saved conversation and send a message to start listening.' },
    })
    recent = [{ at: NOW - 8000, delivery: 'pending', outcome: null }]
    await shown()
    expect(said()).toBe('Sent. Open the saved conversation and send a message to start listening.')
    expect(host.textContent).not.toContain('Wake it')
    Object.assign(PAGE, { addonRuntime: { state: 'incompatible', detail: 'Restart the app to load its updated add-on.' } })
    await drawnAgain()
    expect(said()).toBe('Sent. Restart the app to load its updated add-on.')
    Object.assign(PAGE, { addonRuntime: null, agent: 'pi' })
  })

  test('what was settled is said for ten minutes and then no more, and what is still waiting is said for as long as it waits', async () => {
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'pi' })
    // Done eleven minutes ago: nothing more to say of it
    recent = [{ at: NOW - 11 * 60_000, delivery: 'handed_off', outcome: 'succeeded' }]
    await shown()
    expect(said()).toBeNull()
    await act(async () => root.unmount())
    host.remove()
    // Waiting for eleven minutes, with nobody listening: still said, since nothing has come of it
    recent = [{ at: NOW - 11 * 60_000, delivery: 'pending', outcome: null }]
    await shown()
    expect(said()).toBe('Sent. Pi is not listening. Open its conversation and check the add-on under Machines')
    Object.assign(PAGE, { agent: 'claude-code' })
  })

  test('a click for a machine that is off waits for the machine and is not laid to a closed conversation: one not heard from for a minute and a half, one whose connector said it was stopping, and one that was removed', async () => {
    // Heard from a minute ago, which is two of the times it says it is alive: it is there
    Object.assign(PAGE, { machineSeenAt: NOW - 60_000, agent: 'pi' })
    recent = [{ at: NOW - 8000, delivery: 'pending', outcome: null }]
    await shown()
    expect(said()).toBe('Sent. Pi is not listening. Open its conversation and check the add-on under Machines')
    await act(async () => root.unmount())
    host.remove()
    // Quiet for longer than three of them: a laptop whose lid was closed
    Object.assign(PAGE, { machineSeenAt: NOW - 101_000 })
    await shown()
    expect(said()).toBe('Waiting for the laptop to come online')
    await act(async () => root.unmount())
    host.remove()
    // Its connector said it was stopping a moment ago, which the backend gives as no time at all
    Object.assign(PAGE, { machineSeenAt: null })
    recent = [
      { at: NOW - 1000, delivery: 'pending', outcome: null },
      { at: NOW - 2000, delivery: 'pending', outcome: null },
    ]
    await shown()
    expect(said()).toBe('Waiting for the laptop to come online (2)')
    await act(async () => root.unmount())
    host.remove()
    // The machine was removed from the person's machines: nothing is waited for there, and what would get it to the agent is said
    Object.assign(PAGE, { machineGone: true })
    await shown()
    expect(said()).toBe('the laptop was removed from It. Pi gets this when its conversation is open on one of your machines (2)')
    Object.assign(PAGE, { machineSeenAt: NOW, machineGone: false, agent: 'claude-code' })
  })

  test('a click made with no connection is said at once to be saved in this browser, and what became of the click before it is said no more', async () => {
    const outbox = await shown()
    expect(said()).toBe('Done')
    connected = false
    await act(async () => void outbox.submit(client as never, 'user-1', 'page-1', envelope('click-0002')))
    // Without waiting for the bar to look again by itself, which it does every few seconds
    expect(said()).toBe('Saved on this browser, not sent yet')
    // The connection comes back: it is on its way, and then the backend's word is the word again
    await connection(true)
    expect(said()).toBe('Sending…')
    recent = [{ at: NOW, delivery: 'pending' }, ...recent]
    await act(async () => answers[0]!({ actionId: 'action-2' }))
    await tick()
    expect(said()).toBe('Sent. Waiting for Claude Code')
  })

  test('a click made with a connection is said to be on its way, and to be saved in this browser the moment the connection is known to have gone', async () => {
    const outbox = await shown()
    expect(said()).toBe('Done')
    await act(async () => void outbox.submit(client as never, 'user-1', 'page-1', envelope('click-0003')))
    expect(said()).toBe('Sending…')
    // The connection goes while it is on its way: it is saved here, and that is said
    await connection(false)
    expect(said()).toBe('Saved on this browser, not sent yet')
  })

  test('a click that has not been taken a few seconds after it was made is said to be saved in this browser and not sent, whatever the connection claims, until it is taken', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    // The page's machine goes on saying it is there for the three minutes this takes
    Object.assign(PAGE, { machineSeenAt: NOW + 180_000 })
    const outbox = await shown()
    // The connection is open and carries nothing, as a phone's in a pocket: it says it is there throughout
    await act(async () => void outbox.submit(client as never, 'user-1', 'page-1', envelope('click-0006')))
    expect(said()).toBe('Sending…')
    await pass(3900)
    expect(said()).toBe('Sending…')
    // Five seconds at most, and by itself: nothing else has changed
    await pass(200)
    expect(said()).toBe('Saved on this browser, not sent yet')
    // The client gives the connection up a minute on and has another at once, which says it is there too
    await pass(55_000)
    await connection(false)
    expect(said()).toBe('Saved on this browser, not sent yet')
    await connection(true)
    expect(said()).toBe('Saved on this browser, not sent yet')
    await pass(120_000)
    expect(said()).toBe('Saved on this browser, not sent yet')
    // Taken at last, it is the backend's word again
    recent = [{ at: Date.now(), delivery: 'pending' }, ...recent]
    await act(async () => answers[0]!({ actionId: 'action-6' }))
    await pass(10)
    expect(said()).toBe('Sent. Waiting for Claude Code')
    Object.assign(PAGE, { machineSeenAt: NOW })
  })

  test('a new click made while an older one is still waiting is not said to be on its way: the older one has not been sent', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const outbox = await shown()
    await act(async () => void outbox.submit(client as never, 'user-1', 'page-1', envelope('click-0007')))
    await pass(10_000)
    expect(said()).toBe('Saved on this browser, not sent yet')
    await act(async () => void outbox.submit(client as never, 'user-1', 'page-1', envelope('click-0008')))
    expect(said()).toBe('Saved on this browser, not sent yet')
    await pass(2000)
    expect(said()).toBe('Saved on this browser, not sent yet')
    // The older one is taken: the newer was made two seconds ago, and is on its way for two more
    await act(async () => answers[0]!({ actionId: 'action-7' }))
    await pass(10)
    expect(said()).toBe('Sending…')
    await pass(2100)
    expect(said()).toBe('Saved on this browser, not sent yet')
  })

  test('a click another tab of this browser kept for the same page is said here as soon as the browser says so', async () => {
    await shown()
    expect(said()).toBe('Done')
    const key = 'it.outbox.user-1.page-1.click-0004'
    localStorage.setItem(key, JSON.stringify({ user: 'user-1', artifactId: 'page-1', envelope: envelope('click-0004'), at: Date.now(), left: true }))
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key })))
    expect(said()).toBe('Saved on this browser, not sent yet')
    // Sent from that tab, it is let go of there, and here the backend's word is the word again
    localStorage.removeItem(key)
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key })))
    expect(said()).toBe('Done')
  })

  test('a click this browser would not store says that the tab must stay open, from the moment it is made', async () => {
    const outbox = await shown()
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    try {
      await act(async () => void outbox.submit(client as never, 'user-1', 'page-1', envelope('click-0005')))
      expect(said()).toBe('Sending. This browser could not save it, so keep this tab open')
    } finally {
      full.mockRestore()
    }
    await act(async () => answers[0]!({ actionId: 'action-5' }))
    await tick()
    expect(said()).toBe('Done')
  })

  test('a click this browser would not store, and that has not been taken a few seconds on, is said not to have been sent', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const outbox = await shown()
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    try {
      await act(async () => void outbox.submit(client as never, 'user-1', 'page-1', envelope('click-0009')))
    } finally {
      full.mockRestore()
    }
    expect(said()).toBe('Sending. This browser could not save it, so keep this tab open')
    await pass(4100)
    expect(said()).toBe('Not sent yet. This browser could not save it, so keep this tab open')
    await pass(60_000)
    expect(said()).toBe('Not sent yet. This browser could not save it, so keep this tab open')
    await act(async () => answers[0]!({ actionId: 'action-9' }))
    await pass(10)
    expect(said()).toBe('Done')
  })
  test('something older that is still waiting is said, though what was done after it was dealt with, and however long ago that was', async () => {
    // The last thing done here was handed over and done; the one before it never reached the agent
    recent = [
      { at: NOW - 5000, delivery: 'handed_off', outcome: 'succeeded' },
      { at: NOW - 60_000, delivery: 'pending', outcome: null },
    ]
    Object.assign(PAGE, { pending: 1, wake: null })
    await shown()
    expect(said()).toBe('Sent. Claude Code is not listening. Open its conversation and check the add-on under Machines')
    await act(async () => root.unmount())
    host.remove()
    // And where what still waits is older than the last things done that the bar is told of, It’s own count says so
    recent = [{ at: NOW - 30 * 60_000, delivery: 'handed_off', outcome: 'succeeded' }]
    Object.assign(PAGE, { pending: 3 })
    await shown()
    expect(said()).toBe('3 earlier things done here are still waiting for Claude Code')
    Object.assign(PAGE, { pending: 0 })
  })

  test('a click on a page that no conversation of an app It knows has is said to reach the agent when it waits on the page, and no add-on is spoken of', async () => {
    // Made by an agent app It has no add-on for, which hears of what is done on a page with `it wait`
    const was = { ...PAGE }
    Object.assign(PAGE, { agent: null, session: null, wake: null, pending: 1 })
    recent = [{ at: NOW - 2000, delivery: 'pending', outcome: null }]
    try {
      await shown()
      expect(said()).toBe('Sent. Waiting for your agent')
      await act(async () => root.unmount())
      host.remove()
      recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
      await shown()
      expect(said()).toBe('Sent. Your agent gets this when it next waits on this page: it wait --id plan')
      expect(buttons('Wake it')).toEqual([])
      await act(async () => root.unmount())
      host.remove()
      recent = [
        { at: NOW - 60_000, delivery: 'pending', outcome: null },
        { at: NOW - 70_000, delivery: 'pending', outcome: null },
      ]
      Object.assign(PAGE, { pending: 2 })
      await shown()
      expect(said()).toBe('Sent (2). Your agent gets this when it next waits on this page: it wait --id plan')
      await act(async () => root.unmount())
      host.remove()
      // However long ago it was done: there is no conversation to be next open
      recent = [{ at: NOW - 2 * 24 * 60 * 60_000, delivery: 'pending', outcome: null }]
      Object.assign(PAGE, { pending: 1 })
      await shown()
      expect(said()).toBe('Sent. Your agent gets this when it next waits on this page: it wait --id plan')
      await act(async () => root.unmount())
      host.remove()
      // A page that has a conversation is spoken of as before
      Object.assign(PAGE, { agent: 'pi', session: { harness: 'pi', id: 'conversation-1' }, pending: 1 })
      recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
      await shown()
      expect(said()).toBe('Sent. Pi is not listening. Open its conversation and check the add-on under Machines')
    } finally {
      delete (PAGE as { session?: unknown }).session
      Object.assign(PAGE, was)
    }
  })

  test('to wake the agent is offered only for something done in the last day, which is what a conversation is reopened for', async () => {
    Object.assign(PAGE, { wake: { machineId: 'machine-1', harness: 'claude-code', on: false }, pending: 1 })
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    await shown()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(true)
    await act(async () => root.unmount())
    host.remove()
    recent = [{ at: NOW - 2 * 24 * 60 * 60_000, delivery: 'pending', outcome: null }]
    await shown()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(false)
    expect(said()).toBe('Done more than a day ago. Claude Code gets it when its conversation is next open')
    await act(async () => root.unmount())
    host.remove()
    // A click that waited in a browser for two days and has only just reached It is judged by when it was done, as Auto-wake judges it
    recent = [{ at: NOW - 60_000, madeAt: NOW - 2 * 24 * 60 * 60_000, delivery: 'pending', outcome: null }]
    await shown()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(false)
    expect(said()).toBe('Done more than a day ago. Claude Code gets it when its conversation is next open')
    Object.assign(PAGE, { wake: null, pending: 0 })
  })

  test('the question before Auto-wake stays until it is answered, whatever the bar comes to say meanwhile, and does not come back by itself', async () => {
    Object.assign(PAGE, { wake: { machineId: 'machine-1', harness: 'claude-code', on: false }, pending: 1 })
    const waiting = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    recent = waiting
    try {
      await shown()
      await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Wake it')!.click())
      const question = () => document.querySelector('.asking')
      expect(question()!.textContent).toContain('Turn on Auto-wake')
      // Its conversation is opened meanwhile, and takes the click
      recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'succeeded' }]
      Object.assign(PAGE, { pending: 0 })
      await drawnAgain()
      expect([said(), question() !== null]).toEqual(['Done', true])
      await act(async () => [...question()!.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!.click())
      recent = waiting
      await drawnAgain()
      expect(question()).toBeNull()
    } finally {
      Object.assign(PAGE, { wake: null, pending: 0 })
    }
  })

  test('a paired screen says of a click not yet taken what the owner’s browser says, with Auto-wake on or off, and is not offered the switch', async () => {
    const { PageView } = await import('./pages')
    const outbox = await import('./outbox')
    outbox.outboxBelongsTo('user-1', 'session-1')
    /** What the bar says to the owner and to a screen, and whether each is offered to wake the agent. */
    const each = async () => {
      const seen: [string | null, boolean][] = []
      for (const owner of [true, false]) {
        host = document.body.appendChild(document.createElement('div'))
        root = createRoot(host)
        await act(async () => root.render(createElement(PageView, { slug: 'plan', user: 'user-1', owner })))
        seen.push([said(), [...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')])
        if (owner) {
          await act(async () => root.unmount())
          host.remove()
        }
      }
      return seen
    }
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    // On: It is reopening the conversation, or it waits its turn among those being reopened
    Object.assign(PAGE, { wake: { machineId: 'machine-1', harness: 'claude-code', on: true }, pending: 1 })
    expect(await each()).toEqual([
      ['Sent. Waiting for Claude Code', false],
      ['Sent. Waiting for Claude Code', false],
    ])
    await act(async () => root.unmount())
    host.remove()
    // Off: the person turned it off, which is said as that, and not as a fault of the add-on
    Object.assign(PAGE, { wake: { machineId: 'machine-1', harness: 'claude-code', on: false } })
    // A screen cannot open Machines, and is told where it can be done
    const OFF = 'Sent. Auto-wake is off for Claude Code on the laptop, so this waits until its conversation is open.'
    expect(await each()).toEqual([
      [`${OFF} You can turn Auto-wake on under Machines`, true],
      [`${OFF} Auto-wake can be turned on under Machines, in a browser paired as yours`, false],
    ])
    Object.assign(PAGE, { wake: null, pending: 0 })
  })

  test('on a workspace’s page, what is done reopens its conversation whatever Auto-wake is set to, and nothing is said of Auto-wake', async () => {
    const { ActionStatus, retryAsked } = await import('./pages')
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () =>
      root.render(
        createElement(ActionStatus, {
          artifactId: 'artifact-1' as never,
          user: 'user-1',
          machine: 'the laptop',
          machineSeenAt: NOW,
          machineGone: false,
          machinePaused: null,
          addonRuntime: null,
          pending: 1,
          wakes: { machineId: 'machine-1', harness: 'claude-code', on: false },
          mayWake: true,
          mayRetry: false,
          harness: 'claude-code',
          agent: 'Claude Code',
          stoppedAt: null,
          stoppedSequence: null,
          wakeFailed: null,
          answeredAt: null,
          turn: null,
          slug: 'plan',
          workspace: true,
        }),
      ),
    )
    expect(said()).toBe('Sent. It reopens Claude Code’s conversation for this, as it does for what you type')
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(false)
    expect(retryAsked('Claude Code', 'the laptop', true)).not.toContain('Auto-wake')
  })

  test('a click for an agent app that is not connected on its machine is said to wait for that, and to wake it is not offered: reopening its conversation would not hand the click over', async () => {
    Object.assign(PAGE, { agent: 'pi', wake: { machineId: 'machine-1', harness: 'pi', on: false }, pending: 1 })
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    machines = [{ id: 'machine-1', wanted: ['claude-code'] }]
    try {
      await shown()
      expect(said()).toBe('Sent. Pi is not connected on the laptop, and gets it once it is connected there, under Machines')
      expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(false)
      // The same with Auto-wake left on from when the app was connected: nothing is reopened for an app that is not
      Object.assign(PAGE, { wake: { machineId: 'machine-1', harness: 'pi', on: true } })
      await drawnAgain()
      expect(said()).toBe('Sent. Pi is not connected on the laptop, and gets it once it is connected there, under Machines')
      // Connected again, it is as any click nobody has taken
      machines = [
        {
          id: 'machine-1',
          wanted: ['claude-code', 'pi'],
          harnesses: [
            { id: 'claude-code', addon: 'connected' },
            { id: 'pi', addon: 'connected' },
          ],
        },
      ]
      Object.assign(PAGE, { wake: { machineId: 'machine-1', harness: 'pi', on: false } })
      await drawnAgain()
      expect(said()).toBe('Sent. Auto-wake is off for Pi on the laptop, so this waits until its conversation is open. You can turn Auto-wake on under Machines')
      expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(true)
    } finally {
      Object.assign(PAGE, { agent: 'claude-code', wake: null, pending: 0 })
    }
  })

  test.each([true, false])('page readiness explains disconnected and transitional apps to owner=%s, including apps without wake support', async (owner) => {
    const { PageView } = await import('./pages')
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    Object.assign(PAGE, { agent: 'openclaw', wake: null, pending: 1, connection: { harness: 'openclaw', state: 'disconnected', queue: false } })
    await shown()
    const expectations = {
      disconnected: 'is not connected',
      connecting: 'is still connecting',
      needs_approval: 'needs approval',
      error: 'could not connect',
      too_old: 'needs an update',
      unavailable: 'is unavailable',
      unknown: 'has not confirmed',
    }
    try {
      for (const [state, message] of Object.entries(expectations)) {
        Object.assign(PAGE, { connection: { harness: 'openclaw', state, queue: false } })
        await act(async () => root.render(createElement(PageView, { slug: 'plan', user: 'user-1', owner })))
        expect(said()).toContain(message)
        expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(false)
        expect(said()).not.toContain('conversation looks closed')
        // A screen has no Machines page, and wherever it is sent there it is told where that is
        if (said()!.includes('Machines')) expect(said()!.includes('Machines, in a browser paired as yours')).toBe(!owner)
      }
      // Also in the middle of a sentence
      Object.assign(PAGE, { connection: { harness: 'openclaw', state: 'connecting', queue: false } })
      await act(async () => root.render(createElement(PageView, { slug: 'plan', user: 'user-1', owner })))
      expect(said()).toMatch(owner ? /Check Machines if it does not finish$/ : /Check Machines, in a browser paired as yours, if it does not finish$/)
    } finally {
      Object.assign(PAGE, { agent: 'claude-code', pending: 0, connection: undefined })
    }
  })

  test('Codex awaiting hook approval still describes its supported queue, without treating it as disconnected', async () => {
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    Object.assign(PAGE, {
      agent: 'codex',
      wake: { machineId: 'machine-1', harness: 'codex', on: false },
      connection: { harness: 'codex', state: 'needs_approval', queue: true },
    })
    try {
      await shown()
      expect(said()).toContain('A conversation that is open there still gets what you do.')
      // What to do, as a person who runs Codex in a terminal does it, and with no app to look for
      expect(said()).toContain('Start Codex again, and choose “Trust all and continue” when it asks to review hooks')
      expect(said()).not.toContain('Open the app')
      // And true for a thread of T3 Code too, where Codex never asks
      expect(said()).toContain('Nothing needs approving in T3 Code')
      expect(said()).not.toContain('not connected')
      expect(said()).not.toContain('looks closed')
      expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(false)
    } finally {
      Object.assign(PAGE, { agent: 'claude-code', wake: null, connection: undefined })
    }
  })

  test('an older backend owner fallback uses the reported add-on state, not just the desired selection', async () => {
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    Object.assign(PAGE, { wake: { machineId: 'machine-1', harness: 'claude-code', on: false } })
    machines = [{ id: 'machine-1', wanted: ['claude-code'], harnesses: [{ id: 'claude-code', addon: 'error' }] }]
    try {
      await shown()
      expect(said()).toContain('could not connect')
      expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(false)
    } finally {
      Object.assign(PAGE, { wake: null })
    }
  })

  test.each(['openclaw', 'pi'])('an older backend reports %s readiness when waking is unavailable', async (harness) => {
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    Object.assign(PAGE, { agent: harness, session: { harness, id: 'conversation-1' }, wake: null, connection: undefined })
    const app = { id: harness, addon: 'not_connected' }
    machines = [
      { id: 'another-machine', name: 'the desktop', wanted: [harness], harnesses: [{ id: harness, addon: 'connected' }] },
      { id: 'machine-1', name: PAGE.machine, wanted: [harness], harnesses: [app] },
    ]
    try {
      await shown()
      for (const [addon, message] of [
        ['not_connected', 'is still connecting'],
        ['needs_approval', 'needs approval'],
        ['error', 'could not connect'],
      ] as const) {
        app.addon = addon
        await drawnAgain()
        expect(said()).toContain(message)
        expect(said()).not.toContain('conversation looks closed')
        expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(false)
      }
      // Older backends do not give paired screens permission to read the inventory.
      inventoryAsked.mockClear()
      const { PageView } = await import('./pages')
      await act(async () => root.render(createElement(PageView, { slug: 'plan', user: 'user-1', owner: false })))
      expect(inventoryAsked).not.toHaveBeenCalled()
    } finally {
      Object.assign(PAGE, { agent: 'claude-code' })
      delete (PAGE as { session?: unknown }).session
    }
  })

  test('an older backend does not guess which of two machines with the same name owns a page', async () => {
    recent = [{ at: NOW - 60_000, delivery: 'pending', outcome: null }]
    Object.assign(PAGE, { agent: 'openclaw', session: { harness: 'openclaw', id: 'conversation-1' }, wake: null, connection: undefined })
    machines = ['machine-1', 'machine-2'].map((id) => ({
      id,
      name: PAGE.machine,
      wanted: ['openclaw'],
      harnesses: [{ id: 'openclaw', addon: id === 'machine-1' ? 'connected' : 'error' }],
    }))
    try {
      await shown()
      expect(said()).toContain('has not confirmed OpenClaw’s connection')
      expect(said()).not.toContain('conversation looks closed')
      expect(said()).not.toContain('could not connect')
    } finally {
      Object.assign(PAGE, { agent: 'claude-code' })
      delete (PAGE as { session?: unknown }).session
    }
  })

  test('what the agent said it could not do is said no more once it has changed the page after saying so', async () => {
    // The agent explained on the page and then said it could not do it: the failure is the later news
    recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'failed', route: 'addon', handedAt: NOW - 59_000, settledAt: NOW - 40_000 }]
    Object.assign(PAGE, { answeredAt: NOW - 41_000 })
    await shown()
    expect(said()).toBe('Claude Code could not do that')
    await act(async () => root.unmount())
    host.remove()
    // It went on and put an answer on the page: that is later than the failure, and is on the page
    Object.assign(PAGE, { answeredAt: NOW - 5_000 })
    await shown()
    expect(said()).toBeNull()
    await act(async () => root.unmount())
    host.remove()
    // A later click that succeeded is said in its place, as the last thing done
    recent = [
      { at: NOW - 20_000, delivery: 'handed_off', outcome: 'succeeded', route: 'addon', handedAt: NOW - 19_000, settledAt: NOW - 10_000 },
      { at: NOW - 60_000, delivery: 'handed_off', outcome: 'failed', route: 'addon', handedAt: NOW - 59_000, settledAt: NOW - 40_000 },
    ]
    Object.assign(PAGE, { answeredAt: NOW - 41_000 })
    await shown()
    expect(said()).toBe('Done')
    Object.assign(PAGE, { answeredAt: 0 })
  })

  test('what the agent said it could not do after something later was done is said beside what became of that, which alone would read as all done', async () => {
    // Pay, then Archive; the agent answers the archive first and then says the payment failed
    recent = [
      { at: NOW - 20_000, delivery: 'handed_off', outcome: 'succeeded', route: 'addon', handedAt: NOW - 19_000, settledAt: NOW - 10_000 },
      { at: NOW - 21_000, delivery: 'handed_off', outcome: 'failed', route: 'addon', handedAt: NOW - 20_500, settledAt: NOW - 5_000 },
    ]
    Object.assign(PAGE, { answeredAt: 0 })
    await shown()
    expect(said()).toBe('Done. Claude Code could not do something else done here just before')
    expect(host.querySelector('.page-nav .status')?.getAttribute('data-tone')).toBe('bad')
    await act(async () => root.unmount())
    host.remove()
    // Where the archive is only with it so far, the two are one sentence, with its name in it once
    const [archive, pay] = recent
    recent = [{ ...archive!, outcome: 'running', settledAt: null }, pay!]
    await shown()
    expect(said()).toBe('Claude Code has it, and could not do something else done here just before')
    await act(async () => root.unmount())
    host.remove()
    recent = [archive!, pay!]
    // Once the agent has changed the page since, its answer is there
    Object.assign(PAGE, { answeredAt: NOW - 1_000 })
    await shown()
    expect(said()).toBe('Done')
    Object.assign(PAGE, { answeredAt: 0 })
  })

  test('what the agent had already done is not said to have been stopped by a stop that came after it', async () => {
    // Done a minute ago, and the conversation was stopped since, from another of its pages
    recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'succeeded', route: 'addon', handedAt: NOW - 59_000 }]
    Object.assign(PAGE, { stoppedAt: NOW - 1000, answeredAt: 0 })
    await shown()
    expect(said()).toBe('Done')
    await act(async () => root.unmount())
    host.remove()
    recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'failed', route: 'addon', handedAt: NOW - 59_000 }]
    await shown()
    expect(said()).toBe('Claude Code could not do that')
    await act(async () => root.unmount())
    host.remove()
    // What its agent had and had not finished when it was stopped is said as stopped, as before
    recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'running', route: 'addon', handedAt: NOW - 59_000 }]
    await shown()
    expect(said()).toBe('Stopped')
    Object.assign(PAGE, { stoppedAt: null })
  })

  test('a stop is said with what else it dropped, and not with what an earlier stop of the same conversation dropped', async () => {
    const stopped = (at: number, handedAt?: number) => ({ at, delivery: 'handed_off', outcome: 'failed', route: 'stopped', ...(handedAt ? { handedAt } : {}) })
    // Stopped forty minutes ago with one click, and now again with one
    Object.assign(PAGE, { stoppedAt: NOW - 1000 })
    recent = [stopped(NOW - 9000, NOW - 1000), stopped(NOW - 2_400_000, NOW - 2_390_000)]
    await shown()
    expect(said()).toBe('Stopped')
    await act(async () => root.unmount())
    host.remove()
    // Two more were waiting when it was stopped, one of them dropped a moment after the stop, as the rest of many are
    recent = [stopped(NOW - 3000, NOW - 400), stopped(NOW - 6000, NOW - 1000), stopped(NOW - 9000, NOW - 1000), stopped(NOW - 2_400_000, NOW - 2_390_000)]
    await shown()
    expect(said()).toBe('Stopped, with 2 more that were waiting')
    await act(async () => root.unmount())
    host.remove()
    // Functions that do not say when each was dropped: what was done in the hour before the stop is counted, as it was
    recent = [stopped(NOW - 9000), stopped(NOW - 2_400_000), stopped(NOW - 4_000_000)]
    await shown()
    expect(said()).toBe('Stopped, with 1 more that was waiting')
    Object.assign(PAGE, { stoppedAt: null })
  })

  test('what was done after a stop is not said to be stopped though the clock puts it before the stop, and a stop counts what went with it by its place', async () => {
    // Stopped at place 10 in the order the person's clicks and stops were written in. Done after
    // that, at place 11, with the backend's clock set back an hour in between
    Object.assign(PAGE, { stoppedAt: NOW - 1000, stoppedSequence: 10, answeredAt: 0, machineSeenAt: NOW })
    recent = [{ at: NOW - 3_600_000, delivery: 'pending', outcome: null, sequence: 11 }]
    await shown()
    expect(said()).not.toContain('Stopped')
    await act(async () => root.unmount())
    host.remove()
    // Handed over since, with a turn of the conversation that its machine says is running: said as that turn, and not held back as one from before the stop
    const { turnFor, beforeStop } = await import('./pages')
    const handed = { at: NOW - 3_600_000, delivery: 'handed_off', outcome: 'running', route: 'addon', handedAt: NOW - 3_599_000, sequence: 11 }
    const work = { turn: { since: NOW - 500, endedAt: null }, machineSeenAt: NOW, stoppedAt: NOW - 1000 }
    expect(turnFor(handed, { ...work, stoppedSequence: 10 }, NOW)).toBe('running')
    expect(turnFor({ ...handed, sequence: 9 }, { ...work, stoppedSequence: 10 }, NOW)).toBeNull()
    // Functions from before either had a place say neither, and the clock is all there is to go by
    expect(turnFor({ ...handed, sequence: undefined }, work, NOW)).toBeNull()
    expect(beforeStop({ at: NOW }, work)).toBe(false)
    // A click from before clicks had a place is before a stop that has one, and a click that has one is after a stop that has none
    expect(beforeStop({ at: NOW }, { stoppedAt: NOW - 1000, stoppedSequence: 10 })).toBe(true)
    expect(beforeStop({ at: NOW - 5000, sequence: 3 }, { stoppedAt: NOW - 1000 })).toBe(false)
    // Two that went with this stop, whatever the clock says of them, and one an earlier stop dropped
    const dropped = (at: number, sequence: number, stoppedSequence: number) => ({
      at,
      delivery: 'handed_off',
      outcome: 'failed',
      route: 'stopped',
      handedAt: NOW,
      sequence,
      stoppedSequence,
    })
    recent = [dropped(NOW + 60_000, 9, 10), dropped(NOW - 5000, 8, 10), dropped(NOW - 9000, 3, 4)]
    await shown()
    expect(said()).toBe('Stopped, with 1 more that was waiting')
    await act(async () => root.unmount())
    host.remove()
    // One a browser held from before the stop arrives after it, and goes with it as it arrives: it is the last thing done, and is counted with the rest
    recent = [dropped(NOW + 90_000, 11, 10), dropped(NOW + 60_000, 9, 10), dropped(NOW - 5000, 8, 10), dropped(NOW - 9000, 3, 4)]
    await shown()
    expect(said()).toBe('Stopped, with 2 more that were waiting')
    Object.assign(PAGE, { stoppedAt: null, stoppedSequence: null })
  })

  test('what a stop dropped is said to be stopped, and never to be something the agent could not do, also once the page says no more when it was stopped', async () => {
    // The page has changed conversation or machine since, and the stop was noted with the one it had then
    Object.assign(PAGE, { stoppedAt: null })
    recent = [{ at: NOW - 9000, delivery: 'handed_off', outcome: 'failed', route: 'stopped', handedAt: NOW - 1000 }]
    await shown()
    expect(said()).toBe('Stopped')
  })

  test('something waiting for a machine that is there and hands nothing over for now is said as that, and nothing is offered that would not help', async () => {
    recent = [{ at: NOW - 20_000, delivery: 'pending' }]
    Object.assign(PAGE, { machineSeenAt: NOW, agent: 'pi', pending: 1, wake: { machineId: 'machine-1', harness: 'pi', on: false }, machinePaused: 'unfit' })
    await shown()
    expect(said()).toBe(
      'Sent. the laptop and It are of versions that do not work together, so Pi gets it once the one that is behind is updated. Machines says more',
    )
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Wake it')).toBe(false)
    await act(async () => root.unmount())
    host.remove()
    Object.assign(PAGE, { machinePaused: 'unchecked', pending: 3 })
    await shown()
    expect(said()).toBe('Sent (3). the laptop is still asking It whether the two work together, and hands it to Pi once it knows')
    await act(async () => root.unmount())
    host.remove()
    // Fitting again, it is said as anything else that waits
    Object.assign(PAGE, { machinePaused: null, pending: 1 })
    await shown()
    expect(said()).toBe('Sent. Auto-wake is off for Pi on the laptop, so this waits until its conversation is open. You can turn Auto-wake on under Machines')
    Object.assign(PAGE, { wake: null, pending: 0, agent: 'claude-code' })
  })

  test('a run reopened otherwise than the person chose says so beside Working, in It’s own sentence, for as long as it runs', async () => {
    Object.assign(PAGE, { run: { stopping: false, note: 'unreviewed:approve-for-me:ask' }, machineSeenAt: NOW, agent: 'codex' })
    await shown()
    expect(host.querySelector('.working')?.textContent).toContain('Working')
    expect(host.querySelector('.page-nav-said')?.textContent).toContain(
      'Codex was reopened in Ask for approval, not Approve for me, because It could not tell that this Codex has an automatic reviewer',
    )
    await act(async () => root.unmount())
    host.remove()
    // A note It cannot read says nothing: the bar says only what It itself would say
    Object.assign(PAGE, { run: { stopping: false, note: 'refused:full-access:Read Only; nothing can change' } })
    await shown()
    expect(host.querySelector('.page-nav-said')?.textContent).not.toContain('nothing can change')
    await act(async () => root.unmount())
    host.remove()
    // And nothing where it was reopened as the person chose
    Object.assign(PAGE, { run: { stopping: false, note: null } })
    await shown()
    expect(host.querySelector('.page-nav-said')?.textContent).not.toContain('automatic reviewer')
    Object.assign(PAGE, { run: null, machineSeenAt: NOW, agent: 'claude-code' })
  })

  test('an agent said to be working on a machine that has gone quiet is not said to be working: whether it is, is not known, and a stop is said to wait for the machine', async () => {
    Object.assign(PAGE, { run: { stopping: false }, machineSeenAt: NOW })
    await shown()
    expect(host.querySelector('.working')?.textContent).toContain('Working')
    await act(async () => root.unmount())
    host.remove()
    // Quiet for longer than it may be, or its connector said it was stopping
    Object.assign(PAGE, { machineSeenAt: NOW - 200_000 })
    await shown()
    expect(host.querySelector('.working')).toBeNull()
    expect(said()).toBe('the laptop is not answering. Whether Claude Code is still at work there is not known')
    // It can still be asked to stop, which It keeps for the machine until it is back
    expect(stops().length).toBe(1)
    await act(async () => stops()[0]!.click())
    await act(async () => stopsAsked[0]!.answer({ stopping: true }))
    expect(said()).toBe('Asked to stop. the laptop is not answering, and is told when it is back')
    expect(stops().length).toBe(0)
    await act(async () => root.unmount())
    host.remove()
    Object.assign(PAGE, { run: { stopping: true }, machineSeenAt: null })
    await shown()
    expect(said()).toBe('Asked to stop. the laptop is not answering, and is told when it is back')
    Object.assign(PAGE, { run: null, machineSeenAt: NOW })
  })

  test('once It has not been reachable for a few seconds the bar says that, as over any page, and nothing of the agent or its machine, however long it lasts', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    recent = []
    const AWAY = 'Can’t reach It. What you do here is saved on this browser, and sent when It is back'
    Object.assign(PAGE, { run: { stopping: false }, machineSeenAt: NOW })
    await shown()
    const words = () => host.querySelector('.working-words')?.textContent ?? null
    expect([words(), host.querySelector('.page-progress') !== null]).toEqual(['Working', true])
    await connection(false)
    await pass(5500)
    expect([words(), allSaid(), host.querySelector('.page-progress')]).toEqual([null, [AWAY], null])
    // Past the time after which a machine that is not heard from is not answering: it is It that is not heard from
    await pass(200_000)
    expect(allSaid()).toEqual([AWAY])
    // A stop can still be asked, and is said to be on its way with the tab to keep open
    await act(async () => stops()[0]!.click())
    await pass(800)
    expect(allSaid()).toEqual([AWAY, 'Sending the stop. Keep this tab open until it is sent'])
    Object.assign(PAGE, { machineSeenAt: Date.now() })
    await connection(true)
    expect(words()).toBe('Working')
    Object.assign(PAGE, { run: null, machineSeenAt: NOW })
  })

  test('a stop It has not answered is said to be on its way, with the tab to keep open, and to be kept for a quiet machine only once It has answered', async () => {
    Object.assign(PAGE, { run: { stopping: false }, machineSeenAt: NOW - 200_000 })
    await shown()
    await act(async () => stops()[0]!.click())
    // Nothing is kept anywhere yet: the machine is not said to be told, and the stop is not asked a second time.
    // For the moment an answer usually takes, nothing more is said either, so that no sentence comes and goes with it
    expect(allSaid()).toEqual(['the laptop is not answering. Whether Claude Code is still at work there is not known'])
    expect(heldStops()).toBe(1)
    await act(async () => stops()[0]!.click())
    await aWhile()
    expect(allSaid()).toEqual([
      'the laptop is not answering. Whether Claude Code is still at work there is not known',
      'Sending the stop. Keep this tab open until it is sent',
    ])
    expect(heldStops()).toBe(1)
    expect(stopsAsked.length).toBe(1)
    // Left and come back to meanwhile, the page says it still, and offers no second
    act(() => root.unmount())
    host.remove()
    await shown()
    expect(heldStops()).toBe(1)
    await aWhile()
    expect(allSaid()).toContain('Sending the stop. Keep this tab open until it is sent')
    Object.assign(PAGE, { run: { stopping: true } })
    await act(async () => stopsAsked[0]!.answer({ stopping: true }))
    await drawnAgain()
    expect(allSaid()).toEqual(['Asked to stop. the laptop is not answering, and is told when it is back'])
    expect(stops().length).toBe(0)
    Object.assign(PAGE, { run: null, machineSeenAt: NOW })
  })

  test('a stop the page hears that It has, before the asking itself is answered, is said to be kept and no longer to be on its way', async () => {
    Object.assign(PAGE, { run: { stopping: false }, machineSeenAt: NOW - 200_000 })
    await shown()
    await act(async () => stops()[0]!.click())
    await aWhile()
    expect(allSaid()).toContain('Sending the stop. Keep this tab open until it is sent')
    // What It says of the page's run reaches the page before the answer to the asking does
    Object.assign(PAGE, { run: { stopping: true } })
    await drawnAgain()
    expect(allSaid()).toEqual(['Asked to stop. the laptop is not answering, and is told when it is back'])
    Object.assign(PAGE, { run: null, machineSeenAt: NOW })
  })

  test('a stop that It answers by saying nothing was running, or refuses, is offered again, and the agent is not said to be stopping', async () => {
    Object.assign(PAGE, { run: { stopping: false }, machineSeenAt: NOW })
    await shown()
    stops()[0]!.focus()
    await act(async () => stops()[0]!.click())
    // On its way: the agent is at work still, for all that is known
    expect(host.querySelector('.working-words')?.textContent).toBe('Working')
    await aWhile()
    expect(allSaid()).toEqual(['Sending the stop. Keep this tab open until it is sent'])
    expect(heldStops()).toBe(1)
    // The run had ended by the time It had the stop, which the page has yet to hear
    const { Toasts } = await import('./notifications')
    const toasts = document.body.appendChild(document.createElement('div'))
    const over = createRoot(toasts)
    await act(async () => over.render(createElement(Toasts)))
    await act(async () => stopsAsked[0]!.answer({ stopping: false }))
    expect(host.querySelector('.working')?.textContent).not.toContain('Stopping')
    expect(allSaid()).toEqual([])
    expect(stops().length).toBe(1)
    // That nothing was running is said, in the words a workspace has for it
    expect(toasts.textContent).toContain('Nothing was running to stop.')
    await act(async () => over.unmount())
    toasts.remove()
    // And one It refuses is no more kept than that
    await act(async () => stops()[0]!.click())
    expect(heldStops()).toBe(1)
    await act(async () => stopsAsked[1]!.refuse(new Error('It could not take it')))
    expect(host.querySelector('.working')?.textContent).not.toContain('Stopping')
    expect(allSaid()).toEqual([])
    // With the keyboard on it still, to be pressed again
    expect([stops().length, heldStops(), document.activeElement === stops()[0]]).toEqual([1, 0, true])
    Object.assign(PAGE, { run: null })
  })

  test('a stop that was asked of one run of the conversation is not said of the next, which can be stopped in its turn', async () => {
    Object.assign(PAGE, { run: { identity: 'original-run', since: NOW - 60_000, stopping: false }, machineSeenAt: NOW })
    await shown()
    const { hasPending } = await import('./pending')
    await act(async () => stops()[0]!.click())
    expect(hasPending()).toBe(true)
    expect(stopsAsked[0]!.input).toMatchObject({ expectedRun: 'original-run', expectedSession: 'session-1' })
    await act(async () => stopsAsked[0]!.answer({ stopping: true }))
    expect(hasPending()).toBe(false)
    expect(host.querySelector('.working')?.textContent).toBe('Stopping')
    // The machine reopens the conversation for something done since, before the page has heard that the first run ended
    Object.assign(PAGE, { run: { identity: 'next-run', since: NOW - 60_000, stopping: false } })
    await drawnAgain()
    expect(host.querySelector('.working')?.textContent).toContain('Working')
    expect(stops().length).toBe(1)
    Object.assign(PAGE, { run: null })
  })
})

// Kept after everything above: what is said of a click there goes by how many seconds old it is,
// counted from when this file was loaded, and whatever runs before it uses those seconds up
describe('the line that moves under a page’s bar', () => {
  test('is there while the last thing done is on its way or with the agent, and gone once it is answered, stopped or old', async () => {
    await shown()
    const { inHand } = await import('./pages')
    const at = NOW - 5000
    // Sent and not taken, and taken and not yet answered
    expect(inHand([{ at, delivery: 'pending' }], null, false, NOW)).toBe(true)
    expect(inHand([{ at, delivery: 'leased' }], null, false, NOW)).toBe(true)
    expect(inHand([{ at, delivery: 'handed_off', outcome: 'running' }], at - 1000, false, NOW)).toBe(true)
    expect(inHand([{ at, delivery: 'handed_off', outcome: null }], null, false, NOW)).toBe(true)
    // The agent changed the page since, said it was done or could not be, or was stopped
    expect(inHand([{ at, delivery: 'handed_off', outcome: 'running' }], at + 1000, false, NOW)).toBe(false)
    expect(inHand([{ at, delivery: 'handed_off', outcome: 'succeeded' }], null, false, NOW)).toBe(false)
    expect(inHand([{ at, delivery: 'handed_off', outcome: 'failed' }], null, false, NOW)).toBe(false)
    expect(inHand([{ at, delivery: 'handed_off', outcome: 'failed', route: 'stopped' }], null, false, NOW)).toBe(false)
    // Something older that still waits counts before a later thing that was dealt with
    expect(
      inHand(
        [
          { at, delivery: 'handed_off', outcome: 'succeeded' },
          { at: at - 1000, delivery: 'pending' },
        ],
        null,
        false,
        NOW,
      ),
    ).toBe(true)
    // Long ago is not under way, nothing done is nothing, and a reopened conversation at work always is
    expect(inHand([{ at: NOW - 11 * 60_000, delivery: 'pending' }], null, false, NOW)).toBe(false)
    expect(inHand([], null, false, NOW)).toBe(false)
    expect(inHand(undefined, null, false, NOW)).toBe(false)
    expect(inHand([], null, true, NOW)).toBe(true)
  })

  test('is drawn on the bar for something that waits, and not for something that was done', async () => {
    recent = [{ at: NOW - 2000, delivery: 'pending' }]
    await shown()
    expect(host.querySelector('.page-nav .page-progress')).not.toBeNull()
    recent = [{ at: NOW - 2000, delivery: 'handed_off', outcome: 'succeeded' }]
    await drawnAgain()
    expect(host.querySelector('.page-progress')).toBeNull()
  })

  test('keeps moving for as long as a turn of the page’s conversation runs, whatever the agent has done to the page meanwhile', async () => {
    await shown()
    const { inHand } = await import('./pages')
    const at = NOW - 60_000
    const handed = [{ at, delivery: 'handed_off', outcome: 'running', handedAt: at + 1000 }]
    const running = { turn: { since: at + 2000, endedAt: null }, machineSeenAt: NOW - 20_000 }
    // The agent changed the page three seconds after the click, to show that it heard, and works on
    expect(inHand(handed, at + 3000, false, NOW, running)).toBe(true)
    expect(inHand(handed, null, false, NOW, running)).toBe(true)
    // A turn that was running before the click, which the click joined, is the click's as well
    expect(inHand(handed, at + 3000, false, NOW, { ...running, turn: { since: at - 60_000, endedAt: null } })).toBe(true)
    // And however long the turn has run: nothing counts the minutes
    const longAgo = [{ at: NOW - 45 * 60_000, delivery: 'handed_off', outcome: null, handedAt: NOW - 45 * 60_000 }]
    expect(inHand(longAgo, NOW - 44 * 60_000, false, NOW, running)).toBe(true)
    // Not past a stop the person asked for, nor past what the agent itself said became of it
    expect(inHand([{ ...handed[0]!, route: 'stopped' }], null, false, NOW, running)).toBe(false)
    expect(inHand(handed, at + 3000, false, NOW, { ...running, stoppedAt: at + 30_000 })).toBe(false)
    expect(inHand([{ ...handed[0]!, outcome: 'succeeded' }], null, false, NOW, running)).toBe(false)
    expect(inHand([{ ...handed[0]!, outcome: 'failed' }], null, false, NOW, running)).toBe(false)
  })

  test('every page is told whether its agent is at work and where what was done on it has got to, by what the bar goes by', async () => {
    await shown()
    const { progressFor } = await import('./progress')
    const at = NOW - 60_000
    const running = { turn: { since: at + 2000, endedAt: null }, machineSeenAt: NOW - 20_000 }
    const recent = [
      { id: 'c', at: at + 9000, delivery: 'pending', outcome: null, handedAt: null },
      { id: 'b', at, delivery: 'handed_off', outcome: 'running', handedAt: at + 1000 },
      { id: 'a', at: at - 9000, delivery: 'handed_off', outcome: 'succeeded', handedAt: at - 8000 },
    ]
    // Not yet handed over; handed over with the agent's turn running; and answered, of which no turn is said
    expect(progressFor(recent, running, NOW)).toEqual({
      type: 'it:progress',
      working: true,
      actions: [
        { id: 'c', handed: false, turn: null },
        { id: 'b', handed: true, turn: 'running' },
        { id: 'a', handed: true, turn: null },
      ],
    })
    // A turn that ended once the click had been handed over is said to have ended, and one whose machine has gone quiet is not said at all
    const ended = progressFor([recent[1]!], { ...running, turn: { since: at + 2000, endedAt: at + 30_000 } }, NOW)
    expect([ended?.working, ended?.actions]).toEqual([false, [{ id: 'b', handed: true, turn: 'ended' }]])
    const quiet = progressFor([recent[1]!], { ...running, machineSeenAt: NOW - 10 * 60_000 }, NOW)
    expect([quiet?.working, quiet?.actions]).toEqual([false, [{ id: 'b', handed: true, turn: null }]])
    expect(progressFor([recent[1]!], undefined, NOW)).toEqual({ type: 'it:progress', working: false, actions: [{ id: 'b', handed: true, turn: null }] })
    // Nor past a stop the person asked for after the turn began
    expect(progressFor([], { ...running, stoppedAt: at + 3000 }, NOW)?.working).toBe(false)
    // What a stop dropped was handed to nobody
    expect(progressFor([{ ...recent[1]!, route: 'stopped' }], running, NOW)?.actions).toEqual([{ id: 'b', handed: false, turn: null }])
    // Only the newest few, since a part of the page waits on one at a time
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, at: at - i, delivery: 'handed_off', outcome: 'succeeded', handedAt: at }))
    expect(progressFor(many, running, NOW)?.actions.map((a) => a.id)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'])
    // A page nothing was done on is told that its agent is at work all the same, and nothing is said while what was done is still being asked for
    expect(progressFor([], running, NOW)).toEqual({ type: 'it:progress', working: true, actions: [] })
    expect(progressFor(undefined, running, NOW)).toBeNull()
  })

  test('every page is told whether its conversation has not loaded It’s add-on, by the machine’s word while it stands, as the notice above it goes', async () => {
    await shown()
    const { progressFor } = await import('./progress')
    const work = { turn: null, machineSeenAt: NOW - 20_000 }
    expect(progressFor([], work, NOW, 'not_loaded')?.notLoaded).toBe(true)
    // Once the person has typed /reload-plugins, the machine says nothing of it, and the page is told so
    expect(progressFor([], work, NOW, null)?.notLoaded).toBe(false)
    // A machine gone quiet is no longer believed of it
    expect(progressFor([], { ...work, machineSeenAt: NOW - 10 * 60_000 }, NOW, 'not_loaded')?.notLoaded).toBe(false)
    expect(progressFor([], { ...work, machineSeenAt: null }, NOW, 'not_loaded')?.notLoaded).toBe(false)
    // Nothing is said of it where It cannot say: functions from before they said it, or It out of reach
    expect(progressFor([], work, NOW)).not.toHaveProperty('notLoaded')
    expect(progressFor([], undefined, NOW, 'not_loaded')).not.toHaveProperty('notLoaded')
  })

  test('stops when the turn ends, whether or not the page was changed, and not for a turn that ended before the click was handed over', async () => {
    await shown()
    const { inHand } = await import('./pages')
    const at = NOW - 60_000
    const handed = [{ at, delivery: 'handed_off', outcome: 'running', handedAt: at + 1000 }]
    const ended = { turn: { since: at + 2000, endedAt: at + 30_000 }, machineSeenAt: NOW }
    // The agent finished, and never touched the page: by what the page shows alone it would go on for ten minutes
    expect(inHand(handed, null, false, NOW)).toBe(true)
    expect(inHand(handed, null, false, NOW, ended)).toBe(false)
    expect(inHand(handed, at + 3000, false, NOW, ended)).toBe(false)
    // Ended at the very moment of the hand-over, it is over too
    expect(inHand(handed, null, false, NOW, { ...ended, turn: { since: at - 5000, endedAt: at + 1000 } })).toBe(false)
    // The turn before this click ended before the click was handed over: it says nothing of this one
    const earlier = { ...ended, turn: { since: at - 90_000, endedAt: at - 10_000 } }
    expect(inHand(handed, null, false, NOW, earlier)).toBe(true)
    expect(inHand(handed, at + 3000, false, NOW, earlier)).toBe(false)
    // And one with no time of its hand-over cannot be told to be after it
    expect(inHand([{ at, delivery: 'handed_off', outcome: 'running' }], null, false, NOW, ended)).toBe(true)
  })

  test('goes by what the page shows alone, as it does where no turn is known, when its machine says nothing, is not answering, or the click has not been handed over', async () => {
    await shown()
    const { inHand } = await import('./pages')
    const at = NOW - 60_000
    const handed = [{ at, delivery: 'handed_off', outcome: 'running', handedAt: at + 1000 }]
    const running = { since: at + 2000, endedAt: null }
    for (const work of [
      undefined,
      {},
      { turn: null, machineSeenAt: NOW },
      // Its machine has been quiet for longer than a machine that is there ever is, or said it was stopping
      { turn: running, machineSeenAt: NOW - 3 * 60_000 },
      { turn: running, machineSeenAt: null },
    ]) {
      // Not changed yet: under way, for ten minutes and no longer. Changed: answered
      expect(inHand(handed, null, false, NOW, work)).toBe(true)
      expect(inHand(handed, at + 3000, false, NOW, work)).toBe(false)
      expect(inHand([{ ...handed[0]!, at: NOW - 11 * 60_000 }], null, false, NOW, work)).toBe(false)
    }
    // A turn that runs while the click still waits is not the click's yet: it waits as it would, and not for longer than ten minutes
    const online = { turn: running, machineSeenAt: NOW }
    expect(inHand([{ at, delivery: 'pending' }], null, false, NOW, online)).toBe(true)
    expect(inHand([{ at: NOW - 11 * 60_000, delivery: 'pending' }], null, false, NOW, online)).toBe(false)
  })

  test('is drawn on the bar while the page’s agent works on after changing the page, with the words that it is working, and no Stop', async () => {
    recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'running', handedAt: NOW - 59_000 }]
    Object.assign(PAGE, { answeredAt: NOW - 55_000, turn: { since: NOW - 58_000, endedAt: null } })
    try {
      await shown()
      expect(host.querySelector('.page-nav .page-progress')).not.toBeNull()
      expect([allSaid(), working()]).toEqual([[], 'Claude Code is working'])
      expect(stops()).toEqual([])
      // Before the agent has changed the page it is working all the same, as its machine says, and a minute on it may be waiting for the person
      Object.assign(PAGE, { answeredAt: 0 })
      await drawnAgain()
      expect([working(), host.querySelector('.page-progress') !== null]).toEqual(['Claude Code is working, or waiting for you in its own window', true])
      // The turn ends: the line stops, and with the page changed the bar has nothing to add
      Object.assign(PAGE, { answeredAt: NOW - 55_000, turn: { since: NOW - 58_000, endedAt: NOW - 1000 } })
      await drawnAgain()
      expect([said(), host.querySelector('.page-progress')]).toEqual([null, null])
    } finally {
      Object.assign(PAGE, { answeredAt: 0, turn: undefined })
    }
  })

  test('a turn that runs for longer than what is settled is said for is still said, and still drawn', async () => {
    recent = [{ at: NOW - 25 * 60_000, delivery: 'handed_off', outcome: 'running', handedAt: NOW - 25 * 60_000 }]
    Object.assign(PAGE, { answeredAt: NOW - 24 * 60_000, turn: { since: NOW - 25 * 60_000, endedAt: null } })
    try {
      await shown()
      expect([working(), host.querySelector('.page-progress') !== null]).toEqual(['Claude Code is working', true])
      // Its machine goes quiet: whether it is still at work is not known, and nothing is said of it
      Object.assign(PAGE, { machineSeenAt: NOW - 3 * 60_000 })
      await drawnAgain()
      expect([said(), working(), host.querySelector('.page-progress')]).toEqual([null, null, null])
    } finally {
      Object.assign(PAGE, { answeredAt: 0, turn: undefined, machineSeenAt: NOW })
    }
  })

  test('an agent whose turn ended without the page being changed is said to have finished without changing it, and not to have it still', async () => {
    recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'running', handedAt: NOW - 59_000 }]
    Object.assign(PAGE, { answeredAt: NOW - 5 * 60_000, turn: { since: NOW - 58_000, endedAt: NOW - 20_000 } })
    try {
      await shown()
      expect(allSaid()).toEqual(['Claude Code finished without changing this page'])
      expect(host.querySelector('.page-progress')).toBeNull()
      // A page that names no agent app says it of the person's agent
      Object.assign(PAGE, { agent: null })
      await drawnAgain()
      expect(said()).toBe('Your agent finished without changing this page')
      // A turn that ended before the click was handed over says nothing of the click: the agent has it
      Object.assign(PAGE, { agent: 'claude-code', turn: { since: NOW - 5 * 60_000, endedAt: NOW - 2 * 60_000 } })
      await drawnAgain()
      expect([said(), host.querySelector('.page-progress') !== null]).toEqual(['Claude Code has it', true])
      // And what the agent itself said became of it is said as it was
      recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'succeeded', handedAt: NOW - 59_000 }]
      Object.assign(PAGE, { turn: { since: NOW - 58_000, endedAt: NOW - 20_000 } })
      await drawnAgain()
      expect(said()).toBe('Done')
    } finally {
      Object.assign(PAGE, { answeredAt: 0, turn: undefined, agent: 'claude-code' })
    }
  })

  test('a page whose functions say nothing of a turn says what it says of anything handed over', async () => {
    functions = 'retained'
    recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'running', handedAt: NOW - 59_000 }]
    Object.assign(PAGE, { answeredAt: NOW - 5 * 60_000 })
    try {
      await shown()
      expect((PAGE as { turn?: unknown }).turn).toBeUndefined()
      expect([said(), host.querySelector('.page-progress') !== null]).toEqual(['Claude Code has it', true])
      Object.assign(PAGE, { answeredAt: NOW - 30_000 })
      await drawnAgain()
      expect([said(), host.querySelector('.page-progress')]).toEqual([null, null])
    } finally {
      Object.assign(PAGE, { answeredAt: 0 })
    }
  })
})

describe('the bar while a turn of the page’s conversation runs, which It did not start', () => {
  const RUNNING = { since: NOW - 30_000, endedAt: null }
  /** Draws the page with what its machine said of the turn, and puts the page back as it was afterwards. */
  async function withTurn(more: Record<string, unknown>, look: () => Promise<void>) {
    const before = { ...PAGE }
    Object.assign(PAGE, { agent: 'claude-code', machineSeenAt: NOW, run: null, answeredAt: 0, stoppedAt: null, ...more })
    try {
      await look()
    } finally {
      for (const key of Object.keys(PAGE)) if (!(key in before)) delete (PAGE as Record<string, unknown>)[key]
      Object.assign(PAGE, before)
    }
  }

  test('allows, once a turn a click began has run half a minute with nothing new on the page, that the agent may be waiting for the person in its own window', async () => {
    // Handed over five seconds ago: working, plainly
    recent = [{ at: NOW - 6_000, delivery: 'handed_off', outcome: 'running', route: 'queue', handedAt: NOW - 5_000 }]
    await withTurn({ agent: 'codex', turn: { since: NOW - 5_000, endedAt: null } }, async () => {
      await shown()
      expect(working()).toBe('Codex is working')
    })
    await act(async () => root.unmount())
    host.remove()
    // Forty seconds on and nothing on the page: it may be waiting on an approval in Codex's terminal, which It cannot see
    recent = [{ at: NOW - 41_000, delivery: 'handed_off', outcome: 'running', route: 'queue', handedAt: NOW - 40_000 }]
    await withTurn({ agent: 'codex', turn: { since: NOW - 40_000, endedAt: null } }, async () => {
      await shown()
      expect(working()).toBe('Codex is working, or waiting for you in its own window')
      // And in a word on a phone, as ever
      expect(host.querySelector('.page-nav .working .working-short')?.textContent).toBe('Working')
    })
    await act(async () => root.unmount())
    host.remove()
    // A turn the person began later, by typing to the agent, is not one the click began, and is said plainly
    await withTurn({ agent: 'codex', turn: { since: NOW - 15_000, endedAt: null } }, async () => {
      await shown()
      expect(working()).toBe('Codex is working')
    })
    await act(async () => root.unmount())
    host.remove()
    // Where the agent has put something on the page since, it is at work, and plainly said to be
    await withTurn({ agent: 'codex', turn: { since: NOW - 40_000, endedAt: null }, answeredAt: NOW - 10_000 }, async () => {
      await shown()
      expect(working()).toBe('Codex is working')
    })
  })

  test('says that the agent is working again after a failure it has since changed the page about, and not before', async () => {
    recent = [{ at: NOW - 60_000, delivery: 'handed_off', outcome: 'failed', route: 'addon', handedAt: NOW - 59_000, settledAt: NOW - 40_000 }]
    // Still the failure: the agent has not changed the page since it said so
    await withTurn({ turn: RUNNING, answeredAt: NOW - 41_000 }, async () => {
      await shown()
      expect([working(), allSaid()]).toEqual([null, ['Claude Code could not do that']])
    })
    await act(async () => root.unmount())
    host.remove()
    // It has, and is at work again: that is what is said
    await withTurn({ turn: RUNNING, answeredAt: NOW - 5_000 }, async () => {
      await shown()
      expect([working(), allSaid()]).toEqual(['Claude Code is working', []])
    })
  })

  test('says that the agent is working, naming its app, with nothing done on the page lately or at all, and offers no Stop', async () => {
    await withTurn({ turn: RUNNING }, async () => {
      recent = []
      await shown()
      expect([working(), allSaid(), stops()]).toEqual(['Claude Code is working', [], []])
      expect(host.querySelector('.page-nav .working .working-dot')).not.toBeNull()
      // And in a word, for a bar as narrow as a phone's, where the stylesheet shows that in its place
      expect(host.querySelector('.page-nav .working .working-short')?.textContent).toBe('Working')
      // Something done an hour ago, long since answered, changes nothing
      recent = [{ at: NOW - 60 * 60_000, delivery: 'handed_off', outcome: 'succeeded', handedAt: NOW - 60 * 60_000 }]
      await drawnAgain()
      expect([working(), allSaid()]).toEqual(['Claude Code is working', []])
      // A page that names no agent app says it of the person's agent
      Object.assign(PAGE, { agent: null })
      await drawnAgain()
      expect(working()).toBe('Your agent is working')
    })
  })

  test('says it in place of what it says of something handed over, done, or stopped before the turn began, and stops saying it when the turn ends', async () => {
    await withTurn({ turn: RUNNING }, async () => {
      for (const last of [
        { at: NOW - 40_000, delivery: 'handed_off', outcome: 'running', handedAt: NOW - 39_000 },
        { at: NOW - 40_000, delivery: 'handed_off', outcome: 'succeeded', handedAt: NOW - 39_000 },
        { at: NOW - 40_000, delivery: 'handed_off', outcome: 'unknown', handedAt: NOW - 39_000 },
        { at: NOW - 40_000, delivery: 'handed_off', outcome: null, route: 'stopped', handedAt: NOW - 39_000 },
      ]) {
        recent = [last]
        Object.assign(PAGE, {
          stoppedAt: last.route === 'stopped' ? NOW - 35_000 : null,
          turn: last.route === 'stopped' ? { since: NOW - 20_000, endedAt: null } : RUNNING,
        })
        await shown()
        // A turn the click began, forty seconds on with nothing on the page, may be waiting for the person
        expect([working(), allSaid()]).toEqual([
          last.outcome === 'running' ? 'Claude Code is working, or waiting for you in its own window' : 'Claude Code is working',
          [],
        ])
        await act(async () => root.unmount())
        host.remove()
      }
      recent = [{ at: NOW - 40_000, delivery: 'handed_off', outcome: 'running', handedAt: NOW - 39_000 }]
      Object.assign(PAGE, { stoppedAt: null, turn: { since: NOW - 30_000, endedAt: NOW - 1000 } })
      await shown()
      expect([working(), said()]).toEqual([null, 'Claude Code finished without changing this page'])
    })
  })

  test('says nothing of a turn its machine may have stopped being able to speak of: one that ended, one on a machine gone quiet or stopping, one a stop came after, and one nothing is known of', async () => {
    recent = []
    for (const more of [
      { turn: { since: NOW - 30_000, endedAt: NOW - 5000 } },
      // Quiet for longer than a machine that is there ever is: asleep, cut off, or its connector killed
      { turn: RUNNING, machineSeenAt: NOW - 3 * 60_000 },
      // Its connector said it was stopping, or the machine was revoked
      { turn: RUNNING, machineSeenAt: null },
      // The person stopped the conversation after the turn began
      { turn: RUNNING, stoppedAt: NOW - 10_000 },
      { turn: RUNNING, stoppedAt: RUNNING.since },
      // Nothing was ever said of a turn, as of an agent app that does not say when its turns run, and functions from before they said it
      { turn: null },
      { turn: undefined },
    ])
      await withTurn(more, async () => {
        await shown()
        expect([working(), allSaid()], JSON.stringify(more)).toEqual([null, []])
        await act(async () => root.unmount())
        host.remove()
      })
    // A stop that came before the turn began stands in the way of nothing
    await withTurn({ turn: RUNNING, stoppedAt: RUNNING.since - 1 }, async () => {
      await shown()
      expect(working()).toBe('Claude Code is working')
    })
  })

  test('says nothing of it once It has not been reachable for a few seconds, since what the page was last told may be long out of date', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    recent = []
    await withTurn({ turn: RUNNING }, async () => {
      await shown()
      expect(working()).toBe('Claude Code is working')
      await connection(false)
      await pass(5500)
      expect([working(), said()]).toEqual([null, 'Can’t reach It. What you do here is saved on this browser, and sent when It is back'])
      await connection(true)
      expect(working()).toBe('Claude Code is working')
    })
  })

  test('gives way to the page saying that its own script failed', async () => {
    recent = []
    await withTurn({ turn: RUNNING }, async () => {
      await shown()
      expect(working()).toBe('Claude Code is working')
      await act(async () => mounted.onFault?.('TypeError: x is undefined', false))
      expect(working()).toBeNull()
      expect(allSaid()[0]).toContain('This page has an error in it')
    })
  })

  test('is told to the page, and is told no more once It has not been reachable for a few seconds', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    recent = []
    await withTurn({ turn: RUNNING }, async () => {
      await shown()
      expect(JSON.parse(mounted.progress ?? 'null')).toEqual({ type: 'it:progress', working: true, actions: [] })
      await connection(false)
      await pass(5500)
      expect(JSON.parse(mounted.progress ?? 'null')).toEqual({ type: 'it:progress', working: false, actions: [] })
      await connection(true)
      expect(JSON.parse(mounted.progress ?? 'null')?.working).toBe(true)
    })
  })

  test('gives way to whatever asks something of the person or says that something waits or went wrong', async () => {
    await withTurn({ turn: RUNNING }, async () => {
      // With nothing of the kind to say, it says that the agent is working
      recent = [{ at: NOW - 40_000, delivery: 'handed_off', outcome: 'running', handedAt: NOW - 39_000 }]
      await shown()
      expect([working(), said()]).toEqual(['Claude Code is working, or waiting for you in its own window', null])
      await act(async () => root.unmount())
      host.remove()
      for (const [last, words] of [
        [{ at: NOW - 2000, delivery: 'pending', outcome: null, heldBack: CODEX_INTERRUPTED }, `Not handed to Claude Code yet: ${CODEX_INTERRUPTED}`],
        [{ at: NOW - 60_000, delivery: 'leased', outcome: null }, 'Sent. Claude Code is busy, and gets it when it is free'],
        [{ at: NOW - 40_000, delivery: 'handed_off', outcome: 'failed', handedAt: NOW - 39_000 }, 'Claude Code could not do that'],
      ] as const) {
        recent = [last]
        await shown()
        expect([working(), said()]).toEqual([null, words])
        await act(async () => root.unmount())
        host.remove()
      }
      // Something older that still waits is said before it, though the last thing done was handed over
      recent = [{ at: NOW - 40_000, delivery: 'handed_off', outcome: 'running', handedAt: NOW - 39_000 }]
      Object.assign(PAGE, { pending: 2 })
      await shown()
      expect([working(), said()]).toEqual([null, '2 earlier things done here are still waiting for Claude Code'])
    })
  })

  test('leaves a run It reopened as it was, with its own words and its Stop', async () => {
    recent = []
    await withTurn({ turn: RUNNING, run: { stopping: false, identity: 'run-1' } }, async () => {
      // Not reopened by It, the turn is said in the same look, with no Stop
      Object.assign(PAGE, { run: null })
      await shown()
      expect([working(), stops().length]).toEqual(['Claude Code is working', 0])
      await act(async () => root.unmount())
      host.remove()
      Object.assign(PAGE, { run: { stopping: false, identity: 'run-1' } })
      await shown()
      expect(working()).toContain('Working')
      expect(working()).not.toContain('Claude Code is working')
      expect(stops().length).toBe(1)
    })
  })
})

test.each([undefined, 'retained', 'current'] as const)('the page uses only arguments supported by %s functions', async (state) => {
  functions = state
  await shown()
  expect(pageQueries.at(-1)).toEqual(state === 'current' ? { slug: 'plan', history: false } : { slug: 'plan' })
})

describe('the other pages that need the person, in a page’s bar', () => {
  const call = (slug: string, at: number, workspace: string | null = null) => ({
    id: `call-${slug}`,
    sentence: `The sentence of ${slug}.`,
    at,
    framed: true,
    name: slug,
    page: { slug, title: slug },
    workspace,
  })
  const others = () => host.querySelector<HTMLButtonElement>('.page-nav .need-others')
  async function withCalls(calls: unknown[], who: 'owner' | 'screen' = 'owner') {
    const { learnTakes } = await import('./lib')
    learnTakes([TAKES.attention])
    openCalls = calls
    role = who
    await shown(who === 'owner')
  }
  afterEach(() => {
    openCalls = undefined
    role = undefined
    history.replaceState(null, '', '/')
  })

  test('are counted before the bar’s own buttons, and the count leads to the one that has waited longest', async () => {
    await withCalls([call('later', NOW - 1000), call('first', NOW - 9000, 'wkey0000')])
    expect(others()!.getAttribute('aria-label')).toBe('2 need you')
    expect(others()!.nextElementSibling!.className).toBe('page-nav-actions')
    await act(async () => others()!.click())
    expect(location.pathname).toBe('/w/wkey0000')
  })

  test('are counted as more on a page that has a call itself, which is not counted', async () => {
    await withCalls([call('plan', NOW - 9000), call('other', NOW - 1000)])
    expect(others()!.getAttribute('aria-label')).toBe('1 more needs you')
    await act(async () => others()!.click())
    expect(location.pathname).toBe('/p/other')
  })

  test('count the call of the workspace that shows this page, which the page does not show, and lead to the workspace', async () => {
    await withCalls([call('plan', NOW - 9000, 'wkey0000')])
    expect(others()!.getAttribute('aria-label')).toBe('1 needs you')
    await act(async () => others()!.click())
    expect(location.pathname).toBe('/w/wkey0000')
  })

  test('are not said where this page alone needs the person, or to a screen', async () => {
    await withCalls([call('plan', NOW)])
    expect(others()).toBeNull()
    act(() => root.unmount())
    host.remove()
    await withCalls([call('other', NOW)], 'screen')
    expect(others()).toBeNull()
  })
})

describe('the call of the workspace that shows this page', () => {
  const OVER = { id: 'call-over', sentence: 'Which week suits you?', at: NOW - 60_000, framed: true }
  const OWN = { id: 'call-own', sentence: 'Is the plan right?', at: NOW - 60_000, framed: false }
  const calls = () =>
    [...host.querySelectorAll('.page-call')].map((c) => [c.querySelector('.call-sentence')?.textContent, c.querySelector('.call-elsewhere')?.textContent])
  const aloud = () => host.querySelector('main > .sr-only[role="status"]')!.textContent
  const locked = { display: { id: 'display-1', epoch: 0, lockedTo: { id: 'page-1', slug: 'plan', title: 'Plan' } } }
  afterEach(() => {
    delete (PAGE as Record<string, unknown>).workspaceCall
    delete (PAGE as Record<string, unknown>).call
  })

  test('is said under the bar of a screen, as its card says it, with where it is answered, and is neither shown whole nor put away there', async () => {
    Object.assign(PAGE, { workspaceCall: OVER })
    await shown(false)
    expect(calls()).toEqual([['Which week suits you?', 'This screen shows the question. A browser paired as yours answers it.']])
    expect(aloud()).toBe('Needs you. Which week suits you?')
    expect(host.querySelector('.page-call iframe, .page-call button')).toBeNull()
  })

  test('answered or put away with the keyboard in it, the page’s own hands the keyboard to the button that opens the box to its agent, as a sentence that was kept does', async () => {
    Object.assign(PAGE, { call: OWN })
    await shown()
    await sentenceSeen()
    const talk = host.querySelector('.talk-btn')
    host.querySelector<HTMLElement>('.page-call')!.focus()
    Object.assign(PAGE, { call: null })
    await drawnAgain()
    expect([host.querySelector('.page-call'), document.activeElement === talk]).toEqual([null, true])
    const away = host.querySelector<HTMLButtonElement>('.call-seen button')!
    away.focus()
    await act(async () => away.click())
    expect([host.querySelector('.call-seen'), document.activeElement === talk]).toEqual([null, true])
  })

  test('is said so on a screen though it is its sentence alone, and beside the page’s own', async () => {
    Object.assign(PAGE, { workspaceCall: { ...OVER, framed: false }, call: OWN })
    await shown(false)
    expect(calls()).toEqual([
      ['Which week suits you?', 'This screen shows the question. A browser paired as yours answers it.'],
      ['Is the plan right?', undefined],
    ])
    expect(aloud()).toBe('Needs you. Which week suits you? Is the plan right?')
  })

  test('is said on a display of the owner’s that is locked to the page, with what lets them answer, and not ended by being there', async () => {
    Object.assign(PAGE, { workspaceCall: { ...OVER, framed: false } })
    changed.length = 0
    await shown(true, locked)
    expect(calls()).toEqual([['Which week suits you?', 'This display is locked to this page. Unlock it to answer, or answer in another browser of yours.']])
    expect(changed.filter((c) => c.name === 'attention:seen')).toEqual([])
  })

  test('is not said over the page in the owner’s own browser, whose bar leads to the workspace', async () => {
    Object.assign(PAGE, { workspaceCall: OVER })
    await shown(true)
    expect(calls()).toEqual([])
    expect(aloud()).toBe('')
  })
})

describe('the workspace that shows this page, over the page at its own address', () => {
  const face = { name: 'A week in Lisbon', face: true }
  const age = () => [...host.querySelectorAll('.page-nav-meta-part')].at(-1)!.textContent
  afterEach(() => {
    for (const more of ['shownBy', 'said', 'updatedAt']) delete (PAGE as Record<string, unknown>)[more]
  })

  test('is said to be archived, under the name the page had, with nothing to bring it back by', async () => {
    Object.assign(PAGE, { shownBy: { updatedAt: NOW - 60_000, archived: false } })
    await shown(false, face)
    expect(host.querySelector('.page-view > .notice')).toBeNull()
    Object.assign(PAGE, { shownBy: { updatedAt: NOW - 60_000, archived: true } })
    act(() => root.unmount())
    host.remove()
    await shown(false, face)
    expect(host.querySelector('.page-view > .notice')?.textContent).toBe('This page is archived.')
    expect(host.querySelector('.page-view > .notice button')).toBeNull()
    expect([host.querySelector('.page-nav-title')?.textContent, document.title]).toEqual(['A week in Lisbon', 'A week in Lisbon · It'])
  })

  test('has it as new as itself, and any page is as new as the last words of its agent', async () => {
    Object.assign(PAGE, { shownBy: { updatedAt: NOW - 2 * 60_000, archived: false } })
    Object.assign(PAGE, { updatedAt: NOW - 23 * 60_000 })
    await shown(false, face)
    expect(age()).toBe('2 min ago')
    act(() => root.unmount())
    host.remove()
    Object.assign(PAGE, { shownBy: null, said: { text: 'The boat leaves at ten.', at: NOW - 5 * 60_000 } })
    await shown(true)
    expect(age()).toBe('5 min ago')
  })

  test('gives the page its name to ask for the microphone and the camera by', async () => {
    await shown(false, face)
    expect(mounted.title).toBe('A week in Lisbon')
    act(() => root.unmount())
    host.remove()
    await shown(true)
    expect(mounted.title).toBe(PAGE.title)
  })
})

describe('how the agent of the workspace that shows this page stands', () => {
  const FACTS = {
    start: 'handed_off',
    startStopped: false,
    bound: true,
    via: null,
    run: null,
    turn: null,
    ended: { at: NOW - 60_000, outcome: 'failed', failure: 'exited' },
    stoppedAt: null,
    machine: { seenAt: NOW, off: false, revoked: false },
    heard: true,
    woke: null,
  }
  const STANDS = {
    harness: 'claude-code',
    via: null,
    facts: FACTS,
    milestones: { asked: 1, claimed: 1, began: 1, bound: 1, heard: 1, ended: { at: NOW - 60_000, outcome: 'failed', failure: 'exited', code: 1 } },
  }
  const OVER = { id: 'call-over', sentence: 'Which week suits you?', at: NOW - 60_000, framed: true }
  const tone = () => host.querySelector<HTMLElement>('.page-nav-said .status')?.dataset.tone
  beforeEach(() => {
    recent = []
  })
  afterEach(() => {
    delete (PAGE as Record<string, unknown>).workspaceStands
    delete (PAGE as Record<string, unknown>).workspaceCall
  })

  test('is said in the bar of a screen in the words of its card, in red where it failed, beside a call too', async () => {
    Object.assign(PAGE, { workspaceStands: STANDS })
    await shown(false)
    expect([allSaid(), tone()]).toEqual([['Stopped with an error'], 'bad'])
    Object.assign(PAGE, { workspaceCall: OVER })
    await drawnAgain(false)
    expect(allSaid()).toEqual(['Stopped with an error'])
    // What else a card says is left to the call where there is one, as on the card
    Object.assign(PAGE, { workspaceStands: { ...STANDS, facts: { ...FACTS, ended: null, stoppedAt: NOW - 1000 } } })
    await drawnAgain(false)
    expect(allSaid()).toEqual([])
    delete (PAGE as Record<string, unknown>).workspaceCall
    await drawnAgain(false)
    expect([allSaid(), tone()]).toEqual([['Stopped'], undefined])
  })

  test('is said on a display of the owner’s that is locked to the page, and is not where the seat of the workspace says it', async () => {
    Object.assign(PAGE, { workspaceStands: STANDS })
    await shown(true, { display: { id: 'display-1', epoch: 0, lockedTo: { id: 'page-1', slug: 'plan', title: 'Plan' } } })
    expect(allSaid()).toEqual(['Stopped with an error'])
    await act(async () => root.unmount())
    host.remove()
    await shown(true)
    expect(allSaid()).toEqual([])
  })

  test('gives way to what became of something done here, and is nothing where the agent finished', async () => {
    Object.assign(PAGE, { workspaceStands: STANDS })
    recent = [{ at: NOW - 5000, delivery: 'handed_off', outcome: 'succeeded' }]
    await shown(false)
    expect(allSaid()).toEqual(['Done'])
    recent = []
    Object.assign(PAGE, { workspaceStands: { ...STANDS, facts: { ...FACTS, ended: { at: NOW - 60_000, outcome: 'ok', failure: null } } } })
    await drawnAgain(false)
    expect(allSaid()).toEqual([])
  })
})

test('while It is asked what the page is, the bar is there with the way back and the page’s name as the grid has it', async () => {
  pageAnswered = false
  try {
    history.replaceState(null, '', '/p/plan')
    await shown(true, { name: 'Plan, as the grid has it' })
    expect(host.querySelector('.page-nav .page-nav-title')?.textContent).toBe('Plan, as the grid has it')
    expect(host.querySelector('main.page-view')?.getAttribute('aria-busy')).toBe('true')
    await act(async () => host.querySelector<HTMLButtonElement>('.page-nav .back-btn')!.click())
    expect(location.pathname).toBe('/')
  } finally {
    pageAnswered = true
  }
})

test('a page goes by the name its card has in the bar and the tab too, on a screen and on a display locked to it', async () => {
  const names = () => [host.querySelector('.page-nav .page-nav-title')?.textContent, document.title]
  await shown(false, { name: 'Plan a week in Lisbon' })
  expect(names()).toEqual(['Plan a week in Lisbon', 'Plan a week in Lisbon · It'])
  await act(async () => root.unmount())
  host.remove()
  // Locked, the display is told the name with the lock, though its page has no card of its own in the owner's browser
  const lockedTo = { id: 'page-1', slug: 'plan', title: 'Plan a week in Porto' }
  await shown(true, { display: { id: 'display-1', epoch: 0, lockedTo } })
  expect(names()).toEqual(['Plan a week in Porto', 'Plan a week in Porto · It'])
  await act(async () => root.unmount())
  host.remove()
  // Until its name in the grid is known, the page's own title stands for it
  await shown()
  expect(names()).toEqual([PAGE.title, `${PAGE.title} · It`])
})

test('opened while It cannot be reached, a page says so in the place of the page, at once where that has gone on for a while, until It is back', async () => {
  pageAnswered = false
  const words = () => host.querySelector('.page-frame-unavailable')?.textContent ?? null
  const SAID = 'Can’t reach It. This page opens when It is back.'
  vi.useFakeTimers()
  try {
    await shown()
    await connection(false)
    await pass(3000)
    expect(words()).toBeNull()
    await pass(2500)
    expect(words()).toBe(SAID)
    await connection(true)
    expect(words()).toBeNull()
    await act(async () => root.unmount())
    host.remove()
    connected = false
    tries = 5
    await shown()
    expect(words()).toBe(SAID)
  } finally {
    vi.useRealTimers()
    pageAnswered = true
    tries = 0
  }
})

describe('Escape on a page', () => {
  const pressed = () => act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  afterEach(() => history.replaceState(null, '', '/'))

  test('closes the notifications where they are open and stays on the page, and goes back to the pages only when nothing is open over it', async () => {
    history.replaceState(null, '', '/p/plan')
    await shown()
    await act(async () => host.querySelector<HTMLButtonElement>('.notif-btn')!.click())
    expect(host.querySelector('.notif-panel')).not.toBeNull()
    await pressed()
    expect(host.querySelector('.notif-panel')).toBeNull()
    expect(location.pathname).toBe('/p/plan')
    await pressed()
    expect(location.pathname).toBe('/')
  })

  test('is Not now where It asks for the microphone or the camera in the bar, and stays on the page, on a display locked to it too', async () => {
    history.replaceState(null, '', '/p/plan')
    await shown(true, { display: { id: 'd1', epoch: 1, lockedTo: { id: 'page-1', slug: 'plan', title: 'Plan' } } })
    const { askPerson, currentQuestion } = await import('./media')
    const ask = () => askPerson({ page: 'page-1', title: 'Plan', agent: null, machine: null, kinds: ['mic'] })
    let asked = ask()
    await pressed()
    expect(await asked.answer).toBe(false)
    expect(currentQuestion()).toBeNull()
    expect(location.pathname).toBe('/p/plan')
    await act(async () => root.unmount())
    host.remove()
    await shown()
    asked = ask()
    await pressed()
    expect(await asked.answer).toBe(false)
    expect(location.pathname).toBe('/p/plan')
    await pressed()
    expect(location.pathname).toBe('/')
  })
})

describe('fullscreen from the bar', () => {
  /** The browser's fullscreen, stood in for, since the stand-in browser has none: what it was asked, and what it has fullscreen. */
  const browser = { element: null as Element | null, enabled: true, asked: [] as string[] }
  const changed = () => act(async () => void document.dispatchEvent(new Event('fullscreenchange')))
  /** The bar's fullscreen button, by what it says it will do. */
  const fullscreenButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Fullscreen"], button[aria-label="Leave fullscreen"]')
  const pressed = () => act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  beforeEach(() => {
    Object.assign(browser, { element: null, enabled: true, asked: [] })
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => browser.enabled })
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => browser.element })
    document.documentElement.requestFullscreen = async () => {
      browser.asked.push('enter')
      browser.element = document.documentElement
      document.dispatchEvent(new Event('fullscreenchange'))
    }
    document.exitFullscreen = async () => {
      browser.asked.push('leave')
      browser.element = null
      document.dispatchEvent(new Event('fullscreenchange'))
    }
  })
  afterEach(async () => {
    browser.element = null
    await changed()
    for (const name of ['fullscreenEnabled', 'fullscreenElement', 'exitFullscreen']) delete (document as unknown as Record<string, unknown>)[name]
    delete (document.documentElement as unknown as Record<string, unknown>).requestFullscreen
    history.replaceState(null, '', '/')
  })

  test('makes It fullscreen and leaves it again, and says which it will do', async () => {
    await shown()
    const button = fullscreenButton()!
    expect(button.getAttribute('aria-label')).toBe('Fullscreen')
    // Beside the bar's other controls
    expect(button.parentElement!.className).toBe('page-nav-actions')
    await act(async () => button.click())
    expect(browser.asked).toEqual(['enter'])
    expect(fullscreenButton()!.getAttribute('aria-label')).toBe('Leave fullscreen')
    await act(async () => fullscreenButton()!.click())
    expect(browser.asked).toEqual(['enter', 'leave'])
    expect(fullscreenButton()!.getAttribute('aria-label')).toBe('Fullscreen')
  })

  test('says that It is fullscreen however it became so, and that it is not once the browser has left it', async () => {
    await shown()
    browser.element = document.documentElement
    await changed()
    expect(fullscreenButton()!.getAttribute('aria-label')).toBe('Leave fullscreen')
    // The browser makes the page's frame fullscreen above It by itself, as a film's own controls can: the site leaves
    // that at once, the browser going back to It's fullscreen beneath, which the button still says
    document.exitFullscreen = async () => {
      browser.asked.push('leave')
      browser.element = document.documentElement
      document.dispatchEvent(new Event('fullscreenchange'))
    }
    browser.element = document.createElement('iframe')
    await changed()
    expect(browser.asked).toContain('leave')
    expect(browser.element).toBe(document.documentElement)
    expect(fullscreenButton()!.getAttribute('aria-label')).toBe('Leave fullscreen')
    browser.element = null
    await changed()
    expect(fullscreenButton()!.getAttribute('aria-label')).toBe('Fullscreen')
  })

  test('is not there where the browser has no fullscreen, as on an iPhone', async () => {
    browser.enabled = false
    await shown()
    expect(fullscreenButton()).toBeNull()
    // Nor where the browser has no way to ask for it
    browser.enabled = true
    delete (document.documentElement as unknown as Record<string, unknown>).requestFullscreen
    await drawnAgain()
    expect(fullscreenButton()).toBeNull()
  })

  test('the Escape that leaves fullscreen stays on the page, whether the site hears it before fullscreen is left or just after', async () => {
    history.replaceState(null, '', '/p/plan')
    await shown()
    await act(async () => fullscreenButton()!.click())
    await pressed()
    expect(location.pathname).toBe('/p/plan')
    browser.element = null
    await changed()
    await pressed()
    expect(location.pathname).toBe('/p/plan')
    // A moment later Escape goes back, as it does outside fullscreen
    await act(async () => new Promise<void>((r) => setTimeout(r, 600)))
    await pressed()
    expect(location.pathname).toBe('/')
  })
})

test('a refused pre-upgrade request stays visible after reopening without being sent again', async () => {
  const outbox = await shown()
  const key = 'it.outbox.user-1.page-1.legacy-request'
  const message = 'This tab still has the site of an older It. Reload it, and check what your agent received before you do this again.'
  localStorage.setItem(key, JSON.stringify({ user: 'user-1', artifactId: 'page-1', envelope: envelope('legacy-request'), at: NOW - 60_000 }))
  const mutation = vi.fn(async () => {
    throw new ConvexError({ code: 'conflict', message })
  })
  const backend = { mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never
  await act(async () => outbox.drain(backend, 'user-1'))
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(message)
  expect(outbox.unsent('user-1', 'page-1')).toBe(0)
  await act(async () => root.unmount())
  host.remove()
  await shown()
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(message)
  await act(async () => outbox.drain(backend, 'user-1'))
  expect(mutation).toHaveBeenCalledTimes(1)
  await act(async () => {
    vi.mocked(Date.now).mockReturnValue(NOW + 7 * 86400_000)
    await outbox.drain(backend, 'user-1')
  })
  expect(localStorage.getItem(key)).toBeNull()
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

describe('what the page’s bar says of clicks that were refused', () => {
  test('clicks that came too fast and were not sent are said in the bar with how many, and the bar stops saying it after a while', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const outbox = await shown()
    expect(allSaid()).toEqual(['Done'])
    await act(async () => {
      for (let i = 0; i < 3; i++) outbox.noteRefused('user-1', 'page-1', 'fast')
    })
    expect(allSaid()).toEqual(['3 clicks on this page came faster than It can take them, and were not sent.', 'Done'])
    expect(host.querySelector('.page-request-refused')?.getAttribute('role')).toBe('alert')
    // Another refused for its own reason is said with that reason
    await act(async () => outbox.noteRefused('user-1', 'page-1', 'Too many actions on this page are waiting for its agent.'))
    expect(allSaid()[0]).toBe(
      '3 clicks on this page came faster than It can take them, and were not sent. 1 more was not sent: Too many actions on this page are waiting for its agent.',
    )
    // Nothing of another page's
    await act(async () => outbox.noteRefused('user-1', 'page-2', 'fast'))
    expect(allSaid()[0]).toMatch(/^3 clicks/)
    await pass(31_000)
    expect(allSaid()).toEqual(['Done'])
  })

  test.each([
    [{ fast: 1, other: 0, why: null }, 'A click on this page came faster than It can take it, and was not sent.'],
    [{ fast: 0, other: 1, why: 'invalid' }, 'A click on this page was not sent: invalid'],
    [{ fast: 0, other: 2, why: 'invalid' }, '2 clicks on this page were not sent: invalid'],
  ])('what is said of %o', async (refused, words) => {
    const { refusedSaid } = await import('./pages')
    expect(refusedSaid(refused)).toBe(words)
  })
})

describe('a page that is published again while it is on the screen', () => {
  afterEach(() => void Object.assign(PAGE, { version: 1 }))
  test('its showings are told of the new version, and are not made anew for it, forwards or back', async () => {
    mounted.made = 0
    await shown()
    expect([mounted.made, mounted.version]).toEqual([1, 1])
    Object.assign(PAGE, { version: 2 })
    await drawnAgain()
    expect([mounted.made, mounted.version]).toEqual([1, 2])
    // An earlier version put back is said in the same way: what is done about it is the showings' own business
    Object.assign(PAGE, { version: 1 })
    await drawnAgain()
    expect([mounted.made, mounted.version]).toEqual([1, 1])
  })
})

describe('how near It is to the most pages it keeps', () => {
  /** What is said for so many pages, on Pages or in another view, or null where nothing is. */
  const said = async (count: number | undefined, onPages: boolean) => {
    const { PagesKept } = await import('./pages')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(PagesKept, { count, onPages })))
    const text = host.querySelector('.notice')?.textContent ?? null
    await act(async () => root.unmount())
    host.remove()
    return text
  }

  test('is said on Pages once it comes near, and once it is there, in every view, with what to do', async () => {
    expect(await said(undefined, true)).toBeNull()
    expect(await said(449, true)).toBeNull()
    expect(await said(463, true)).toBe(
      'It holds 463 of the 500 pages it keeps. Once it holds 500, an agent can make no new one until you delete some, from a card’s menu.',
    )
    expect(await said(463, false)).toBeNull()
    const full =
      'It holds 500 pages, the most it keeps, so an agent can make no new one, and one you start now cannot make its page. Delete pages you no longer need, from a card’s menu on Pages, to make room.'
    expect(await said(500, true)).toBe(full)
    expect(await said(500, false)).toBe(full)
    // The test's own afterEach unmounts what it drew: something is left for it
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
})

describe('the page’s More, at the end of its bar', () => {
  const more = () => host.querySelector<HTMLButtonElement>('.page-nav [aria-label="More"]')
  const rows = () => [...host.querySelectorAll('.ws-menu [role="menuitem"]')].map((b) => b.querySelector('span')!.textContent)
  const choose = (words: string) =>
    act(async () => [...host.querySelectorAll<HTMLButtonElement>('.ws-menu [role="menuitem"]')].find((b) => b.textContent?.startsWith(words))!.click())
  beforeEach(() => {
    changed.length = 0
    history.replaceState(null, '', '/p/plan')
  })

  test('pins the page, and deletes it once the person has said so, as its card does, and goes back to Pages', async () => {
    await shown()
    await act(async () => more()!.click())
    expect(rows()).toContain('Pin')
    await choose('Pin')
    expect(changed).toEqual([{ name: 'artifacts:organize', args: { artifactId: PAGE.id, pinned: true } }])
    await act(async () => more()!.click())
    await choose('Delete')
    // Asked first, in the words its card asks it in, and left as it is where the answer is no
    const box = () => document.querySelector('.modal-panel.asking')
    expect(box()!.textContent).toContain(`Delete “${PAGE.title}”?`)
    await act(async () => [...box()!.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!.click())
    expect(changed).toHaveLength(1)
    expect(location.pathname).toBe('/p/plan')
    await act(async () => more()!.click())
    await choose('Delete')
    // While It cannot be reached the page is neither deleted nor left, and the question is there to be answered again
    connected = false
    await act(async () => box()!.querySelector<HTMLButtonElement>('.danger')!.click())
    expect(box()!.querySelector('[role="alert"]')!.textContent).toBe('Can’t reach It, so nothing was deleted. Try again when It is back.')
    expect([location.pathname, changed.length]).toEqual(['/p/plan', 1])
    connected = true
    await act(async () => box()!.querySelector<HTMLButtonElement>('.danger')!.click())
    await tick()
    expect(changed.at(-1)).toEqual({ name: 'artifacts:remove', args: { artifactId: PAGE.id } })
    expect(location.pathname).toBe('/')
  })

  test('offers neither for the page a workspace shows, which is pinned and archived with it: the list of pages says that it is one, and the page itself does not', async () => {
    await shown(true, { face: true })
    await act(async () => more()!.click())
    expect(rows()).not.toContain('Pin')
    expect(rows()).not.toContain('Delete')
  })

  test('offers a paired screen neither', async () => {
    await shown(false)
    await act(async () => more()!.click())
    expect(rows()).not.toContain('Pin')
    expect(rows()).not.toContain('Delete')
  })

  test('a slash opens the box to type to its agent in, as over a workspace', async () => {
    await shown()
    expect(host.querySelector('.page-talk--open')).toBeNull()
    const slash = () => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })))
    // Not under More while it is open, which has the keyboard
    await act(async () => more()!.click())
    await slash()
    expect([host.querySelector('.ws-menu') !== null, host.querySelector('.page-talk--open')]).toEqual([true, null])
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await slash()
    expect(host.querySelector('.page-talk--open')).not.toBeNull()
    // Open already, with the keyboard elsewhere, it gets the keyboard, and where that is in it the slash is typed
    const box = host.querySelector<HTMLTextAreaElement>('.page-talk--open textarea')!
    await act(async () => box.blur())
    await slash()
    expect(document.activeElement).toBe(box)
    const typed = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })
    await act(async () => void box.dispatchEvent(typed))
    expect(typed.defaultPrevented).toBe(false)
  })
})
