// The OpenClaw add-on beside a connector that holds a request open until there is something for
// one of the conversations: one request is held for them all.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type Ringer, ringer, until } from '../ringer'

let it: Ringer
let services: { start: () => void; stop: () => void }[] = []
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  it = await ringer()
  // Left at that after the test, when it is gone: what is asked late must not find the It of whoever runs the tests
  process.env.IT_HOME = it.home
  services = []
})
afterEach(async () => {
  for (const service of services) service.stop()
  vi.useRealTimers()
  await it.close()
})
/** So many seconds pass on the plugin's clock, each once what the one before it set off is over. */
async function seconds(n: number) {
  for (let i = 0; i < n; i++) {
    await it.settled()
    vi.advanceTimersByTime(1000)
    await it.settled()
  }
}
const key = (n: number) => `agent:main:telegram:group:${n}`

/** The part of OpenClaw the plugin uses, whose agent takes each message as it is given. */
async function gateway() {
  vi.resetModules()
  const plugin = (await import('./index.js')).default
  const hooks: Record<string, (event: any, ctx: any) => any> = {}
  const taken: { session: string; text: string }[] = []
  const host = { takes: true }
  plugin.register({
    registrationMode: 'full',
    on: (name: string, fn: (event: any, ctx: any) => any) => {
      hooks[name] = fn
    },
    registerService: (s: any) => void services.push(s),
    runtime: {
      config: { current: () => ({}) },
      agent: { session: { getSessionEntry: () => ({ sessionId: 's' }) } },
      channel: {
        inbound: {
          dispatch: async (plan: any) => {
            if (!host.takes) throw new Error('refused')
            taken.push({ session: plan.route.sessionKey, text: plan.ctxPayload.Body })
            plan.replyOptions.onAgentRunStart('run')
            return { dispatched: true }
          },
        },
      },
    },
  })
  for (const s of services) s.start()
  return { taken, host, runsCommand: (session: string) => hooks.resolve_exec_env!({ sessionKey: session }, { sessionKey: session, agentId: 'main' }) }
}

describe('the OpenClaw add-on, beside a connector that can hold a request open', () => {
  test('forty conversations are asked about once each, and then one request is held open for them all while seconds go by', async () => {
    const claw = await gateway()
    for (let n = 1; n <= 40; n++) claw.runsCommand(key(n))
    await seconds(1)
    await until(() => it.holding()[0]?.length === 40, 'one request is held open for all forty', seconds)
    expect(it.asked('/clicks')).toHaveLength(40)
    const soFar = it.state.asked.length
    await seconds(20)
    expect(it.state.asked).toHaveLength(soFar)
    expect(it.state.held.size).toBe(1)
    // A click reaches its own conversation with no second passing, and the others are not asked about for it
    it.offer(key(7), { id: 'click-1', text: 'A click', receipt: 'r-1' })
    await until(() => it.asked('/ack').length === 1, 'the click is handed over and said to be')
    expect(claw.taken).toEqual([{ session: key(7), text: 'A click' }])
    expect(
      it
        .asked('/clicks')
        .slice(40)
        .map((a) => a.session),
    ).toEqual([key(7)])
    // The other thirty-nine are listened for all the while, and it is again once it has nothing left
    expect(it.holding().flat()).not.toContain(key(7))
    await seconds(1)
    await until(() => it.holding()[0]?.length === 40, 'all forty are listened for again', seconds)
  })

  test('a gateway with no conversation yet has the connector know that it is there, and one it learns of is asked about at the next second', async () => {
    const claw = await gateway()
    await seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open for none', seconds)
    expect(it.holding()).toEqual([[]])
    await seconds(10)
    expect(it.state.asked.map((a) => a.path)).toEqual(['/addon', '/ring'])
    claw.runsCommand(key(1))
    await seconds(1)
    await until(() => it.holding()[0]?.length === 1, 'one is held open for it', seconds)
    expect(it.state.held.size).toBe(1)
  })

  test('a conversation that refuses its click is tried again in its time, and is not listened for while it is left alone', async () => {
    const claw = await gateway()
    claw.host.takes = false
    claw.runsCommand(key(1))
    it.offer(key(1), { id: 'click-1', text: 'A click' })
    await seconds(1)
    // Three refusals, five and fifteen seconds apart, and then a minute of being left alone
    await seconds(25)
    expect(claw.taken).toEqual([])
    await until(() => it.holding()[0]?.length === 0, 'the connector is told only that the gateway is there')
    claw.host.takes = true
    await seconds(65)
    await until(() => claw.taken.length === 1, 'the click is taken', seconds)
  })

  test('a connector from before it could is asked about each conversation every second, as it always was', async () => {
    it.state.rings = false
    const claw = await gateway()
    claw.runsCommand(key(1))
    claw.runsCommand(key(2))
    await seconds(3)
    expect(it.state.asked.map((a) => a.path)).toEqual(Array(6).fill('/clicks'))
  })

  test('a connector that starts again in the place of one that stopped is found, and gives what it has', async () => {
    const claw = await gateway()
    claw.runsCommand(key(1))
    await seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', seconds)
    await it.gone()
    it.state.offered[key(1)] = [{ id: 'click-2', text: 'Another click' }]
    await it.again()
    await seconds(2)
    await until(() => claw.taken.length === 1, 'the click is taken', seconds)
  })

  test('where another connector takes the place of one that still holds the request, and says nothing, it turns to that one within a second', async () => {
    const claw = await gateway()
    claw.runsCommand(key(1))
    await seconds(1)
    await until(() => it.holding()[0]?.length === 1, 'a request is held open', seconds)
    const before = it
    it = await ringer(before.home, 'cd'.repeat(24))
    try {
      it.state.offered[key(1)] = [{ id: 'click-3', text: 'A third click' }]
      vi.advanceTimersByTime(1000)
      await until(() => claw.taken.length === 1, 'the click is taken')
      expect([before.state.held.size, before.state.left]).toEqual([0, 1])
    } finally {
      await before.close()
    }
  })

  test('the first request is held for a moment and the next for long, and after three in a row that were not held it asks for none again', async () => {
    const claw = await gateway()
    claw.runsCommand(key(1))
    await seconds(1)
    await until(() => it.holding()[0]?.length === 1, 'a request is held open', seconds)
    for (const held of [...it.state.held]) held.answer([])
    await until(() => it.asked('/ring').length === 2, 'the next one is asked for')
    expect(it.asked('/ring').map((a) => a.body.wait)).toEqual([2000, 25_000])
    it.state.full = true
    for (const held of [...it.state.held]) held.answer(null)
    await seconds(4)
    const [rings, clicks] = [it.asked('/ring').length, it.asked('/clicks').length]
    it.state.full = false
    await seconds(4)
    expect([rings, it.asked('/ring').length, it.asked('/clicks').length - clicks]).toEqual([4, 4, 4])
  })

  test('it hangs up as the gateway stops it', async () => {
    await gateway()
    await seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', seconds)
    for (const service of services) service.stop()
    await until(() => it.state.held.size === 0, 'it has hung up')
  })
})
