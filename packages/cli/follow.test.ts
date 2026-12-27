// `it actions --id <page> --follow`, and the paged `it actions --id`, as the native program does
// them, against an It that stands in (test-it.ts): what is printed, what is asked of It, which is
// only ever read, and how a watch ends. How the live connection mends itself is tested where it
// is (packages/it/tests/live.rs).
import { TAKES } from '@it/protocol'
import { describe, expect, test as only, vi } from 'vitest'
import { type Action, action, StandIn, type Started, until } from './test-it'

vi.setConfig({ testTimeout: 60_000 })
const windows = process.platform === 'win32'

/** An action in its place, which is its number. */
const at = (n: number, more: Record<string, unknown> = {}): Action => action(`a${n}`, { payload: JSON.stringify({ n }), cursor: `pg1.${1000 + n}`, ...more })
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => at(from + i))
const ids = (from: number, to: number) => range(from, to).map((a) => a.id)
const LIST = ['actions', '--id', 'board']
const FOLLOW = [...LIST, '--follow']

const test = (name: string, more: Partial<StandIn>, run: (s: StandIn) => Promise<void>) =>
  only.concurrent(name, async () => {
    const s = await StandIn.start(more, { connected: false })
    try {
      await run(s)
    } finally {
      s.stop()
    }
  })
/** Stops a watch as a person or an agent app does, which is no error. */
async function stops(w: Started, signal: NodeJS.Signals = 'SIGTERM') {
  await w.stop(signal)
  if (!windows) expect([w.code, w.err]).toEqual([0, ''])
}
/** Where each watch began, in turn. */
const watched = (s: StandIn) => s.lives.flatMap((l) => [...l.queries.values()].map((q) => [q.name, q.args]))

describe('following the actions on a page', () => {
  test('prints each once, however often It says that it waits, the 51st while fifty wait unanswered among them, and only reads', {
    waiting: range(1, 50),
  }, async (s) => {
    const w = s.it(FOLLOW)
    await until('the fifty', () => w.lines.length === 50)
    expect(w.lines[0]).toEqual({ id: 'a1', page: 'board', title: 'Board', action: 'press', data: { n: 1 }, at: 1, cursor: 'pg1.1001' })
    s.changed()
    s.act(at(51))
    await until('the 51st', () => w.lines.length === 51)
    // Two pages more at once, past which the watch moves on, and the first come back to waiting
    s.act(...range(52, 160))
    await until('the rest', () => w.lines.length === 160)
    s.act(at(1))
    s.act(at(161))
    await until('the last', () => w.lines.length === 161)
    await stops(w)
    expect(w.ids).toEqual(ids(1, 161))
    expect(watched(s).map(([name, args]) => [name, args.after])).toEqual(['0', '1050', '1100', '1150'].map((n) => ['delivery:waitingPage', `pg1.${n}`]))
    expect(new Set(s.asked.map((c) => `${c.kind} ${c.name}`))).toEqual(new Set(['query artifacts:get', 'query delivery:waitingPage']))
  })
  test('begins with the newest that wait, or after a cursor, and goes on through a lost connection', { waiting: range(1, 200) }, async (s) => {
    const [newest, after, start] = [s.it(FOLLOW), s.it([...FOLLOW, '--after', 'pg1.1197']), s.it([...FOLLOW, '--after', '0'])]
    await until('all three', () => newest.lines.length === 50 && after.lines.length === 3 && start.lines.length === 200)
    for (const live of s.lives) live.cut()
    s.waiting.push(at(201))
    await until('one more', () => [newest, after, start].every((w) => w.ids.at(-1) === 'a201'))
    await stops(newest, 'SIGINT')
    for (const w of [after, start]) await stops(w)
    expect([newest.ids, after.ids, start.ids]).toEqual([ids(151, 201), ids(198, 201), ids(1, 201)])
  })
  test('ends with what It said where it refuses, and as offline where the stream fails', { waiting: [at(1)] }, async (s) => {
    for (const [answer, error] of [
      [
        { error: '[Request ID: 5f3c] Server Error' },
        { code: 'offline', message: expect.stringMatching(/^The stream of actions on board ended: .*Server Error$/) },
      ],
      [{ refuse: { code: 'not_found', message: 'No such page.' } }, { code: 'not_found', message: 'No such page.' }],
      [{ value: { actions: [{ ...at(2), cursor: undefined }] } }, { code: 'offline', message: expect.stringContaining('It gave an action no place') }],
    ] as const) {
      const w = s.it(FOLLOW)
      await until('the first', () => w.lines.length === 1)
      s.answers['delivery:waitingPage'] = () => answer
      s.changed()
      expect([(await w.ended).code, w.error]).toEqual([1, error])
      s.answers = {}
    }
  })
  test('ends where It does not know this machine any more, and where what it prints cannot be written', { waiting: [at(1)] }, async (s) => {
    let w = s.it(FOLLOW)
    await until('the first', () => w.lines.length === 1)
    s.noToken = { status: 401, body: { reason: 'unknown' } }
    s.lives.at(-1)!.send({ type: 'AuthError', error: 'expired', baseVersion: 0, authUpdateAttempted: false })
    expect([(await w.ended).code, w.error.code]).toEqual([1, 'unauthenticated'])
    s.noToken = undefined
    w = s.it(FOLLOW)
    await until('the first', () => w.lines.length === 1)
    w.child.stdout!.destroy()
    s.act(at(2))
    expect([(await w.ended).code, w.error.code]).toEqual([1, 'output_failed'])
  })
  test('refuses what is no single page', {}, async (s) => {
    for (const words of [['--follow'], ['--follow', '--all', '--id', 'board'], ['--after', '0']]) {
      const w = await s.it(['actions', ...words]).ended
      expect([w.code, w.error.code]).toEqual([2, 'invalid'])
    }
  })
  test('asks before it moves on whether It still reads so: keeps its watch while that cannot be asked, and ends where it does not', {
    waiting: range(1, 50),
  }, async (s) => {
    const w = s.it(FOLLOW)
    await until('the fifty', () => w.lines.length === 50)
    s.takes = null
    s.act(...range(51, 60))
    await until('those on the page', () => s.lives.length === 1)
    s.takes = Object.values(TAKES)
    await until('those past it', () => w.lines.length === 60)
    expect(s.lives.length).toBe(2)
    s.takes = []
    s.act(...range(61, 120))
    expect((await w.ended).error.code).toBe('unavailable')
  })
})

