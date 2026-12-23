// What a person does, sent to an agent in someone else's cloud: who may be sent it, how it is
// signed, what is sent, and what happens where the other end does not take it. The clicks and the
// address are stood in for, and the clock is the test's own.
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type Run, serveMcp } from './src/mcp'
import { AGAIN_MS, callback, EVENT, EVENT_MOST, EventRefused, Events, eventOf, isPublic, LASTS_MS, REST_MS, STATE_SENT_MOST } from './src/mcp-events'

type Json = Record<string, any>
const URL_ = 'https://hooks.example.com/mcp/abc'
const SECRET = `whsec_${Buffer.alloc(32, 7).toString('base64')}`
const OTHER = `whsec_${Buffer.alloc(32, 9).toString('base64')}`
let folder: string
const going: Events[] = []
beforeEach(() => {
  vi.useFakeTimers()
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-events-'))
})
afterEach(() => {
  for (const e of going.splice(0)) e.stop()
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

/** A server's events with a page `plan` of its own and a page `theirs` of another conversation's. `answers` is what the address answers each event with. */
function events(answers: (n: number, url: string) => number = () => 200, says: (challenge: string) => unknown = (challenge) => ({ challenge })) {
  const posted: { url: string; headers: Record<string, string>; body: Json; raw: string }[] = []
  const listeners: { page: string | null; line: (text: string) => void; ended: () => void; stopped: boolean; told: string[] }[] = []
  const notes: Json[] = []
  const state = { json: { step: 1 } as unknown, revision: 4 }
  const run: Run = async (words) => {
    if (words[0] === 'state') return { code: 0, stdout: JSON.stringify({ state: state.json, revision: state.revision }), stderr: '' }
    const page = words.at(-1)
    if (page !== 'plan' && page !== 'theirs') return { code: 1, stdout: '', stderr: '{"error":{"code":"not_found"}}' }
    return {
      code: 0,
      stdout: JSON.stringify({ id: page, session: page === 'plan' ? { harness: 'mcp', id: 'dot' } : { harness: 'codex', id: 'x' } }),
      stderr: '',
    }
  }
  const e = new Events({
    file: () => path.join(folder, 'mcp', 'dot.json'),
    session: () => ({ harness: 'mcp', id: 'dot' }),
    run,
    follow: (page, line, ended) => {
      const one = { page, line, ended, stopped: false, told: [] as string[] }
      listeners.push(one)
      return {
        say: (id, outcome) => void one.told.push(`${id} ${outcome}`),
        stop: () => {
          one.stopped = true
        },
      }
    },
    post: async (url, headers, raw) => {
      const body = JSON.parse(raw) as Json
      posted.push({ url, headers, body, raw })
      if (body.type === 'verification') return { status: 200, body: JSON.stringify(says(body.challenge)) }
      return { status: answers(posted.filter((p) => p.body.eventId).length, url), body: '' }
    },
    note: (what) => notes.push(what),
  })
  going.push(e)
  return { e, posted, sent: () => posted.filter((p) => p.body.eventId), listeners, notes, state }
}
const asking = (more: Json = {}): Json => ({ name: EVENT, arguments: {}, delivery: { mode: 'webhook', url: URL_, secret: SECRET }, cursor: null, ...more })
const click = (id: string, more: Json = {}) =>
  JSON.stringify({ id, page: 'plan', title: 'Plan', action: 'approve', data: { plan: 'B' }, at: 1_790_000_000_000, ...more })
const refused = (p: Promise<unknown> | (() => unknown)) =>
  (async () => (typeof p === 'function' ? p() : p))().then(
    () => 'taken',
    (err) => (err instanceof EventRefused ? [err.code, err.data?.reason ?? err.data?.limit].filter((x) => x !== undefined) : String(err)),
  )
/** Lets what was begun settle, with no time passing. */
const settled = () => vi.advanceTimersByTimeAsync(0)
const good = (p: { headers: Record<string, string>; raw: string }, secret: string) =>
  p.headers['webhook-signature']!.split(' ').includes(
    `v1,${createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
      .update(`${p.headers['webhook-id']}.${p.headers['webhook-timestamp']}.${p.raw}`)
      .digest('base64')}`,
  )

describe('a subscription', () => {
  test('is taken once the address has said its challenge back, and a click is then sent there, signed, with the page’s state', async () => {
    const { e, posted, sent, listeners } = events()
    const granted = await e.subscribe(asking())
    expect(granted).toEqual({
      id: expect.stringMatching(/^sub_[0-9a-f]{40}$/),
      refreshBefore: new Date(Date.now() + LASTS_MS).toISOString(),
      cursor: null,
      truncated: false,
    })
    expect(posted).toHaveLength(1)
    expect(good(posted[0]!, SECRET)).toBe(true)
    expect(listeners.map((l) => l.page)).toEqual([null])
    listeners[0]!.line(click('a1'))
    await settled()
    const [first] = sent()
    expect(first!.url).toBe(URL_)
    expect(first!.headers).toMatchObject({ 'webhook-id': 'a1', 'x-mcp-subscription-id': granted.id })
    expect(good(first!, SECRET)).toBe(true)
    expect(first!.body).toEqual({
      eventId: 'a1',
      name: EVENT,
      timestamp: new Date(1_790_000_000_000).toISOString(),
      cursor: null,
      data: { id: 'a1', page: 'plan', title: 'Plan', action: 'approve', data: { plan: 'B' }, at: 1_790_000_000_000, state: { step: 1 }, revision: 4 },
    })
    // It is told that the click was handed over once the address has taken it
    expect(listeners[0]!.told).toEqual(['a1 taken'])
    // Once, however often it is heard while it stands: It is told again, and the address is not
    await vi.advanceTimersByTimeAsync(600_000)
    listeners[0]!.line(click('a1'))
    await settled()
    expect([sent().length, listeners[0]!.told]).toEqual([1, ['a1 taken', 'a1 taken']])
  })

  test('is refused where the address does not say the challenge back, and nothing is ever sent there', async () => {
    for (const says of [() => ({}), () => ({ challenge: 'another' }), () => null]) {
      const { e, sent, listeners } = events(undefined, says)
      expect(await refused(e.subscribe(asking()))).toEqual([-32015, 'challenge_failed'])
      expect([sent(), listeners]).toEqual([[], []])
    }
  })

  test('is refused for an address that is no https address of a named host, a weak secret, an earlier cursor, or an event there is none of', async () => {
    const { e, posted } = events()
    const at = (url: unknown) => asking({ delivery: { mode: 'webhook', url, secret: SECRET } })
    for (const params of [
      at('http://hooks.example.com/'),
      at('https://hooks.example.com:8443/'),
      at('https://me:pass@hooks.example.com/'),
      at('https://127.0.0.1/'),
      at('https://[::1]/'),
      at('https://localhost/'),
      at('https://2130706433/'),
      at('nonsense'),
      at(undefined),
      asking({ delivery: { mode: 'webhook', url: URL_, secret: 'whsec_c2hvcnQ=' } }),
      asking({ delivery: { mode: 'webhook', url: URL_ } }),
      asking({ delivery: { mode: 'push', url: URL_, secret: SECRET } }),
      asking({ cursor: 'c1' }),
      asking({ ttlMs: -1 }),
      asking({ name: 'it.other' }),
      asking({ arguments: { page: 'plan', more: 1 } }),
      asking({ arguments: { page: 'nothing' } }),
      // What is done on another conversation's page is that conversation's to hear
      asking({ arguments: { page: 'theirs' } }),
    ])
      expect([params, await refused(e.subscribe(params))]).toEqual([params, [-32602]])
    expect(posted).toEqual([])
    expect(callback('https://connectors.api.openai.com/v1/x?y=1')).toBe('https://connectors.api.openai.com/v1/x?y=1')
  })

  test('is the same one when it is asked for again: renewed, and with a new secret both sign for five minutes', async () => {
    const { e, posted, sent, listeners } = events()
    const first = await e.subscribe(asking({ ttlMs: 3_600_000 }))
    expect(first.refreshBefore).toBe(new Date(Date.now() + 3_600_000).toISOString())
    await vi.advanceTimersByTimeAsync(3_000_000)
    expect((await e.subscribe(asking())).id).toBe(first.id)
    // The address has shown already that it asked
    expect(posted).toHaveLength(1)
    await e.subscribe(asking({ delivery: { mode: 'webhook', url: URL_, secret: OTHER } }))
    expect(posted).toHaveLength(2)
    expect(listeners).toHaveLength(1)
    listeners[0]!.line(click('a1'))
    await settled()
    expect([good(sent()[0]!, OTHER), good(sent()[0]!, SECRET)]).toEqual([true, true])
    await vi.advanceTimersByTimeAsync(301_000)
    listeners[0]!.line(click('a2'))
    await settled()
    expect([good(sent()[1]!, OTHER), good(sent()[1]!, SECRET)]).toEqual([true, false])
  })

  test('ends when it runs out or is ended, and the clicks are then left for whoever waits', async () => {
    const { e, sent, listeners } = events()
    await e.subscribe(asking({ ttlMs: 60_000 }))
    expect(await e.covers()).toBe('all')
    await vi.advanceTimersByTimeAsync(61_000)
    expect([await e.covers(), listeners[0]!.stopped]).toEqual([undefined, true])
    // With its secret, which is in no file once it has run out
    expect(readFileSync(path.join(folder, 'mcp', 'dot.json'), 'utf8')).not.toContain('whsec')
    await e.subscribe(asking())
    await e.unsubscribe(asking())
    await e.unsubscribe(asking())
    expect(listeners[1]!.stopped).toBe(true)
    listeners[1]!.line(click('a1'))
    await settled()
    expect(sent()).toEqual([])
  })

  test('to one page hears that page alone, and beside one to every page it is the one that is sent what is done there', async () => {
    const { e, sent, listeners } = events()
    const to = (url: string, page?: string) => asking({ arguments: page ? { page } : {}, delivery: { mode: 'webhook', url, secret: SECRET } })
    await e.subscribe(to('https://hooks.example.com/b', 'plan'))
    expect(listeners.map((l) => l.page)).toEqual(['plan'])
    expect([await e.covers(), await e.covers('plan'), await e.covers('theirs')]).toEqual([undefined, 'page', undefined])
    await e.subscribe(to('https://hooks.example.com/a'))
    expect(listeners.map((l) => [l.page, l.stopped])).toEqual([
      ['plan', true],
      [null, false],
    ])
    expect([await e.covers(), await e.covers('plan'), await e.covers('theirs')]).toEqual(['all', 'page', undefined])
    listeners[1]!.line(click('a1', { page: 'another' }))
    listeners[1]!.line(click('a2'))
    await settled()
    // Two chats of an agent app: a click wakes one of them, and never both
    expect(sent().map((p) => [p.body.eventId, p.url.at(-1)])).toEqual([
      ['a1', 'a'],
      ['a2', 'b'],
    ])
    // Of two to every page the later is sent it, whichever was renewed last, and the earlier once that one has ended
    await vi.advanceTimersByTimeAsync(1)
    await e.subscribe(to('https://hooks.example.com/c'))
    await e.subscribe(to('https://hooks.example.com/a'))
    listeners[1]!.line(click('a3', { page: 'another' }))
    await settled()
    await e.unsubscribe(to('https://hooks.example.com/c'))
    listeners[1]!.line(click('a4', { page: 'another' }))
    await settled()
    expect(sent().map((p) => p.url.at(-1))).toEqual(['a', 'b', 'c', 'a'])
  })

  test('made with one server of the conversation is another’s as well, and neither writes over the other’s', async () => {
    const [one, two] = [events(), events()]
    one.e.load()
    two.e.load()
    const at = (url: string) => asking({ delivery: { mode: 'webhook', url, secret: SECRET } })
    await Promise.all([one.e.subscribe(at('https://hooks.example.com/a')), two.e.subscribe(at('https://hooks.example.com/b'))])
    const kept = () => JSON.parse(readFileSync(path.join(folder, 'mcp', 'dot.json'), 'utf8')).subscriptions.map((s: Json) => s.url.at(-1))
    expect(kept().sort()).toEqual(['a', 'b'])
    await one.e.unsubscribe(at('https://hooks.example.com/b'))
    await two.e.unsubscribe(at('https://hooks.example.com/a'))
    expect(kept()).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect([...one.listeners, ...two.listeners].every((l) => l.stopped)).toBe(true)
    // One that only the other was asked for is listened for here too, a moment later
    await two.e.subscribe(at('https://hooks.example.com/a'))
    await vi.advanceTimersByTimeAsync(2_000)
    one.listeners.at(-1)!.line(click('a1'))
    await settled()
    expect(one.sent().map((p) => p.url)).toEqual(['https://hooks.example.com/a'])
  })
})

describe('what is sent', () => {
  test('is sent again, under the same id and signed anew, until it is taken', async () => {
    const { e, sent, listeners, notes } = events((n) => (n < 3 ? 503 : 202))
    await e.subscribe(asking())
    listeners[0]!.line(click('a1'))
    await settled()
    expect(sent()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(4_000)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(sent()).toHaveLength(3)
    expect(new Set(sent().map((p) => p.headers['webhook-id']))).toEqual(new Set(['a1']))
    expect(new Set(sent().map((p) => p.headers['webhook-timestamp'])).size).toBe(3)
    expect(notes.map((n) => [n.event, n.status])).toEqual([
      ['a1', 503],
      ['a1', 503],
      ['a1', 202],
    ])
    // Nothing of what was sent, or where, is written to a log
    expect(JSON.stringify(notes)).not.toMatch(/approve|example|whsec/)
  })

  test('is It’s until it is taken: an address that cannot be reached is left alone for a while, and the click waits and is sent later', async () => {
    let there = false
    const { e, sent, listeners } = events(() => (there ? 200 : 503))
    await e.subscribe(asking())
    listeners[0]!.line(click('a1'))
    const round = AGAIN_MS.reduce((a, b) => a + b, 0)
    await vi.advanceTimersByTimeAsync(round - 1)
    expect([sent().length, listeners[0]!.stopped]).toEqual([AGAIN_MS.length, false])
    // Nothing listens while it is left alone, so that the page says that the click waits, and nobody is told that it was handed over
    await vi.advanceTimersByTimeAsync(1)
    expect([sent().length, listeners.length, listeners[0]!.stopped, listeners[0]!.told]).toEqual([AGAIN_MS.length + 1, 1, true, []])
    expect(await e.covers()).toBe(undefined)
    // Then one try, and left alone for longer each time that comes to nothing, up to a limit: for as long as the subscription stands
    let tries = sent().length
    for (const ms of [REST_MS[0], 60_000, REST_MS[1], REST_MS[1], REST_MS[1]]) {
      await vi.advanceTimersByTimeAsync(ms - 1)
      expect(sent()).toHaveLength(tries)
      await vi.advanceTimersByTimeAsync(1)
      const last = listeners.at(-1)!
      expect(last.stopped).toBe(false)
      last.line(click('a1'))
      await settled()
      expect([sent().length, last.stopped]).toEqual([++tries, true])
    }
    // The client asks for something, so it is there again: tried at once, and the click is taken
    there = true
    e.awake()
    listeners.at(-1)!.line(click('a1'))
    await settled()
    expect([sent().length, listeners.at(-1)!.told]).toEqual([tries + 1, ['a1 taken']])
    expect(new Set(sent().map((p) => p.body.eventId))).toEqual(new Set(['a1']))
  })

  test('that is refused for good is said to have failed, and an address that is no more ends its subscription', async () => {
    const first = events(() => 413)
    await first.e.subscribe(asking())
    first.listeners[0]!.line(click('a1'))
    await vi.advanceTimersByTimeAsync(600_000)
    expect([first.sent().length, first.listeners[0]!.told, await first.e.covers()]).toEqual([1, ['a1 failed'], 'all'])
    first.e.stop()
    rmSync(path.join(folder, 'mcp'), { recursive: true, force: true })
    // The click then goes to whoever else subscribed
    const { e, sent, listeners } = events((_n, url) => (url.endsWith('/gone') ? 410 : 200))
    await e.subscribe(asking())
    await vi.advanceTimersByTimeAsync(1)
    await e.subscribe(asking({ delivery: { mode: 'webhook', url: 'https://hooks.example.com/gone', secret: SECRET } }))
    listeners[0]!.line(click('a1'))
    await settled()
    expect([sent().map((p) => p.url), listeners[0]!.told]).toEqual([['https://hooks.example.com/gone', URL_], ['a1 taken']])
    await e.unsubscribe(asking())
    expect(await e.covers()).toBe(undefined)
  })

  test('is not sent once It says that it is held here no more, and is sent when it is offered again', async () => {
    const { e, sent, listeners } = events((n) => (n === 1 ? 503 : 200))
    await e.subscribe(asking())
    listeners[0]!.line(click('a1'))
    await settled()
    listeners[0]!.line('{"lost":"a1"}')
    await vi.advanceTimersByTimeAsync(100_000)
    expect(sent()).toHaveLength(1)
    listeners[0]!.line(click('a1'))
    await settled()
    expect([sent().length, listeners[0]!.told]).toEqual([2, ['a1 taken']])
  })

  test('goes on after the server was started again, and the file is the person’s alone', async () => {
    const before = events(() => 503)
    await before.e.subscribe(asking())
    before.listeners[0]!.line(click('the-click'))
    await settled()
    before.e.stop()
    expect(before.listeners[0]!.stopped).toBe(true)
    const file = path.join(folder, 'mcp', 'dot.json')
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    // Nothing of what the person did is in it: a click that was not taken is It's still
    expect(readFileSync(file, 'utf8')).not.toContain('the-click')
    const after = events()
    after.e.load()
    expect(after.listeners.map((l) => l.page)).toEqual([null])
    after.listeners[0]!.line(click('a1'))
    await settled()
    expect(after.sent().map((p) => p.body.eventId)).toEqual(['a1'])
    after.e.stop()
    // One that is not as it was written is begun afresh, and said so
    writeFileSync(file, '{')
    const torn = events()
    torn.e.load()
    expect([torn.listeners, torn.notes]).toEqual([[], [{ events: 'unread' }]])
  })

  test('a listener that ends is started again, later each time it ends at once, and not once it is not wanted', async () => {
    const { e, listeners } = events()
    await e.subscribe(asking())
    listeners[0]!.ended()
    await vi.advanceTimersByTimeAsync(999)
    expect(listeners).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(listeners).toHaveLength(2)
    listeners[1]!.ended()
    await vi.advanceTimersByTimeAsync(1_999)
    expect(listeners).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(listeners).toHaveLength(3)
    listeners[2]!.ended()
    await e.unsubscribe(asking())
    await vi.advanceTimersByTimeAsync(60_000)
    expect(listeners).toHaveLength(3)
  })

  test('leaves out a state or a carrying that is too large, and says how it is read', async () => {
    const { e, sent, listeners, state } = events()
    state.json = { long: 'x'.repeat(STATE_SENT_MOST) }
    await e.subscribe(asking())
    listeners[0]!.line(click('a1', { files: [{ name: 'a.png' }], saveWith: 'it save a1 <file>' }))
    listeners[0]!.line('not json')
    listeners[0]!.line('{"timedOut":true}')
    await settled()
    expect(sent()).toHaveLength(1)
    expect(Object.keys(sent()[0]!.body.data)).toEqual(['id', 'page', 'title', 'action', 'data', 'at', 'files'])
    const large = eventOf(JSON.parse(click('a2', { data: 'x'.repeat(EVENT_MOST) })))
    expect(JSON.parse(large).data).toMatchObject({ id: 'a2', data: null, dataLeftOut: expect.stringContaining('it_action') })
  })
})

test('only an address on the public internet is one an event goes to', () => {
  for (const address of ['8.8.8.8', '104.18.6.192', '2606:4700::6812:7c0']) expect([address, isPublic(address)]).toEqual([address, true])
  for (const address of [
    '10.0.0.1',
    '127.0.0.1',
    '100.100.1.1',
    '169.254.169.254',
    '172.20.0.1',
    '192.168.1.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::ffff:10.0.0.1',
    '::ffff:8.8.8.8',
    'fd00::1',
    'fe80::1',
    '64:ff9b::a00:1',
    '2001:db8::1',
    '2002:a00:1::',
    'nothing',
  ])
    expect([address, isPublic(address)]).toEqual([address, false])
})

test('a client finds the event, subscribes, is told not to wait, and one that asks of a server without events is told there is no such method', async () => {
  vi.useRealTimers()
  const speak = (with_?: Events) => {
    const input = new PassThrough()
    const output = new PassThrough()
    const ran: string[][] = []
    const run: Run = async (words) => {
      ran.push(words)
      return { code: 0, stdout: '{"timedOut":true}', stderr: '' }
    }
    const server = serveMcp({ input, output, run, version: '1', ...(with_ ? { events: with_ } : {}) })
    let text = ''
    output.on('data', (d) => (text += d))
    let n = 0
    const ask = async (method: string, params: Json = {}): Promise<Json> => {
      const id = ++n
      input.write(
        `${JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } })}\n`,
      )
      for (;;) {
        const found = text
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Json)
          .find((m) => m.id === id)
        if (found) return found
        await new Promise((r) => setTimeout(r, 5))
      }
    }
    return { ask, ran, server }
  }
  const { e, listeners } = events()
  const on = speak(e)
  expect((await on.ask('server/discover')).result.capabilities).toEqual({ tools: {}, events: {}, extensions: { 'io.modelcontextprotocol/events': {} } })
  expect((await on.ask('events/list')).result.events.map((x: Json) => [x.name, x.delivery])).toEqual([[EVENT, ['webhook']]])
  expect((await on.ask('tools/call', { name: 'it_wait', arguments: {} })).result.structuredContent).toEqual({ timedOut: true })
  expect((await on.ask('events/subscribe', asking())).result).toMatchObject({ id: expect.any(String), resultType: 'complete' })
  expect((await on.ask('tools/call', { name: 'it_wait', arguments: { id: 'plan' } })).result.structuredContent).toEqual({ subscribed: true })
  // It cannot tell which chat asked for the subscription, so it says how the other one is to hear the page
  expect((await on.ask('tools/call', { name: 'it_wait', arguments: { id: 'plan' } })).result.content[0].text).toMatch(
    /If that was you, end your turn.*If it was not, subscribe now to `it.action` with `page` "plan"/,
  )
  expect(on.ran).toHaveLength(1)
  expect((await on.ask('events/subscribe', asking({ name: 'no' }))).error.code).toBe(-32602)
  expect((await on.ask('events/unsubscribe', asking())).result).toMatchObject({ resultType: 'complete' })
  await on.ask('events/subscribe', asking())
  on.server.stop()
  expect(listeners.every((l) => l.stopped)).toBe(true)
  const off = speak()
  expect((await off.ask('server/discover')).result.capabilities).toEqual({ tools: {} })
  expect((await off.ask('events/list')).error.code).toBe(-32601)
  off.server.stop()
})
