// `it wait`, as the native program does it, against an It that stands in (test-it.ts): that no
// click is lost or printed twice, whatever is cut off, late or gone in between, and that It is
// told of one only once its line has left the program.
import { execFileSync } from 'node:child_process'
import { constants, existsSync, openSync, readFileSync, writeSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test as only, vi } from 'vitest'
import { type Action, action, type Said, StandIn, type Started, sleep, until } from './test-it'

vi.setConfig({ testTimeout: 60_000 })
const windows = process.platform === 'win32'
const ME = { IT_HARNESS: 'codex', IT_SESSION: 's1' }
const mine = { harness: 'codex', id: 's1' }
const PAGE = ['wait', '--id', 'board']
const FOLLOW = [...PAGE, '--follow']

/** A test of its own It, which is put away after it. Most of them wait, so they are run beside each other. */
const test = (name: string, more: Partial<StandIn>, run: (s: StandIn) => Promise<void>, how: Parameters<typeof StandIn.start>[1] = {}) =>
  only.concurrent(name, async () => {
    const s = await StandIn.start(more, how)
    try {
      await run(s)
    } finally {
      s.stop()
    }
  })
/** The same where a signal ends the wait, or what is tested is not there on Windows. */
const posix: typeof test = (...args) => (windows ? undefined : test(...args))
/** Until the wait listens. */
const listens = (s: StandIn) => until('it to listen', () => s.lives.some((l) => l.queries.size > 0))
const many = (n: number, of: (i: number) => Action = (i) => action(`c${i}`, { at: i })) => Array.from({ length: n }, (_, i) => of(i))
const names = (n: number) => many(n).map((c) => c.id)
/** Ends a wait that follows, whichever way there is here. */
const ends = (w: Started) => w.stop()

describe('a click', () => {
  test('is taken under a receipt, printed, and only then It is told by that receipt, which is not printed', {}, async (s) => {
    const w = s.it([...PAGE, '--timeout', '20'])
    await listens(s)
    s.act(action('c1', { payload: '{"b":1,"a":[1.50,"ü"]}' }))
    expect((await w.ended).code).toBe(0)
    expect(w.out).toBe('{"id":"c1","page":"board","title":"Board","action":"press","data":{"b":1,"a":[1.5,"ü"]},"at":1}\n')
    const [taken] = s.of('delivery:claim')
    expect(taken).toEqual({ ids: ['c1'], receipt: expect.stringMatching(/^[\w-]{24}$/) })
    expect(s.of('delivery:handedOff')).toEqual([{ id: 'c1', receipt: taken.receipt, route: 'waiter' }])
    // The connector was told all along, and hears that the wait is over
    expect(s.told[0]).toEqual({ id: expect.any(String), slug: 'board', receipts: true })
    expect(s.told.at(-1)).toEqual({ id: s.told[0].id, done: true })
    expect(w.err).toBe('')
  })
  test('that waited before is printed at once, the oldest first', {
    waiting: [action('b', { at: 5 }), action('a', { at: 3 }), action('c', { at: 9 })],
  }, async (s) => {
    const w = await s.it(PAGE).ended
    expect([w.code, w.ids]).toEqual([0, ['a', 'b', 'c']])
    expect(s.handedOff().sort()).toEqual(['a', 'b', 'c'])
  })
  test('of ten at once, and of ten while the one before is dealt with, is printed once', {}, async (s) => {
    const w = s.it(FOLLOW)
    await listens(s)
    s.act(...many(10))
    for (let i = 10; i < 20; i++) {
      s.act(action(`c${i}`, { at: i }))
      await sleep(15)
    }
    await until('all to be told', () => s.handedOff().length >= 20)
    await ends(w)
    expect(w.ids).toEqual(names(20))
    expect(new Set(s.handedOff()).size).toBe(20)
    if (!windows) expect(w.code).toBe(130)
  })
  const large = (i: number) => action(`c${i}`, { at: i, payload: JSON.stringify({ i, x: 'y'.repeat(60_000) }) })
  test('is printed whole, fifty of them as large as one may be', {}, async (s) => {
    const w = s.it(FOLLOW)
    await listens(s)
    s.act(...many(50, large))
    await until('all to be told', () => s.handedOff().length === 50)
    await ends(w)
    expect(w.lines.map((l) => [l.id, l.data.x.length])).toEqual(names(50).map((id) => [id, 60_000]))
  })
  test('that another took first is not printed', { answers: { 'delivery:claim': () => ({ value: [] }) } }, async (s) => {
    const w = s.it([...PAGE, '--timeout', '3'])
    await listens(s)
    s.act(action('c1'))
    expect([(await w.ended).code, w.out]).toEqual([0, '{"timedOut":true}\n'])
    expect(s.handedOff()).toEqual([])
  })
  test('is taken with no receipt from an It of before receipts', { takes: [] }, async (s) => {
    const w = s.it(PAGE)
    await listens(s)
    s.act(action('c1'))
    expect((await w.ended).ids).toEqual(['c1'])
    expect([...s.of('delivery:claim'), ...s.of('delivery:handedOff')]).toEqual([{ ids: ['c1'] }, { id: 'c1', route: 'waiter' }])
  })
})

