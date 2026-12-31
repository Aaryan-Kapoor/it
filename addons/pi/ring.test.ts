// The Pi add-on beside a connector that holds a request open until there is something for the
// conversation: it asks a few times a minute and not every second, and is told of a click at once.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pause, type Ringer, ringer, until } from '../ringer'
import addon from './extensions/it.js'

let it_: Ringer
let shut: (() => void)[] = []
beforeEach(async () => {
  it_ = await ringer()
  // Left at that after the test, when it is gone: what is asked late must not find the It of whoever runs the tests
  process.env.IT_HOME = it_.home
  shut = []
})
afterEach(async () => {
  for (const stop of shut) stop()
  vi.useRealTimers()
  await it_.close()
})

/** The part of Pi the add-on uses, with a conversation that takes each message as it is given. */
function pi(session: string) {
  const handlers = new Map<string, (event: any, ctx: any) => unknown>()
  const sent: string[] = []
  const state = { session, file: `/sessions/${session}.jsonl`, model: { id: 'stand-in' } as { id: string } | undefined }
  const ctx = {
    mode: 'tui',
    get model() {
      return state.model
    },
    isIdle: () => true,
    hasPendingMessages: () => false,
    sessionManager: { getSessionId: () => state.session, getSessionFile: () => state.file },
  }
  const emit = (name: string, event: Record<string, unknown> = {}) => handlers.get(name)?.({ type: name, ...event }, ctx)
  addon({
    on: (name: string, handler: (event: any, ctx: any) => unknown) => void handlers.set(name, handler),
    sendUserMessage: (text: string) => {
      sent.push(text)
      emit('message_end', { message: { role: 'user', content: text } })
    },
  } as any)
  emit('session_start')
  shut.push(() => emit('session_shutdown'))
  return { sent, state, emit }
}
/** So many seconds pass on the add-on's clock, each once what the one before it set off is over. */
async function seconds(n: number) {
  for (let i = 0; i < n; i++) {
    await it_.settled()
    vi.advanceTimersByTime(1000)
    await it_.settled()
  }
}
const standIn = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })

