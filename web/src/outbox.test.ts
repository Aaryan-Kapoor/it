// The site's outbox: a click is kept in this browser only while nobody knows what became of it.
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, type Mock, test, vi } from 'vitest'
import { type ByteStore, kept as bytesKept, inMemory, keepBytesIn } from './kept'
import { api, forgetAll, keepFor, learnClock, learnTakes, letGoElsewhere, readClocks } from './lib'
import {
  dismissMessage,
  drain,
  dropOld,
  givenUpFor,
  IN_FRONT_MS,
  message,
  noteLost,
  onItsWay,
  onItsWayUntil,
  outboxBelongsTo,
  outcomeOf,
  pagesOpen,
  pendingMessages,
  readyForClicks,
  recoverLeftovers,
  refusedLately,
  type Sent,
  seenGivenUp,
  submit,
  unsaved,
  unsent,
  watchOutbox,
} from './outbox'

// The token this browser holds now, as the site's own record of its session gives it
const held = vi.hoisted(() => ({ token: null as string | null }))
vi.mock('./session', async (actual) => ({ ...(await actual<typeof import('./session')>()), heldToken: () => held.token }))

const envelope = (id: string, over: Partial<Sent> = {}): Sent => ({ v: 1, clientActionId: id, name: 'approve', payload: '{"n":1}', contentVersion: 1, ...over })
const refuse = (code: string, extra: Record<string, unknown> = {}) => new ConvexError({ code, message: code, ...extra })
/** A stand-in for the connection to the backend: each call is answered by the next thing in `answers`. */
function backend(answers: (unknown | Error | 'never')[]) {
  const calls: { artifactId: string; envelope: Sent }[] = []
  const mutation = vi.fn((_fn: unknown, args: { artifactId: string; envelope: Sent }) => {
    if (getFunctionName(_fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
    calls.push(args)
    const next = answers.shift()
    if (next === 'never') return new Promise(() => {})
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next ?? { actionId: 'a1' })
  })
  return { client: { mutation, connectionState: () => ({ isWebSocketConnected: connected }) } as never, calls }
}
/** A stand-in for the backend that answers each click by its id: with what `answers` holds for it, or as accepted. */
function byId(answers: Record<string, unknown | Error>) {
  const mutation = vi.fn((_fn: unknown, args: { envelope: Sent }) => {
    if (getFunctionName(_fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
    const next = answers[args.envelope.clientActionId]
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next ?? { actionId: 'a1' })
  })
  return { mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never
}
/**
 * A page sends a click and has gone before It answers, which It refuses for now: the click is
 * kept here, as that sending, to be sent later. It is refused for now while the outbox at once
 * tries again what it keeps, and that try is let finish, so that the test's own sending is the next.
 */
async function leftBehind(id: string, page = 'page1') {
  const busy = {
    mutation: vi.fn((fn: unknown) =>
      getFunctionName(fn as never) === 'actions:replayGrant' ? Promise.resolve({ until: Date.now() + 6 * 86400_000 }) : Promise.reject(refuse('unavailable')),
    ),
    connectionState: () => ({ isWebSocketConnected: true }),
  } as never
  await expect(submit(busy, 'alice', page, envelope(id), () => false)).rejects.toBeInstanceOf(ConvexError)
  await new Promise((resolve) => setTimeout(resolve, 50))
}
let connected = true
const keep = (user: string, id: string, at = Date.now() - 60_000, artifactId = 'page1') =>
  localStorage.setItem(`it.outbox.${user}.${artifactId}.${id}`, JSON.stringify({ user, artifactId, envelope: envelope(id), at }))
// A heartbeat's round trip that ended now, `ms` long by the clock that only goes forward and `wall` long by the browser's own
const trip = (ms: number, wall = ms) => ({
  sent: { mono: performance.now() - ms, wall: Date.now() - wall },
  back: { mono: performance.now(), wall: Date.now() },
})
const stored = () => Object.keys(localStorage).filter((k) => k.startsWith('it.outbox.'))

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  connected = true
  outboxBelongsTo(null)
  outboxBelongsTo('alice')
})

describe('the outbox', () => {
  test('a click too old to send is dropped when the site starts, whoever it was kept for and whoever is paired here now', async () => {
    const WEEK = 7 * 86_400_000
    outboxBelongsTo(null)
    keep('alice', 'click-old-0001', Date.now() - WEEK - 60_000)
    keep('alice', 'click-new-0001', Date.now() - WEEK + 60_000)
    // Kept for people who are not paired here, and may never be again
    keep('bob', 'click-old-0002', Date.now() - 30 * 86_400_000)
    keep('bob', 'click-new-0002')
    // And one that cannot be read at all
    localStorage.setItem('it.outbox.carol.page1.click-0003', '{not json')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    dropOld()
    expect(stored().sort()).toEqual(['it.outbox.alice.page1.click-new-0001', 'it.outbox.bob.page1.click-new-0002'])
    // Nothing else the browser keeps is touched
    expect(localStorage.getItem('it.display')).toBe('a-display-key-000001')
    vi.restoreAllMocks()
  })

  test('what the backend fails at for a moment goes once more by itself, before the page or the person is told, and what was done after it goes after it', async () => {
    const busy = () => new Error('[CONVEX M(actions:submit)] [Request ID: 0123] Server Error')
    vi.useFakeTimers()
    try {
      const b = backend([busy(), { actionId: 'a1' }, { actionId: 'a2' }])
      const first = submit(b.client, 'alice', 'page1', envelope('click-0001'))
      await vi.advanceTimersByTimeAsync(500)
      const second = submit(b.client, 'alice', 'page1', envelope('click-0002'))
      await vi.advanceTimersByTimeAsync(400)
      expect([b.calls.length, refusedLately('alice', 'page1')]).toEqual([1, null])
      await vi.advanceTimersByTimeAsync(3000)
      expect(await Promise.all([first, second])).toEqual([{ actionId: 'a1' }, { actionId: 'a2' }])
      expect(b.calls.map((c) => c.envelope.clientActionId)).toEqual(['click-0001', 'click-0001', 'click-0002'])
      expect([refusedLately('alice', 'page1'), stored()]).toEqual([null, []])
      // Still so the second time, the page is told, and nothing is sent behind its back after that
      const lasting = backend([busy(), busy()])
      const told = submit(lasting.client, 'alice', 'page1', envelope('click-0003')).catch((err: Error) => err.message)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await told).toContain('Server Error')
      expect([lasting.calls.length, refusedLately('alice', 'page1')?.other, stored()]).toEqual([2, 1, []])
      // What was typed says nothing of it meanwhile either
      const typed = backend([busy(), { actionId: 'a4' }])
      const sent = message(typed.client, 'alice', 'page1', 'typed-0001', 'Make it blue')
      await vi.advanceTimersByTimeAsync(500)
      expect(pendingMessages('alice', 'page1').map((m) => [m.sending, m.notYet])).toEqual([[true, undefined]])
      await vi.advanceTimersByTimeAsync(2000)
      expect(await sent).toEqual({ actionId: 'a4' })
    } finally {
      vi.useRealTimers()
    }
  })

  test('a click that is accepted leaves nothing behind', async () => {
    const b = backend([{ actionId: 'a1' }])
    expect(await submit(b.client, 'alice', 'page1', envelope('click-0001'))).toEqual({ actionId: 'a1' })
    expect(stored()).toEqual([])
    expect(b.calls[0]).toMatchObject({ artifactId: 'page1', envelope: { clientActionId: 'click-0001' } })
  })

  test('a click is said to be on its way while it is being sent and while it is kept here to be sent, by the id its page gave it, and not once it is accepted', async () => {
    const answer: { done?: () => void } = {}
    // A backend that answers the click only when the test says
    const slow = {
      mutation: (fn: unknown) =>
        getFunctionName(fn as never) === 'actions:replayGrant'
          ? Promise.resolve({ until: Date.now() + 6 * 86400_000 })
          : new Promise((resolve) => {
              answer.done = () => resolve({ actionId: 'a1' })
            }),
      connectionState: () => ({ isWebSocketConnected: true }),
    } as never
    const sent = submit(slow, 'alice', 'page1', envelope('click-0090'))
    await new Promise((r) => setTimeout(r, 10))
    expect(onItsWay('alice', 'page1', 'click-0090')).toBe(true)
    expect(onItsWay('alice', 'page1', 'click-0091')).toBe(false)
    expect(onItsWay('alice', 'page2', 'click-0090')).toBe(false)
    answer.done?.()
    await sent
    expect(onItsWay('alice', 'page1', 'click-0090')).toBe(false)
    // One kept here from before, to be sent when it can be
    keep('alice', 'click-0092')
    expect(onItsWay('alice', 'page1', 'click-0092')).toBe(true)
  })

  test('a click a page of this tab sent, kept here and sent later, is remembered by how it ended: accepted, as the action It made of it, or refused for good, with why', async () => {
    await leftBehind('click-0095')
    await leftBehind('click-0096', 'page3')
    expect(outcomeOf('alice', 'page1', 'click-0095')).toBeUndefined()
    await drain(byId({ 'click-0095': { actionId: 'a95' }, 'click-0096': refuse('invalid') }), 'alice')
    expect(outcomeOf('alice', 'page1', 'click-0095')).toEqual({ actionId: 'a95' })
    expect(outcomeOf('alice', 'page3', 'click-0096')).toEqual({ refused: 'invalid' })
    expect(outcomeOf('alice', 'page2', 'click-0095')).toBeUndefined()
    // And nothing is said of a click kept here that no page of this tab sent, such as one from before the site was opened
    keep('alice', 'click-0094')
    await drain(byId({ 'click-0094': { actionId: 'a94' } }), 'alice')
    expect(outcomeOf('alice', 'page1', 'click-0094')).toBeUndefined()
  })

  test('how a sending of a click ended is not said of a later sending under the same id, nor once the pairing it was made under is let go of', async () => {
    await leftBehind('click-0098')
    await drain(byId({ 'click-0098': { actionId: 'a98' } }), 'alice')
    expect(outcomeOf('alice', 'page1', 'click-0098')).toEqual({ actionId: 'a98' })
    // Sent again under the same id: what became of the first sending is not what becomes of this one
    const again = submit(byId({ 'click-0098': { actionId: 'a98-b' } }), 'alice', 'page1', envelope('click-0098'))
    expect(outcomeOf('alice', 'page1', 'click-0098')).toBeUndefined()
    await again
    expect(outcomeOf('alice', 'page1', 'click-0098')).toBeUndefined()
    // And what became of a click is forgotten with the pairing it was sent under
    await leftBehind('click-0099')
    await drain(byId({ 'click-0099': { actionId: 'a99' } }), 'alice')
    expect(outcomeOf('alice', 'page1', 'click-0099')).toEqual({ actionId: 'a99' })
    try {
      forgetAll('alice')
      expect(outcomeOf('alice', 'page1', 'click-0099')).toBeUndefined()
    } finally {
      // Paired for her again, as every other test here begins
      keepFor('alice')
      outboxBelongsTo('alice')
    }
  })

  test('a sending of what was kept before that ends after a new sending under the same id began does not say what became of the new one', async () => {
    keep('alice', 'click-0100')
    // The click kept from before is being sent, and its answer is held
    let answerOld: (err: Error) => void = () => {}
    const calls: string[] = []
    const client = {
      connectionState: () => ({ isWebSocketConnected: true }),
      mutation: vi.fn((fn: unknown, args: { envelope: Sent }) => {
        if (getFunctionName(fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
        calls.push(args.envelope.clientActionId)
        if (calls.length === 1)
          return new Promise((_, reject) => {
            answerOld = reject
          })
        return Promise.reject(refuse('unavailable'))
      }),
    } as never
    const draining = drain(client, 'alice')
    await vi.waitFor(() => expect(calls).toEqual(['click-0100']))
    // A page sends a click under the same id meanwhile, which It refuses for now
    await expect(submit(client, 'alice', 'page1', envelope('click-0100'))).rejects.toBeInstanceOf(ConvexError)
    // Only now is the one from before refused for good: that is not what became of the new one
    answerOld(refuse('invalid'))
    await draining
    expect(outcomeOf('alice', 'page1', 'click-0100')).toBeUndefined()
  })

  test('a sending of what was kept before, whose lock is given only after a page began a new sending under the same id, does not say what became of the new one', async () => {
    keep('alice', 'click-0102')
    // The browser's locks, given a moment after they are asked for, one holder at a time
    const taken = new Set<string>()
    const later = {
      request: async (name: string, options: { ifAvailable?: boolean }, work: (lock: unknown) => Promise<unknown>) => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        if (taken.has(name)) {
          if (options.ifAvailable) return work(null)
          while (taken.has(name)) await new Promise((resolve) => setTimeout(resolve, 5))
        }
        taken.add(name)
        try {
          return await work({ name })
        } finally {
          taken.delete(name)
        }
      },
    }
    Object.defineProperty(navigator, 'locks', { configurable: true, value: later })
    try {
      // What was kept asks for the lock first, and a page sends the same id before it is given
      const b = backend([refuse('invalid'), refuse('unavailable')])
      const draining = drain(b.client, 'alice')
      const sent = submit(b.client, 'alice', 'page1', envelope('click-0102'))
      // The one kept from before is refused for good; the page's is refused for now, and it was told
      await expect(sent).rejects.toBeInstanceOf(ConvexError)
      await draining
      expect(b.calls.length).toBe(2)
      expect(outcomeOf('alice', 'page1', 'click-0102')).toBeUndefined()
    } finally {
      Reflect.deleteProperty(navigator, 'locks')
    }
  })

  test('what became of a kept click is forgotten when the browser is paired under another session, of the same person or another', async () => {
    await leftBehind('click-0101')
    await drain(byId({ 'click-0101': { actionId: 'a101' } }), 'alice')
    expect(outcomeOf('alice', 'page1', 'click-0101')).toEqual({ actionId: 'a101' })
    outboxBelongsTo('alice', 'session-2')
    expect(outcomeOf('alice', 'page1', 'click-0101')).toBeUndefined()
  })

  test('a kept click refused for good, and kept only so that the person is told, is not on its way', async () => {
    // Kept from before the upgrade, and refused as a conflict when it is sent: kept to say so, and never sent again
    keep('alice', 'click-0097')
    await drain(byId({ 'click-0097': refuse('conflict') }), 'alice')
    expect(stored()).toContain('it.outbox.alice.page1.click-0097')
    expect(onItsWay('alice', 'page1', 'click-0097')).toBe(false)
  })

  test('told to slow down, it waits and tries again, since the person did click', async () => {
    const b = backend([refuse('rate_limited', { retryAfterMs: 300 }), refuse('rate_limited', { retryAfterMs: 300 }), { actionId: 'a2' }])
    expect(await submit(b.client, 'alice', 'page1', envelope('click-0002'))).toEqual({ actionId: 'a2' })
    expect(b.calls.length).toBe(3)
    expect(stored()).toEqual([])
  })

  test('a click the page is told has failed is not kept to be sent later behind the person’s back', async () => {
    const full = backend(Array.from({ length: 10 }, () => refuse('limit', { retryAfterMs: 250 })))
    await expect(submit(full.client, 'alice', 'page1', envelope('click-0003'))).rejects.toBeInstanceOf(ConvexError)
    expect(full.calls.length).toBe(4)
    expect(stored()).toEqual([])
    const bad = backend([refuse('invalid')])
    await expect(submit(bad.client, 'alice', 'page1', envelope('click-0004'))).rejects.toBeInstanceOf(ConvexError)
    expect(stored()).toEqual([])
    // Told to wait a long time for its agent: not waited for at all
    const long = backend([refuse('limit', { retryAfterMs: 60_000 })])
    await expect(submit(long.client, 'alice', 'page1', envelope('click-0005'))).rejects.toBeInstanceOf(ConvexError)
    expect(long.calls.length).toBe(1)
  })

  test('told it came too fast, a click waits its turn as often as it is told to, and is sent', async () => {
    const slow = backend([...Array.from({ length: 8 }, () => refuse('rate_limited', { retryAfterMs: 250 })), { actionId: 'late' }])
    expect(await submit(slow.client, 'alice', 'page1', envelope('click-0050'))).toEqual({ actionId: 'late' })
    expect(slow.calls.length).toBe(9)
    expect(stored()).toEqual([])
  })

  test('clicks that come faster than It takes them are all sent, one at a time and in the order they were made, and not each sent again and again', async () => {
    // It takes three at once, and then one each 200 milliseconds
    let tokens = 3
    let filled = Date.now()
    const taken: string[] = []
    let refused = 0
    const mutation = vi.fn((fn: unknown, args: { envelope: Sent }) => {
      if (getFunctionName(fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
      tokens = Math.min(3, tokens + (Date.now() - filled) / 200)
      filled = Date.now()
      if (tokens < 1) {
        refused++
        return Promise.reject(refuse('rate_limited', { retryAfterMs: Math.ceil((1 - tokens) * 200) }))
      }
      tokens -= 1
      taken.push(args.envelope.clientActionId)
      return Promise.resolve({ actionId: args.envelope.clientActionId })
    })
    const client = { mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never
    const ids = Array.from({ length: 12 }, (_, i) => `click-01${String(i).padStart(2, '0')}`)
    const sent = []
    for (const id of ids) {
      sent.push(submit(client, 'alice', 'page1', envelope(id)))
      await new Promise((r) => setTimeout(r, 5))
    }
    expect((await Promise.all(sent)).map((r) => r.actionId)).toEqual(ids)
    expect(taken).toEqual(ids)
    // Each click that waited was refused about once, and not once for each other click that waited with it
    expect(refused).toBeLessThan(2 * ids.length)
    expect(stored()).toEqual([])
  })

  test('a click refused by the site’s own rules, before anything is kept, is said in its page’s bar too', async () => {
    await expect(submit(backend([]).client, 'alice', 'page-rules', envelope('short'))).rejects.toThrow()
    expect(refusedLately('alice', 'page-rules')).toMatchObject({ fast: 0, other: 1, why: 'That is not an action this page can send.' })
  })

  test('a click refused for what it carried is said no more once a later click on the page has been taken, and stays, with how many there were, while each later one is refused too', async () => {
    await expect(submit(backend([]).client, 'alice', 'page-again', envelope('short'))).rejects.toThrow()
    expect(refusedLately('alice', 'page-again')).toMatchObject({ other: 1 })
    expect(await submit(backend([{ actionId: 'later' }]).client, 'alice', 'page-again', envelope('click-0080'))).toEqual({ actionId: 'later' })
    expect(refusedLately('alice', 'page-again')).toBeNull()
    // A page that goes on sending by itself what It does not take: what is said does not go and come with each
    for (let n = 1; n <= 3; n++) {
      let refuseIt!: (err: unknown) => void
      const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        mutation: vi.fn((fn: unknown) =>
          getFunctionName(fn as never) === 'actions:replayGrant'
            ? Promise.resolve({ until: Date.now() + 6 * 86400_000 })
            : new Promise((_, no) => {
                refuseIt = no
              }),
        ),
      } as never
      const sent = submit(client, 'alice', 'page-again', envelope(`click-009${n}`)).catch(() => {})
      await vi.waitFor(() => expect(refuseIt).toBeDefined())
      expect(refusedLately('alice', 'page-again')?.other).toBe(n === 1 ? undefined : n - 1)
      refuseIt(refuse('invalid'))
      await sent
      expect(refusedLately('alice', 'page-again')?.other).toBe(n)
    }
    // Nor does one that set out before the last refusal take that away as it is taken
    let take!: (said: unknown) => void
    const slow = {
      connectionState: () => ({ isWebSocketConnected: true }),
      mutation: vi.fn((fn: unknown) =>
        getFunctionName(fn as never) === 'actions:replayGrant'
          ? Promise.resolve({ until: Date.now() + 6 * 86400_000 })
          : new Promise((yes) => {
              take = yes
            }),
      ),
    } as never
    const going = submit(slow, 'alice', 'page-again', envelope('click-0095'))
    await vi.waitFor(() => expect(take).toBeDefined())
    await expect(submit(backend([]).client, 'alice', 'page-again', envelope('short'))).rejects.toThrow()
    take({ actionId: 'first' })
    await going
    expect(refusedLately('alice', 'page-again')?.other).toBe(4)
  })

  test('clicks waiting their turn stop waiting the moment the pairing ends, and are neither sent nor said to have been refused', async () => {
    // The first is told to wait a long time, and the second joins behind it
    const b = backend([refuse('rate_limited', { retryAfterMs: 50_000 })])
    const first = submit(b.client, 'alice', 'page-lane', envelope('click-0070')).catch((e: Error) => e.message)
    await new Promise((r) => setTimeout(r, 20))
    const second = submit(b.client, 'alice', 'page-lane', envelope('click-0071')).catch((e: Error) => e.message)
    await new Promise((r) => setTimeout(r, 20))
    outboxBelongsTo('bob')
    const ended = await Promise.race([Promise.all([first, second]), new Promise((r) => setTimeout(() => r('still waiting'), 1000))])
    expect(ended).toEqual(['This browser’s pairing has ended.', 'This browser’s pairing has ended.'])
    expect(b.calls.length).toBe(1)
    outboxBelongsTo('alice')
    expect(refusedLately('alice', 'page-lane')).toBeNull()
    // Hers from before, made under a pairing with no session, are sent now that she is back, before what she does next
    const again = backend([{ actionId: 'first' }, { actionId: 'second' }, { actionId: 'fresh' }])
    expect(await submit(again.client, 'alice', 'page-lane', envelope('click-0072'))).toEqual({ actionId: 'fresh' })
    expect(again.calls.map((c) => c.envelope.clientActionId)).toEqual(['click-0070', 'click-0071', 'click-0072'])
  })

  test('a click that is refused and not kept is said in its page’s bar, and one kept for later is not', async () => {
    const bad = backend([refuse('invalid')])
    await expect(submit(bad.client, 'alice', 'page-said', envelope('click-0060'))).rejects.toBeInstanceOf(ConvexError)
    expect(refusedLately('alice', 'page-said')).toMatchObject({ fast: 0, other: 1, why: 'invalid' })
    expect(refusedLately('alice', 'another-page')).toBeNull()
    expect(refusedLately('bob', 'page-said')).toBeNull()
    // Refused while the page that sent it had gone: kept, and sent later, and nothing is said of it
    const gone = backend([refuse('rate_limited', { retryAfterMs: 250 }), 'never'])
    await expect(submit(gone.client, 'alice', 'page-kept', envelope('click-0061'), () => false)).rejects.toBeInstanceOf(ConvexError)
    await new Promise((r) => setTimeout(r, 400))
    expect(gone.calls.length).toBe(2)
    expect(refusedLately('alice', 'page-kept')).toBeNull()
    // And it is said for a while, and then not
    expect(refusedLately('alice', 'page-said', Date.now() + 31_000)).toBeNull()
  })

  test('a click nobody ever answered is sent on that person’s next visit, and nobody else’s', async () => {
    const lost = backend(['never'])
    void submit(lost.client, 'alice', 'page1', envelope('click-0006'))
    await new Promise((r) => setTimeout(r, 10))
    expect(stored()).toEqual(['it.outbox.alice.page1.click-0006'])
    expect(unsent('alice', 'page1')).toBe(1)
    expect(unsent('alice', 'another-page')).toBe(0)
    expect(unsent('bob', 'page1')).toBe(0)
    // The browser is paired for someone else: Alice's click is neither sent as them nor thrown away
    outboxBelongsTo('bob')
    const bob = backend([])
    await drain(bob.client, 'bob')
    await drain(bob.client, 'alice')
    expect(bob.calls).toEqual([])
    expect(stored()).toEqual(['it.outbox.alice.page1.click-0006'])
    // Alice comes back, some time later
    const k = 'it.outbox.alice.page1.click-0006'
    // The tab that was sending it is long gone, and so is its hold on it
    localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) ?? '{}'), at: Date.now() - 60_000, held: Date.now() - 45_000 }))
    outboxBelongsTo('alice')
    const alice = backend([{ actionId: 'a6' }])
    await drain(alice.client, 'alice')
    expect(alice.calls[0]).toMatchObject({ envelope: { clientActionId: 'click-0006' } })
    expect(stored()).toEqual([])
  })

  test('a click is sent with when it was done, by the backend’s clock as the browser knew it then, the same each time it is sent, and with nothing where that clock was not known', async () => {
    const HOUR = 3_600_000
    // A site just opened, which has not yet heard the backend's clock
    vi.resetModules()
    const lib = await import('./lib')
    const site = await import('./outbox')
    site.outboxBelongsTo('alice')
    try {
      const unknown = backend([{ actionId: 'a1' }])
      await site.submit(unknown.client, 'alice', 'page1', envelope('click-made-0001'))
      expect(unknown.calls[0]).not.toHaveProperty('madeAt')
      // A heartbeat's answer was taken in twenty seconds after it was asked, as one is in a tab held back from running: it is not learned from
      lib.learnClock(Date.now() - HOUR, trip(20_000))
      const slow = backend([{ actionId: 'a0' }])
      await site.submit(slow.client, 'alice', 'page1', envelope('click-made-0003'))
      expect(slow.calls[0]).not.toHaveProperty('madeAt')
      // Nor is one the machine slept through, which the clock that only goes forward took for a tenth of a second, as it stands still while asleep in some browsers
      lib.learnClock(Date.now() - HOUR, trip(100, 20_000))
      const slept = backend([{ actionId: 'a5' }])
      await site.submit(slept.client, 'alice', 'page1', envelope('click-made-0004'))
      expect(slept.calls[0]).not.toHaveProperty('madeAt')
      // The backend's clock is an hour behind this browser's, as a heartbeat that took a tenth of a second says, and It cannot be reached
      lib.learnClock(Date.now() - HOUR, trip(100))
      lib.learnTakes(['actions.madeAt'])
      const lost = backend(['never'])
      void site.submit(lost.client, 'alice', 'page1', envelope('click-made-0002'))
      await new Promise((r) => setTimeout(r, 10))
      const { madeAt: made, madeWithin } = lost.calls[0] as unknown as { madeAt: number; madeWithin: number }
      expect(Math.abs(made - (Date.now() - HOUR))).toBeLessThan(1000)
      expect(madeWithin).toBeGreaterThanOrEqual(50)
      expect(madeWithin).toBeLessThan(1000)
      // The tab is closed, and the click is sent on a later visit, a while on, saying the same
      const k = 'it.outbox.alice.page1.click-made-0002'
      localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) ?? '{}'), at: Date.now() - 60_000, held: Date.now() - 45_000 }))
      vi.resetModules()
      ;(await import('./lib')).learnTakes(['actions.madeAt'])
      const later = await import('./outbox')
      later.outboxBelongsTo('alice')
      const back = backend([{ actionId: 'a2' }])
      await later.drain(back.client, 'alice')
      later.outboxBelongsTo(null)
      expect(back.calls[0]).toMatchObject({ envelope: { clientActionId: 'click-made-0002' }, madeAt: made, madeWithin })
      // A message typed above a page, and a notification's button, say when they were done too
      const said = backend([{ actionId: 'a3' }, { actionId: 'a4' }])
      await site.message(said.client, 'alice', 'page2', 'typed-made-0001', 'Go ahead')
      await site.answerNotification(said.client, 'note-1', 'yes')
      for (const call of said.calls) {
        expect(Math.abs((call as unknown as { madeAt: number }).madeAt - (Date.now() - HOUR))).toBeLessThan(1000)
        expect(call).toHaveProperty('madeWithin')
      }
      expect(said.calls.length).toBe(2)
    } finally {
      site.outboxBelongsTo(null)
    }
  })

  test('a backend that has not said it takes when a click was made is not sent it, and takes the click, which keeps that time here for a backend that does', async () => {
    vi.resetModules()
    const lib = await import('./lib')
    const site = await import('./outbox')
    site.outboxBelongsTo('alice')
    try {
      lib.learnClock(Date.now(), trip(100))
      // An older backend, which refuses a call with an argument it does not know
      const older = (answers: unknown[]) => {
        const b = backend(answers)
        const mutation = b.client as unknown as { mutation: Mock<(fn: unknown, args: Record<string, unknown>) => Promise<unknown>> }
        const inner = mutation.mutation.getMockImplementation()!
        mutation.mutation.mockImplementation((fn: unknown, args: Record<string, unknown>) =>
          'madeAt' in args || 'madeWithin' in args
            ? Promise.reject(new Error('ArgumentValidationError: Object contains extra field `madeAt`'))
            : inner(fn, args),
        )
        return b
      }
      lib.learnTakes(undefined)
      const now = older([{ actionId: 'a1' }, { actionId: 'a2' }, { actionId: 'a3' }])
      expect(await site.submit(now.client, 'alice', 'page1', envelope('click-older-0001'))).toEqual({ actionId: 'a1' })
      expect(await site.message(now.client, 'alice', 'page1', 'typed-older-0001', 'Go ahead')).toEqual({ actionId: 'a2' })
      expect(await site.answerNotification(now.client, 'note-1', 'yes')).toEqual({ actionId: 'a3' })
      expect(now.calls).toHaveLength(3)
      for (const call of now.calls) {
        expect(call).not.toHaveProperty('madeAt')
        expect(call).not.toHaveProperty('madeWithin')
      }
      // One saved while It cannot be reached keeps when it was made here all the same
      const lost = older(['never'])
      void site.submit(lost.client, 'alice', 'page1', envelope('click-older-0002'))
      await new Promise((r) => setTimeout(r, 10))
      const k = 'it.outbox.alice.page1.click-older-0002'
      const kept = JSON.parse(localStorage.getItem(k)!)
      expect(kept).toMatchObject({ madeAt: expect.any(Number), madeWithin: expect.any(Number) })
      // And sends it to a backend that has said it takes it, on a later visit
      localStorage.setItem(k, JSON.stringify({ ...kept, at: Date.now() - 60_000, held: Date.now() - 45_000 }))
      vi.resetModules()
      ;(await import('./lib')).learnTakes(['actions.madeAt'])
      const later = await import('./outbox')
      later.outboxBelongsTo('alice')
      const back = backend([{ actionId: 'a4' }])
      await later.drain(back.client, 'alice')
      later.outboxBelongsTo(null)
      expect(back.calls[0]).toMatchObject({ envelope: { clientActionId: 'click-older-0002' }, madeAt: kept.madeAt, madeWithin: kept.madeWithin })
    } finally {
      site.outboxBelongsTo(null)
    }
  })

  test('two pages that choose the same id for a click do not overwrite each other’s', async () => {
    const lost = backend(['never', 'never'])
    void submit(lost.client, 'alice', 'page1', envelope('submit-0001'))
    void submit(lost.client, 'alice', 'page2', envelope('submit-0001'))
    await new Promise((r) => setTimeout(r, 10))
    expect(stored().sort()).toEqual(['it.outbox.alice.page1.submit-0001', 'it.outbox.alice.page2.submit-0001'])
  })

  test('on a later visit it carries on until nothing is left, waiting when told to slow down', async () => {
    for (const id of ['click-0007', 'click-0008', 'click-0009']) keep('alice', id)
    // The first is refused for good, the second is told to slow down and then accepted, the third accepted
    const b = backend([refuse('not_found'), refuse('rate_limited', { retryAfterMs: 300 }), { actionId: 'a8' }, { actionId: 'a9' }])
    await drain(b.client, 'alice')
    expect(stored()).toEqual([])
    // The page was told to slow down, so everything for it waits its time, in order
    expect(b.calls.map((c) => c.envelope.clientActionId)).toEqual(['click-0007', 'click-0008', 'click-0008', 'click-0009'])
  })

  test('nor one that was passed by for a moment: it goes as soon as that moment is over, while the other page is still being told to slow down', async () => {
    vi.useFakeTimers()
    try {
      keep('alice', 'click-a1', Date.now() - 63_000, 'page-a')
      // Another tab holds B's click for one more second
      localStorage.setItem(
        'it.outbox.alice.page-b.click-b1',
        JSON.stringify({ user: 'alice', artifactId: 'page-b', envelope: envelope('click-b1'), at: Date.now() - 61_000, held: Date.now() + 1000 }),
      )
      const calls: string[] = []
      const client = {
        mutation: vi.fn((_fn: unknown, args: { artifactId: string; envelope: Sent }) => {
          if (getFunctionName(_fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
          calls.push(args.envelope.clientActionId)
          return args.artifactId === 'page-a' ? Promise.reject(refuse('rate_limited', { retryAfterMs: 1000 })) : Promise.resolve({ actionId: 'b1' })
        }),
        connectionState: () => ({ isWebSocketConnected: true }),
      } as never
      const draining = drain(client, 'alice')
      await vi.advanceTimersByTimeAsync(500)
      expect(calls).toEqual(['click-a1'])
      // B's hold is over a second in. It is sent then, and not minutes later when A's turn ends
      await vi.advanceTimersByTimeAsync(2000)
      expect(calls.filter((c) => c === 'click-b1')).toHaveLength(1)
      expect(stored()).toEqual(['it.outbox.alice.page-a.click-a1'])
      outboxBelongsTo(null)
      await vi.advanceTimersByTimeAsync(2000)
      await draining
    } finally {
      vi.useRealTimers()
    }
  })

  test('nor one that met trouble once: it is tried again a few seconds later, however long the other page goes on being told to slow down', async () => {
    vi.useFakeTimers()
    try {
      keep('alice', 'click-a1', Date.now() - 63_000, 'page-a')
      keep('alice', 'click-b1', Date.now() - 61_000, 'page-b')
      const calls: string[] = []
      let troubleLeft = 1
      const client = {
        mutation: vi.fn((_fn: unknown, args: { artifactId: string; envelope: Sent }) => {
          if (getFunctionName(_fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
          calls.push(args.envelope.clientActionId)
          if (args.artifactId === 'page-a') return Promise.reject(refuse('rate_limited', { retryAfterMs: 1000 }))
          // B's first try meets trouble that has passed by the next
          return troubleLeft-- > 0 ? Promise.reject(new Error('the backend is in trouble')) : Promise.resolve({ actionId: 'b1' })
        }),
        connectionState: () => ({ isWebSocketConnected: true }),
      } as never
      const draining = drain(client, 'alice')
      await vi.advanceTimersByTimeAsync(500)
      expect(calls.filter((c) => c === 'click-b1')).toHaveLength(1)
      expect(stored().sort()).toEqual(['it.outbox.alice.page-a.click-a1', 'it.outbox.alice.page-b.click-b1'])
      // Tried again within ten seconds, and sent, while A is still being refused
      await vi.advanceTimersByTimeAsync(9000)
      expect(calls.filter((c) => c === 'click-b1')).toHaveLength(2)
      expect(stored()).toEqual(['it.outbox.alice.page-a.click-a1'])
      outboxBelongsTo(null)
      await vi.advanceTimersByTimeAsync(2000)
      await draining
    } finally {
      vi.useRealTimers()
    }
  })

  test('a click whose lock is given only after the browser has been paired for someone else is not sent as them', async () => {
    keep('alice', 'click-0090')
    let work!: (lock: object) => Promise<unknown>
    let give!: (v: unknown) => void
    const given = new Promise((r) => {
      give = r
    })
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (_key: unknown, _options: unknown, fn: (lock: object) => Promise<unknown>) => {
          work = fn
          return given
        },
      },
    })
    try {
      const b = backend([{ actionId: 'never-asked' }])
      const draining = drain(b.client, 'alice')
      // The lock is asked for as Alice. Before it is given, the browser is paired for Bob
      outboxBelongsTo('bob')
      give(await work({ name: 'lock' }))
      await draining
      expect(b.calls).toEqual([])
      expect(stored()).toEqual([])
    } finally {
      Reflect.deleteProperty(navigator, 'locks')
    }
  })

  test('a page that is told to slow down, again and again, holds up no other page’s clicks', async () => {
    vi.useFakeTimers()
    try {
      keep('alice', 'click-a1', Date.now() - 63_000, 'page-a')
      keep('alice', 'click-a2', Date.now() - 62_000, 'page-a')
      keep('alice', 'click-b1', Date.now() - 61_000, 'page-b')
      const calls: string[] = []
      const client = {
        mutation: vi.fn((_fn: unknown, args: { artifactId: string; envelope: Sent }) => {
          if (getFunctionName(_fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
          calls.push(args.envelope.clientActionId)
          // Page A has used up what it is allowed, and goes on being refused. Page B has not.
          return args.artifactId === 'page-a' ? Promise.reject(refuse('rate_limited', { retryAfterMs: 1000 })) : Promise.resolve({ actionId: 'b1' })
        }),
        connectionState: () => ({ isWebSocketConnected: true }),
      } as never
      const draining = drain(client, 'alice')
      await vi.advanceTimersByTimeAsync(50)
      // B's click went at once, behind one try for A, and A's second click was not tried ahead of its first
      expect(calls).toEqual(['click-a1', 'click-b1'])
      expect(stored().sort()).toEqual(['it.outbox.alice.page-a.click-a1', 'it.outbox.alice.page-a.click-a2'])
      // A is tried again when it said to come back, and only then, however long this goes on
      await vi.advanceTimersByTimeAsync(3000)
      expect(calls.filter((c) => c === 'click-b1')).toHaveLength(1)
      expect(calls.filter((c) => c === 'click-a1').length).toBeGreaterThanOrEqual(3)
      expect(calls).not.toContain('click-a2')
      outboxBelongsTo(null)
      await vi.advanceTimersByTimeAsync(2000)
      await draining
    } finally {
      vi.useRealTimers()
    }
  })

  test('not being paired at that moment, or the backend being in trouble, removes nothing', async () => {
    // Made at one moment: where the second is made later, it stands behind the first, as in the next test
    const at = Date.now() - 60_000
    keep('alice', 'click-0010', at)
    keep('alice', 'click-0011', at)
    // Refused each time it is tried, however often that is
    const both = (why: Error) => byId({ 'click-0010': why, 'click-0011': why })
    await drain(both(refuse('unauthenticated')), 'alice')
    expect(stored().length).toBe(2)
    await drain(both(new Error('Server Error')), 'alice')
    expect(stored().length).toBe(2)
    // A week on, nobody wants them any more
    keep('alice', 'click-0010', Date.now() - 8 * 86_400_000)
    keep('alice', 'click-0011', Date.now() - 8 * 86_400_000)
    await drain(backend([]).client, 'alice')
    expect(stored()).toEqual([])
  })

  test('a click that is refused for now is tried again and removed only once it is taken, and one made after it on the page is not sent before', async () => {
    const at = Date.now() - 60_000
    keep('alice', 'click-0010', at)
    keep('alice', 'click-0011', at + 1)
    const tried: { id: string; left: number }[] = []
    const client = {
      connectionState: () => ({ isWebSocketConnected: true }),
      mutation: vi.fn((fn: unknown, args: { envelope: Sent }) => {
        if (getFunctionName(fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
        tried.push({ id: args.envelope.clientActionId, left: stored().length })
        return tried.length < 3 ? Promise.reject(refuse('unauthenticated')) : Promise.resolve({ actionId: 'a1' })
      }),
    } as never
    await drain(client, 'alice')
    expect(tried).toEqual([
      { id: 'click-0010', left: 2 },
      { id: 'click-0010', left: 2 },
      { id: 'click-0010', left: 2 },
      { id: 'click-0011', left: 1 },
    ])
    expect(stored()).toEqual([])
  })

  test('if the browser is paired for someone else while legacy clicks are being sent, sending stops and their saved payloads are discarded', async () => {
    keep('alice', 'click-0012')
    keep('alice', 'click-0013')
    const calls: string[] = []
    const client = {
      connectionState: () => ({ isWebSocketConnected: true }),
      mutation: vi.fn(async (_fn: unknown, args: { envelope: Sent }) => {
        if (getFunctionName(_fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
        calls.push(args.envelope.clientActionId)
        // While the first is on its way, the browser is paired for Bob. The answer that comes
        // back is the one Bob would get: there is no such page of his.
        outboxBelongsTo('bob')
        throw refuse('not_found')
      }),
    } as never
    await drain(client, 'alice')
    expect(calls).toEqual(['click-0012'])
    expect(stored()).toEqual([])
  })

  test('a "not now" that comes back after the page has gone leaves the click to be sent later', async () => {
    let there = true
    const b = backend([refuse('rate_limited', { retryAfterMs: 400 }), refuse('rate_limited', { retryAfterMs: 400 }), { actionId: 'late' }])
    const sent = submit(b.client, 'alice', 'page1', envelope('click-0014'), () => there)
    there = false
    await expect(sent).rejects.toBeInstanceOf(ConvexError)
    // Nobody was told it failed, so it is still here, and the drain that follows sends it
    await new Promise((r) => setTimeout(r, 700))
    expect(b.calls.length).toBe(3)
    expect(stored()).toEqual([])
  })

  test('when the browser will not store a click, it is sent if there is a connection and refused plainly if there is not', async () => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      expect(await submit(backend([{ actionId: 'x1' }]).client, 'alice', 'page1', envelope('click-0015'))).toEqual({ actionId: 'x1' })
      connected = false
      const offline = backend(['never'])
      await expect(submit(offline.client, 'alice', 'page1', envelope('click-0016'))).rejects.toThrow(/could not be saved or sent/)
      expect(offline.calls).toEqual([])
    } finally {
      full.mockRestore()
    }
  })

  test.each(['invalid', 'not_found', 'conflict', 'forbidden'])('unsaved clicks refused with %s leave room for another request', async (code) => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const b = backend(Array.from({ length: 100 }, () => refuse(code)))
    try {
      // Each refusal settles its request, so none may keep a place in the browser's limit of 100 grants.
      for (let i = 0; i < 100; i++) {
        await expect(submit(b.client, 'alice', 'page1', envelope(`refused-click-${i}`))).rejects.toThrow(code)
      }
      await expect(submit(b.client, 'alice', 'page1', envelope('accepted-click'))).resolves.toEqual({ actionId: 'a1' })
      expect(b.calls).toHaveLength(101)
      expect(stored()).toEqual([])
      expect(unsaved('alice', 'page1')).toBe(0)
    } finally {
      full.mockRestore()
    }
  })

  test('a retry reuses its original deadline after storage recovers from an unconfirmed request', async () => {
    outboxBelongsTo('alice', 'session-1')
    const b = backend([new Error('answer lost'), { actionId: 'already-accepted' }])
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    await expect(submit(b.client, 'alice', 'page1', envelope('click-unrecorded'))).rejects.toThrow('answer lost')
    full.mockRestore()
    const deadline = (b.calls[0] as unknown as { replayUntil: number }).replayUntil
    const now = vi.spyOn(Date, 'now').mockReturnValue(deadline + 1)
    try {
      await submit(b.client, 'alice', 'page1', envelope('click-unrecorded'))
      expect((b.calls[1] as unknown as { replayUntil: number }).replayUntil).toBe(deadline)
    } finally {
      now.mockRestore()
    }
  })

  test.each(['legacy', 'session-bound'] as const)('a cold unpaired start discards %s work only after the pairing has been answered', (kind) => {
    outboxBelongsTo(null)
    const key = 'it.outbox.alice.page1.old-session-click'
    const saved = {
      user: 'alice',
      artifactId: 'page1',
      envelope: envelope('old-session-click'),
      ...(kind === 'session-bound' ? { format: 2, session: 'ended-session' } : {}),
      at: Date.now(),
    }
    localStorage.setItem(key, JSON.stringify(saved))
    outboxBelongsTo(null, null, false)
    expect(localStorage.getItem(key)).not.toBeNull()
    outboxBelongsTo(null, null, true)
    expect(localStorage.getItem(key)).toBeNull()
    expect(localStorage.getItem('it.display')).toBe('a-display-key-000001')
  })

  test('what a page may send is checked before anything is stored', async () => {
    const b = backend([])
    await expect(submit(b.client, 'alice', 'page1', envelope('short'))).rejects.toThrow()
    await expect(submit(b.client, 'alice', 'page1', envelope('click-0020', { name: 'x'.repeat(100_000) }))).rejects.toThrow()
    await expect(submit(b.client, 'alice', 'page1', envelope('click-0021', { payload: JSON.stringify('x'.repeat(40_000)) }))).rejects.toThrow(/at most/)
    expect(stored()).toEqual([])
    expect(b.calls).toEqual([])
  })

  test('with far too many unanswered already, one more is refused and none is pushed out', async () => {
    for (let i = 0; i < 200; i++) keep('alice', `old-${String(i).padStart(5, '0')}`, Date.now() - 60_000, `page${i % 4}`)
    await expect(submit(backend([]).client, 'alice', 'page9', envelope('click-0022'))).rejects.toThrow(/too many/i)
    expect(stored().length).toBe(200)
    // Another person on the same browser is not affected by that
    outboxBelongsTo('bob')
    expect(await submit(backend([{ actionId: 'b1' }]).client, 'bob', 'page2', envelope('click-0023'))).toEqual({ actionId: 'b1' })
  })

  test('one page can hold only part of what the browser keeps, so it cannot crowd out the others', async () => {
    const made = Date.now() - 60_000
    for (let i = 0; i < 99; i++) keep('alice', `old-${String(i).padStart(5, '0')}`, made + i, 'page1')
    // A page has room for a hundred, more than It takes from a page at once. It is in trouble with those left from before,
    // which are waited for as long as anything is: half a minute, and a moment for all but the first, which only waited behind it
    const old = Object.fromEntries(Array.from({ length: 99 }, (_, i) => [`old-${String(i).padStart(5, '0')}`, new Error('Server Error')]))
    vi.useFakeTimers()
    try {
      const last = submit(byId({ ...old, 'click-0029': { actionId: 'p1' } }), 'alice', 'page1', envelope('click-0029'))
      await vi.advanceTimersByTimeAsync(IN_FRONT_MS + 6000)
      expect(await last).toEqual({ actionId: 'p1' })
    } finally {
      vi.useRealTimers()
    }
    keep('alice', 'old-00099', Date.now() - 60_000, 'page1')
    // With It there, the page is told it sends faster than It takes clicks, and its bar counts the click as one that came too fast
    await expect(submit(backend([]).client, 'alice', 'page1', envelope('click-0030'))).rejects.toThrow(/sends faster than It takes clicks/)
    expect(refusedLately('alice', 'page1')?.fast).toBe(1)
    // Without It, the connection is what to check
    connected = false
    await expect(submit(backend([]).client, 'alice', 'page1', envelope('click-0032'))).rejects.toThrow(/Check the connection/)
    expect(await submit(backend([{ actionId: 'p2' }]).client, 'alice', 'page2', envelope('click-0031'))).toEqual({ actionId: 'p2' })
  })

  test('a click being sent when the browser is paired for someone else is neither sent as them nor thrown away', async () => {
    const b = backend([refuse('rate_limited', { retryAfterMs: 300 }), { actionId: 'as-bob' }])
    const sent = submit(b.client, 'alice', 'page1', envelope('click-0040'))
    await new Promise((r) => setTimeout(r, 50))
    // The browser is paired for Bob while Alice's click is waiting to be tried again
    outboxBelongsTo('bob')
    await expect(sent).rejects.toThrow('This browser’s pairing has ended.')
    expect(b.calls.length).toBe(1)
    expect(stored()).toEqual(['it.outbox.alice.page1.click-0040'])
    // And one whose answer comes back after the change is kept too, whatever the answer was
    outboxBelongsTo('alice')
    localStorage.clear()
    localStorage.setItem('it.display', 'a-display-key-000001')
    const client = {
      connectionState: () => ({ isWebSocketConnected: true }),
      mutation: vi.fn(async () => {
        outboxBelongsTo('bob')
        throw refuse('not_found')
      }),
    } as never
    await expect(submit(client, 'alice', 'page1', envelope('click-0041'))).rejects.toBeInstanceOf(ConvexError)
    expect(stored()).toEqual(['it.outbox.alice.page1.click-0041'])
  })

  test('any refusal that comes back after the page has gone leaves the click, unless it would be the same every time', async () => {
    const trouble = backend([new Error('Server Error'), new Error('Server Error')])
    await expect(submit(trouble.client, 'alice', 'page1', envelope('click-0050'), () => false)).rejects.toThrow()
    // The drain that follows finds the backend still in trouble, and leaves it for later
    await new Promise((r) => setTimeout(r, 20))
    expect(stored()).toEqual(['it.outbox.alice.page1.click-0050'])
    localStorage.removeItem('it.outbox.alice.page1.click-0050')
    const final = backend([refuse('invalid')])
    await expect(submit(final.client, 'alice', 'page1', envelope('click-0051'), () => false)).rejects.toBeInstanceOf(ConvexError)
    expect(stored()).toEqual([])
  })

  test('a click that cannot be sent just now is tried again by itself, and what was done after it on its page waits for it, for half a minute at most', async () => {
    vi.useFakeTimers()
    try {
      keep('alice', 'click-0060', Date.now() - 63_000)
      keep('alice', 'click-0061', Date.now() - 62_000)
      const b = backend([new Error('Server Error'), { actionId: 'a60' }, { actionId: 'a61' }])
      void drain(b.client, 'alice')
      // Nobody reloads the site or reconnects: it is tried again all the same, a moment later, and its order is kept
      await vi.advanceTimersByTimeAsync(3000)
      expect(b.calls.map((c) => c.envelope.clientActionId)).toEqual(['click-0060', 'click-0060', 'click-0061'])
      expect(stored()).toEqual([])
      // One that goes on failing holds up nothing for good
      keep('alice', 'click-0062', Date.now() - 63_000)
      keep('alice', 'click-0063', Date.now() - 62_000)
      const bad = byId({ 'click-0062': new Error('Server Error') })
      void drain(bad, 'alice')
      await vi.advanceTimersByTimeAsync(IN_FRONT_MS - 2000)
      expect(stored()).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(4000)
      expect(stored()).toEqual(['it.outbox.alice.page1.click-0062'])
    } finally {
      vi.useRealTimers()
      outboxBelongsTo(null)
    }
  })

  test('a click for a page whose queue is full at the moment is kept, tried again later, and holds up nothing behind it', async () => {
    vi.useFakeTimers()
    try {
      keep('alice', 'click-0070', Date.now() - 63_000, 'full-page')
      keep('alice', 'click-0071', Date.now() - 62_000, 'other-page')
      const b = backend([refuse('limit'), { actionId: 'a71' }, { actionId: 'a70' }])
      await drain(b.client, 'alice')
      // The click for the full page waits; the one behind it, for another page, is not held up
      expect(b.calls.map((c) => c.envelope.clientActionId)).toEqual(['click-0070', 'click-0071'])
      expect(stored()).toEqual(['it.outbox.alice.full-page.click-0070'])
      await vi.advanceTimersByTimeAsync(6000)
      expect(b.calls.length).toBe(3)
      expect(stored()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  test('a drain asked for while one is running is run again afterwards, and one person’s never blocks another’s', async () => {
    keep('alice', 'click-0080')
    let release: (v: unknown) => void = () => {}
    const calls: string[] = []
    const client = {
      connectionState: () => ({ isWebSocketConnected: true }),
      mutation: vi.fn((_fn: unknown, args: { envelope: Sent }) => {
        if (getFunctionName(_fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
        calls.push(args.envelope.clientActionId)
        return calls.length === 1 ? new Promise((r) => (release = r)) : Promise.resolve({ actionId: 'x' })
      }),
    } as never
    const first = drain(client, 'alice')
    await new Promise((r) => setTimeout(r, 10))
    // Saved while the first drain is under way, and a drain is asked for
    keep('alice', 'click-0081', Date.now() - 30_000)
    await drain(client, 'alice')
    release({ actionId: 'a80' })
    await first
    expect(calls).toEqual(['click-0080', 'click-0081'])
    expect(stored()).toEqual([])
  })

  test('a click is saved before anything that takes time, and what is judged meanwhile is filled in before it is sent', async () => {
    const b = backend([{ actionId: 'a95' }])
    let decide: (v: boolean) => void = () => {}
    const sent = submit(
      b.client,
      'alice',
      'page1',
      { ...envelope('click-0095'), attended: false },
      () => true,
      () => new Promise((r) => (decide = r)),
    )
    await new Promise((r) => setTimeout(r, 10))
    // Still being judged: nothing has been sent, and it is already kept, as one the page sent by itself
    expect(b.calls).toEqual([])
    expect(JSON.parse(localStorage.getItem('it.outbox.alice.page1.click-0095') ?? '{}').envelope).toMatchObject({
      clientActionId: 'click-0095',
      attended: false,
    })
    decide(true)
    await sent
    expect(b.calls[0]!.envelope).toMatchObject({ clientActionId: 'click-0095', attended: true })
    expect(stored()).toEqual([])
  })

  test('a click saved a moment ago is left to the page that is still sending it, and picked up later if it never was', async () => {
    vi.useFakeTimers()
    try {
      keep('alice', 'click-0097', Date.now() - 2000)
      const b = backend([{ actionId: 'a97' }])
      await drain(b.client, 'alice')
      // Its page may still be judging whether the person was there: it is not sent from here yet
      expect(b.calls).toEqual([])
      expect(stored()).toEqual(['it.outbox.alice.page1.click-0097'])
      await vi.advanceTimersByTimeAsync(12_000)
      expect(b.calls.map((c) => c.envelope.clientActionId)).toEqual(['click-0097'])
      expect(stored()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  test('a click this tab is still sending is not also sent by the replay, however long the sending takes', async () => {
    let answer: (v: unknown) => void = () => {}
    const calls: string[] = []
    const client = {
      connectionState: () => ({ isWebSocketConnected: true }),
      mutation: vi.fn((_fn: unknown, args: { envelope: Sent }) => {
        if (getFunctionName(_fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
        calls.push(args.envelope.clientActionId)
        return new Promise((r) => (answer = r))
      }),
    } as never
    const sent = submit(client, 'alice', 'page1', envelope('click-0098'))
    await new Promise((r) => setTimeout(r, 10))
    // The connection has been slow for more than the ten seconds a saved click is left alone for
    const k = 'it.outbox.alice.page1.click-0098'
    localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) ?? '{}'), at: Date.now() - 60_000 }))
    void drain(client, 'alice')
    await new Promise((r) => setTimeout(r, 30))
    expect(calls).toEqual(['click-0098'])
    answer({ actionId: 'a98' })
    expect(await sent).toEqual({ actionId: 'a98' })
    outboxBelongsTo(null)
  })

  test('a click another tab is still sending is left to that tab, and taken up only if that tab has gone', async () => {
    vi.useFakeTimers()
    try {
      // Saved a minute ago by another tab, which is still sending it and says so
      const k = 'it.outbox.alice.page1.click-0099'
      localStorage.setItem(
        k,
        JSON.stringify({ user: 'alice', artifactId: 'page1', envelope: envelope('click-0099'), at: Date.now() - 60_000, held: Date.now() + 12_000 }),
      )
      const b = backend([{ actionId: 'a99' }])
      await drain(b.client, 'alice')
      expect(b.calls).toEqual([])
      // That tab renews its hold: still left alone
      await vi.advanceTimersByTimeAsync(10_000)
      localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) ?? '{}'), held: Date.now() + 12_000 }))
      await vi.advanceTimersByTimeAsync(5_000)
      expect(b.calls).toEqual([])
      // The tab is closed, and its hold runs out: the click is sent from here
      await vi.advanceTimersByTimeAsync(20_000)
      expect(b.calls.map((c) => c.envelope.clientActionId)).toEqual(['click-0099'])
      expect(stored()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  test('where the browser has locks its tabs share, a tab whose timers have stopped still keeps the click it is sending', async () => {
    // A stand-in for the browser's own locks, shared by every "tab" in this test
    const taken = new Set<string>()
    const shared = {
      request: async (name: string, options: { ifAvailable?: boolean }, work: (lock: unknown) => Promise<unknown>) => {
        if (taken.has(name)) {
          if (options.ifAvailable) return work(null)
          await new Promise<void>((free) => {
            const t = setInterval(() => {
              if (!taken.has(name)) {
                clearInterval(t)
                free()
              }
            }, 5)
          })
        }
        taken.add(name)
        try {
          return await work({ name })
        } finally {
          taken.delete(name)
        }
      },
    }
    Object.defineProperty(navigator, 'locks', { configurable: true, value: shared })
    try {
      // One tab is sending a click, and the answer is slow in coming
      let answer: (v: unknown) => void = () => {}
      const first = {
        connectionState: () => ({ isWebSocketConnected: true }),
        mutation: vi.fn((fn: unknown) =>
          getFunctionName(fn as never) === 'actions:replayGrant' ? Promise.resolve({ until: Date.now() + 6 * 86400_000 }) : new Promise((r) => (answer = r)),
        ),
      } as never
      const sent = submit(first, 'alice', 'page1', envelope('click-0101'))
      await new Promise((r) => setTimeout(r, 20))
      // The browser put that tab to sleep: its hold, kept up by a timer, has run out
      const k = 'it.outbox.alice.page1.click-0101'
      localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) ?? '{}'), at: Date.now() - 60_000, held: Date.now() - 30_000 }))
      // Another tab of the site looks at what is waiting to be sent
      vi.resetModules()
      const otherTab = await import('./outbox')
      otherTab.outboxBelongsTo('alice')
      const second = backend([{ actionId: 'from-the-other-tab' }])
      await otherTab.drain(second.client, 'alice')
      expect(second.calls).toEqual([])
      otherTab.outboxBelongsTo(null)
      // The first tab wakes and is told to slow down for good: the page is told it failed, and nothing else was ever sent
      answer(Promise.reject(refuse('limit')))
      await expect(sent).rejects.toBeInstanceOf(ConvexError)
      expect(stored()).toEqual([])
    } finally {
      Reflect.deleteProperty(navigator, 'locks')
      outboxBelongsTo(null)
    }
  })

  test('a tab keeps up its hold on a click for as long as it is sending it', async () => {
    vi.useFakeTimers()
    try {
      let answer: (v: unknown) => void = () => {}
      const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        mutation: vi.fn((fn: unknown) =>
          getFunctionName(fn as never) === 'actions:replayGrant' ? Promise.resolve({ until: Date.now() + 6 * 86400_000 }) : new Promise((r) => (answer = r)),
        ),
      } as never
      const sent = submit(client, 'alice', 'page1', envelope('click-0100'))
      await vi.advanceTimersByTimeAsync(10)
      const heldAt = () => JSON.parse(localStorage.getItem('it.outbox.alice.page1.click-0100') ?? '{}').held as number
      const first = heldAt()
      expect(first).toBeGreaterThan(Date.now())
      await vi.advanceTimersByTimeAsync(40_000)
      expect(heldAt()).toBeGreaterThan(first + 30_000)
      expect(heldAt()).toBeGreaterThan(Date.now())
      answer({ actionId: 'a100' })
      await sent
      expect(stored()).toEqual([])
    } finally {
      vi.useRealTimers()
      outboxBelongsTo(null)
    }
  })

  test('while a click is on its way with no copy kept, that is said', async () => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      let release: (v: unknown) => void = () => {}
      const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        mutation: vi.fn((fn: unknown) =>
          getFunctionName(fn as never) === 'actions:replayGrant' ? Promise.resolve({ until: Date.now() + 6 * 86400_000 }) : new Promise((r) => (release = r)),
        ),
      } as never
      const sent = submit(client, 'alice', 'page1', envelope('click-0090'))
      await new Promise((r) => setTimeout(r, 10))
      expect([unsaved('alice', 'page1'), unsaved('alice', 'page2')]).toEqual([1, 0])
      release({ actionId: 'a90' })
      await sent
      expect(unsaved('alice', 'page1')).toBe(0)
    } finally {
      full.mockRestore()
    }
  })
})