describe('a conversation', () => {
  const s0 = { harness: 'codex', id: 's0' }
  const three = [action('c1', { session: mine }), action('c2', { at: 2, session: s0 }), action('c3', { session: { harness: 'codex', id: 'another' } })]
  test('waits for its own pages alone, those from before it was cleared among them', { connector: () => ({ ok: true, sessions: [mine, s0] }) }, async (s) => {
    const w = s.it(['wait', '--follow'], ME)
    await until('both to be watched', () => s.lives.some((l) => l.queries.size === 2))
    s.act(...three)
    await until('both to be told', () => s.handedOff().length === 2)
    await ends(w)
    expect(w.ids).toEqual(['c1', 'c2'])
    // Each is taken for the conversation it was offered for, so that a page that changed hands meanwhile keeps its click
    expect(s.of('delivery:claim').map((a) => [a.for, a.ids])).toEqual([
      [mine, ['c1']],
      [s0, ['c2']],
    ])
    expect(s.told[0]).toMatchObject({ slug: null, session: mine })
  })
  test('that comes to be known by another id while it waits is waited for under that as well', {}, async (s) => {
    // The connector leaves the clicks of every id it says to this wait, so none of them may go unheard
    s.connector = (_, n) => ({ ok: true, sessions: n < 3 ? [mine] : [mine, s0] })
    const w = s.it(['wait'], ME)
    await until('the other to be watched', () => s.lives.some((l) => l.queries.size === 2))
    s.act(three[1]!)
    expect((await w.ended).ids).toEqual(['c2'])
  })
  test('that It started from a workspace says so first', {}, async (s) => {
    await s.it(['wait', '--timeout', '1'], { ...ME, IT_WORKSPACE: 'wabcdefghij0123456789', IT_WORKSPACE_FOR: 'codex' }).ended
    expect(s.of('workspaces:bind')).toEqual([{ conversation: 's1', harness: 'codex', key: 'wabcdefghij0123456789' }])
    expect(s.heard.map((h) => h.url)).toContain('/heard')
  })
})