describe('a page deleted and made again under its id', () => {
  test('refuses a cursor of the old one, with how to start again, and ends whoever followed it', { waiting: range(1, 3) }, async (s) => {
    const w = s.it(FOLLOW)
    await until('the three', () => w.lines.length === 3)
    s.page = 'pg2'
    s.waiting = [at(1, { cursor: 'pg2.1001' })]
    s.changed()
    expect([(await w.ended).code, w.error.code, w.lines.length]).toEqual([1, 'conflict', 3])
    expect(w.error.message).toContain('Start again without --after')
    for (const words of [LIST, FOLLOW]) {
      const refused = await s.it([...words, '--after', 'pg1.1003']).ended
      expect([refused.code, refused.out, refused.error.code]).toEqual([1, '', 'conflict'])
    }
    // Where only an action of another record comes, nothing of it is printed either
    s.answers['delivery:waitingPage'] = ({ after }) => ({ value: { actions: [], from: after ?? 'pg1.0', more: false, earlier: false } })
    s.lives.length = 0
    const other = s.it(FOLLOW)
    await until('it to listen', () => s.lives.some((l) => l.queries.size > 0))
    s.answers['delivery:waitingPage'] = () => ({ value: { actions: s.waiting, more: false } })
    s.changed()
    expect([(await other.ended).out, other.error.code]).toEqual(['', 'conflict'])
    expect(other.error.message).toContain('was deleted, and another made under its id')
  })
})

describe('an It of an earlier version', () => {
  test('has its oldest 50 listed and followed, which is said, and is never asked for the newer read', {
    takes: [TAKES.conversationsWaiting],
    waiting: range(1, 60),
  }, async (s) => {
    const listed = await s.it(LIST).ended
    expect(JSON.parse(listed.out).map((x: { id: string }) => x.id)).toEqual(ids(1, 50))
    const w = s.it(FOLLOW)
    await until('the fifty', () => w.lines.length === 50)
    for (const said of [listed, w]) expect(JSON.parse(said.err).note).toMatch(/earlier version.*oldest 50/)
    // One that was answered makes room for the next
    s.waiting.shift()
    s.changed()
    await until('the 51st', () => w.lines.length === 51)
    await w.stop()
    expect(w.ids).toEqual(ids(1, 51))
    for (const words of [LIST, FOLLOW]) {
      const refused = await s.it([...words, '--after', '0']).ended
      expect([refused.code, refused.error.code]).toEqual([2, 'invalid'])
      expect(refused.error.message).toMatch(/earlier version/)
    }
    expect([...s.asked.map((c) => c.name), ...watched(s).map(([name]) => name)]).not.toContain('delivery:waitingPage')
  })
  test('that cannot be asked what it takes is asked for nothing, newer or older', { takes: null }, async (s) => {
    for (const words of [LIST, FOLLOW]) {
      const w = await s.it(words).ended
      expect([w.code, w.error.code]).toEqual([1, 'offline'])
    }
    expect([s.asked.map((c) => c.name), s.lives]).toEqual([['artifacts:get'], []])
  })
})

describe('listing the actions on a page', () => {
  const big = (n: number) => at(n, { payload: JSON.stringify({ n, rows: Array.from({ length: 3000 }, () => [10, 10]) }) })
  test('stays within 256 KB, keeping the newest, or the first after a cursor, and paged on by the cursor it names lists every one once', {
    waiting: range(1, 50).map((_, i) => big(i + 1)),
  }, async (s) => {
    const newest = await s.it(LIST).ended
    expect(JSON.parse(newest.out).at(-1).id).toBe('a50')
    expect(JSON.parse(newest.err).note).toMatch(/--after 0/)
    const seen: string[] = []
    for (let after: string | undefined = '0'; after; ) {
      const page: Started = await s.it([...LIST, '--after', after]).ended
      expect(Math.max(Buffer.byteLength(page.out), Buffer.byteLength(newest.out))).toBeLessThanOrEqual(256 * 1024)
      const listed = JSON.parse(page.out) as Action[]
      seen.push(...listed.map((x) => x.id))
      after = /--after (\S+)`\.$/.exec(page.err && JSON.parse(page.err).note)?.[1]
      if (after) expect(after).toBe(listed.at(-1)!.cursor)
    }
    expect(seen).toEqual(ids(1, 50))
  })
  test('lists one that does not fit by itself without its data, with how to read it', {
    waiting: [at(1, { payload: JSON.stringify(Array.from({ length: 30_000 }, () => [[[1]]])) }), at(2)],
  }, async (s) => {
    expect(JSON.parse((await s.it(LIST).ended).out)).toMatchObject([
      { id: 'a1', data: null, dataLeftOut: 'Too long to list here: run `it action a1` to read all of it.' },
      { id: 'a2', data: { n: 2 } },
    ])
  })
})