describe('a click that is on its way when everything this browser keeps is let go of', () => {
  /** A stand-in for the connection whose one answer the test gives when it chooses. */
  function waiting() {
    let accept!: (v: unknown) => void
    let refuseWith!: (e: unknown) => void
    const answer = new Promise((yes, no) => {
      accept = yes
      refuseWith = no
    })
    const mutation = vi.fn(() => answer)
    const dispatch = (fn: unknown) =>
      getFunctionName(fn as never) === 'actions:replayGrant' ? Promise.resolve({ until: Date.now() + 6 * 86400_000 }) : mutation()
    return { client: { mutation: dispatch, connectionState: () => ({ isWebSocketConnected: true }) } as never, mutation, accept, refuseWith }
  }
  const PRIVATE = '{"typed":"what the person wrote"}'
  const everything = () => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]

  beforeEach(() => {
    sessionStorage.clear()
    // Each of these is paired here afresh: what was let go of for a person in one test says nothing of the next
    for (const person of ['alice', 'bob']) keepFor(person)
    localStorage.clear()
    localStorage.setItem('it.display', 'a-display-key-000001')
  })

  test('it is not put back by a refusal that arrives afterwards, while the tab still takes itself for the person’s or once it does not', async () => {
    for (const unpairedBy of ['then', 'never'] as const) {
      localStorage.setItem('it.display', 'a-display-key-000001')
      keepFor('alice')
      outboxBelongsTo('alice', 'session-1')
      const b = waiting()
      // The page has gone by the time the answer comes, so a refusal would leave the click to be sent later
      const sent = submit(b.client, 'alice', 'page1', envelope(`click-late-${unpairedBy}`, { payload: PRIVATE }), () => false).catch((e) => e)
      await Promise.resolve()
      expect(stored()).toEqual([`it.outbox.alice.page1.click-late-${unpairedBy}`])
      expect(everything().sort()).toEqual(['it.display', `it.outbox.alice.page1.click-late-${unpairedBy}`, 'it.person'])
      // Everything It held is erased: this browser lets go of what it kept, and its session is over
      forgetAll('alice')
      if (unpairedBy === 'then') outboxBelongsTo(null)
      expect(everything()).toEqual([])
      b.refuseWith(refuse('unauthenticated'))
      expect(await sent).toBeInstanceOf(Error)
      expect(everything()).toEqual([])
      expect(JSON.stringify({ ...localStorage })).not.toContain('what the person wrote')
    }
  })

  test('nor is it written again once the site has worked out whether the person was at the page, and it is not sent', async () => {
    outboxBelongsTo('alice', 'session-1')
    const b = waiting()
    let judged!: (attended: boolean) => void
    const judge = () => new Promise<boolean>((r) => (judged = r))
    const sent = submit(b.client, 'alice', 'page1', envelope('click-judged-01', { payload: PRIVATE }), () => true, judge).catch((e) => e)
    await Promise.resolve()
    expect(stored()).toEqual(['it.outbox.alice.page1.click-judged-01'])
    forgetAll('alice')
    judged(true)
    expect(String(await sent)).toMatch(/pairing has ended/)
    expect(everything()).toEqual([])
    expect(b.mutation).not.toHaveBeenCalled()
  })

  test('nor by the hold its tab keeps up on it every few seconds', async () => {
    vi.useFakeTimers()
    try {
      outboxBelongsTo('alice', 'session-1')
      const b = waiting()
      const sent = submit(b.client, 'alice', 'page1', envelope('click-held-001', { payload: PRIVATE })).catch((e) => e)
      await vi.advanceTimersByTimeAsync(10)
      forgetAll('alice')
      // Another tab keeps a click of the same name for whoever the browser is paired for next: it is not this tab's to renew
      localStorage.setItem('it.outbox.alice.page1.click-held-001', 'another tab’s')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(localStorage.getItem('it.outbox.alice.page1.click-held-001')).toBe('another tab’s')
      localStorage.clear()
      b.accept({ actionId: 'a1' })
      await sent
      expect(everything()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  test('a click the backend takes all the same is answered as taken, and leaves nothing behind', async () => {
    outboxBelongsTo('alice', 'session-1')
    const b = waiting()
    const sent = submit(b.client, 'alice', 'page1', envelope('click-taken-01'))
    await Promise.resolve()
    forgetAll('alice')
    b.accept({ actionId: 'a1' })
    expect(await sent).toEqual({ actionId: 'a1' })
    expect(everything()).toEqual([])
  })

  test('in a tab that hears of it from another tab, it is not put back either, and no click is kept there for that person again', async () => {
    outboxBelongsTo('alice', 'session-1')
    const b = waiting()
    const sent = submit(b.client, 'alice', 'page1', envelope('click-other-01', { payload: PRIVATE }), () => false).catch((e) => e)
    await Promise.resolve()
    // The other tab removed everything, and said for whom
    localStorage.clear()
    expect(letGoElsewhere(new StorageEvent('storage', { key: 'it.letgo', newValue: 'alice' }))).toBe(true)
    b.refuseWith(refuse('unauthenticated'))
    await sent
    expect(everything()).toEqual([])
    // This tab has yet to find out that the browser is not paired, and a page in it sends another
    const later = backend([{ actionId: 'never-asked' }])
    await expect(submit(later.client, 'alice', 'page1', envelope('click-other-02'))).rejects.toThrow(/pairing has ended/)
    expect(later.calls).toEqual([])
    expect(everything()).toEqual([])
  })

  test('what this tab was going to try again later, and what it counted as on its way with no copy kept, goes with the rest', async () => {
    vi.useFakeTimers()
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      outboxBelongsTo('alice', 'session-1')
      const b = waiting()
      const sent = submit(b.client, 'alice', 'page1', envelope('click-unkept-1')).catch((e) => e)
      await vi.advanceTimersByTimeAsync(10)
      expect(unsaved('alice', 'page1')).toBe(1)
      full.mockRestore()
      forgetAll('alice')
      expect(unsaved('alice', 'page1')).toBe(0)
      b.refuseWith(refuse('unauthenticated'))
      await sent
      expect(unsaved('alice', 'page1')).toBe(0)
      // Nothing is left that would send for them later
      const calls = b.mutation.mock.calls.length
      await vi.advanceTimersByTimeAsync(600_000)
      expect(b.mutation.mock.calls.length).toBe(calls)
    } finally {
      full.mockRestore()
      vi.useRealTimers()
    }
  })

  test('a click of the person whom the browser is now paired for is kept as before when what was an erased person’s is let go of late', async () => {
    // It was set up again and the browser paired for Bob, who has a click on its way from a page that has gone
    keepFor('bob')
    outboxBelongsTo('bob', 'session-2')
    const b = waiting()
    const sent = submit(b.client, 'bob', 'page1', envelope('click-bobs-001', { payload: PRIVATE }), () => false).catch((e) => e)
    await Promise.resolve()
    // Word that Alice's things are to go comes only now: from the tab that erased them, and from another tab that says so
    localStorage.setItem('it.outbox.alice.page1.click-late-9', 'written late')
    forgetAll('alice')
    letGoElsewhere(new StorageEvent('storage', { key: 'it.letgo', newValue: 'alice' }))
    expect(stored()).toEqual(['it.outbox.bob.page1.click-bobs-001'])
    // Bob's click meets trouble, and is kept to be sent later, as it would have been
    b.refuseWith(new Error('the connection went'))
    await sent
    expect(stored()).toEqual(['it.outbox.bob.page1.click-bobs-001'])
    expect(JSON.parse(localStorage.getItem('it.outbox.bob.page1.click-bobs-001')!)).toMatchObject({ user: 'bob', left: true })
  })

  test('a person the browser is paired for again, on the backend’s word, has their clicks kept as before', async () => {
    outboxBelongsTo('bob', 'session-1')
    forgetAll('bob')
    await expect(submit(backend([]).client, 'bob', 'page1', envelope('click-again-01'))).rejects.toThrow(/pairing has ended/)
    // The backend gives the browser a token for them: they are there, and this browser is theirs
    keepFor('bob')
    const lost = backend(['never'])
    void submit(lost.client, 'bob', 'page1', envelope('click-again-02'))
    await Promise.resolve()
    expect(stored()).toEqual(['it.outbox.bob.page1.click-again-02'])
  })
})

describe('a click another tab of this browser leaves behind', () => {
  const at = (id: string) => `it.outbox.alice.page1.${id}`
  /** Another tab keeps a click of Alice's, or renews its hold on it, and the browser says so to this one. */
  function elsewhere(id: string, over: Record<string, unknown> = {}) {
    const value = JSON.stringify({
      user: 'alice',
      artifactId: 'page1',
      envelope: envelope(id),
      format: 2,
      session: 'session-1',
      replayUntil: Date.now() + 86400_000,
      at: Date.now(),
      held: Date.now() + 15_000,
      ...over,
    })
    localStorage.setItem(at(id), value)
    window.dispatchEvent(new StorageEvent('storage', { key: at(id), newValue: value }))
  }
  /** The ids of what was sent from here, a typed message's as well as a click's. */
  const sent = (b: ReturnType<typeof backend>) => b.calls.map((c) => c.envelope?.clientActionId ?? (c as unknown as { clientActionId: string }).clientActionId)
  let deaf = () => {}
  beforeEach(() => {
    vi.useFakeTimers()
    outboxBelongsTo('alice', 'session-1')
  })
  afterEach(() => {
    deaf()
    outboxBelongsTo(null)
    vi.useRealTimers()
  })

  test('is sent from a tab that had nothing left to send, once the tab that kept it has closed', async () => {
    const b = backend([{ actionId: 'a1' }])
    deaf = recoverLeftovers(b.client, 'alice')
    // This tab sent what it had, and has nothing to look at again
    await drain(b.client, 'alice')
    expect(b.calls).toEqual([])
    // Another tab keeps a click, and is closed before it has sent it: it says nothing more
    elsewhere('click-left-01')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(b.calls).toEqual([])
    // Its hold runs out, and the click goes from here
    await vi.advanceTimersByTimeAsync(11_000)
    expect(sent(b)).toEqual(['click-left-01'])
    expect(stored()).toEqual([])
  })

  test('is left to that tab for as long as it keeps up its hold on it', async () => {
    const b = backend([{ actionId: 'a1' }])
    deaf = recoverLeftovers(b.client, 'alice')
    const made = Date.now()
    elsewhere('click-held-01', { at: made })
    // A slow backend: the other tab is still sending it a minute later, and renews its hold every few seconds
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(5_000)
      elsewhere('click-held-01', { at: made })
    }
    expect(b.calls).toEqual([])
    // That tab is closed now
    await vi.advanceTimersByTimeAsync(16_000)
    expect(sent(b)).toEqual(['click-held-01'])
  })

  test('is sent once its hold runs out, from a tab whose only time to look again is when a refused message of its own expires', async () => {
    const b = backend([refuse('invalid'), { actionId: 'a1' }])
    deaf = recoverLeftovers(b.client, 'alice')
    // This tab keeps a typed message that was refused, and looks again only when it expires, in a week
    localStorage.setItem(
      at('message-kept-01'),
      JSON.stringify({
        user: 'alice',
        artifactId: 'page1',
        envelope: envelope('message-kept-01'),
        operation: { kind: 'message', text: 'hello' },
        format: 2,
        session: 'session-1',
        replayUntil: Date.now() + 86400_000,
        at: Date.now() - 60_000,
        left: true,
      }),
    )
    await drain(b.client, 'alice')
    expect(sent(b)).toEqual(['message-kept-01'])
    expect(stored()).toEqual([at('message-kept-01')])
    // Another tab keeps a click, and is closed before it has sent it
    elsewhere('click-left-02')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent(b)).toEqual(['message-kept-01'])
    // Its hold runs out, and the click goes from here, once
    await vi.advanceTimersByTimeAsync(11_000)
    expect(sent(b)).toEqual(['message-kept-01', 'click-left-02'])
    await vi.advanceTimersByTimeAsync(600_000)
    expect(sent(b)).toEqual(['message-kept-01', 'click-left-02'])
    expect(stored()).toEqual([at('message-kept-01')])
  })

  test('begins nothing for what is let go of, refused, someone else’s or another pairing’s, and leaves nothing running once sent', async () => {
    const b = backend([{ actionId: 'a1' }, { actionId: 'a2' }])
    deaf = recoverLeftovers(b.client, 'alice')
    // Said many times at once, as a tab says when it keeps several clicks: one sending, for all of them
    for (let i = 0; i < 20; i++) elsewhere('click-burst-01', { at: Date.now() - 60_000, held: undefined, left: true })
    await vi.advanceTimersByTimeAsync(100)
    expect(sent(b)).toEqual(['click-burst-01'])
    // This tab's own sending removed the click. The other tabs that hear of that, and of what they
    // remove or keep as refused in turn, set nothing going here again
    window.dispatchEvent(new StorageEvent('storage', { key: at('click-burst-01'), newValue: null }))
    elsewhere('message-refused', { refused: 'No.', held: undefined, left: true, at: Date.now() - 60_000 })
    // A click from before the browser was paired again, and one of Bob's
    elsewhere('click-old-pairing', { session: 'session-0', held: undefined, left: true, at: Date.now() - 60_000 })
    const bobs = JSON.stringify({ user: 'bob', artifactId: 'page1', envelope: envelope('click-bobs-01'), format: 2, session: 'session-1', at: 0 })
    localStorage.setItem('it.outbox.bob.page1.click-bobs-01', bobs)
    window.dispatchEvent(new StorageEvent('storage', { key: 'it.outbox.bob.page1.click-bobs-01', newValue: bobs }))
    window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null }))
    await vi.advanceTimersByTimeAsync(600_000)
    expect(sent(b)).toEqual(['click-burst-01'])
    // Nothing is waiting to look again, here or for anyone
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a click or typed message given up with nobody there to be told', () => {
  const TYPED_TEXT = 'what-the-person-typed'
  /** A click or typed message kept for later under a pairing, as a page leaves it. */
  const left = (user: string, session: string, id: string, over: Record<string, unknown> = {}) =>
    localStorage.setItem(
      `it.outbox.${user}.page1.${id}`,
      JSON.stringify({
        user,
        artifactId: 'page1',
        envelope: envelope(id, { payload: JSON.stringify({ typed: TYPED_TEXT }) }),
        format: 2,
        session,
        replayUntil: Date.now() + 86400_000,
        at: Date.now() - 60_000,
        left: true,
        ...over,
      }),
    )
  const typed = { operation: { kind: 'message', text: TYPED_TEXT } }
  const TOO_OLD = Date.now() - 8 * 86_400_000
  const counts = () => Object.keys(localStorage).filter((k) => k.startsWith('it.givenup.'))
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    outboxBelongsTo(null)
  })

  test('too old to send when the site starts, it is said to its person under the pairing it was made under, with nothing of what it carried', () => {
    // The site starts, and does not know yet whether the browser is paired
    outboxBelongsTo(null)
    left('alice', 'session-1', 'click-old-0001', { at: TOO_OLD })
    left('alice', 'session-1', 'typed-old-0001', { at: TOO_OLD, ...typed })
    // One the person was already shown as refused is not said again
    left('alice', 'session-1', 'typed-old-0002', { at: TOO_OLD, ...typed, refused: 'No.' })
    left('alice', 'session-1', 'click-new-0001')
    left('bob', 'session-7', 'click-old-0002', { at: TOO_OLD })
    dropOld()
    expect(stored()).toEqual(['it.outbox.alice.page1.click-new-0001'])
    // Nothing of what any of them carried, nor which they were, is kept for saying so
    for (const k of counts()) expect(localStorage.getItem(k)).not.toMatch(/what-the-person-typed|click-old|typed-old/)
    // The browser is Alice's, under the pairing those were made under
    outboxBelongsTo('alice', 'session-1')
    expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 1 })
    expect(givenUpFor('bob')).toBeNull()
    // Bob's is never said here, and is not kept to be
    expect(counts()).toEqual(['it.givenup.alice'])
    // Seen: it is said no more
    seenGivenUp('alice')
    expect(givenUpFor('alice')).toBeNull()
    expect(counts()).toEqual([])
  })

  test('too old to send under two pairings when the site starts, it is said under the one the browser turns out to have, and under no other', () => {
    outboxBelongsTo(null)
    // Given up in this order, the later under the earlier pairing
    left('alice', 'session-1', 'click-old-0011', { at: TOO_OLD })
    dropOld()
    left('alice', 'session-0', 'click-old-0012', { at: TOO_OLD })
    left('alice', 'session-0', 'typed-old-0011', { at: TOO_OLD, ...typed })
    dropOld()
    outboxBelongsTo('alice', 'session-1')
    expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
    // The other pairing's is let go of, and is never said
    for (const k of counts()) expect(localStorage.getItem(k)).not.toMatch(/session-0/)
    outboxBelongsTo('alice', 'session-0')
    expect(givenUpFor('alice')).toBeNull()
    expect(counts()).toEqual([])
  })

  test('refused for good once its page had gone, it is said, and a typed message stays shown as refused instead', async () => {
    outboxBelongsTo('alice', 'session-1')
    left('alice', 'session-1', 'click-gone-0001')
    left('alice', 'session-1', 'typed-gone-0001', typed)
    const b = backend([refuse('invalid'), refuse('invalid')])
    await drain(b.client, 'alice')
    expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
    expect(stored()).toEqual(['it.outbox.alice.page1.typed-gone-0001'])
    // And one refused for good just after its page went, before it was ever left for later
    const late = backend([refuse('not_found')])
    await expect(submit(late.client, 'alice', 'page1', envelope('click-gone-0002'), () => false)).rejects.toBeInstanceOf(ConvexError)
    expect(givenUpFor('alice')).toEqual({ clicks: 2, messages: 0 })
    // A page still there is told itself, and nothing more is said
    const told = backend([refuse('not_found')])
    await expect(submit(told.client, 'alice', 'page1', envelope('click-told-0001'))).rejects.toBeInstanceOf(ConvexError)
    expect(givenUpFor('alice')).toEqual({ clicks: 2, messages: 0 })
  })

  test('a typed message whose page is there no more is given up as a click is, and is kept for the page to offer it to be copied while that is open here', async () => {
    outboxBelongsTo('alice', 'session-1')
    pagesOpen.add('page1')
    left('alice', 'session-1', 'typed-gone-0002', typed)
    await drain(backend([refuse('not_found')]).client, 'alice')
    expect([givenUpFor('alice'), pendingMessages('alice', 'page1').map((m) => m.text)]).toEqual([null, [TYPED_TEXT]])
    dismissMessage('alice', 'page1', 'typed-gone-0002')
    pagesOpen.delete('page1')
    left('alice', 'session-1', 'typed-gone-0003', typed)
    await drain(backend([refuse('not_found')]).client, 'alice')
    expect([givenUpFor('alice'), stored()]).toEqual([{ clicks: 0, messages: 1 }, []])
    // What was typed to a workspace is shown refused in the workspace, as before
    left('alice', 'session-1', 'typed-gone-0004', { operation: { ...typed.operation, workspace: 'wabc' } })
    await drain(backend([refuse('not_found')]).client, 'alice')
    expect([givenUpFor('alice'), stored()]).toEqual([{ clicks: 0, messages: 1 }, ['it.outbox.alice.page1.typed-gone-0004']])
  })

  test('a typed message It is there for and does not take yet says why while it waits, and no more once it was taken', async () => {
    outboxBelongsTo('alice', 'session-1')
    const why = () => pendingMessages('alice', 'page1').map((m) => m.notYet)
    left('alice', 'session-1', 'typed-waits-0001', typed)
    await drain(backend([new ConvexError({ code: 'limit', message: 'Too many actions on this page are waiting for its agent.' })]).client, 'alice')
    expect(why()).toEqual(['Too many actions on this page are waiting for its agent'])
    // Trouble in It is said to be that, and never in the words of the backend's own client
    await drain(backend([new Error('[CONVEX M(actions:message)] [Request ID: 0123] Server Error')]).client, 'alice')
    expect(why()).toEqual(['Something went wrong in It'])
    await drain(backend([{ actionId: 'a1' }]).client, 'alice')
    expect(why()).toEqual([])
  })

  test('a click lost to trouble in It is said to have met that, in words for a person', () => {
    noteLost('alice', 'page1', new Error('[CONVEX M(actions:submit)] [Request ID: 0123] Server Error\n  Called by client'))
    expect(refusedLately('alice', 'page1')?.why).toBe('Something went wrong. Try again.')
    noteLost('alice', 'page1', new Error('A stored value is at most 64 KB.'))
    expect(refusedLately('alice', 'page1')?.why).toBe('A stored value is at most 64 KB.')
  })

  test('is said under no other pairing, nor once the browser is signed out, and brings back nothing', async () => {
    outboxBelongsTo('alice', 'session-1')
    left('alice', 'session-1', 'click-old-0003', { at: TOO_OLD })
    dropOld()
    expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
    // The browser is paired again for Alice: that was another pairing's, and goes
    outboxBelongsTo('alice', 'session-2')
    expect(givenUpFor('alice')).toBeNull()
    expect(counts()).toEqual([])
    // A tab still under the old pairing gives up another and counts it: still not said under this one
    outboxBelongsTo('alice', 'session-1')
    left('alice', 'session-1', 'click-old-0004', { at: TOO_OLD })
    dropOld()
    outboxBelongsTo('alice', 'session-2')
    expect(givenUpFor('alice')).toBeNull()
    // Nor to someone else the browser is paired for, nor to nobody
    outboxBelongsTo('alice', 'session-1')
    left('alice', 'session-1', 'click-old-0005', { at: TOO_OLD })
    dropOld()
    outboxBelongsTo('bob', 'session-1')
    expect([givenUpFor('alice'), givenUpFor('bob')]).toEqual([null, null])
    outboxBelongsTo('alice', 'session-1')
    left('alice', 'session-1', 'click-old-0006', { at: TOO_OLD })
    dropOld()
    outboxBelongsTo(null)
    expect(counts()).toEqual([])
    // And paired again under that same pairing, nothing given up comes back, to be said or to be sent
    outboxBelongsTo('alice', 'session-1')
    expect(givenUpFor('alice')).toBeNull()
    expect(stored()).toEqual([])
    const b = backend([])
    await drain(b.client, 'alice')
    expect(b.calls).toEqual([])
  })

  test('another tab’s saying it was seen is heard here, and sends nothing', async () => {
    vi.useFakeTimers()
    try {
      outboxBelongsTo('alice', 'session-1')
      const b = backend([])
      const deaf = recoverLeftovers(b.client, 'alice')
      const heard = vi.fn()
      const unwatch = watchOutbox(heard)
      localStorage.setItem('it.givenup.alice', JSON.stringify({ session: 'session-1', clicks: 1, messages: 0 }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.givenup.alice', newValue: localStorage.getItem('it.givenup.alice') }))
      await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1))
      localStorage.removeItem('it.givenup.alice')
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.givenup.alice', newValue: null }))
      await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2))
      await vi.advanceTimersByTimeAsync(600_000)
      expect(b.calls).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
      unwatch()
      deaf()
    } finally {
      vi.useRealTimers()
    }
  })

  /** Storage with no room for anything more until something kept in it is let go of. */
  const fullUntilGone = (key: string) => {
    const setItem = Storage.prototype.setItem
    return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (this.getItem(key) !== null) throw new Error('QuotaExceededError')
      setItem.call(this, k, v)
    })
  }
  /** Storage with no room for anything more at all. */
  const full = () =>
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

  test('too old to send with storage full, it is let go of first and the room it took is used to say so', async () => {
    outboxBelongsTo('alice', 'session-1')
    left('alice', 'session-1', 'click-full-0001', { at: TOO_OLD })
    fullUntilGone('it.outbox.alice.page1.click-full-0001')
    const heard = vi.fn(() => givenUpFor('alice'))
    const unwatch = watchOutbox(heard)
    dropOld()
    expect(stored()).toEqual([])
    expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
    expect(counts()).toEqual(['it.givenup.alice'])
    // Whatever shows it is told only once the count is there to show
    await vi.waitFor(() => expect(heard).toHaveBeenCalledOnce())
    expect(heard).toHaveReturnedWith({ clicks: 1, messages: 0 })
    unwatch()
    // And the same when it is found too old while the outbox is being sent
    left('alice', 'session-1', 'click-full-0002', { at: TOO_OLD })
    vi.restoreAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    fullUntilGone('it.outbox.alice.page1.click-full-0002')
    const b = backend([])
    await drain(b.client, 'alice')
    expect(b.calls).toEqual([])
    expect(stored()).toEqual([])
    expect(givenUpFor('alice')).toEqual({ clicks: 2, messages: 0 })
  })

  test('too old to send with storage that takes nothing, it is still said in this page, and kept once storage has room', () => {
    outboxBelongsTo('alice', 'session-1')
    left('alice', 'session-1', 'click-full-0003', { at: TOO_OLD })
    let refusing = full()
    dropOld()
    expect(stored()).toEqual([])
    expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
    expect(counts()).toEqual([])
    // Said under this pairing only, as one kept would be
    outboxBelongsTo('alice', 'session-2')
    expect(givenUpFor('alice')).toBeNull()
    outboxBelongsTo('alice', 'session-1')
    refusing.mockRestore()
    left('alice', 'session-1', 'click-full-0004', { at: TOO_OLD })
    refusing = full()
    dropOld()
    expect(stored()).toEqual([])
    expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
    // Storage has room again: the next change writes it, with nothing of what it carried
    refusing.mockRestore()
    left('alice', 'session-1', 'click-old-0099', { at: TOO_OLD })
    dropOld()
    expect(givenUpFor('alice')).toEqual({ clicks: 2, messages: 0 })
    expect(JSON.parse(localStorage.getItem('it.givenup.alice') ?? 'null')).toEqual([{ session: 'session-1', clicks: 2, messages: 0 }])
    seenGivenUp('alice')
    expect(givenUpFor('alice')).toBeNull()
  })

  test('refused for good once its page had gone with storage full, it is said, and is gone', async () => {
    outboxBelongsTo('alice', 'session-1')
    left('alice', 'session-1', 'click-gone-0011')
    fullUntilGone('it.outbox.alice.page1.click-gone-0011')
    const b = backend([refuse('invalid')])
    await drain(b.client, 'alice')
    expect(stored()).toEqual([])
    expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
    expect(counts()).toEqual(['it.givenup.alice'])
    // With storage that takes nothing at all, it is still said in this page
    vi.restoreAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    seenGivenUp('alice')
    left('alice', 'session-1', 'click-gone-0012')
    full()
    const again = backend([refuse('invalid')])
    await drain(again.client, 'alice')
    expect(stored()).toEqual([])
    expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
    expect(counts()).toEqual([])
    // Seen in another tab: what this page held of it goes too
    const unwatch = watchOutbox(() => {})
    window.dispatchEvent(new StorageEvent('storage', { key: 'it.givenup.alice', newValue: null }))
    unwatch()
    expect(givenUpFor('alice')).toBeNull()
  })
})