describe('what is cut off', () => {
  test('a taking whose answer was lost is asked for again under the same receipt', {}, async (s) => {
    s.answers['delivery:claim'] = (args, n) => {
      if (n > 1) return undefined
      s.held.set('c1', { receipt: args.receipt, action: s.waiting[0]! })
      s.waiting = []
      s.changed()
      return { value: ['c1'], cut: true }
    }
    const w = s.it([...PAGE, '--timeout', '10'])
    await listens(s)
    s.act(action('c1'))
    expect((await w.ended).ids).toEqual(['c1'])
    const receipts = [...s.of('delivery:claim'), ...s.of('delivery:handedOff')].map((a) => a.receipt)
    expect([receipts.length, new Set(receipts).size]).toEqual([3, 1])
  })
  test('a taking that could not be done is said and done later, and one that clashed is done at once', {}, async (s) => {
    s.answers['delivery:claim'] = (_, n) => (n === 1 ? { status: 503, text: 'busy' } : n === 2 ? { error: '[Request ID: x] Server Error' } : undefined)
    const w = s.it([...PAGE, '--timeout', '15'])
    await listens(s)
    s.act(action('c1'))
    expect((await w.ended).ids).toEqual(['c1'])
    expect(w.err).toBe('wait: busy\n')
  })
  test('It is told again until it has heard, and not again once it has refused to', {}, async (s) => {
    s.answers['delivery:handedOff'] = ({ id }, n) =>
      id === 'c2' ? { refuse: { code: 'conflict', message: 'Another hand-over.' } } : n <= 2 ? { status: 500, text: 'no' } : undefined
    const w = s.it(FOLLOW)
    await listens(s)
    s.act(action('c1'))
    await until('the third time', () => s.handedOff().length === 3)
    s.act(action('c2'))
    await sleep(1500)
    await ends(w)
    expect([w.ids, s.handedOff()]).toEqual([
      ['c1', 'c2'],
      ['c1', 'c1', 'c1', 'c2'],
    ])
  })
  test('while one word to It gets no answer, the next click is printed all the same', {}, async (s) => {
    s.answers['delivery:handedOff'] = (_, n) => (n === 1 ? 'never' : undefined)
    const w = s.it(FOLLOW)
    await listens(s)
    s.act(action('c1'))
    await until('the first to be told', () => s.handedOff().length === 1)
    s.act(action('c2'))
    await until('the second', () => w.ids.length === 2, 3000)
    await ends(w)
  })
  test('an It that ends just as a click is printed is told of it once it is back, before the wait ends', {}, async (s) => {
    // Started again, It gives back whatever it was not told of, and somebody else would print it a second time
    s.answers['delivery:handedOff'] = (_, n) => {
      if (n > 1) return undefined
      setTimeout(() => s.down())
      return 'never'
    }
    const w = s.it(PAGE)
    await listens(s)
    s.act(action('c1'))
    await until('the click', () => w.ids.length === 1)
    await sleep(2000)
    expect(w.code).toBeUndefined()
    await s.up()
    expect((await w.ended).code).toBe(0)
    expect(s.handedOff()).toEqual(['c1', 'c1'])
  })
  test('an It that stays away is not waited for', { answers: { 'delivery:handedOff': () => ({ status: 500, text: 'no' }) } }, async (s) => {
    const w = s.it(PAGE)
    await listens(s)
    s.act(action('c1'))
    const from = Date.now()
    expect((await w.ended).code).toBe(0)
    expect(Date.now() - from).toBeLessThan(15_000)
  })
  test('It that goes and comes back, or loses the connection again and again, is heard on', {}, async (s) => {
    const w = s.it(FOLLOW)
    await listens(s)
    s.down()
    await sleep(1500)
    s.waiting.push(action('c0'))
    await s.up()
    await until('what was done meanwhile', () => w.ids.length === 1)
    for (let i = 1; i < 5; i++) {
      for (const live of s.lives) live.cut()
      s.waiting.push(action(`c${i}`, { at: i }))
      await until('the next', () => w.ids.length === i + 1)
    }
    await ends(w)
    expect(w.ids).toEqual(names(5))
  })
})

describe('the connector', () => {
  test('hands over what it holds with its receipt, and is told what was printed until it has heard', {}, async (s) => {
    const receipt = 'r'.repeat(24)
    s.connector = (body, n) => ({
      ok: true,
      clicks:
        body.done || n > 2
          ? []
          : [
              { ...action('h1'), receipt },
              { ...action('h1'), receipt },
            ],
    })
    const w = s.it(FOLLOW)
    await until('a few askings', () => s.told.length >= 4)
    await ends(w)
    expect(w.ids).toEqual(['h1'])
    expect(w.out).not.toContain(receipt)
    expect(s.of('delivery:handedOff')[0]).toEqual({ id: 'h1', receipt, route: 'waiter' })
    expect(s.of('delivery:claim')).toEqual([])
    expect([s.told[0].got, s.told[1].got]).toEqual([undefined, ['h1']])
  })
  const slow = (_: unknown, n: number): Said | undefined => (n === 2 ? { ok: true, late: 1100, clicks: [action('h1')] } : undefined)
  test('that is answering as the time runs out has its click printed, and nothing is said to have happened', { connector: slow }, async (s) => {
    const w = await s.it([...PAGE, '--timeout', '2.4']).ended
    expect([w.code, w.ids]).toEqual([0, ['h1']])
    expect(s.told.at(-1)).toMatchObject({ done: true, got: ['h1'] })
  })
  posix('that is answering as a signal comes has its click printed first', { connector: slow }, async (s) => {
    const w = s.it(FOLLOW)
    await until('the second asking', () => s.told.length === 2)
    await w.stop()
    expect([w.code, w.ids]).toEqual([130, ['h1']])
    expect(s.told.at(-1)).toMatchObject({ done: true, got: ['h1'] })
  })
  test('that is slow to answer holds up no click', { connector: (_, n) => (n > 1 ? { ok: true, late: 3000 } : undefined) }, async (s) => {
    const w = s.it(PAGE)
    await until('the second asking', () => s.told.length === 2)
    s.act(action('c1'))
    await until('the click', () => w.ids.length === 1, 1500)
    await w.ended
  })
  test('is not believed where what it says is cut off or forged, and is heard where it is late', {}, async (s) => {
    s.connector = (body, n) => ({ ok: true, cut: n === 2, forged: n === 1, late: n === 3 ? 2500 : 0, clicks: body.done || n > 4 ? [] : [action(`h${n}`)] })
    const w = s.it(FOLLOW)
    await until('the fourth', () => w.ids.includes('h4'))
    await ends(w)
    expect(w.ids).toEqual(['h3', 'h4'])
  })
  test(
    'that is not there, or goes and comes back, keeps nothing from being heard',
    {},
    async (s) => {
      const w = s.it(FOLLOW)
      await listens(s)
      s.act(action('c1'))
      await until('the click', () => w.ids.length === 1)
      s.connector = (body) => ({ ok: true, clicks: body.done ? [] : [action('h1')] })
      await s.connect()
      await until('what it hands over', () => w.ids.length === 2)
      await ends(w)
    },
    { connected: false },
  )
  posix(
    'is asked at its socket',
    { connector: (_, n) => ({ ok: true, clicks: n === 2 ? [action('h1')] : [] }) },
    async (s) => {
      await s.connect(true)
      expect((await s.it(PAGE).ended).ids).toEqual(['h1'])
    },
    { connected: false },
  )
})

