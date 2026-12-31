// The Claude Code add-on beside a connector that holds a request open until there is something
// for the conversation. Claude Code gives a module no way to hang up on what it asked, and its
// next message waits for a call that is left open as a turn ends: so none is open while a turn
// runs, and the one that is open as a turn begins is ended by asking the connector to.
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type Ringer, ringer, until } from '../ringer'

let it: Ringer
beforeEach(async () => {
  it = await ringer()
})
afterEach(async () => {
  await it.close()
})

/** A stand-in for what Claude Code hands a mod. Its clock ticks when a test says. */
async function claude() {
  vi.resetModules()
  const { register } = await import('./it-bridge/hooks/register.js')
  const handlers: Record<string, (...args: any[]) => any> = {}
  const env: Record<string, string | undefined> = { IT_HOME: it.home }
  const submits: string[] = []
  const state = { session: 'one', says: {} as Record<string, unknown> }
  let every = async () => {}
  const $ = {
    env: { get: async (k: string) => env[k], set: async (k: string, v: string) => void Object.assign(env, { [k]: v }) },
    fs: { read: async (p: string) => readFileSync(p, 'utf8') },
    session: { id: async () => state.session },
    clock: {
      every: (_ms: number, fn: () => Promise<void>) => {
        every = fn
      },
      after: (ms: number, fn: () => void) => {
        const t = setTimeout(fn, ms)
        return { cancel: () => clearTimeout(t) }
      },
    },
    prompt: {
      submit: async ({ text }: { text: string }) => {
        submits.push(text)
        return state.says
      },
    },
    http: {
      fetch: (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) =>
        new Promise((resolve, reject) => {
          const req = http.request(url, { method: init.method, headers: init.headers, agent: false }, (res) => {
            let text = ''
            res.on('data', (c) => (text += c)).on('end', () => resolve({ ok: res.statusCode === 200, status: res.statusCode, text, headers: res.headers }))
          })
          req.on('error', reject)
          req.end(init.body)
        }),
    },
  }
  register((event: string, fn: (...args: any[]) => any) => {
    handlers[event] = fn
  })
  const fire = (event: string, e: Record<string, unknown> = {}) => handlers[event]!($, e, async () => ({}))
  await fire('session.start')
  return {
    submits,
    state,
    fire,
    /** So many seconds pass on Claude Code's clock, each with what the mod does in it. */
    seconds: async (n: number) => {
      for (let i = 0; i < n; i++) {
        await it.settled()
        await every()
        await it.settled()
      }
    },
  }
}