describe('where a click waits for its lock, which the browser gives a moment after it is asked', () => {
  /** The browser's locks, shared by every tab, one holder at a time, given to those that ask in their order once `open` is called. With `late`, as in Chrome for the first that a tab asks for, a tab that sends comes into the row only so long after it asked. */
  function locksOf(late = 0) {
    const rows = new Map<string, Promise<unknown>>()
    const asked: string[] = []
    let open = () => {}
    let shut: Promise<void> | undefined = new Promise((r) => {
      open = r
    })
    const request = async (name: string, options: { ifAvailable?: boolean }, work: (lock: unknown) => Promise<unknown>) => {
      asked.push(name)
      if (late && !options.ifAvailable) await new Promise((r) => setTimeout(r, late))
      const before = rows.get(name)
      if (before && options.ifAvailable) return work(null)
      const mine = (async () => {
        await shut
        await before?.catch(() => {})
        return work({ name })
      })()
      rows.set(name, mine)
      try {
        return await mine
      } finally {
        if (rows.get(name) === mine) rows.delete(name)
      }
    }
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
    return {
      asked,
      open: () => {
        shut = undefined
        open()
      },
    }
  }
  beforeEach(() => outboxBelongsTo('alice', 'session-locks'))
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'locks')
    learnTakes([])
    outboxBelongsTo(null)
  })
  const key = (id: string) => `it.outbox.alice.page1.${id}`

  test('it is kept at once, a message as much as a press: where the tab goes at that very moment, the next one sends it, once', async () => {
    locksOf()
    const gone = backend([])
    void submit(gone.client, 'alice', 'page1', envelope('click-lock-01')).catch(() => {})
    void message(gone.client, 'alice', 'page1', 'typed-lock-01', 'Do not lose me').catch(() => {})
    expect(stored().sort()).toEqual([key('click-lock-01'), key('typed-lock-01')])
    // The tab is gone, and its locks with it. The next one finds both
    vi.resetModules()
    locksOf().open()
    const next = await import('./outbox')
    next.outboxBelongsTo('alice', 'session-locks')
    const b = backend([{ actionId: 'a1' }, { actionId: 'a2' }])
    await next.drain(b.client, 'alice')
    expect(
      b.calls.map((c) => (c as { envelope?: Sent; clientActionId?: string }).envelope?.clientActionId ?? (c as { clientActionId?: string }).clientActionId),
    ).toEqual(['click-lock-01', 'typed-lock-01'])
    expect(stored()).toEqual([])
    next.outboxBelongsTo(null)
  })

  test('the tab beside it, and this one, leave it to the sending that waits for the lock, and it goes once and in its order', async () => {
    const locks = locksOf()
    const b = backend([{ actionId: 'a1' }, { actionId: 'a2' }])
    const sent = [1, 2].map((n) => submit(b.client, 'alice', 'page1', envelope(`click-lock-1${n}`)))
    // Asked for before it was kept: whoever hears of it by its being kept comes after
    expect(locks.asked).toEqual([key('click-lock-11'), key('click-lock-12')])
    expect(onItsWayUntil('alice', 'page1')).not.toBeNull()
    void drain(b.client, 'alice')
    vi.resetModules()
    const beside = await import('./outbox')
    beside.outboxBelongsTo('alice', 'session-locks')
    const other = backend([])
    void beside.drain(other.client, 'alice')
    await new Promise((r) => setTimeout(r, 30))
    expect([b.calls.length, other.calls.length]).toEqual([0, 0])
    locks.open()
    expect((await Promise.all(sent)).map((x) => x.actionId)).toEqual(['a1', 'a2'])
    expect(b.calls.map((c) => (c as { envelope: Sent }).envelope.clientActionId)).toEqual(['click-lock-11', 'click-lock-12'])
    expect([other.calls.length, stored()]).toEqual([0, []])
    beside.outboxBelongsTo(null)
  })

  test('where the browser gives a tab its lock late, the tab beside it leaves alone what it has just kept, and sends it a second later where that tab has gone', async () => {
    vi.useFakeTimers()
    try {
      const locks = locksOf(400)
      locks.open()
      const b = backend([{ actionId: 'a1' }])
      const other = backend([{ actionId: 'a2' }])
      vi.resetModules()
      const beside = await import('./outbox')
      beside.outboxBelongsTo('alice', 'session-locks')
      const pressed = submit(
        b.client,
        'alice',
        'page1',
        envelope('click-late-1', { attended: false }),
        () => true,
        () => Promise.resolve(true),
      )
      void beside.drain(other.client, 'alice')
      await vi.advanceTimersByTimeAsync(3000)
      expect(await pressed).toEqual({ actionId: 'a1' })
      // From the tab it was made in, and as the person's
      expect(b.calls.map((c) => (c as unknown as { envelope: Sent }).envelope.attended)).toEqual([true])
      expect(other.calls).toEqual([])
      // Made in a tab that goes before it has its lock: what it kept is all that is left of it
      const at = Date.now()
      localStorage.setItem(
        key('click-late-2'),
        JSON.stringify({ user: 'alice', artifactId: 'page1', envelope: envelope('click-late-2'), format: 2, session: 'session-locks', at }),
      )
      void beside.drain(other.client, 'alice')
      await vi.advanceTimersByTimeAsync(900)
      expect(other.calls).toEqual([])
      await vi.advanceTimersByTimeAsync(400)
      expect(other.calls.map((c) => (c as unknown as { envelope: Sent }).envelope.clientActionId)).toEqual(['click-late-2'])
      expect(stored()).toEqual([])
      beside.outboxBelongsTo(null)
    } finally {
      vi.useRealTimers()
    }
  })

  test('a lock is asked for as the site starts, so that the first click does not wait for the browser to find out whether there are any', async () => {
    const locks = locksOf()
    vi.resetModules()
    await import('./outbox')
    expect(locks.asked).toHaveLength(1)
    expect(locks.asked[0]).not.toContain('alice')
    // Nothing comes of it where the browser refuses
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: () => Promise.reject(new Error('refused')) } })
    vi.resetModules()
    await import('./outbox')
  })

  test('where the lock is refused, the person is told and it is not sent later; where it is because the tab is going, it stays for the next', async () => {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: () => new Promise((_, no) => setTimeout(() => no(new Error('refused')), 5)) },
    })
    const b = backend([])
    await expect(submit(b.client, 'alice', 'page1', envelope('click-refused-1'))).rejects.toThrow('refused')
    expect(stored()).toEqual([])
    expect(refusedLately('alice', 'page1')?.why).toBe('refused')
    const going = submit(b.client, 'alice', 'page1', envelope('click-refused-2'))
    window.dispatchEvent(new Event('pagehide'))
    await expect(going).rejects.toThrow('refused')
    expect(stored()).toEqual([key('click-refused-2')])
    window.dispatchEvent(new Event('pageshow'))
    localStorage.clear()
  })

  test('as many are taken as before, and the one too many is refused and not kept', async () => {
    const locks = locksOf()
    const b = taking100()
    const sent = Array.from({ length: 101 }, (_, n) => submit(b, 'alice', 'page1', envelope(`click-many-${n}`)).then(() => 'taken', String))
    expect(stored()).toHaveLength(100)
    locks.open()
    const said = await Promise.all(sent)
    expect(said.filter((x) => x === 'taken')).toHaveLength(100)
    expect(said[100]).toMatch(/waiting|too much/i)
    expect(stored()).toEqual([])
  })
  /** A backend that answers nothing until all that were taken have come. */
  function taking100() {
    let n = 0
    let all = () => {}
    const came = new Promise<void>((r) => {
      all = r
    })
    learnTakes(['actions.inOrder'])
    return {
      connectionState: () => ({ isWebSocketConnected: true }),
      mutation: vi.fn(async (fn: unknown) => {
        if (getFunctionName(fn as never) === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
        if (++n === 100) all()
        await came
        return { actionId: 'a' }
      }),
    } as never
  }

  test('one with files is kept at once as any other is, and one that this browser will not store goes from this tab as before', async () => {
    const locks = locksOf()
    const b = backend([{ actionId: 'a1' }])
    const files = submit(b.client, 'alice', 'page1', envelope('click-files-1'), () => true, undefined, [new Blob(['x'])]).catch(() => {})
    expect(stored()).toEqual([key('click-files-1')])
    outboxBelongsTo(null)
    outboxBelongsTo('alice', 'session-locks')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    const sent = submit(b.client, 'alice', 'page1', envelope('click-full-1'))
    locks.open()
    expect(await sent).toEqual({ actionId: 'a1' })
    connected = false
    await expect(submit(b.client, 'alice', 'page1', envelope('click-full-2'))).rejects.toThrow('could not be saved or sent')
    connected = true
    vi.restoreAllMocks()
    await files
    expect(stored()).toEqual([])
  })

  test('where another person signs in before the lock is given, it is neither sent nor left', async () => {
    const locks = locksOf()
    const b = backend([{ actionId: 'never' }])
    const sent = submit(b.client, 'alice', 'page1', envelope('click-lock-31'))
    outboxBelongsTo('bob', 'session-bob')
    expect(stored()).toEqual([])
    locks.open()
    await expect(sent).rejects.toThrow('pairing has ended')
    expect([b.calls.length, stored()]).toEqual([0, []])
  })
})

