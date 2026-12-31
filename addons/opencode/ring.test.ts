// The OpenCode add-on beside a connector that holds a request open until there is something for
// one of the conversations: one request is held for them all.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { pause, type Ringer, ringer, until } from '../ringer'
import addon from './plugins/it-bridge.js'

let it: Ringer
let loaded: { dispose?: () => Promise<void> }[] = []
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  it = await ringer()
  // Left at that after the test, when it is gone: what is asked late must not find the It of whoever runs the tests
  process.env.IT_HOME = it.home
  loaded = []
})
afterEach(async () => {
  for (const hooks of loaded) await hooks.dispose?.()
  vi.useRealTimers()
  await it.close()
})
/** So many seconds pass on the add-on's clock, each once what the one before it set off is over. */
async function seconds(n: number) {
  for (let i = 0; i < n; i++) {
    await it.settled()
    vi.advanceTimersByTime(1000)
    await it.settled()
  }
}

/** The part of OpenCode 1.x the add-on uses, which takes each message as it is given, or refuses it. */
async function openCode() {
  const taken: { session: string; text: string }[] = []
  const host = { takes: true, tried: 0 }
  let made = 0
  const hooks: any = await addon.server({
    client: {
      session: {
        get: async ({ path: { id } }: any) => ({ data: { id } }),
        promptAsync: async ({ path: { id }, body }: any) => {
          host.tried++
          if (!host.takes) return { error: { name: 'BadRequest' }, response: { ok: false, status: 400 } }
          const text = body.parts[0].text
          const messageID = `m-${++made}`
          await hooks.event({ event: { type: 'message.updated', properties: { info: { role: 'user', id: messageID } } } })
          await hooks.event({ event: { type: 'message.part.updated', properties: { part: { type: 'text', messageID, sessionID: id, text } } } })
          taken.push({ session: id, text })
          return { response: { ok: true, status: 204 } }
        },
      },
    },
  } as any)
  loaded.push(hooks)
  return { hooks, taken, host, writes: (sessionID: string) => hooks['chat.message']({ sessionID }, { message: { id: `u-${sessionID}`, agent: 'build' } }) }
}

describe('the OpenCode add-on, beside a connector that can hold a request open', () => {
  test('one request is held open for all its conversations while seconds go by, and a click reaches its own with no second passing', async () => {
    const code = await openCode()
    for (const id of ['one', 'two', 'three']) await code.writes(id)
    await seconds(1)
    await until(() => it.holding()[0]?.length === 3, 'one request is held open for all three', seconds)
    // It says of each what asking about it says: since when it is open here, and that this is no run of It's own
    expect(it.asked('/ring').at(-1)!.body.talks).toHaveLength(3)
    for (const { session, there } of it.asked('/ring').at(-1)!.body.talks) {
      const said = it.asked('/clicks').find((a) => a.session === session)!.body.there
      expect(said).toEqual({ ms: expect.any(Number), at: expect.any(Number), run: '' })
      expect(there).toEqual({ ...said, ms: expect.any(Number) })
    }
    const soFar = it.state.asked.length
    await seconds(20)
    expect(it.state.asked).toHaveLength(soFar)
    expect(it.state.held.size).toBe(1)
    it.offer('two', { id: 'click-1', text: 'A click [action click-1]', receipt: 'r-1' })
    await until(() => it.asked('/ack').length === 1, 'the click is handed over and said to be')
    expect(code.taken).toEqual([{ session: 'two', text: 'A click [action click-1]' }])
    expect(it.asked('/ack')[0]!.body).toEqual({ ids: ['click-1'], receipts: ['r-1'] })
    await seconds(1)
    await until(() => it.holding()[0]?.length === 3, 'all three are listened for again', seconds)
    expect(code.host.tried).toBe(1)
  })

  test('a conversation OpenCode has just said something of is asked about at once, and joins the others', async () => {
    const code = await openCode()
    await seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open for none', seconds)
    expect(it.holding()).toEqual([[]])
    it.state.offered.one = [{ id: 'click-1', text: 'A click [action click-1]' }]
    await code.writes('one')
    await until(() => code.taken.length === 1, 'its click is handed over')
  })

  test('a conversation that refuses its click twice is not listened for while it is left alone, and is tried again after', async () => {
    const code = await openCode()
    code.host.takes = false
    it.state.offered.one = [{ id: 'click-1', text: 'A click [action click-1]' }]
    await code.writes('one')
    await seconds(3)
    expect(code.host.tried).toBe(2)
    await until(() => it.holding()[0]?.length === 0, 'the connector is told only that OpenCode is open', seconds)
    code.host.takes = true
    await seconds(6)
    await until(() => code.taken.length === 1, 'the click is taken', seconds)
  })

  test('a connector from before it could is asked about each conversation every second, as it always was', async () => {
    it.state.rings = false
    const code = await openCode()
    await code.writes('one')
    await until(() => it.asked('/clicks').length === 1, 'it has asked')
    await seconds(3)
    expect(it.state.asked.map((a) => a.path)).toEqual(['/clicks', '/clicks', '/clicks', '/clicks'])
  })

  test('the first request is held for a moment and the next for long, and after three in a row that were not held it asks for none again', async () => {
    const code = await openCode()
    await code.writes('one')
    await until(() => it.holding().length === 1, 'a request is held open')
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

  test('a connector that starts again in the place of one that stopped is found, and gives what it has', async () => {
    const code = await openCode()
    await code.writes('one')
    await until(() => it.holding()[0]?.length === 1, 'a request is held open')
    await it.gone()
    it.state.offered.one = [{ id: 'click-2', text: 'Another click [action click-2]' }]
    await it.again()
    await seconds(2)
    await until(() => code.taken.length === 1, 'the click is taken', seconds)
  })

  test('where another connector takes the place of one that still holds the request, and says nothing, it turns to that one within a second', async () => {
    const code = await openCode()
    for (const id of ['one', 'two']) await code.writes(id)
    await until(() => it.holding()[0]?.length === 2, 'a request is held open for both', seconds)
    const before = it
    const left = before.state.left
    it = await ringer(before.home, 'cd'.repeat(24))
    try {
      it.state.offered.two = [{ id: 'click-3', text: 'A click [action click-3]' }]
      vi.advanceTimersByTime(1000)
      await until(() => code.taken.length === 1 && it.holding().length === 1, 'the click is taken, and the new one holds a request open')
      expect([before.state.held.size, before.state.left - left]).toEqual([0, 1])
    } finally {
      await before.close()
    }
  })

  test('it does not go round without end where it is told that there is something and finds nothing, and hangs up when it is put away', async () => {
    it.state.restless = true
    const code = await openCode()
    await code.writes('one')
    await until(() => it.asked('/ring').length > 5, 'it has asked again and again')
    await pause(300)
    const soFar = it.asked('/ring').length
    expect(soFar).toBeLessThan(15)
    it.state.restless = false
    await seconds(1)
    await until(() => it.holding().length === 1, 'a request is held open', seconds)
    await code.hooks.dispose()
    await until(() => it.state.held.size === 0, 'it has hung up')
  })
})