describe('the end', () => {
  test('is that nothing happened only on the word of It, asked then', {}, async (s) => {
    const w = await s.it([...PAGE, '--timeout', '1']).ended
    expect([w.code, w.out, w.err]).toEqual([0, '{"timedOut":true}\n', ''])
    expect(s.of('delivery:waiting')).toHaveLength(1)
  })
  test('is not said at once by one that is given more seconds than any timer counts', {}, async (s) => {
    const w = s.it([...FOLLOW, '--timeout', '1e300'])
    await listens(s)
    await sleep(1000)
    expect([w.code, w.out]).toEqual([undefined, ''])
    await ends(w)
  })
  test('is no reason to leave what waits after all, and never came over the live connection', {}, async (s) => {
    const w = s.it([...PAGE, '--timeout', '2'])
    await listens(s)
    s.waiting.push(action('c1'))
    expect((await w.ended).ids).toEqual(['c1'])
  })
  test('of a wait that follows is said after what it heard', {}, async (s) => {
    const w = s.it([...FOLLOW, '--timeout', '3'])
    await listens(s)
    s.act(action('c1'))
    expect((await w.ended).lines.at(-1)).toEqual({ timedOut: true })
    expect([w.code, w.lines.length]).toEqual([0, 2])
  })
  test('is an error where It could not be asked, which says whether that is this command being shut in', {}, async (s) => {
    const w = s.it([...PAGE, '--timeout', '2'])
    await listens(s)
    s.down()
    expect([(await w.ended).code, w.out]).toEqual([1, ''])
    expect(w.error).toMatchObject({
      code: 'offline',
      message: expect.stringContaining('The wait ran out of time, and It could not be asked then whether anything was waiting: It could not reach the It at'),
    })
  })
  test('is what It says where it refuses: the page is gone, or this machine is not one of its any more', {}, async (s) => {
    let w = s.it(FOLLOW)
    await listens(s)
    s.answers['delivery:waiting'] = () => ({ refuse: { code: 'not_found', message: 'No such page.' } })
    s.changed()
    expect((await w.ended).code).toBe(1)
    expect(w.error).toEqual({ code: 'not_found', message: 'No such page.' })
    s.answers = {}
    s.lives.length = 0
    w = s.it(FOLLOW)
    await listens(s)
    s.noToken = { status: 401, body: { reason: 'revoked' } }
    s.lives.at(-1)!.send({ type: 'AuthError', error: 'expired', baseVersion: 0, authUpdateAttempted: false })
    expect((await w.ended).code).toBe(1)
    expect(w.error).toMatchObject({ code: 'unauthenticated', message: expect.stringContaining('It does not know this machine any more') })
  })
  posix('is 130 for Ctrl-C, and a second signal of the same kind does not wait for what is being printed', {}, async (s) => {
    let w = s.it(PAGE)
    await listens(s)
    await w.stop('SIGINT')
    expect([w.code, w.out, s.told.at(-1).done]).toEqual([130, '', true])
    s.lives.length = 0
    w = s.it(FOLLOW)
    w.child.stdout!.pause()
    await listens(s)
    s.act(action('c1', { payload: JSON.stringify('y'.repeat(300_000)) }))
    await sleep(700)
    w.child.kill('SIGTERM')
    await sleep(300)
    expect((await w.stop()).signal).toBe('SIGTERM')
  })
})