describe('what is done on one page reaches It in the order it was done', () => {
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
  /** A backend that takes every click after `ms(id)`, and what it was given, in the order it was given. */
  function taking(ms: (id: string) => number | 'never' | Error = () => 0) {
    const got: string[] = []
    const mutation = vi.fn((fn: unknown, args: { envelope?: Sent; clientActionId?: string }) => {
      if (getFunctionName(fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
      const id = args.envelope?.clientActionId ?? args.clientActionId!
      got.push(id)
      const wait = ms(id)
      if (wait === 'never') return new Promise(() => {})
      if (wait instanceof Error) return Promise.reject(wait)
      return new Promise((r) => setTimeout(() => r({ actionId: `of-${id}` }), wait))
    })
    return { client: { mutation, connectionState: () => ({ isWebSocketConnected: connected }) } as never, got }
  }
  const send = (client: never, id: string, judge?: () => Promise<boolean>) => submit(client, 'alice', 'page1', envelope(id), () => true, judge)

  test('when all were held to be judged and come free at once, the last first, and one behind them was not held', async () => {
    const b = taking()
    // Each wait ends a little before the one of the click made before it
    const sent = [1, 2, 3, 4, 5].map((n) => send(b.client, `click-held-${n}`, () => pause(60 - 10 * n).then(() => true)))
    sent.push(send(b.client, 'click-held-6'))
    expect((await Promise.all(sent)).map((r) => r.actionId)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `of-click-held-${n}`))
    expect(b.got).toEqual([1, 2, 3, 4, 5, 6].map((n) => `click-held-${n}`))
    expect(stored()).toEqual([])
  })

  test('and what is typed to its agent goes in the same order, while another page waits for none of it', async () => {
    const b = taking((id) => (id === 'click-slow-1' ? 60 : 0))
    const sent = [send(b.client, 'click-slow-1'), message(b.client, 'alice', 'page1', 'typed-after-1', 'And this')]
    await submit(b.client, 'alice', 'page2', envelope('click-other-1'))
    expect(b.got).toEqual(['click-slow-1', 'click-other-1'])
    await Promise.all(sent)
    expect(b.got).toEqual(['click-slow-1', 'click-other-1', 'typed-after-1'])
  })

  test('one that is refused holds up nothing', async () => {
    const b = taking((id) => (id === 'click-bad-1' ? refuse('invalid') : 0))
    const bad = send(b.client, 'click-bad-1').catch(() => 'refused')
    expect(await send(b.client, 'click-good-2')).toEqual({ actionId: 'of-click-good-2' })
    expect(await bad).toBe('refused')
  })

  test('one that gets no answer holds up the rest for half a minute of being connected, and not for good', async () => {
    vi.useFakeTimers()
    try {
      const b = taking((id) => (id === 'click-stuck-1' ? 'never' : 0))
      void send(b.client, 'click-stuck-1').catch(() => {})
      void send(b.client, 'click-stuck-2').catch(() => {})
      void send(b.client, 'click-stuck-3').catch(() => {})
      connected = false
      await vi.advanceTimersByTimeAsync(120_000)
      expect(b.got).toEqual(['click-stuck-1'])
      connected = true
      await vi.advanceTimersByTimeAsync(IN_FRONT_MS - 2000)
      expect(b.got).toEqual(['click-stuck-1'])
      await vi.advanceTimersByTimeAsync(3000)
      expect(b.got).toEqual(['click-stuck-1', 'click-stuck-2', 'click-stuck-3'])
    } finally {
      vi.useRealTimers()
      outboxBelongsTo(null)
    }
  })

  test('each goes without waiting for the answer to the one before, which it names, to a backend that takes them so', async () => {
    learnTakes(['actions.inOrder'])
    try {
      const b = taking(() => 100)
      const sent = [1, 2, 3].map((n) => send(b.client, `click-quick-${n}`))
      await pause(50)
      expect(b.got).toEqual(['click-quick-1', 'click-quick-2', 'click-quick-3'])
      const args = vi.mocked((b.client as { mutation: Mock }).mutation).mock.calls.flatMap(([, a]) => (a.envelope ? [a.behind] : []))
      expect(args).toEqual([undefined, 'click-quick-1', 'click-quick-2'])
      await Promise.all(sent)
      // Nothing is on its way any more: the next names nothing
      await send(b.client, 'click-quick-4')
      expect(vi.mocked((b.client as { mutation: Mock }).mutation).mock.calls.at(-1)![1].behind).toBeUndefined()
    } finally {
      learnTakes([])
    }
  })

  describe('a deadline asked for as a page comes up', () => {
    const asks = (client: unknown) => vi.mocked((client as { mutation: Mock }).mutation).mock.calls.map(([fn]) => getFunctionName(fn as never))

    test('is there for the first click, which sets out at once, and is asked for once an hour however many pages come up', async () => {
      outboxBelongsTo('alice', 'session-ready')
      const b = taking()
      readyForClicks(b.client)
      await pause(5)
      readyForClicks(b.client)
      expect(asks(b.client)).toEqual(['actions:replayGrant'])
      const sent = send(b.client, 'click-ready-1')
      // Without a wait for anything: it is on its way by the time the click’s own work is done
      await pause(0)
      expect(asks(b.client)).toEqual(['actions:replayGrant', 'actions:submit'])
      await sent
    })

    test('that has not come back, or failed, holds up no click, which asks for its own', async () => {
      for (const [session, comes] of [
        ['session-late', () => new Promise(() => {})],
        ['session-fails', () => Promise.reject(new Error('Server Error'))],
      ] as const) {
        outboxBelongsTo('alice', session)
        const b = taking()
        vi.mocked((b.client as { mutation: Mock }).mutation).mockImplementationOnce(comes)
        readyForClicks(b.client)
        await pause(5)
        await send(b.client, `click-of-${session}`)
        expect(asks(b.client)).toEqual(['actions:replayGrant', 'actions:replayGrant', 'actions:submit'])
      }
    })

    test('under a pairing that has ended meanwhile is no click’s of the next, and nobody asks for one', async () => {
      outboxBelongsTo('alice', 'session-before')
      const b = taking()
      let comes = (_: { until: number }) => {}
      vi.mocked((b.client as { mutation: Mock }).mutation).mockImplementationOnce(() => new Promise((r) => (comes = r)))
      readyForClicks(b.client)
      outboxBelongsTo('alice', 'session-after')
      comes({ until: 1 })
      await pause(5)
      await send(b.client, 'click-after-1')
      expect(asks(b.client)).toEqual(['actions:replayGrant', 'actions:replayGrant', 'actions:submit'])
      outboxBelongsTo(null)
      readyForClicks(b.client)
      expect(asks(b.client)).toHaveLength(3)
    })
  })

  test('a deadline this tab was given a short while ago is every click’s, and is not asked for again by each', async () => {
    outboxBelongsTo('alice', 'session-quick')
    const b = taking()
    for (const n of [1, 2, 3]) await send(b.client, `click-granted-${n}`)
    const { calls } = vi.mocked((b.client as { mutation: Mock }).mutation).mock
    expect(calls.filter(([fn]) => getFunctionName(fn as never) === 'actions:replayGrant')).toHaveLength(1)
    expect(new Set(calls.flatMap(([, a]) => (a.envelope ? [a.replayUntil] : []))).size).toBe(1)
  })

  test('where one is refused for now with others on their way behind it, they go again after it, one at a time', async () => {
    learnTakes(['actions.inOrder'])
    try {
      // It takes the second at the third asking, and nothing that names what it does not have
      const has: string[] = []
      let refused = 0
      const mutation = vi.fn(async (fn: unknown, { envelope: e, behind }: { envelope: Sent; behind?: string }) => {
        if (getFunctionName(fn as never) === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
        await pause(20)
        if (behind !== undefined && !has.includes(behind)) throw refuse('behind')
        if (e.clientActionId === 'click-again-2' && refused++ < 2) throw refuse('rate_limited', { retryAfterMs: 250 })
        has.push(e.clientActionId)
        return { actionId: `of-${e.clientActionId}` }
      })
      const client = { mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never
      const ids = [1, 2, 3, 4, 5].map((n) => `click-again-${n}`)
      expect((await Promise.all(ids.map((id) => send(client, id)))).map((r) => r.actionId)).toEqual(ids.map((id) => `of-${id}`))
      expect(has).toEqual(ids)
      // Each of those behind it was refused once for it, and waited after that
      const submits = mutation.mock.calls.filter(([fn]) => getFunctionName(fn as never) !== 'actions:replayGrant').length
      expect(submits).toBeLessThanOrEqual(5 + 2 + 3)
      expect(stored()).toEqual([])
    } finally {
      learnTakes([])
    }
  })

  test('however many before it are stuck, one waits for half a minute in all, and those after it no longer than it did', async () => {
    vi.useFakeTimers()
    try {
      // Three left by an earlier tab, each held by another tab that never lets go, and two stuck in this one
      for (const n of [1, 2, 3])
        localStorage.setItem(
          `it.outbox.alice.page1.click-stuck-${n}`,
          JSON.stringify({
            user: 'alice',
            artifactId: 'page1',
            envelope: envelope(`click-stuck-${n}`),
            at: Date.now() - 100 + 10 * n,
            held: Date.now() + 500_000,
          }),
        )
      const b = taking()
      const never = () => new Promise<boolean>(() => {})
      void send(b.client, 'click-stuck-4', never).catch(() => {})
      void send(b.client, 'click-stuck-5', never).catch(() => {})
      void send(b.client, 'click-goes-6').catch(() => {})
      await vi.advanceTimersByTimeAsync(20_000)
      void send(b.client, 'click-goes-7').catch(() => {})
      expect(b.got).toEqual([])
      await vi.advanceTimersByTimeAsync(IN_FRONT_MS - 20_000 + 1500)
      expect(b.got).toEqual(['click-goes-6', 'click-goes-7'])
    } finally {
      vi.useRealTimers()
      outboxBelongsTo(null)
    }
  })

  describe('on a connection that answers nothing', () => {
    /** The connection as the client library tells of it: which one it is, and since when the oldest thing asked over it has had no answer, on this one or on those before. */
    function asking() {
      const got: string[] = []
      const line = { answers: true, count: 1 }
      const open = new Map<() => void, number>()
      const mutation = vi.fn((fn: unknown, args: { envelope?: Sent }) => {
        const deadline = getFunctionName(fn as never) === 'actions:replayGrant'
        if (!deadline) got.push(args.envelope!.clientActionId)
        const answer = deadline ? { until: Date.now() + 6 * 86400_000 } : { actionId: 'took' }
        if (line.answers) return Promise.resolve(answer)
        return new Promise((r) => open.set(() => r(answer), Date.now()))
      })
      const connectionState = () => ({
        isWebSocketConnected: true,
        connectionCount: line.count,
        timeOfOldestInflightRequest: open.size ? new Date(Math.min(...open.values())) : null,
      })
      /** Another connection, over which what had no answer is asked again, and gets one or not. */
      const again = (answers: boolean) => {
        Object.assign(line, { answers, count: line.count + 1 })
        if (!answers) return
        for (const done of open.keys()) done()
        open.clear()
      }
      return { client: { mutation, connectionState } as never, got, line, open, again }
    }
    const clock = async (run: () => Promise<void>) => {
      vi.useFakeTimers()
      outboxBelongsTo('alice', 'session-silent')
      try {
        await run()
      } finally {
        vi.useRealTimers()
        outboxBelongsTo(null)
      }
    }

    test('none overtakes the one before it, which waits for its deadline, however often the line dies without a word', () =>
      clock(async () => {
        const b = asking()
        b.line.answers = false
        void submit(b.client, 'alice', 'page2', envelope('click-other-1')).catch(() => {})
        await vi.advanceTimersByTimeAsync(100)
        void send(b.client, 'click-silent-1').catch(() => {})
        await vi.advanceTimersByTimeAsync(100)
        // The deadline asked for first still comes, and what is done from now on goes under it too
        const [first] = b.open.keys()
        first!()
        b.open.delete(first!)
        await vi.advanceTimersByTimeAsync(100)
        void send(b.client, 'click-silent-2').catch(() => {})
        await vi.advanceTimersByTimeAsync(40_000)
        expect(b.got).toEqual(['click-other-1'])
        for (let k = 0; k < 3; k++) {
          b.again(false)
          await vi.advanceTimersByTimeAsync(40_000)
        }
        expect(b.got).toEqual(['click-other-1'])
        b.again(true)
        await vi.advanceTimersByTimeAsync(1000)
        expect(b.got).toEqual(['click-other-1', 'click-silent-1', 'click-silent-2'])
      }))

    test('what is stuck by itself is passed by as before while the line answers, and for all that one thing asked over it never gets an answer', () =>
      clock(async () => {
        const b = asking()
        // Stuck, as on its file's upload, with nothing asked of It
        void send(b.client, 'click-stuck-1', () => new Promise(() => {})).catch(() => {})
        void send(b.client, 'click-behind-1').catch(() => {})
        await vi.advanceTimersByTimeAsync(IN_FRONT_MS + 1000)
        expect(b.got).toEqual(['click-behind-1'])
        // And one of many that hangs for good: whatever else is asked meanwhile is answered
        b.open.set(() => {}, Date.now())
        void send(b.client, 'click-stuck-2', () => new Promise(() => {})).catch(() => {})
        void send(b.client, 'click-behind-2').catch(() => {})
        await vi.advanceTimersByTimeAsync(IN_FRONT_MS + 65_000)
        expect(b.got).toEqual(['click-behind-1', 'click-behind-2'])
        // That is known from then on, and costs no other its time
        void send(b.client, 'click-stuck-3', () => new Promise(() => {})).catch(() => {})
        void send(b.client, 'click-behind-3').catch(() => {})
        await vi.advanceTimersByTimeAsync(IN_FRONT_MS + 1000)
        expect(b.got).toEqual(['click-behind-1', 'click-behind-2', 'click-behind-3'])
      }))
  })

  describe('once one of them is stuck for half a minute, the others go in the order they were made', () => {
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => {
      vi.useRealTimers()
      outboxBelongsTo(null)
    })
    /** Kept by an earlier tab, and put into the browser's storage in another order than they were made in. */
    const leftBehind = (ids: string[]) => {
      const made = ids.map((id, i) => [id, Date.now() - 60_000 + i] as const)
      for (const [id, at] of [...made].reverse()) keep('alice', id, at)
    }

    test('where one was judged for longer than the one after it, and so has waited for less', async () => {
      const b = taking((id) => (id === 'click-order-1' ? 'never' : 0))
      const slowly = () => new Promise<boolean>((r) => setTimeout(() => r(true), 3000))
      void send(b.client, 'click-order-1').catch(() => {})
      void send(b.client, 'click-order-2', slowly).catch(() => {})
      for (const n of [3, 4]) void send(b.client, `click-order-${n}`).catch(() => {})
      await vi.advanceTimersByTimeAsync(IN_FRONT_MS - 1000)
      expect(b.got).toEqual(['click-order-1'])
      await vi.advanceTimersByTimeAsync(6000)
      expect(b.got).toEqual([1, 2, 3, 4].map((n) => `click-order-${n}`))
    })

    test('where two are pressed at almost the same moment, and the one left behind the stuck one is only now on its way', async () => {
      // However far apart the two are pressed, their half minutes end while it is being sent
      for (const apart of [0, 100, 250, 400]) {
        leftBehind([1, 2].map((n) => `click-apart-${apart}-${n}`))
        const got: string[] = []
        const mutation = vi.fn(async (fn: unknown, { envelope: e }: { envelope: Sent }) => {
          if (getFunctionName(fn as never) === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
          if (e.clientActionId.endsWith('-1')) throw new Error('Server Error')
          await new Promise((r) => setTimeout(r, 400))
          got.push(e.clientActionId)
          return { actionId: 'a' }
        })
        const client = { mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never
        void send(client, `click-apart-${apart}-3`).catch(() => {})
        await vi.advanceTimersByTimeAsync(apart)
        void send(client, `click-apart-${apart}-4`).catch(() => {})
        await vi.advanceTimersByTimeAsync(IN_FRONT_MS + 8000)
        expect(got).toEqual([2, 3, 4].map((n) => `click-apart-${apart}-${n}`))
        localStorage.removeItem(`it.outbox.alice.page1.click-apart-${apart}-1`)
      }
    })

    test('and the one that was stuck goes late, when it comes free: it names nothing before it, and nothing after it waits for it or names it', async () => {
      learnTakes(['actions.inOrder'])
      try {
        const b = taking(() => 100)
        const late = () => new Promise<boolean>((r) => setTimeout(() => r(true), IN_FRONT_MS + 10_000))
        void send(b.client, 'click-late-1', late).catch(() => {})
        for (const n of [2, 3]) void send(b.client, `click-late-${n}`).catch(() => {})
        await vi.advanceTimersByTimeAsync(IN_FRONT_MS + 1000)
        expect(b.got).toEqual(['click-late-2', 'click-late-3'])
        void send(b.client, 'click-late-4').catch(() => {})
        await vi.advanceTimersByTimeAsync(8950)
        // It comes free this moment, and another is made before its answer is there
        await vi.advanceTimersByTimeAsync(100)
        void send(b.client, 'click-late-5').catch(() => {})
        await vi.advanceTimersByTimeAsync(1000)
        expect(b.got).toEqual([2, 3, 4, 1, 5].map((n) => `click-late-${n}`))
        const named = vi.mocked((b.client as { mutation: Mock }).mutation).mock.calls.flatMap(([, x]) => (x.envelope ? [x.behind] : []))
        expect(named).toEqual([undefined, 'click-late-2', undefined, undefined, undefined])
        expect(stored()).toEqual([])
      } finally {
        learnTakes([])
      }
    })

    test('where they were left by an earlier tab, and one of the others meets trouble for a moment', async () => {
      leftBehind([1, 2, 3, 4].map((n) => `click-kept-${n}`))
      let trouble = 1
      const got: string[] = []
      const mutation = vi.fn(async (fn: unknown, { envelope: e }: { envelope: Sent }) => {
        if (getFunctionName(fn as never) === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
        if (e.clientActionId === 'click-kept-1' || (e.clientActionId === 'click-kept-2' && trouble-- > 0)) throw new Error('Server Error')
        got.push(e.clientActionId)
        return { actionId: 'a' }
      })
      void drain({ mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never, 'alice')
      await vi.advanceTimersByTimeAsync(IN_FRONT_MS + 6000)
      expect(got).toEqual([2, 3, 4].map((n) => `click-kept-${n}`))
    })

    test('where what is done now stands behind several left by an earlier tab', async () => {
      leftBehind([1, 2, 3].map((n) => `click-both-${n}`))
      const got: string[] = []
      const mutation = vi.fn(async (fn: unknown, { envelope: e }: { envelope: Sent }) => {
        if (getFunctionName(fn as never) === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
        if (e.clientActionId === 'click-both-1') throw new Error('Server Error')
        // A slow line: each is on its way for a while
        await new Promise((r) => setTimeout(r, 400))
        got.push(e.clientActionId)
        return { actionId: 'a' }
      })
      const client = { mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never
      for (const n of [4, 5]) void send(client, `click-both-${n}`).catch(() => {})
      await vi.advanceTimersByTimeAsync(IN_FRONT_MS + 8000)
      expect(got).toEqual([2, 3, 4, 5].map((n) => `click-both-${n}`))
    })
  })

  test('one that the backend failed at goes a second time before those made after it, whether they were sent already or not', async () => {
    for (const takes of [['actions.inOrder'], []]) {
      learnTakes(takes as never)
      const has: string[] = []
      let failed = 0
      const mutation = vi.fn(async (fn: unknown, { envelope: e, behind }: { envelope: Sent; behind?: string }) => {
        if (getFunctionName(fn as never) === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
        await pause(20)
        if (behind !== undefined && !has.includes(behind)) throw refuse('behind')
        if (e.clientActionId.endsWith('-2') && failed++ < 1) throw new Error('[CONVEX M(actions:submit)] [Request ID: 0123456789abcdef] Server Error')
        has.push(e.clientActionId)
        return { actionId: `of-${e.clientActionId}` }
      })
      const client = { mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never
      const ids = [1, 2, 3, 4].map((n) => `click-again${takes.length}-${n}`)
      expect((await Promise.all(ids.map((id) => send(client, id)))).map((r) => r.actionId)).toEqual(ids.map((id) => `of-${id}`))
      expect(has).toEqual(ids)
    }
    learnTakes([])
  })

  test('while It takes what was left on a page as slowly as it says, what is done now waits for all of it, however long that is', async () => {
    vi.useFakeTimers()
    try {
      // It takes one each two seconds, twenty-five of them
      const got: string[] = []
      let next = 0
      const mutation = vi.fn(async (fn: unknown, { envelope: e }: { envelope: Sent }) => {
        if (getFunctionName(fn as never) === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
        if (Date.now() < next) throw refuse('rate_limited', { retryAfterMs: next - Date.now() })
        next = Date.now() + 2000
        got.push(e.clientActionId)
        return { actionId: 'a' }
      })
      const client = { mutation, connectionState: () => ({ isWebSocketConnected: true }) } as never
      const left = Array.from({ length: 25 }, (_, i) => `click-left-${String(i).padStart(2, '0')}`)
      for (const [i, id] of left.entries()) keep('alice', id, Date.now() - 60_000 + i)
      void send(client, 'click-now-1').catch(() => {})
      void send(client, 'click-now-2').catch(() => {})
      await vi.advanceTimersByTimeAsync(70_000)
      expect(got).toEqual([...left, 'click-now-1', 'click-now-2'])
    } finally {
      vi.useRealTimers()
      outboxBelongsTo(null)
    }
  })

  test('what goes slowly but goes is waited for, and those that wait for something stuck go in their own order in the end', async () => {
    vi.useFakeTimers()
    try {
      // Ten left on the page, each taken after five seconds, and then one with nothing to say for itself
      const b = taking((id) => (id.startsWith('click-slow') ? 5000 : 0))
      const left = Array.from({ length: 10 }, (_, i) => `click-slow-${i}`)
      for (const [i, id] of left.entries()) keep('alice', id, Date.now() - 60_000 + i)
      void drain(b.client, 'alice')
      void send(b.client, 'click-stuck-1', () => new Promise(() => {})).catch(() => {})
      const after = [1, 2, 3, 4].map((n) => `click-after-${n}`)
      for (const id of after) void send(b.client, id).catch(() => {})
      await vi.advanceTimersByTimeAsync(50_000 + IN_FRONT_MS - 2000)
      expect(b.got).toEqual(left)
      await vi.advanceTimersByTimeAsync(5000)
      expect(b.got).toEqual([...left, ...after])
    } finally {
      vi.useRealTimers()
      outboxBelongsTo(null)
    }
  })

  test('what was left on one page waits for nothing that was left on another, though that never ends', async () => {
    const b = taking((id) => (id === 'click-one-1' ? 'never' : 0))
    keep('alice', 'click-one-1', Date.now() - 63_000, 'page-one')
    keep('alice', 'click-two-1', Date.now() - 62_000, 'page-two')
    keep('alice', 'click-two-2', Date.now() - 61_000, 'page-two')
    try {
      void drain(b.client, 'alice')
      await submit(b.client, 'alice', 'page-two', envelope('click-two-3'))
      expect(b.got).toEqual(['click-one-1', 'click-two-1', 'click-two-2', 'click-two-3'])
    } finally {
      outboxBelongsTo(null)
    }
  })

  test('after a reload, what the tab before left unsent goes before what is done now, in its own order', async () => {
    const b = taking((id) => (id === 'click-left-1' ? 40 : 0))
    const before = Date.now() - 1000
    for (const n of [2, 1, 3]) {
      const id = `click-left-${n}`
      localStorage.setItem(
        `it.outbox.alice.page1.${id}`,
        JSON.stringify({ user: 'alice', artifactId: 'page1', envelope: envelope(id), at: before + n, left: true }),
      )
    }
    await Promise.all([send(b.client, 'click-now-4'), send(b.client, 'click-now-5')])
    expect(b.got).toEqual(['click-left-1', 'click-left-2', 'click-left-3', 'click-now-4', 'click-now-5'])
    expect(stored()).toEqual([])
  })

  test('and what another tab still holds goes before it too, for half a minute at most', async () => {
    vi.useFakeTimers()
    try {
      const k = 'it.outbox.alice.page1.click-theirs-1'
      const theirs = (over: object) =>
        localStorage.setItem(k, JSON.stringify({ user: 'alice', artifactId: 'page1', envelope: envelope('click-theirs-1'), at: Date.now() - 100, ...over }))
      theirs({ held: Date.now() + 500_000 })
      const b = taking()
      void send(b.client, 'click-mine-2').catch(() => {})
      await vi.advanceTimersByTimeAsync(IN_FRONT_MS - 3000)
      expect(b.got).toEqual([])
      await vi.advanceTimersByTimeAsync(5000)
      expect(b.got).toEqual(['click-mine-2'])
    } finally {
      vi.useRealTimers()
      outboxBelongsTo(null)
    }
  })
})

describe('a click its tab is hidden or closed on while it is being judged', () => {
  const sent: { url: unknown; init: RequestInit }[] = []
  const lastWords = () =>
    sent.map(({ url, init }) => ({ url, ...init, body: JSON.parse(String(init.body)) as { path: string; args: Record<string, unknown> } }))
  const closing = () => window.dispatchEvent(new Event('pagehide'))
  const hidden = () => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  /** A judge that has not made up its mind, and the click it is judging, sent by a page that is still there. */
  function judged(client: never, id: string, over: Partial<Sent> = {}, files: Blob[] = [], page = 'page1') {
    let decide: (attended: boolean) => void = () => {}
    const sending = submit(
      client,
      'alice',
      page,
      envelope(id, { attended: false, ...over }),
      () => true,
      () => new Promise((r) => (decide = r)),
      files,
    ).catch((e: unknown) => e)
    return { sending, decide: (attended: boolean) => decide(attended) }
  }
  const pauseFor = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const settle = () => pauseFor(10)
  const keptOn = (page: string, id: string) =>
    JSON.parse(localStorage.getItem(`it.outbox.alice.${page}.${id}`) ?? 'null') as { replayUntil?: number; envelope: Sent } | null
  const kept = (id: string) => keptOn('page1', id)
  /** Until a click with files is kept, which waits for the files to be, in time of its own. */
  const isKept = async (id: string) => {
    for (let i = 0; i < 500 && !kept(id); i++) await settle()
  }
  /** The deadlines a stand-in for the backend has given, in the order it gave them. */
  const granted = (client: never) => {
    const { mock } = (client as { mutation: ReturnType<typeof vi.fn> }).mutation
    return Promise.all(
      mock.calls.flatMap(([fn], i) =>
        getFunctionName(fn as never) === 'actions:replayGrant' ? [(mock.results[i]!.value as Promise<{ until: number }>).then((g) => g.until)] : [],
      ),
    )
  }

  beforeEach(() => {
    outboxBelongsTo('alice', 'session-1')
    held.token = 'a-token'
    sent.length = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((url: unknown, init: RequestInit) => {
        sent.push({ url, init })
        return Promise.resolve(new Response('{}'))
      }),
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(document, 'visibilityState')
  })

  test('is sent as the tab closes, in a request the browser keeps going, as the page’s own click under the deadline it keeps', async () => {
    const b = backend(['never'])
    const one = judged(b.client, 'click-closing-01')
    await settle()
    expect(b.calls).toEqual([])
    // Its deadline has come back, and is kept in this tab alone until the click is sent under it
    const [deadline] = await granted(b.client)
    expect(deadline).toBeGreaterThan(Date.now())
    expect(kept('click-closing-01')?.replayUntil).toBeUndefined()
    closing()
    expect(lastWords()).toEqual([
      {
        url: '/api/mutation',
        method: 'POST',
        keepalive: true,
        headers: { 'content-type': 'application/json', authorization: 'Bearer a-token' },
        body: {
          path: getFunctionName(api.actions.submit),
          format: 'json',
          args: {
            artifactId: 'page1',
            displayKey: 'a-display-key-000001',
            envelope: { ...envelope('click-closing-01'), attended: false },
            expectedSession: 'session-1',
            replayUntil: deadline,
          },
        },
      },
    ])
    // Still kept, under the same deadline, until an answer is heard: by this tab if it is still there, or by the next to open the site
    await settle()
    expect(kept('click-closing-01')?.replayUntil).toBe(deadline)
    // And the tab, still there, sends it as the same click, though the person turns out to have been there
    one.decide(true)
    await settle()
    expect(b.calls.map((c) => c.envelope)).toEqual([{ ...envelope('click-closing-01'), attended: false }])
    expect(b.calls[0]).toMatchObject({ replayUntil: deadline, expectedSession: 'session-1' })
    // Once only, however often the tab is hidden or closed after
    hidden()
    closing()
    expect(sent).toHaveLength(1)
  })

  test('is sent as the tab is hidden, which is all a phone may say before it ends the tab, and not again as it closes', async () => {
    const b = backend([{ actionId: 'a1' }])
    const one = judged(b.client, 'click-hidden-001')
    await settle()
    hidden()
    closing()
    expect(lastWords().map((w) => w.body.args.envelope)).toEqual([{ ...envelope('click-hidden-001'), attended: false }])
    expect(await one.sending).toEqual({ actionId: 'a1' })
    expect(b.calls.map((c) => c.envelope.attended)).toEqual([false])
    expect(stored()).toEqual([])
  })

  test('a tab still there after it was hidden takes the answer to that request for what became of the click, where It accepted it', async () => {
    vi.mocked(fetch).mockImplementationOnce((url, init) => {
      sent.push({ url, init: init as RequestInit })
      return Promise.resolve(new Response(JSON.stringify({ status: 'success', value: { actionId: 'a-closing' } })))
    })
    const b = backend([{ actionId: 'never-asked' }])
    const one = judged(b.client, 'click-taken-0001')
    await settle()
    hidden()
    expect(await one.sending).toEqual({ actionId: 'a-closing' })
    expect(b.calls).toEqual([])
    expect(stored()).toEqual([])
  })

  test('and sends the click itself only once that request has been answered otherwise, so that the page is never told it failed while that request may yet be taken', async () => {
    let answer: (r: Response) => void = () => {}
    vi.mocked(fetch).mockImplementationOnce((url, init) => {
      sent.push({ url, init: init as RequestInit })
      return new Promise<Response>((r) => (answer = r))
    })
    const b = backend([{ actionId: 'a1' }])
    const one = judged(b.client, 'click-waits-0001')
    await settle()
    hidden()
    one.decide(true)
    await settle()
    expect(sent).toHaveLength(1)
    expect(b.calls).toEqual([])
    expect(stored()).toEqual(['it.outbox.alice.page1.click-waits-0001'])
    answer(new Response(JSON.stringify({ status: 'error', errorMessage: 'limit' }), { status: 400 }))
    expect(await one.sending).toEqual({ actionId: 'a1' })
    expect(b.calls.map((c) => c.envelope)).toEqual([{ ...envelope('click-waits-0001'), attended: false }])
    expect(stored()).toEqual([])
  })

  test('several are sent oldest first, each as itself', async () => {
    const b = backend(['never', 'never'])
    judged(b.client, 'click-several-01')
    await settle()
    judged(b.client, 'click-several-02')
    await settle()
    closing()
    expect(lastWords().map((w) => (w.body.args.envelope as Sent).clientActionId)).toEqual(['click-several-01', 'click-several-02'])
  })

  test('to a backend that takes several at once, those of one page go in one request, in their order, with what waits behind them', async () => {
    learnTakes(['actions.inOrder'])
    try {
      vi.mocked(fetch).mockImplementationOnce((url, init) => {
        sent.push({ url, init: init as RequestInit })
        return Promise.resolve(new Response(JSON.stringify({ status: 'success', value: [{ actionId: 'a1' }, { actionId: 'a2' }, null] })))
      })
      const b = backend([{ actionId: 'a3' }])
      const one = judged(b.client, 'click-together-1')
      // Known at once to be the person's, and typed: each behind the one still being judged
      const two = submit(b.client, 'alice', 'page1', envelope('click-together-2', { attended: true }))
      const three = message(b.client, 'alice', 'page1', 'typed-together-3', 'And this')
      await settle()
      closing()
      expect(lastWords().map((w) => w.body.path)).toEqual(['actions:together'])
      const { calls } = lastWords()[0]!.body.args as { calls: { kind: string; args: { envelope?: Sent; clientActionId?: string } }[] }
      expect(calls.map((c) => [c.kind, c.args.envelope?.clientActionId ?? c.args.clientActionId, c.args.envelope?.attended])).toEqual([
        ['submit', 'click-together-1', false],
        ['submit', 'click-together-2', true],
        ['message', 'typed-together-3', undefined],
      ])
      expect(await one.sending).toEqual({ actionId: 'a1' })
      expect(await two).toEqual({ actionId: 'a2' })
      // What It did not take then is sent by the tab, where it is still there
      expect(await three).toEqual({ actionId: 'a3' })
      expect(b.calls).toHaveLength(1)
      expect(stored()).toEqual([])
    } finally {
      learnTakes([])
    }
  })

  test('one that the connection already has, and It has not answered, is sent again with those behind it, in its place', async () => {
    learnTakes(['actions.inOrder'])
    try {
      const b = backend(['never', 'never'])
      void submit(b.client, 'alice', 'page1', envelope('click-on-way-1')).catch(() => {})
      void submit(b.client, 'alice', 'page1', envelope('click-on-way-2')).catch(() => {})
      judged(b.client, 'click-on-way-3')
      await settle()
      expect(b.calls.map((c) => c.envelope.clientActionId)).toEqual(['click-on-way-1', 'click-on-way-2'])
      closing()
      expect(lastWords().map((w) => w.body.path)).toEqual(['actions:together'])
      const { calls } = lastWords()[0]!.body.args as { calls: { args: { envelope: Sent; replayUntil: number; behind?: string } }[] }
      expect(calls.map((c) => c.args.envelope.clientActionId)).toEqual(['click-on-way-1', 'click-on-way-2', 'click-on-way-3'])
      // As it was sent before, under its own deadline
      const { behind, ...first } = b.calls[0] as unknown as Record<string, unknown>
      expect([behind, calls[0]!.args]).toEqual([undefined, first])
    } finally {
      learnTakes([])
    }
  })

  test('none goes as the tab closes before one made earlier on its page that cannot go then', async () => {
    const b = backend(['never', 'never'])
    judged(b.client, 'click-photo-01', {}, [new File(['a photo'], 'photo.txt')])
    judged(b.client, 'click-photo-02')
    judged(b.client, 'click-elsewhere', {}, [], 'page2')
    await pauseFor(50)
    closing()
    expect(lastWords().map((w) => (w.body.args.envelope as Sent).clientActionId)).toEqual(['click-elsewhere'])
  })

  test('nothing is sent as the tab closes for a click whose judging is over, which has gone its own way', async () => {
    const b = backend([{ actionId: 'a1' }])
    const one = judged(b.client, 'click-judged-002')
    await settle()
    one.decide(true)
    expect(await one.sending).toEqual({ actionId: 'a1' })
    expect(b.calls.map((c) => c.envelope.attended)).toEqual([true])
    closing()
    expect(sent).toEqual([])
  })

  test('nor for a click made with nobody judging it', async () => {
    const b = backend(['never'])
    void submit(b.client, 'alice', 'page1', envelope('click-unjudged-1')).catch(() => {})
    await settle()
    closing()
    expect(sent).toEqual([])
  })

  /** A backend that takes clicks and never gives a deadline. */
  const noDeadline = () =>
    ({
      mutation: vi.fn((fn: unknown) => (getFunctionName(fn as never) === 'actions:replayGrant' ? new Promise(() => {}) : Promise.resolve({ actionId: 'a2' }))),
      connectionState: () => ({ isWebSocketConnected: true }),
    }) as never

  test('a click is left as it was, to be judged and sent by the tab or when the site is next opened, where it cannot go as the tab closes', async () => {
    // No deadline yet, and none given to this tab before: it is not sent with none, and never with one of its own making
    const waits = judged(noDeadline(), 'click-nogrant-01', {}, [], 'page2')
    await settle()
    closing()
    expect(sent).toEqual([])
    expect(keptOn('page2', 'click-nogrant-01')?.replayUntil).toBeUndefined()
    // The tab, still there, judges it, and it waits for its deadline as before
    waits.decide(true)
    await settle()
    // No token held: nothing is sent without one
    held.token = null
    const b = backend([{ actionId: 'a1' }])
    const one = judged(b.client, 'click-notoken-01')
    await settle()
    closing()
    expect(sent).toEqual([])
    one.decide(true)
    expect(await one.sending).toEqual({ actionId: 'a1' })
    expect(b.calls.map((c) => c.envelope.attended)).toEqual([true])
    held.token = 'a-token'
    // Too large for what may go as the tab closes
    const large = judged(backend([{ actionId: 'a3' }]).client, 'click-large-0001', { payload: '"'.repeat(31 * 1024) })
    await settle()
    closing()
    expect(sent).toEqual([])
    large.decide(true)
    expect(await large.sending).toEqual({ actionId: 'a3' })
  })

  test('a click whose own deadline has not come back is sent under the one this tab was given last under the same session, kept with it first', async () => {
    const first = backend([{ actionId: 'a1' }])
    expect(await submit(first.client, 'alice', 'page1', envelope('click-earlier-01'))).toEqual({ actionId: 'a1' })
    const given = (first.client as { mutation: { mock: { results: { value: Promise<{ until?: number }> }[] } } }).mutation.mock.results[0]!.value
    const deadline = (await given).until
    expect(deadline).toBeGreaterThan(Date.now())
    judged(noDeadline(), 'click-nogrant-02')
    await settle()
    closing()
    expect(lastWords().map((w) => [(w.body.args.envelope as Sent).clientActionId, w.body.args.replayUntil])).toEqual([['click-nogrant-02', deadline]])
    expect(kept('click-nogrant-02')?.replayUntil).toBe(deadline)
  })

  test('but not one given under another session, nor one with little time left', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const first = backend([{ actionId: 'a1' }])
      expect(await submit(first.client, 'alice', 'page1', envelope('click-earlier-02'))).toEqual({ actionId: 'a1' })
      // Days later the deadline it was given has less than an hour to run
      vi.setSystemTime(Date.now() + 6 * 86400_000 - 30 * 60_000)
      judged(noDeadline(), 'click-nogrant-03')
      await settle()
      closing()
      expect(sent).toEqual([])
    } finally {
      vi.useRealTimers()
    }
    outboxBelongsTo('alice', 'session-2')
    judged(noDeadline(), 'click-nogrant-04')
    await settle()
    closing()
    expect(sent).toEqual([])
  })

  test('a click that carries files is left for the tab, which sends its files first', async () => {
    const b = backend(['never'])
    judged(b.client, 'click-files-0001', { payload: '{"photo":{"file":1}}' }, [new Blob(['a photo'], { type: 'image/jpeg' })])
    await settle()
    closing()
    expect(sent).toEqual([])
  })

  test('a click made under a pairing that has ended is not sent as the tab closes, under the one there is now', async () => {
    const b = backend(['never'])
    judged(b.client, 'click-paired-001')
    await settle()
    outboxBelongsTo('alice', 'session-2')
    closing()
    expect(sent).toEqual([])
    outboxBelongsTo('alice', 'session-1')
  })
  /**
   * A stand-in for the backend that gives a fresh deadline when asked, six days on, takes files,
   * and refuses a click under a deadline that has run out, as It does.
   */
  function strict() {
    const given: number[] = []
    const calls: { envelope: Sent; replayUntil?: number }[] = []
    const late = (args: { replayUntil?: number }) => args.replayUntil === undefined || args.replayUntil <= Date.now()
    const client = {
      mutation: vi.fn((fn: unknown, args: { envelope: Sent; replayUntil?: number }) => {
        if (getFunctionName(fn as never) === 'actions:replayGrant') {
          given.push(Date.now() + 6 * 86400_000)
          return Promise.resolve({ until: given.at(-1) })
        }
        calls.push(args)
        return late(args) ? Promise.reject(refuse('conflict')) : Promise.resolve({ actionId: `a-${calls.length}` })
      }),
      action: vi.fn((_fn: unknown, args: { replayUntil?: number }) =>
        late(args) ? Promise.reject(refuse('conflict')) : Promise.resolve({ stored: true, id: 'files-1' }),
      ),
      connectionState: () => ({ isWebSocketConnected: true }),
    } as never
    return { client, given, calls }
  }
  /**
   * The site opened again in this browser, so many days on, in a fresh tab: what it sends of the
   * clicks this browser kept, to a backend that gives a fresh deadline when asked and refuses one
   * that has run out, as It does.
   */
  async function reopened(days: number) {
    vi.setSystemTime(Date.now() + days * 86400_000)
    for (const key of stored()) localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), held: Date.now() - 45_000 }))
    const bytes = bytesKept()
    vi.resetModules()
    ;(await import('./kept')).keepBytesIn(bytes)
    const later = await import('./outbox')
    later.outboxBelongsTo('alice', 'session-1')
    const { client, given, calls } = strict()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await later.drain(client, 'alice')
    const givenUp = later.givenUpFor('alice')
    later.outboxBelongsTo(null)
    vi.restoreAllMocks()
    return { given, calls, givenUp }
  }

  test('a click that cannot go as the tab closes keeps no deadline until it is sent, so the site opened again days later sends it under a fresh one, though the one asked for as it was judged has run out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // The browser keeps the click's files, as one with IndexedDB does
    const before: ByteStore = bytesKept()
    keepBytesIn(inMemory())
    try {
      const b = backend(['never', 'never'])
      judged(b.client, 'click-files-0002', { payload: '{"photo":{"file":1}}' }, [new Blob(['a photo'], { type: 'image/jpeg' })])
      judged(b.client, 'click-large-0002', { payload: '"'.repeat(31 * 1024) })
      await isKept('click-files-0002')
      await settle()
      // Both are kept, and the deadline for both came back while they were judged, and neither went as the tab closed
      expect(stored().sort()).toEqual(['it.outbox.alice.page1.click-files-0002', 'it.outbox.alice.page1.click-large-0002'])
      expect(await granted(b.client)).toHaveLength(1)
      closing()
      expect(sent).toEqual([])
      expect(kept('click-files-0002')?.replayUntil).toBeUndefined()
      expect(kept('click-large-0002')?.replayUntil).toBeUndefined()
      // Opened again after the deadlines given then have run out, and within the week a click is kept for
      const { given, calls, givenUp } = await reopened(6.5)
      expect(calls.map((c) => [c.envelope.clientActionId, c.replayUntil]).sort()).toEqual([
        ['click-files-0002', expect.any(Number)],
        ['click-large-0002', expect.any(Number)],
      ])
      for (const c of calls) expect(given).toContain(c.replayUntil)
      expect(givenUp).toBeNull()
      expect(stored()).toEqual([])
    } finally {
      keepBytesIn(before)
      vi.useRealTimers()
    }
  })

  test('a click sent as the tab closes keeps the deadline it went under, for the tab still there and for the site opened again, and not one given after', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // This tab was given a deadline before, under the same session
      const first = backend([{ actionId: 'a1' }])
      expect(await submit(first.client, 'alice', 'page1', envelope('click-earlier-03'))).toEqual({ actionId: 'a1' })
      const [earlier] = await granted(first.client)
      // The click's own deadline comes back only after the tab was hidden, and It's answer to what went then is lost
      let give: (g: { until: number }) => void = () => {}
      const calls: { replayUntil?: number }[] = []
      const slow = {
        mutation: vi.fn((fn: unknown, args: { replayUntil?: number }) => {
          if (getFunctionName(fn as never) === 'actions:replayGrant') return new Promise((r) => (give = r))
          calls.push(args)
          return new Promise(() => {})
        }),
        connectionState: () => ({ isWebSocketConnected: true }),
      } as never
      const one = judged(slow, 'click-dispatched')
      await settle()
      hidden()
      expect(lastWords().map((w) => w.body.args.replayUntil)).toEqual([earlier])
      expect(kept('click-dispatched')?.replayUntil).toBe(earlier)
      give({ until: earlier! + 3600_000 })
      await settle()
      expect(kept('click-dispatched')?.replayUntil).toBe(earlier)
      // The tab, still there, sends it again itself under that one, and the tab is then closed with no answer heard
      one.decide(true)
      await settle()
      expect(calls.map((c) => c.replayUntil)).toEqual([earlier])
      expect(kept('click-dispatched')?.replayUntil).toBe(earlier)
      // And the site opened again a day later sends it under that one too, and asks for none
      const again = await reopened(1)
      expect(again.calls.map((c) => [c.envelope.clientActionId, c.replayUntil])).toEqual([['click-dispatched', earlier]])
      expect(again.given).toEqual([])
      expect(stored()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  test('a click left behind as its tab is hidden, and judged only once the tab wakes from days frozen, is sent under a fresh deadline where the one asked for as it was judged has run out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const before: ByteStore = bytesKept()
    keepBytesIn(inMemory())
    try {
      const b = strict()
      const files = judged(b.client, 'click-files-0003', { payload: '{"photo":{"file":1}}' }, [new Blob(['a photo'], { type: 'image/jpeg' })])
      const large = judged(b.client, 'click-large-0003', { payload: '"'.repeat(31 * 1024) })
      await isKept('click-files-0003')
      await settle()
      const asked = [...b.given]
      expect(asked).toHaveLength(1)
      hidden()
      expect(sent).toEqual([])
      // The browser freezes the hidden tab before the judging is done, and wakes it six and a half days later, within the week a click is kept for
      vi.setSystemTime(Date.now() + 6.5 * 86400_000)
      files.decide(true)
      large.decide(true)
      expect(await files.sending).toEqual({ actionId: expect.any(String) })
      expect(await large.sending).toEqual({ actionId: expect.any(String) })
      expect(b.calls.map((c) => c.envelope.clientActionId).sort()).toEqual(['click-files-0003', 'click-large-0003'])
      for (const c of b.calls) {
        expect(asked).not.toContain(c.replayUntil)
        expect(b.given).toContain(c.replayUntil)
      }
      expect(givenUpFor('alice')).toBeNull()
      expect(stored()).toEqual([])
    } finally {
      keepBytesIn(before)
      vi.useRealTimers()
    }
  })

  test('nor is a click sent as its tab is hidden again after the tab wakes from days frozen, under the deadline asked for as it was judged, once that one has run out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // No token held as the tab is first hidden, so nothing goes then
      held.token = null
      const b = strict()
      const one = judged(b.client, 'click-woken-0001')
      await settle()
      hidden()
      expect(sent).toEqual([])
      vi.setSystemTime(Date.now() + 6.5 * 86400_000)
      held.token = 'a-token'
      hidden()
      expect(sent).toEqual([])
      expect(kept('click-woken-0001')?.replayUntil).toBeUndefined()
      // The tab sends it itself, under a fresh deadline
      one.decide(true)
      expect(await one.sending).toEqual({ actionId: expect.any(String) })
      expect(b.given).toHaveLength(2)
      expect(b.calls.map((c) => [c.envelope.clientActionId, c.replayUntil])).toEqual([['click-woken-0001', b.given[1]]])
      expect(givenUpFor('alice')).toBeNull()
      expect(stored()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  test('a click already sent as its tab was hidden keeps the deadline it went under after the tab wakes from days frozen, though that one has little time left, and is given none other', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      let answer: (r: Response) => void = () => {}
      vi.mocked(fetch).mockImplementationOnce((url, init) => {
        sent.push({ url, init: init as RequestInit })
        return new Promise<Response>((r) => (answer = r))
      })
      const b = strict()
      const one = judged(b.client, 'click-frozen-001')
      await settle()
      const [deadline] = b.given
      hidden()
      expect(lastWords().map((w) => w.body.args.replayUntil)).toEqual([deadline])
      expect(kept('click-frozen-001')?.replayUntil).toBe(deadline)
      // Frozen until the deadline it went under has half an hour left, and It's answer to that request is lost
      vi.setSystemTime(deadline! - 30 * 60_000)
      answer(new Response('{}', { status: 502 }))
      expect(await one.sending).toEqual({ actionId: expect.any(String) })
      expect(b.calls.map((c) => [c.envelope.clientActionId, c.replayUntil])).toEqual([['click-frozen-001', deadline]])
      expect(b.given).toEqual([deadline])
      expect(stored()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  describe('a deadline held in the tab and not yet sent under is used only where every clock the tab has says it was asked for a short while ago', () => {
    const DAY = 86400_000
    /**
     * The tab's two clocks under the test's hand, the one that only goes forward and the
     * browser's own, beside the backend's, which each move on only as the test says; and a
     * stand-in for the backend that gives a deadline six days on by its own clock, and refuses
     * a click sent under one that has run out by it.
     */
    function clocks() {
      vi.useFakeTimers({ toFake: ['Date'] })
      let mono = 5_000_000
      vi.spyOn(performance, 'now').mockImplementation(() => mono)
      const backendAt = { now: Date.now() }
      const given: number[] = []
      const calls: { envelope: Sent; replayUntil?: number }[] = []
      const late = (args: { replayUntil?: number }) => args.replayUntil === undefined || args.replayUntil <= backendAt.now
      const client = {
        mutation: vi.fn((fn: unknown, args: { envelope: Sent; replayUntil?: number }) => {
          if (getFunctionName(fn as never) === 'actions:replayGrant') {
            given.push(backendAt.now + 6 * DAY)
            return Promise.resolve({ until: given.at(-1) })
          }
          calls.push(args)
          return late(args) ? Promise.reject(refuse('conflict')) : Promise.resolve({ actionId: `a-${calls.length}` })
        }),
        connectionState: () => ({ isWebSocketConnected: true }),
      } as never
      /** Time passes: `real` by the backend's clock, and by each of the tab's as it says, or as much where it does not. */
      const pass = (real: number, by: { mono?: number; wall?: number } = {}) => {
        backendAt.now += real
        mono += by.mono ?? real
        vi.setSystemTime(Date.now() + (by.wall ?? real))
      }
      return { client, given, calls, pass, backendAt }
    }
    afterEach(() => {
      // What the next test hears of the backend's clock is its own
      learnClock(Date.now())
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    test('with no heartbeat heard yet, by a browser whose own clock is days behind the backend’s, a deadline asked for before the tab was frozen for days is not used, and the tab asks for a fresh one', async () => {
      const c = clocks()
      // This browser's own clock is six and a half days behind the backend's
      vi.setSystemTime(c.backendAt.now - 6.5 * DAY)
      held.token = null
      const one = judged(c.client, 'click-nobeat-001')
      await settle()
      expect(c.given).toHaveLength(1)
      hidden()
      c.pass(6.5 * DAY)
      held.token = 'a-token'
      hidden()
      closing()
      expect(sent).toEqual([])
      expect(kept('click-nobeat-001')?.replayUntil).toBeUndefined()
      one.decide(true)
      expect(await one.sending).toEqual({ actionId: expect.any(String) })
      expect(c.given).toHaveLength(2)
      expect(c.calls.map((x) => [x.envelope.clientActionId, x.replayUntil])).toEqual([['click-nobeat-001', c.given[1]]])
      expect(givenUpFor('alice')).toBeNull()
      expect(stored()).toEqual([])
    })

    test('a heartbeat answered before the tab was frozen and taken in after it woke days later does not let the tab send the click under the deadline it asked for before', async () => {
      const c = clocks()
      learnClock(c.backendAt.now, trip(100))
      const one = judged(c.client, 'click-latebeat-1')
      await settle()
      const [asked] = c.given
      // A heartbeat is answered, the tab is frozen before it takes the answer in, and it wakes six and a half days later, when it does
      const beat = { sent: readClocks(), said: c.backendAt.now }
      c.pass(6.5 * DAY)
      learnClock(beat.said, { sent: beat.sent, back: readClocks() })
      one.decide(true)
      expect(await one.sending).toEqual({ actionId: expect.any(String) })
      expect(c.calls.map((x) => [x.envelope.clientActionId, x.replayUntil])).toEqual([['click-latebeat-1', c.given[1]]])
      expect(c.given[1]).not.toBe(asked)
      expect(givenUpFor('alice')).toBeNull()
      expect(stored()).toEqual([])
    })

    test('nor send it under that deadline as the tab is hidden or closed after it woke, but leaves it kept with none', async () => {
      const c = clocks()
      learnClock(c.backendAt.now, trip(100))
      held.token = null
      const one = judged(c.client, 'click-latebeat-2')
      await settle()
      hidden()
      const beat = { sent: readClocks(), said: c.backendAt.now }
      c.pass(6.5 * DAY)
      learnClock(beat.said, { sent: beat.sent, back: readClocks() })
      held.token = 'a-token'
      hidden()
      closing()
      expect(sent).toEqual([])
      expect(kept('click-latebeat-2')?.replayUntil).toBeUndefined()
      one.decide(true)
      expect(await one.sending).toEqual({ actionId: expect.any(String) })
      expect(c.calls.map((x) => x.replayUntil)).toEqual([c.given[1]])
    })

    test('a browser clock set back while the tab was frozen for days does not make the deadline it asked for before look fresh, in either route', async () => {
      const c = clocks()
      learnClock(c.backendAt.now, trip(100))
      held.token = null
      const one = judged(c.client, 'click-setback-01')
      await settle()
      hidden()
      // Six and a half days pass, by the backend's clock and the one that only goes forward, while the browser's own is put back by as much
      c.pass(6.5 * DAY, { wall: 0 })
      held.token = 'a-token'
      hidden()
      closing()
      expect(sent).toEqual([])
      expect(kept('click-setback-01')?.replayUntil).toBeUndefined()
      one.decide(true)
      expect(await one.sending).toEqual({ actionId: expect.any(String) })
      expect(c.calls.map((x) => x.replayUntil)).toEqual([c.given[1]])
    })

    test('nor does a browser clock that was days ahead as the deadline was asked for, and a heartbeat was heard, and was put right while the tab was frozen', async () => {
      const c = clocks()
      // The browser's own clock is six and a half days ahead, and a heartbeat says so
      vi.setSystemTime(c.backendAt.now + 6.5 * DAY)
      learnClock(c.backendAt.now, trip(100))
      held.token = null
      const one = judged(c.client, 'click-ahead-0001')
      await settle()
      hidden()
      // Frozen six and a half days, over which the browser's own clock is put right, so that it shows no time passed
      c.pass(6.5 * DAY, { wall: 0 })
      held.token = 'a-token'
      hidden()
      closing()
      expect(sent).toEqual([])
      expect(kept('click-ahead-0001')?.replayUntil).toBeUndefined()
      one.decide(true)
      expect(await one.sending).toEqual({ actionId: expect.any(String) })
      expect(c.calls.map((x) => x.replayUntil)).toEqual([c.given[1]])
    })

    test('a browser clock set far ahead since the deadline was asked for, while the other clock says little time passed, is doubt enough to ask again', async () => {
      const c = clocks()
      learnClock(c.backendAt.now, trip(100))
      const one = judged(c.client, 'click-forward-01')
      await settle()
      c.pass(0, { wall: 30 * DAY })
      hidden()
      expect(sent).toEqual([])
      one.decide(true)
      expect(await one.sending).toEqual({ actionId: expect.any(String) })
      expect(c.given).toHaveLength(2)
      expect(c.calls.map((x) => x.replayUntil)).toEqual([c.given[1]])
    })

    test('the deadline this tab was given last is used as it closes only where both clocks say it was asked for a short while ago', async () => {
      const c = clocks()
      expect(await submit(c.client, 'alice', 'page1', envelope('click-earlier-05'))).toEqual({ actionId: expect.any(String) })
      const [deadline] = c.given
      // Two hours on by every clock: still days to run, but asked for longer ago than the tab trusts
      c.pass(2 * 3600_000)
      judged(noDeadline(), 'click-nogrant-05')
      await settle()
      closing()
      expect(sent).toEqual([])
      // Asked for a few minutes ago by both, it is used, for the click still being judged from before as well
      expect(await submit(c.client, 'alice', 'page2', envelope('click-earlier-06'))).toEqual({ actionId: expect.any(String) })
      c.pass(5 * 60_000)
      judged(noDeadline(), 'click-nogrant-06')
      await settle()
      closing()
      expect(lastWords().map((w) => [(w.body.args.envelope as Sent).clientActionId, w.body.args.replayUntil])).toEqual([
        ['click-nogrant-05', c.given[1]],
        ['click-nogrant-06', c.given[1]],
      ])
      expect(c.given[1]).toBeGreaterThan(deadline!)
    })
  })
})