describe('the Claude Code add-on, beside a connector that can hold a request open', () => {
  test('has one held open while nothing runs, asks nothing more, and starts a turn for a click with no second passing', async () => {
    const host = await claude()
    await host.seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', host.seconds)
    // It says of the conversation what the asking said: since when it is open here, and that this is no run of It's own
    const { there } = it.asked('/clicks')[0]!.body
    expect(there).toEqual({ ms: expect.any(Number), at: expect.any(Number), run: '' })
    expect(it.asked('/ring')[0]!.body.talks).toEqual([{ session: 'one', turn: false, there: { ...there, ms: expect.any(Number) } }])
    await host.seconds(20)
    expect(it.state.asked.map((a) => a.path)).toEqual(['/clicks', '/ring'])
    it.offer('one', { id: 'click-1', text: 'A click', receipt: 'r-1' })
    await until(() => it.asked('/ack').length === 1, 'the click is submitted and said to be with Claude')
    expect(host.submits).toEqual(['A click'])
    expect(it.asked('/ack')[0]!.body).toMatchObject({ ids: ['click-1'], receipts: ['r-1'], woke: true })
  })

  test('none is open while a turn runs: the one that was is ended as the turn begins, with the word that it has, and it asks every second until the turn is over', async () => {
    const host = await claude()
    await host.seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', host.seconds)
    await host.fire('turn.start')
    await until(() => it.state.held.size === 0, 'it is ended')
    expect(it.asked('/ring').at(-1)!.body).toMatchObject({ wait: 0, talks: [{ session: 'one', turn: true }] })
    // It was answered, and not hung up on
    expect(it.state.left).toBe(0)
    const soFar = it.asked('/clicks').length
    await host.seconds(3)
    expect(it.asked('/clicks')).toHaveLength(soFar + 3)
    expect(it.asked('/clicks').at(-1)!.body).toMatchObject({ turn: true })
    expect(it.state.held.size).toBe(0)
    await host.fire('turn.complete')
    await host.seconds(1)
    await until(() => it.holding().length === 1, 'one is held open again', host.seconds)
  })

  test('the first request is held for a moment and the next for long, and after three in a row that were not held it asks for none again', async () => {
    const host = await claude()
    await host.seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', host.seconds)
    for (const held of [...it.state.held]) held.answer([])
    await until(() => it.asked('/ring').length === 2, 'the next one is asked for')
    expect(it.asked('/ring').map((a) => a.body.wait)).toEqual([2000, 25_000])
    it.state.full = true
    for (const held of [...it.state.held]) held.answer(null)
    await host.seconds(4)
    const [rings, clicks] = [it.asked('/ring').length, it.asked('/clicks').length]
    it.state.full = false
    await host.seconds(4)
    expect([rings, it.asked('/ring').length, it.asked('/clicks').length - clicks]).toEqual([4, 4, 4])
  })

  test('none is open while Claude Code takes nothing after a stop: it asks every second, says so and is told of nothing, and is given the click as soon as the person’s turn runs', async () => {
    const host = await claude()
    await host.seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', host.seconds)
    host.state.says = { drop: 'the session was stopped and nobody has sent input since' }
    it.offer('one', { id: 'click-1', text: 'A click', receipt: 'r-1' })
    await until(() => host.submits.length === 1, 'the click is submitted, and refused')
    const rings = it.asked('/ring').length
    const soFar = it.asked('/clicks').length
    // The connector offers it to nobody while the add-on says so
    it.state.offered.one = []
    await host.seconds(5)
    expect(it.asked('/ring')).toHaveLength(rings)
    expect(it.asked('/clicks')).toHaveLength(soFar + 5)
    expect(it.asked('/clicks').at(-1)!.body).toMatchObject({ turn: false, refuses: 'stopped' })
    expect(host.submits).toHaveLength(1)
    // They send it something
    host.state.says = {}
    it.state.offered.one = [{ id: 'click-1', text: 'A click', receipt: 'r-2' }]
    await host.fire('turn.start')
    await host.seconds(1)
    expect(it.asked('/clicks').at(-1)!.body.refuses).toBeUndefined()
    await host.fire('turn.complete')
    await until(() => it.asked('/ack').length === 1, 'the click is submitted and said to be with Claude', host.seconds)
    expect(it.asked('/ack')[0]!.body).toMatchObject({ ids: ['click-1'], receipts: ['r-2'] })
    expect(host.submits).toHaveLength(2)
    await host.fire('turn.start')
    await host.fire('turn.complete')
    await until(() => it.holding().length === 1, 'and one is held open again', host.seconds)
  })

  test('a subagent’s turn ends none', async () => {
    const host = await claude()
    await host.seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', host.seconds)
    await host.fire('turn.start', { agentId: 'helper' })
    await host.seconds(2)
    expect(it.state.held.size).toBe(1)
    expect(it.asked('/ring')).toHaveLength(1)
  })

  test('it is ended as the conversation ends, and after /clear one is held open for the id it goes on under', async () => {
    const host = await claude()
    await host.seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', host.seconds)
    await host.fire('session.end', { sessionId: 'one', reason: 'clear' })
    await until(() => it.state.held.size === 0, 'it is ended')
    host.state.session = 'two'
    await host.seconds(1)
    await until(() => it.holding()[0]?.[0] === 'two', 'one is held open for the new id', host.seconds)
    expect(it.asked('/session').map((a) => a.body)).toEqual([expect.objectContaining({ session: 'two', was: 'one' })])
  })

  test('a connector from before it could is asked every second, as it always was, and so is one that will hold none open', async () => {
    it.state.rings = false
    const host = await claude()
    await host.seconds(3)
    expect(it.state.asked.map((a) => a.path)).toEqual(['/clicks', '/clicks', '/clicks'])
    it.state.rings = true
    it.state.full = true
    await host.seconds(3)
    expect(it.asked('/clicks')).toHaveLength(6)
  })

  test('where another connector takes the place of one that still holds the request, and says nothing, it turns to that one within a second', async () => {
    const host = await claude()
    await host.seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', host.seconds)
    const before = it
    it = await ringer(before.home, 'cd'.repeat(24))
    try {
      it.state.offered.one = [{ id: 'click-3', text: 'A click' }]
      await host.seconds(1)
      await until(() => host.submits.length === 1, 'the click is submitted')
      // It was asked to end it, since a module cannot hang up
      await until(() => before.state.held.size === 0, 'the one before holds none')
      expect(before.state.left).toBe(0)
    } finally {
      await before.close()
    }
  })

  test('a connector that starts again in the place of one that stopped is found, and gives what it has', async () => {
    const host = await claude()
    await host.seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', host.seconds)
    await it.gone()
    it.state.offered.one = [{ id: 'click-2', text: 'Another click' }]
    await it.again()
    await host.seconds(2)
    await until(() => host.submits.length === 1, 'the click is submitted', host.seconds)
  })
})