describe('the Pi add-on, beside a connector that can hold a request open', () => {
  it('asks once, has one request held open, asks nothing more while seconds go by, and is given a click with no second passing', async () => {
    standIn()
    const p = pi('one')
    await until(() => it_.holding().length === 1, 'a request is held open')
    expect(it_.holding()).toEqual([['one']])
    expect(it_.asked('/ring')[0]!.body).toMatchObject({ harness: 'pi', instance: expect.any(String), wait: 2000, addon: { api: 1, delivery: true } })
    // It says of the conversation what the asking said: since when it is open here, and that this is no run of It's own
    const { there } = it_.asked('/clicks')[0]!.body
    expect(there).toEqual({ ms: expect.any(Number), at: expect.any(Number), run: '' })
    expect(it_.asked('/ring')[0]!.body.talks).toEqual([{ session: 'one', there: { ...there, ms: expect.any(Number) } }])
    await seconds(20)
    expect(it_.state.asked.map((a) => a.path)).toEqual(['/clicks', '/ring'])
    it_.offer('one', { id: 'click-1', text: 'A click', receipt: 'r-1' })
    await until(() => p.sent.length === 1, 'the click is handed over')
    await until(() => it_.asked('/ack').length === 1, 'and said to be')
    expect(p.sent).toEqual(['A click'])
    expect(it_.asked('/ack')[0]!.body).toEqual({ ids: ['click-1'], receipts: ['r-1'] })
    // What is offered is asked for every second until it is gone, and then a request is held open again
    await seconds(1)
    await until(() => it_.holding().length === 1, 'a request is held open again', seconds)
    expect(p.sent).toEqual(['A click'])
  })

  it('asks again as soon as a request is answered that nothing came', async () => {
    standIn()
    pi('one')
    await until(() => it_.holding().length === 1, 'a request is held open')
    for (const held of [...it_.state.held]) held.answer([])
    await until(() => it_.asked('/ring').length === 2 && it_.holding().length === 1, 'the next one is held open')
    expect(it_.asked('/clicks')).toHaveLength(1)
    // The first was held for a moment, to see that a late answer arrives. Seen to, the next is held for long, until one fails
    expect(it_.asked('/ring').map((a) => a.body.wait)).toEqual([2000, 25_000])
    await it_.gone()
    await it_.again()
    await seconds(1)
    await until(() => it_.asked('/ring').length === 3, 'another is asked for', seconds)
    expect(it_.asked('/ring')[2]!.body.wait).toBe(2000)
  })

  it('asks a connector from before it could every second, as it always did', async () => {
    it_.state.rings = false
    standIn()
    const p = pi('one')
    await until(() => it_.asked('/clicks').length === 1, 'it has asked')
    await seconds(3)
    expect(it_.state.asked.map((a) => a.path)).toEqual(['/clicks', '/clicks', '/clicks', '/clicks'])
    // Not an id that a test before this handed over: the add-on hands none over twice in one Pi process
    it_.offer('one', { id: 'click-old', text: 'A click' })
    await seconds(1)
    await until(() => p.sent.length === 1, 'the click is handed over', seconds)
  })

  it('asks every second where the connector will hold none open, and no oftener, and after three such asks for none again', async () => {
    it_.state.full = true
    standIn()
    pi('one')
    await until(() => it_.asked('/ring').length === 1, 'it has asked for one')
    await seconds(3)
    expect(it_.asked('/clicks')).toHaveLength(4)
    it_.state.full = false
    await seconds(3)
    expect([it_.asked('/clicks').length, it_.asked('/ring').length]).toEqual([7, 3])
  })

  it('does not go round without end where it is told that there is something and finds nothing', async () => {
    it_.state.restless = true
    standIn()
    pi('one')
    await until(() => it_.asked('/ring').length > 5, 'it has asked again and again')
    await pause(300)
    const soFar = it_.asked('/ring').length
    expect(soFar).toBeLessThan(15)
    await pause(200)
    expect(it_.asked('/ring')).toHaveLength(soFar)
  })

  it('finds the connector that starts again in the place of one that stopped, and is given what that one has', async () => {
    const p = pi('one')
    await until(() => it_.holding().length === 1, 'a request is held open')
    await it_.gone()
    it_.state.offered.one = [{ id: 'click-2', text: 'Another click' }]
    await it_.again()
    await until(() => p.sent.length === 1, 'the click is handed over')
    expect(p.sent).toEqual(['Another click'])
  })

  it('turns within a second to a connector that takes the place of one that still holds the request and says nothing', async () => {
    standIn()
    const p = pi('one')
    await until(() => it_.holding().length === 1, 'a request is held open')
    const before = it_
    it_ = await ringer(before.home, 'cd'.repeat(24))
    try {
      it_.state.offered.one = [{ id: 'click-3', text: 'A third click' }]
      vi.advanceTimersByTime(1000)
      await until(() => p.sent.length === 1, 'the click is handed over')
      expect([before.state.held.size, before.state.left]).toEqual([0, 1])
    } finally {
      await before.close()
    }
  })

  it('hangs up when the conversation gets a new id, tells the connector of it, and has one held open for that', async () => {
    standIn()
    const p = pi('one')
    await until(() => it_.holding().length === 1, 'a request is held open')
    p.state.session = 'two'
    await seconds(1)
    await until(() => it_.holding()[0]?.[0] === 'two', 'one is held open for the new id', seconds)
    expect(it_.asked('/session').map((a) => a.body)).toEqual([expect.objectContaining({ session: 'two', was: 'one' })])
    expect(it_.state.held.size).toBe(1)
  })

  it('while no click could be handed over it only has the connector know that Pi is open, and stops as Pi puts the conversation away', async () => {
    standIn()
    const p = pi('one')
    await until(() => it_.holding().length === 1, 'a request is held open')
    p.state.model = undefined
    await seconds(1)
    await until(() => it_.holding()[0]?.length === 0, 'one is held open for no conversation', seconds)
    expect(it_.asked('/addon')).toHaveLength(1)
    await seconds(5)
    expect(it_.asked('/addon')).toHaveLength(1)
    p.emit('session_shutdown')
    await until(() => it_.state.held.size === 0, 'it has hung up')
  })

  it('a program with such a request open ends by itself', async () => {
    const source = pathToFileURL(path.join(fileURLToPath(new URL('.', import.meta.url)), 'extensions/it.js')).href
    const run = `const { default: addon } = await import(${JSON.stringify(source)})
const on = new Map()
addon({ on: (name, fn) => on.set(name, fn), sendUserMessage: () => {} })
on.get('session_start')({}, { mode: 'tui', model: {}, isIdle: () => true, hasPendingMessages: () => false, sessionManager: { getSessionId: () => 'one', getSessionFile: () => 'f' } })
setTimeout(() => {}, 1500)`
    const began = performance.now()
    const child = spawn(process.execPath, ['--input-type=module', '-e', run], { stdio: 'ignore' })
    const ended = new Promise((resolve) => child.on('exit', resolve))
    await until(() => it_.holding().length === 1, 'a request is held open')
    await ended
    expect(performance.now() - began).toBeLessThan(12_000)
  })
})