describe('whoever reads', () => {
  posix('and does not for a while: It is told of nothing that has not left the program, and the connector that this still waits', {}, async (s) => {
    const w = s.it(FOLLOW)
    w.child.stdout!.pause()
    await listens(s)
    s.act(...many(10, (i) => action(`c${i}`, { at: i, payload: JSON.stringify('y'.repeat(60_000)) })))
    await sleep(5000)
    expect(s.told.length).toBeGreaterThanOrEqual(3)
    expect(s.handedOff().length).toBeLessThan(10)
    // Told to end, it prints what it has begun and gives back the rest, which is offered again at once
    w.child.kill('SIGTERM')
    await sleep(500)
    expect(w.code).toBeUndefined()
    w.child.stdout!.resume()
    expect((await w.ended).code).toBe(130)
    expect(w.out.endsWith('\n')).toBe(true)
    expect(s.handedOff()).toEqual(w.ids)
    expect(s.waiting.map((c) => c.id).sort()).toEqual(names(10).slice(w.ids.length))
  })
  posix('so slowly that the hold of a click has run out does not get one that is another’s by then', {}, async (s) => {
    const w = s.it(FOLLOW)
    w.child.stdout!.pause()
    await listens(s)
    s.act(...many(3, (i) => action(`c${i}`, { at: i, payload: JSON.stringify('y'.repeat(300_000)) })))
    await until('the taking', () => s.held.size === 3)
    s.held.delete('c1')
    await sleep(21_000)
    w.child.stdout!.resume()
    await until('the last', () => s.handedOff().includes('c2'))
    await ends(w)
    expect(w.ids).toEqual(['c0', 'c2'])
  })
  test('and has gone: the click is given back at once, and the wait ends with an error', {}, async (s) => {
    const w = s.it(PAGE)
    await listens(s)
    w.child.stdout!.destroy()
    await sleep(200)
    s.act(action('c1'))
    expect((await w.ended).code).toBe(1)
    expect(w.err).toBe('wait: The action could not be written to the output.\n')
    expect(s.handedOff()).toEqual([])
    expect(s.of('delivery:release')).toEqual([{ id: 'c1', receipt: s.of('delivery:claim')[0].receipt }])
  })
  posix('reads nothing of what is said beside the clicks: the clicks are printed all the same', {}, async (s) => {
    // A pipe that holds nothing more, as one that nobody has read for an hour
    const pipe = path.join(s.home, 'full')
    execFileSync('mkfifo', [pipe])
    const full = openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK)
    expect(() => {
      for (;;) writeSync(full, 'x'.repeat(4096))
    }).toThrow('EAGAIN')
    s.answers['delivery:claim'] = (_, n) => (n <= 3 ? { status: 503, text: 'busy' } : undefined)
    const w = s.it(PAGE, {}, ['ignore', 'pipe', full])
    await listens(s)
    s.act(action('c1'))
    expect((await w.ended).ids).toEqual(['c1'])
  })
})

test(
  'what is counted: how each click was heard, and that a wait was run',
  { waiting: [action('c0', { session: mine, at: Date.now() - 200_000 })] },
  async (s) => {
    const w = s.it(['wait', '--follow'], { ...ME, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage' })
    await until('the first to be told', () => s.handedOff().length === 1)
    s.act(action('c1', { session: mine, at: Date.now() - 200_000 }))
    await until('the second to be told', () => s.handedOff().length === 2)
    await ends(w)
    const file = path.join(s.folder, 'usage.jsonl')
    await until('the count', () => existsSync(file))
    const said = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    const click = { after: '1 to 10 minutes', agent: 'codex' }
    expect(said.map((e) => [e.name, e.properties])).toEqual([
      ['answer.delivered', { path: 'waited', ...click }],
      ['answer.delivered', { path: 'heard', ...click }],
      // A wait on Windows is ended here in a way it cannot count
      ...(windows ? [] : [['command.run', { command: 'wait', by: 'codex', result: 'ok', took: expect.any(String) }]]),
    ])
  },
  { reporting: true },
)
