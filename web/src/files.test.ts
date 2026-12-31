// The files a page sends with a click, as the site's outbox keeps and sends them: taken by It,
// uploaded and found whole before the click is sent; kept in this browser, apart from the click,
// while they are not; and let go of with it.
import { createHash } from 'node:crypto'
import { LIMITS, uploadBudgetMs } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, type Mock, test, vi } from 'vitest'
import { inMemory, keepBytesIn } from './kept'
import { backendNow, forgetAll, keepFor, learnClock, learnTakes } from './lib'
import {
  drain,
  givenUpFor,
  messageWorkspace,
  onItsWayUntil,
  outboxBelongsTo,
  pendingMessages,
  type Sent,
  submit,
  tidyBytes,
  unsaved,
  unsent,
  watchOutbox,
  workspaceOutbox,
} from './outbox'
import { theirs } from './theirs'

const envelope = (id: string, payload = '{"photo":{"file":1}}'): Sent => ({ v: 1, clientActionId: id, name: 'receipt', payload, contentVersion: 1 })
const photo = (size = 5000, name = 'receipt.jpg') => new File([new Uint8Array(size).fill(7)], name, { type: 'image/jpeg' })
const stored = () => Object.keys(localStorage).filter((k) => k.startsWith('it.outbox.'))
let connected = true
/** Room enough for anything, where a test only means to put files there. */
const ANY_ROOM = { under: '', most: Number.POSITIVE_INFINITY }
const MB = 1024 * 1024
/** A file that says it is so large, and holds nothing: the room a browser keeps for files is counted by what they say of themselves. */
const sized = (size: number, name: string) => {
  const file = Object.defineProperty(new File([], name), 'size', { value: size }) as File
  // Its first byte and its last are there to be read, as those of a file that is as it was chosen
  file.slice = (from = 0, to = size) => new Blob([new Uint8Array((from < 0 ? size + from : from) + 1 === to ? 1 : 0)])
  return file
}

/**
 * Stands in for It: the backend, which takes a click's files and then the click, and the door,
 * which takes their bytes. `holds` is how many of the files It has whole; `uploads` lists each
 * upload as it arrived; `door` says how each is answered.
 */
function it() {
  const state = {
    holds: 0,
    files: 0,
    uploads: [] as { n: number; grant: string; sha256: string; bytes: number; offset?: number }[],
    prepared: [] as Record<string, unknown>[],
    submitted: [] as Record<string, unknown>[],
    /** The clicks It has already, by their ids, and those it was only asked about. */
    has: [] as string[],
    asked: [] as string[],
    door: (_n: number, _offset?: number, _grant?: string, _bytes?: number): number | 'offline' | { next: number } => 200,
    prepare: (): ConvexError<any> | null => null,
  }
  const action = vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
    expect(getFunctionName(fn as never)).toBe('files:prepare')
    state.prepared.push(args)
    const refused = state.prepare()
    if (refused) throw refused
    state.files = (args.files as unknown[]).length
    if (state.holds >= state.files) return { id: 'att1', stored: true }
    // As the backend answers: which of them are still to come, by number
    const missing = Array.from({ length: state.files }, (_, i) => i + 1).filter((n) => n > state.holds)
    return { id: 'att1', stored: false, missing, grant: `grant-${state.prepared.length}` }
  })
  const mutation = vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
    if (getFunctionName(fn as never) === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
    // With no deadline a click is only asked about, and never taken anew, as `replayAllowed` has it
    if (args.replayUntil === undefined) {
      const id = (args.envelope as Sent | undefined)?.clientActionId ?? String(args.clientActionId)
      state.asked.push(id)
      if (!state.has.includes(id)) throw new ConvexError({ code: 'conflict', message: 'This tab still has the site of an older It.' })
      return { actionId: 'a0' }
    }
    state.submitted.push(args)
    return { actionId: 'a1' }
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const n = Number(String(url).split('/upload/')[1])
      const headers = init.headers as Record<string, string>
      const offset = headers['x-it-offset'] === undefined ? undefined : Number(headers['x-it-offset'])
      const grant = headers.authorization!.slice(7)
      const bytes = (init.body as Blob).size
      const said = state.door(n, offset, grant, bytes)
      if (said === 'offline') throw new TypeError('Failed to fetch')
      // Not the part that comes next: the door says which does
      if (typeof said === 'object') return new Response(JSON.stringify({ error: 'out_of_order', next: said.next }), { status: 409 })
      state.uploads.push({ n, grant, sha256: headers['x-it-sha256']!, bytes, ...(offset === undefined ? {} : { offset }) })
      // A file sent in parts is whole once its last part has arrived
      const size = ((state.prepared.at(-1)?.files as { size: number }[] | undefined) ?? [])[n - 1]?.size
      const whole = offset === undefined || offset + bytes === size
      if (said === 200 && whole) state.holds = Math.max(state.holds, n)
      // Each part but the last is answered with where the next begins
      return new Response(said === 200 && !whole ? JSON.stringify({ ok: true, next: offset! + bytes }) : null, { status: said })
    }),
  )
  return { client: { mutation, action, connectionState: () => ({ isWebSocketConnected: connected }) } as never, state }
}

let bytes: ReturnType<typeof inMemory>
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  connected = true
  bytes = inMemory()
  keepBytesIn(bytes)
  outboxBelongsTo(null)
  keepFor('alice')
  outboxBelongsTo('alice')
})
/** Uploads that are not answered in the test they are sent in. They end with it, as every one does in the site, whose turn the next then has. */
const unanswered: (() => void)[] = []
const never = () => new Promise<Response>((_, no) => unanswered.push(() => no(new TypeError('The upload was given up on'))))
afterEach(() => {
  for (const end of unanswered.splice(0)) end()
  vi.unstubAllGlobals()
})

describe('a click with files', () => {
  test('is dated when the person made it, however long its files take to be read', async () => {
    const b = it()
    // The browser's clocks, as this test moves them
    let mono = 1_000_000
    let wall = Date.now()
    vi.spyOn(performance, 'now').mockImplementation(() => mono)
    vi.spyOn(Date, 'now').mockImplementation(() => wall)
    try {
      learnClock(wall, { sent: { mono: mono - 100, wall: wall - 100 }, back: { mono, wall } })
      learnTakes(['actions.madeAt'])
      const clicked = backendNow()!
      // A file that is read only when this test says, as a large one is read slowly
      let read!: () => void
      const reading = new Promise<void>((r) => {
        read = r
      })
      const file = photo()
      const slowly = (of: Blob) => {
        const { arrayBuffer } = of
        of.arrayBuffer = () => reading.then(() => arrayBuffer.call(of))
        return of
      }
      // Whole, as the browser makes its checksum, and a piece at a time, as this script does
      const slice = file.slice.bind(file)
      file.slice = (...part: Parameters<Blob['slice']>) => slowly(slice(...part))
      slowly(file)
      const sent = submit(b.client, 'alice', 'page1', envelope('click-files-made'), () => true, undefined, [file])
      // Twenty seconds go by while it is read, in which a Stop may be pressed on another screen
      await new Promise((r) => setTimeout(r, 10))
      mono += 20_000
      wall += 20_000
      read()
      expect(await sent).toEqual({ actionId: 'a1' })
      expect(b.state.submitted[0]).toMatchObject({ madeAt: clicked.at, madeWithin: clicked.within })
    } finally {
      vi.restoreAllMocks()
    }
  })

  test('has them taken by It, uploaded, and found whole before the click is sent, naming them; and leaves nothing behind', async () => {
    const b = it()
    const file = photo()
    const sheet = new File(['a,b\n1,2\n'], 'totals.csv', { type: 'text/csv' })
    expect(await submit(b.client, 'alice', 'page1', envelope('click-files-01'), () => true, undefined, [file, sheet])).toEqual({ actionId: 'a1' })
    // What each file is, which It takes it by: the name the page gave it, its kind, its size and its checksum
    expect(b.state.prepared[0]).toMatchObject({
      artifactId: 'page1',
      clientActionId: 'click-files-01',
      files: [
        { name: 'receipt.jpg', type: 'image/jpeg', size: 5000, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
        { name: 'totals.csv', type: 'text/csv', size: 8, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      ],
    })
    expect(b.state.uploads.map((u) => [u.n, u.grant, u.bytes])).toEqual([
      [1, 'grant-1', 5000],
      [2, 'grant-1', 8],
    ])
    // Asked again once they were uploaded, and found: only then is the click sent, with them
    expect(b.state.prepared).toHaveLength(2)
    expect(b.state.submitted).toEqual([
      expect.objectContaining({ attachment: 'att1', envelope: expect.objectContaining({ clientActionId: 'click-files-01' }) }),
    ])
    expect(stored()).toEqual([])
    expect(bytes.held.size).toBe(0)
  })

  test('keeps its files in this browser apart from the click, which holds only what they are, until It has them', async () => {
    const b = it()
    let release!: () => void
    // The door does not answer yet: the click is on its way
    b.state.door = () => 200
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(new Response(null, { status: 200 }))
        }),
    )
    const sending = submit(b.client, 'alice', 'page1', envelope('click-files-02'), () => true, undefined, [photo(20_000)])
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const [key] = stored()
    const entry = JSON.parse(localStorage.getItem(key!)!)
    expect(entry.files).toEqual([{ name: 'receipt.jpg', type: 'image/jpeg', size: 20_000, sha256: expect.any(String) }])
    // The click in localStorage is small: the bytes are kept apart, under its name
    expect(localStorage.getItem(key!)!.length).toBeLessThan(2000)
    expect((await bytes.get(key!))?.map((f) => f.size)).toEqual([20_000])
    b.state.holds = 1
    release()
    await sending
    expect(stored()).toEqual([])
    expect(bytes.held.size).toBe(0)
  })

  test('asks for a fresh grant where its grant ran out while a file was on its way, and sends only that file again, at once', async () => {
    const b = it()
    let ranOut = 1
    // The first file arrives; the grant runs out while the second is on its way
    b.state.door = (n) => (n === 2 && ranOut-- > 0 ? 401 : 200)
    const began = Date.now()
    expect(await submit(b.client, 'alice', 'page1', envelope('click-ran-out-1'), () => true, undefined, [photo(100), photo(200, 'b.jpg')])).toEqual({
      actionId: 'a1',
    })
    expect(b.state.uploads.map((u) => [u.n, u.grant])).toEqual([
      [1, 'grant-1'],
      [2, 'grant-1'],
      [2, 'grant-2'],
    ])
    expect(Date.now() - began).toBeLessThan(1000)
    expect(stored()).toEqual([])
  })

  test('waits between rounds where the door keeps refusing its grant, and does not ask It again and again', async () => {
    const b = it()
    let there = true
    b.state.door = () => 401
    const done = submit(b.client, 'alice', 'page1', envelope('click-refused-01'), () => there, undefined, [photo(100)])
    await new Promise((r) => setTimeout(r, 3500))
    // A round, a second at once with a fresh grant, and then only so many more with waits between
    expect(b.state.prepared.length).toBeGreaterThanOrEqual(2)
    expect(b.state.prepared.length).toBeLessThanOrEqual(5)
    // The page goes: it is told, and the click stays kept for later
    there = false
    await expect(done).rejects.toBeInstanceOf(ConvexError)
    expect(stored()).toHaveLength(1)
  }, 30_000)

  /** Takes a file's parts as the door does: the one that comes next, or the first, which begins the file afresh. `asked` is where each began, and `took` what it carried. */
  function takesParts() {
    const file = { held: 0, asked: [] as number[], took: [] as number[] }
    const part = (offset = 0, bytes = 0): 200 | { next: number } => {
      if (offset === 0) file.held = 0
      if (offset !== file.held) return { next: file.held }
      file.held += bytes
      file.took.push(bytes)
      return 200
    }
    return { file, part }
  }
  const film = (size: number, of = 1) => new File([new Uint8Array(size).fill(of)], 'film.webm', { type: 'video/webm' })
  const sum = (all: number[]) => all.reduce((n, x) => n + x, 0)
  const tabs: { outboxBelongsTo(user: null): void }[] = []
  // None of them goes on in the test after, where it would send what another is to: its pairing ends, and what it kept under it goes
  afterEach(() => {
    for (const tab of tabs.splice(0)) tab.outboxBelongsTo(null)
  })
  /** The site as another tab opens it, which knows of nothing but what this browser keeps. */
  async function anotherTab() {
    vi.resetModules()
    const [kept, lib, outbox] = [await import('./kept'), await import('./lib'), await import('./outbox')]
    kept.keepBytesIn(bytes)
    lib.keepFor('alice')
    outbox.outboxBelongsTo('alice', 'session-tabs')
    tabs.push(outbox)
    return outbox
  }

  test('sends four files at a time, and the rest in the order they were made, each with all its time from when its turn comes; and a film gives way to what waits', async () => {
    const tab = await anotherTab()
    const began: string[] = []
    const ends: (() => void)[] = []
    let atOnce = true
    const given = vi.spyOn(AbortSignal, 'timeout')
    const door = async (_url: string, { headers, body }: { headers: Record<string, string>; body: Blob }) => {
      began.push(`${headers['x-it-sha256']}${headers['x-it-offset'] ? `+${Number(headers['x-it-offset']) / MB}` : ''}`)
      if (!atOnce) await new Promise<void>((r) => ends.push(r))
      const next = Number(headers['x-it-offset'] ?? 0) + body.size
      return new Response(JSON.stringify({ ok: true, next }))
    }
    vi.stubGlobal('fetch', vi.fn(door))
    const give = (name: string, file: Blob, nth?: number) =>
      tab.upload(1, file, { name, type: 'video/webm', size: file.size, sha256: name }, 'grant', undefined, false, nth)
    try {
      atOnce = false
      const photos = ['a', 'b', 'c', 'd', 'f', 'e'].map((name) => give(name, photo(), name.charCodeAt(0) - 96))
      await vi.waitFor(() => expect(began).toHaveLength(4))
      await new Promise((r) => setTimeout(r, 20))
      // The two that wait, the later one first in line, have not begun, and nothing counts the time they wait
      expect([began.join(''), given.mock.calls.length]).toEqual(['abcd', 4])
      ends[2]!()
      await vi.waitFor(() => expect([began.join(''), given.mock.calls.length]).toEqual(['abcde', 5]))
      atOnce = true
      for (const end of ends) end()
      expect(await Promise.all(photos)).toEqual(Array(6).fill('done'))
      expect(began.join('')).toBe('abcdef')
      // Four films, and a photo after them: it goes once one of them has sent as much as the largest part, and not once one is through
      began.length = 0
      const long = film(40 * MB)
      expect(await Promise.all([...['1', '2', '3', '4'].map((name) => give(name, long)), give('photo', photo())])).toEqual(Array(5).fill('done'))
      const through = ['1', '2', '3', '4'].map((name) => began.findLastIndex((x) => x.startsWith(name)))
      expect(began.indexOf('photo')).toBeGreaterThan(3)
      expect(began.indexOf('photo')).toBeLessThan(Math.min(...through))
    } finally {
      given.mockRestore()
    }
  }, 30_000)

  test('gives its turn to the next where a file from a drive that is away is never read, and sends none that waited for its turn while the person signed out', async () => {
    const tab = await anotherTab()
    vi.useFakeTimers()
    try {
      const began: string[] = []
      let there = true
      vi.stubGlobal('fetch', async (_url: string, { headers, body }: { headers: Record<string, string>; body: Blob }) => {
        began.push(headers['x-it-sha256']!)
        // The person signs out as the first of them goes
        if (headers['x-it-sha256'] === 'photo') there = false
        return new Response(JSON.stringify({ ok: true, next: Number(headers['x-it-offset'] ?? 0) + body.size }))
      })
      const give = (name: string, file: Blob) =>
        tab
          .upload(1, file, { name, type: 'video/webm', size: file.size, sha256: name }, 'grant', undefined, false, undefined, () => there)
          .catch((e: Error) => e.message)
      const away = film(5 * MB)
      away.slice = () => Object.assign(new Blob(), { arrayBuffer: () => new Promise<ArrayBuffer>(() => {}) })
      const stuck = ['1', '2', '3', '4'].map((name) => give(name, away))
      const waiting = [give('photo', photo()), give('film', film(5 * MB))]
      await vi.advanceTimersByTimeAsync(80_000)
      expect(began).toEqual([])
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await Promise.all(stuck)).toEqual(Array(4).fill(expect.stringContaining('could not be sent')))
      expect(await Promise.all(waiting)).toEqual(['done', 'This browser’s pairing has ended.'])
      expect(began).toEqual(['photo'])
    } finally {
      vi.useRealTimers()
    }
  })

  test('goes in smaller parts where something in front of It takes no request so large, however it says so, and is refused where it takes none at all', async () => {
    for (const says of [413, 502]) {
      const tab = await anotherTab()
      const { file, part } = takesParts()
      const tried: number[] = []
      let takes = 1.5 * MB
      let late = () => {}
      vi.stubGlobal('fetch', async (_url: string, { headers, body }: { headers: Record<string, string>; body: Blob }) => {
        if (headers['x-it-sha256'] === 'slow') return new Promise((r) => (late = () => r(new Response(null, { status: 413 }))))
        tried.push(body.size)
        if (body.size > takes) return new Response('<h1>nginx</h1>', { status: says })
        const said = part(Number(headers['x-it-offset'] ?? 0), body.size)
        return said === 200 ? new Response(JSON.stringify({ ok: true, next: file.held })) : new Response(JSON.stringify(said), { status: 409 })
      })
      const all = film(9 * MB)
      const send = () =>
        tab.upload(1, all, { name: 'film', type: 'video/webm', size: all.size, sha256: 'film' }, 'grant').catch((e: { data: { code: string } }) => e.data.code)
      // One as large as the first goes beside it, and is not answered yet
      const slow = tab.upload(1, film(4 * MB), { name: 'slow', type: '', size: 4 * MB, sha256: 'slow' }, 'grant').catch(() => {})
      const said = []
      while (said.at(-1) !== 'done' && said.length < 20) said.push(await send())
      expect([said.at(-1), file.held]).toEqual(['done', 9 * MB])
      // Told that it was too large, none that large is tried again; from a failure it is only guessed
      if (says === 413) {
        expect(tried.filter((size) => size > takes)).toEqual([4 * MB])
        // Nor where that one is refused only now, once smaller ones were found too large
        tried.length = file.held = 0
        takes = 0.3 * MB
        expect(await send()).toBe('unavailable')
        late()
        await slow
        while ((await send()) !== 'done');
        expect(tried.filter((size) => size > takes)).toHaveLength(1)
      }
      // One that takes nothing: a failure may pass, and is waited out; a refusal does not
      takes = 0
      const last = []
      for (let i = 0; i < 8; i++)
        last.push(await tab.upload(1, all, { name: 'b', type: '', size: all.size, sha256: 'b' }, 'grant').catch((e: { data: { code: string } }) => e.data.code))
      expect(last.at(-1)).toBe(says === 413 ? 'invalid' : 'unavailable')
    }
  })

  test('sends a file whole where that is no more than goes at once, and a larger one in parts, each saying where it begins, and goes on from where it had got to under a fresh grant', async () => {
    const tab = await anotherTab()
    const b = it()
    const { file, part } = takesParts()
    // The first grant runs out after the first part
    b.state.door = (n, offset, grant, size) => (n === 1 ? 200 : grant === 'grant-1' && (offset ?? 0) > 0 ? 401 : part(offset, size))
    await tab.submit(b.client, 'alice', 'page1', envelope('click-take-001', '{"note":{"file":1},"take":{"file":2}}'), () => true, undefined, [
      film(2 * MB),
      film(20 * MB, 2),
    ])
    const [small, first, refused, ...rest] = b.state.uploads
    expect([small, small?.offset]).toEqual([expect.objectContaining({ n: 1, bytes: 2 * MB }), undefined])
    expect([first?.grant, first?.offset, refused?.grant, refused?.offset]).toEqual(['grant-1', 0, 'grant-1', first?.bytes])
    // Under the second, from there to the end, each where the one before it ended
    expect(rest.length).toBeGreaterThan(0)
    let at = first!.bytes
    for (const u of rest) {
      expect([u.grant, u.offset]).toEqual(['grant-2', at])
      at += u.bytes
    }
    expect([at, sum(file.took)]).toEqual([20 * MB, 20 * MB])
    expect(b.state.submitted).toHaveLength(1)
  }, 30_000)

  test('sends a large file on from the part it had reached where the connection drops or it is told to slow down, and from the start only where the door holds nothing of it', async () => {
    const b = it()
    const one = takesParts()
    // The connection drops in the middle of the second part, and the third comes too soon
    const trouble = new Map<number, 'offline' | 429>([
      [2, 'offline'],
      [4, 429],
    ])
    let nth = 0
    const began: number[] = []
    b.state.door = (_n, offset, _grant, size) => {
      began.push(offset!)
      return trouble.get(++nth) ?? one.part(offset, size)
    }
    await submit(b.client, 'alice', 'page1', envelope('click-film-0001', '{"film":{"file":1}}'), () => true, undefined, [film(20 * MB)])
    // Each again from where it was, and not a byte taken twice
    expect([began[1], began[3]]).toEqual([began[2], began[4]])
    expect([began.filter((at) => at === 0).length, sum(one.file.took)]).toEqual([1, 20 * MB])
    // The door is started again while the connection is away, and has nothing of the file any more
    const c = it()
    const two = takesParts()
    let asked = 0
    c.state.door = (_n, offset, _grant, size) => {
      if (++asked === 3) {
        two.file.held = 0
        return 'offline'
      }
      return two.part(offset, size)
    }
    await submit(c.client, 'alice', 'page1', envelope('click-film-0002', '{"film":{"file":1}}'), () => true, undefined, [film(30 * MB, 2)])
    expect(two.file.held).toBe(30 * MB)
    expect([b.state.submitted.length, c.state.submitted.length]).toEqual([1, 1])
  }, 30_000)

  test('sends as much at once as goes in some seconds: more where it goes quickly, and less where it is slow or cut off, so that a line that breaks every half a minute brings it through', async () => {
    const tab = await anotherTab()
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    /** A line of so many bytes a second that breaks every so many seconds, and what of a file of so many bytes went over it until the file was there. */
    const over = async (id: string, size: number, perSecond: number, breaksEvery = Number.POSITIVE_INFINITY) => {
      const b = it()
      const { file, part } = takesParts()
      const began = now
      let sent = 0
      b.state.door = (_n, offset, _grant, bytes = 0) => {
        const ms = (bytes / perSecond) * 1000
        const until = (Math.floor(now / breaksEvery) + 1) * breaksEvery
        if (now + ms > until) {
          sent += ((until - now) / 1000) * perSecond
          now = until
          return 'offline'
        }
        now += ms
        sent += bytes
        // A line this bad that nothing comes through is given up on here, and not after hours
        return now - began > 600_000 ? 403 : part(offset, bytes)
      }
      await tab.submit(b.client, 'alice', 'page1', envelope(id, '{"film":{"file":1}}'), () => true, undefined, [film(size)])
      return { took: file.took, sent, seconds: (now - began) / 1000 }
    }
    try {
      // 100 Mbps: some of it, to learn its pace by, and then the largest parts there are
      const quick = await over('click-line-0001', 60 * MB, 12.5 * MB)
      expect(quick.took).toEqual([4, 16, 16, 16, 8].map((n) => n * MB))
      // Where that much goes at once, a photo goes whole
      expect((await over('click-line-0006', 12 * MB, 12.5 * MB)).took).toEqual([12 * MB])
      // A line that holds and takes twenty seconds for each of its MB: in what goes in eight, once one has shown it
      const slow = await over('click-line-0002', 20 * MB, 0.2 * MB)
      expect(slow.took[0]).toBe(16 * MB)
      expect(slow.took[1]).toBeCloseTo(1.6 * MB, -1)
      // 3 Mbps, and a break every half a minute, in which 16 MB do not pass. 24 MB take 64 seconds at the best
      const breaks = await over('click-line-0003', 24 * MB, 0.375 * MB, 30_000)
      expect(sum(breaks.took)).toBe(24 * MB)
      expect(breaks.seconds).toBeLessThan(110)
      // And one every six seconds: no more at a time than goes in three, nor than twice what came through before
      const real = Date.now()
      const bad = await over('click-line-0004', 9 * MB, 0.375 * MB, 6000)
      expect(sum(bad.took)).toBe(9 * MB)
      expect(bad.seconds).toBeLessThan(60)
      // And a second after each, not ever longer
      expect(Date.now() - real).toBeLessThan(15_000)
      expect(Math.max(...bad.took)).toBeLessThanOrEqual(3 * 0.375 * MB)
      // A photo that takes longer than that, which would never come whole
      expect(sum((await over('click-line-0007', 3 * MB, 0.375 * MB, 6000)).took)).toBe(3 * MB)
      // Some minutes after the last break it is a line that holds again
      now += 300_000
      const again = await over('click-line-0005', 60 * MB, 12.5 * MB)
      expect(again.took.slice(1, 3)).toEqual([16 * MB, 16 * MB])
    } finally {
      vi.restoreAllMocks()
    }
  }, 60_000)

  test('is sent again, in smaller parts, where not all of one was there in the time the door gives it, as on a line that stands still for a minute or only crawls', async () => {
    const tab = await anotherTab()
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    /** What the door took of a file and what it gave up on, over a line of so many bytes a second that first stands still so many times. */
    const over = async (id: string, size: number, perSecond: number, still = 0) => {
      const b = it()
      const { file, part } = takesParts()
      const late: number[] = []
      b.state.door = (_n, offset, _grant, bytes = 0) => {
        const has = uploadBudgetMs(bytes)
        const takes = still-- > 0 ? Number.POSITIVE_INFINITY : (bytes / perSecond) * 1000
        now += Math.min(takes, has)
        if (takes <= has) return part(offset, bytes)
        late.push(bytes)
        return 408
      }
      await tab.submit(b.client, 'alice', 'page1', envelope(id, '{"film":{"file":1}}'), () => true, undefined, [film(size)])
      expect([b.state.submitted.length, sum(file.took)]).toEqual([1, size])
      return { took: file.took, late }
    }
    try {
      // A minute and more with nothing coming through, twice in a small file
      expect(await over('click-still-001', 60_000, 50_000, 2)).toEqual({ took: [60_000], late: [60_000, 60_000] })
      now += 300_000
      await over('click-quick-001', 9 * MB, 12.5 * MB)
      // Then 4 KB a second: what is too much for the time it has is not sent again and again
      const crawls = await over('click-crawl-001', MB, 4000)
      expect(crawls.late).toEqual([MB])
      expect(Math.max(...crawls.took)).toBe(MB / 16)
    } finally {
      vi.restoreAllMocks()
    }
  }, 30_000)

  test('is given up on in the middle of a part that is not answered, as where the line ended without a word, and goes on from there in the smallest', async () => {
    const tab = await anotherTab()
    // The browser's own clock for a request that takes too long, which is not one a test can move
    const given: number[] = []
    let over: AbortController | undefined
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      given.push(ms)
      over = new AbortController()
      return over.signal
    })
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      const b = it()
      const { file, part } = takesParts()
      const answers = fetch
      let nth = 0
      // The second part goes into nothing
      vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
        ++nth === 2 ? new Promise((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason))) : answers(url, init),
      )
      b.state.door = (_n, offset, _grant, size) => part(offset, size)
      const sent = tab.submit(b.client, 'alice', 'page1', envelope('click-film-0006', '{"film":{"file":1}}'), () => true, undefined, [film(9 * MB)])
      await vi.waitFor(() => expect(nth).toBe(2))
      now = given[1]!
      over!.abort(new DOMException('It took too long', 'TimeoutError'))
      await sent
      // The first is given as long as the door gives it, since nothing is known of the line yet
      expect(given.slice(0, 2)).toEqual([uploadBudgetMs(4 * MB), 90_000])
      expect(file.took.slice(0, 3)).toEqual([4 * MB, MB / 16, MB / 8])
      expect(sum(file.took)).toBe(9 * MB)
    } finally {
      vi.restoreAllMocks()
    }
  }, 30_000)

  test('has each part of it read from where it begins and sent as what was read, and not as a part of the file, of which WebKit on Windows sends the beginning', async () => {
    const tab = await anotherTab()
    const b = it()
    const { part } = takesParts()
    const parts: Promise<ArrayBuffer>[] = []
    const answers = fetch
    const whole = new Uint8Array(10 * MB).map((_, i) => (i * 7 + (i >> 12)) % 251)
    const file = new File([whole], 'film.mov')
    const slices = vi.spyOn(file, 'slice')
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      expect(slices.mock.results.some((s) => s.value === init.body)).toBe(false)
      parts.push((init.body as Blob).arrayBuffer())
      return answers(url, init)
    })
    b.state.door = (_n, offset, _grant, size) => part(offset, size)
    await tab.submit(b.client, 'alice', 'page1', envelope('click-bytes-01', '{"film":{"file":1}}'), () => true, undefined, [file])
    const came = (await Promise.all(parts)).map((p) => new Uint8Array(p))
    expect(came.length).toBeGreaterThan(1)
    expect(createHash('sha256').update(Buffer.concat(came)).digest('hex')).toBe(createHash('sha256').update(whole).digest('hex'))
  }, 30_000)

  test('is sent with an empty file beside it, which says nothing of the line', async () => {
    const tab = await anotherTab()
    const { file, part } = takesParts()
    vi.spyOn(performance, 'now').mockImplementation(() => 0)
    try {
      const b = it()
      b.state.door = (n, offset, _grant, size) => (n === 1 ? 200 : part(offset, size))
      await tab.submit(b.client, 'alice', 'page1', envelope('click-empty-01', '{"a":{"file":1},"b":{"file":2}}'), () => true, undefined, [
        film(0),
        film(20 * MB),
      ])
      expect([b.state.uploads[0]!.bytes, sum(file.took)]).toEqual([0, 20 * MB])
    } finally {
      vi.restoreAllMocks()
    }
  })

  test('is not sent again at once where another part of it is still arriving, but a moment later', async () => {
    const tab = await anotherTab()
    const b = it()
    const { file, part } = takesParts()
    // As where the connection the last part went by died without a word: the door waits for the rest of it for a while
    let busy = 2
    b.state.door = (_n, offset, _grant, size) => (offset !== 0 && busy-- > 0 ? { next: file.held } : part(offset, size))
    const began = Date.now()
    await tab.submit(b.client, 'alice', 'page1', envelope('click-film-0005', '{"film":{"file":1}}'), () => true, undefined, [film(9 * MB)])
    expect(sum(file.took)).toBe(9 * MB)
    // After a second, and after two more
    expect(Date.now() - began).toBeGreaterThan(2900)
  }, 30_000)

  test('left by a tab that has gone goes on, in the next, from the part of a large file that had arrived, and is whole where only its last byte was missing', async () => {
    for (const [id, over] of [
      ['click-film-0003', 100],
      ['click-film-0004', 1],
    ] as const) {
      const b = it()
      const { file, part } = takesParts()
      let there = true
      let gone = false
      const asked: number[] = []
      b.state.door = (_n, offset, _grant, size) => {
        asked.push(offset!)
        // What the first tab brings through is all of it but so many bytes
        if (!gone && file.held > 0) {
          file.held = 6 * MB - over
          return 'offline'
        }
        return part(offset, size)
      }
      const tab = await anotherTab()
      const done = tab.submit(b.client, 'alice', 'page1', envelope(id, '{"film":{"file":1}}'), () => there, undefined, [film(6 * MB, over)])
      await vi.waitFor(() => expect(asked).toHaveLength(2))
      // That tab does no more
      b.state.prepare = () => new ConvexError({ code: 'unavailable', message: 'gone' })
      there = false
      await expect(done).rejects.toBeInstanceOf(Error)
      gone = true
      asked.length = 0
      const c = it()
      c.state.door = b.state.door
      await (await anotherTab()).drain(c.client, 'alice')
      await vi.waitFor(() => expect(c.state.submitted).toHaveLength(1))
      // Its last byte is offered first, and then what is missing
      expect([over, asked, file.held]).toEqual([over, over === 1 ? [6 * MB - 1] : [6 * MB - 1, 6 * MB - over], 6 * MB])
      await vi.waitFor(() => expect(stored()).toEqual([]))
    }
  }, 30_000)
  /** A file whose bytes come only once `read` is called, as those of a film take a while to be read. */
  function slowFile(size = 300) {
    const file = photo(size, 'film.mov')
    let read = () => {}
    const come = new Promise<void>((r) => {
      read = r
    })
    const whole = file.arrayBuffer.bind(file)
    file.arrayBuffer = () => come.then(whole)
    return { file, read }
  }
  const saved = (id: string) =>
    JSON.parse(localStorage.getItem(`it.outbox.alice.page1.${id}`) ?? 'null') as { files: { name: string; sha256: string }[] } | null
  test('is kept as it is made, before its files are read for their checksums: where its tab is closed meanwhile, the next one makes them and sends it, once', async () => {
    const first = it()
    const { file } = slowFile()
    const tab = await anotherTab()
    void tab.submit(first.client, 'alice', 'page1', envelope('click-closed-01'), () => true, undefined, [file]).catch(() => {})
    await vi.waitFor(() => expect([saved('click-closed-01')?.files.map((f) => f.sha256), bytes.held.size]).toEqual([[''], 1]))
    // As far as that tab comes: it has its deadline, and reads the file
    await vi.waitFor(() => expect(saved('click-closed-01')).toHaveProperty('replayUntil'))
    expect(first.state.prepared).toEqual([])
    expect(tab.unsent('alice', 'page1')).toBe(1)
    // The tab is gone, and with it its hold on the click. What it kept is a file that can be read
    localStorage.setItem('it.outbox.alice.page1.click-closed-01', JSON.stringify({ ...saved('click-closed-01'), held: 0, at: Date.now() - 60_000 }))
    bytes.held.set('it.outbox.alice.page1.click-closed-01', { files: [photo(300, 'film.mov')], at: Date.now() })
    const b = it()
    await (await anotherTab()).drain(b.client, 'alice')
    await vi.waitFor(() => expect(b.state.submitted).toEqual([expect.objectContaining({ attachment: 'att1' })]))
    expect(b.state.uploads.map((u) => [u.sha256, u.bytes])).toEqual([[createHash('sha256').update(Buffer.alloc(300, 7)).digest('hex'), 300]])
    await vi.waitFor(() => expect([stored(), bytes.held.size]).toEqual([[], 0]))
    expect(first.state.submitted).toEqual([])
  })

  test('is written down at once, while this browser is still keeping its files, as one that copies them does for seconds: where its tab is closed meanwhile, the next one says that it was not sent', async () => {
    const first = it()
    const tab = await anotherTab()
    const kept = await import('./kept')
    kept.keepBytesIn({ ...bytes, put: () => new Promise(() => {}) })
    void tab.submit(first.client, 'alice', 'page1', envelope('click-copied-01'), () => true, undefined, [photo()]).catch(() => {})
    void tab.messageWorkspace(first.client, 'alice', 'wabcdefghijklmnop', 'typed-copied-01', 'Look at this', [photo()]).catch(() => {})
    // Nothing has been waited for
    expect(stored()).toHaveLength(2)
    expect(saved('click-copied-01')!.files.map((f) => [f.name, f.sha256])).toEqual([['receipt.jpg', '']])
    // The tab is gone, and its holds with it, and no file was ever kept
    for (const key of stored()) localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), held: 0, at: Date.now() - 60_000 }))
    const b = it()
    const next = await anotherTab()
    await next.drain(b.client, 'alice')
    await vi.waitFor(() => expect(next.givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 }))
    // The words that were typed are still there, with why
    await vi.waitFor(() =>
      expect(next.pendingMessages('alice', workspaceOutbox('wabcdefghijklmnop'))).toEqual([
        expect.objectContaining({ text: 'Look at this', refused: expect.stringContaining('not kept in this browser any more') }),
      ]),
    )
    expect([b.state.prepared, b.state.submitted]).toEqual([[], []])
  })

  test('that It has already, and that a browser ended by force brings back without its files, is let go of with nothing said and nothing sent again', async () => {
    const back = { user: 'alice', format: 2, session: 'session-tabs', at: Date.now() - 60_000, left: true, replayUntil: Date.now() + 6 * 86400_000 }
    const film = (sha256: string) => [{ name: 'film.mov', type: 'video/quicktime', size: 300, sha256 }]
    const page = { ...back, artifactId: 'page1' }
    const workspace = 'wabcdefghijklmnop'
    const typed = { ...back, artifactId: workspaceOutbox(workspace), operation: { kind: 'message', text: '', workspace } }
    const leave = (e: { artifactId: string }, id: string, sha256: string) =>
      localStorage.setItem(`it.outbox.alice.${e.artifactId}.${id}`, JSON.stringify({ ...e, envelope: envelope(id), files: film(sha256) }))
    // As it was kept before its checksum was made, and after; and a file sent to a workspace with nothing typed
    const theirs = ['click-back-01', 'click-back-02', 'typed-back-03']
    leave(page, theirs[0]!, '')
    leave(page, theirs[1]!, 'a'.repeat(64))
    leave(typed, theirs[2]!, '')
    const b = it()
    b.state.has = theirs
    let next = await anotherTab()
    await next.drain(b.client, 'alice')
    await vi.waitFor(() => expect(stored()).toEqual([]))
    expect([[...b.state.asked].sort(), b.state.submitted, b.state.uploads, next.givenUpFor('alice')]).toEqual([theirs, [], [], null])
    // Where It cannot say, it stays; and where It has it not, the person is told
    leave(page, 'click-back-04', '')
    const { mutation } = b.client as unknown as { mutation: Mock }
    mutation.mockImplementationOnce(() => Promise.reject(new Error('Server Error')))
    next = await anotherTab()
    await next.drain(b.client, 'alice')
    expect([stored().length, next.givenUpFor('alice')]).toEqual([1, null])
    next = await anotherTab()
    await next.drain(b.client, 'alice')
    await vi.waitFor(() => expect([stored(), next.givenUpFor('alice')]).toEqual([[], { clicks: 1, messages: 0 }]))
    expect(b.state.submitted).toEqual([])
  })

  test('what is pressed right after it, or right before, is written down before the site is drawn for the first of them and before this browser is given its files, either of which may hold the site still', async () => {
    // Every click that was ever written down, as one may have arrived and gone again
    const ever = new Set<string>()
    const { setItem } = Storage.prototype
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith('it.outbox.')) ever.add(key.split('.').at(-1)!)
      setItem.call(this, key, value)
    })
    const written = () => [...ever]
    for (const order of ['first', 'last']) {
      const b = it()
      const [drawn, kept]: string[][][] = [[], []]
      ever.clear()
      keepBytesIn({
        ...bytes,
        put: (...of) => {
          kept!.push(written())
          return bytes.put(...of)
        },
      })
      const unwatch = watchOutbox(() => void drawn!.push(written()))
      // As a page sends them: each in a message of its own, and all of them before the site has heard the first
      const page = new MessageChannel()
      const sent: Promise<unknown>[] = []
      page.port1.onmessage = ({ data: id }) =>
        void sent.push(submit(b.client, 'alice', 'page1', envelope(id), () => true, undefined, id.endsWith(order === 'first' ? '1' : '3') ? [photo()] : []))
      const all = [1, 2, 3].map((n) => `click-burst-${order}-${n}`)
      for (const id of all) page.port2.postMessage(id)
      await vi.waitFor(() => expect([drawn!.length > 0, kept!.length]).toEqual([true, 1]))
      expect([drawn![0], kept![0]]).toEqual([all, all])
      await Promise.all(sent)
      unwatch()
      page.port1.close()
    }
    vi.restoreAllMocks()
  })

  test('is held for its tab, and said to be on its way and not saved, for as long as its files are being kept', async () => {
    vi.useFakeTimers()
    try {
      const b = it()
      let done = () => {}
      keepBytesIn({ ...bytes, put: (...of) => new Promise((r) => (done = () => void bytes.put(...of).then(r))) })
      const sent = submit(b.client, 'alice', 'page1', envelope('click-copied-02'), () => true, undefined, [photo()])
      await vi.advanceTimersByTimeAsync(40_000)
      const { held } = JSON.parse(localStorage.getItem('it.outbox.alice.page1.click-copied-02')!) as { held: number }
      expect(held).toBeGreaterThan(Date.now())
      expect(onItsWayUntil('alice', 'page1')).toBeGreaterThan(Date.now())
      b.state.door = () => 'offline'
      done()
      await vi.advanceTimersByTimeAsync(1000)
      // Saved now, and not sent yet: it was made more than a few seconds ago
      expect([bytes.held.size, onItsWayUntil('alice', 'page1')! < Date.now()]).toEqual([1, true])
      b.state.door = () => 200
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await sent).toEqual({ actionId: 'a1' })
    } finally {
      vi.useRealTimers()
    }
  })

  test('has its checksums kept with it once they are made, and what is done after it on the page goes after it', async () => {
    const b = it()
    const { file, read } = slowFile()
    let there = true
    b.state.door = () => 'offline'
    const film = submit(b.client, 'alice', 'page1', envelope('click-summed-01'), () => there, undefined, [file])
    await vi.waitFor(() => expect(saved('click-summed-01')).not.toBeNull())
    const after = submit(b.client, 'alice', 'page1', envelope('click-summed-02', '{}'))
    await new Promise((r) => setTimeout(r, 100))
    expect(b.state.submitted).toEqual([])
    read()
    await vi.waitFor(() => expect(saved('click-summed-01')!.files[0]!.sha256).toMatch(/^[0-9a-f]{64}$/))
    b.state.door = () => 200
    await Promise.all([film, after])
    expect(b.state.submitted.map((c) => (c.envelope as Sent).clientActionId)).toEqual(['click-summed-01', 'click-summed-02'])
    there = false
  })

  test('whose file cannot be read is refused at once in the tab it was made in, with the browser’s own reason, and nothing of it stays; one that was left stays, and is tried again', async () => {
    const gone = () => Promise.reject(new DOMException('The requested file could not be read', 'NotReadableError'))
    const unreadable = () => {
      const file = photo(300)
      file.arrayBuffer = gone
      file.slice = () => ({ arrayBuffer: gone }) as unknown as Blob
      return file
    }
    const b = it()
    const began = Date.now()
    await expect(submit(b.client, 'alice', 'page1', envelope('click-unread-01'), () => true, undefined, [unreadable()])).rejects.toThrow(
      'The requested file could not be read',
    )
    expect(Date.now() - began).toBeLessThan(1000)
    await vi.waitFor(() => expect([stored(), bytes.held.size, b.state.prepared]).toEqual([[], 0, []]))
    // Left by a tab that was closed, its disk being away as the site is opened again
    const key = 'it.outbox.alice.page1.click-unread-02'
    bytes.held.set(key, { files: [unreadable()], at: Date.now() })
    localStorage.setItem(
      key,
      JSON.stringify({
        user: 'alice',
        artifactId: 'page1',
        envelope: envelope('click-unread-02'),
        files: [{ name: 'a.jpg', type: 'image/jpeg', size: 300, sha256: '' }],
        format: 2,
        session: 'session-tabs',
        at: Date.now() - 60_000,
        left: true,
      }),
    )
    const c = it()
    const tab = await anotherTab()
    void tab.drain(c.client, 'alice')
    await new Promise((r) => setTimeout(r, 200))
    expect([stored(), bytes.held.size, c.state.submitted]).toEqual([[key], 1, []])
    bytes.held.set(key, { files: [photo(300)], at: Date.now() })
    // Within some seconds, by a time of its own
    await vi.waitFor(() => expect(c.state.submitted).toHaveLength(1), 15_000)
    await vi.waitFor(() => expect(stored()).toEqual([]))
  }, 30_000)

  test('is let go of, files and all, where the pairing ends while its checksums are made, and nothing of it is written back', async () => {
    outboxBelongsTo('alice', 'session-alice')
    const b = it()
    const { file, read } = slowFile()
    const sent = submit(b.client, 'alice', 'page1', envelope('click-ended-01'), () => true, undefined, [file])
    await vi.waitFor(() => expect(stored()).toHaveLength(1))
    outboxBelongsTo('bob', 'session-bob')
    expect(stored()).toEqual([])
    read()
    await expect(sent).rejects.toThrow('pairing has ended')
    await vi.waitFor(() => expect([stored(), bytes.held.size, b.state.prepared]).toEqual([[], 0, []]))
  })

  test('where this browser has no room for it beside its files, goes from this tab while there is a connection, and is refused at once where there is none', async () => {
    const b = it()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    try {
      const { file, read } = slowFile()
      const sent = submit(b.client, 'alice', 'page1', envelope('click-full-01'), () => true, undefined, [file])
      // Said not to be saved here, for as long as it is on its way
      await vi.waitFor(() => expect(unsaved('alice', 'page1')).toBe(1))
      read()
      expect(await sent).toEqual({ actionId: 'a1' })
      connected = false
      await expect(submit(b.client, 'alice', 'page1', envelope('click-full-02'), () => true, undefined, [photo()])).rejects.toThrow(
        'could not be saved or sent',
      )
      await vi.waitFor(() => expect([stored(), bytes.held.size, unsaved('alice', 'page1')]).toEqual([[], 0, 0]))
    } finally {
      vi.restoreAllMocks()
    }
  })

  test('goes on uploading once the connection is back, however often it dropped before', async () => {
    const b = it()
    // The connection drops in the middle of two uploads in a row, and is then back
    let drops = 2
    b.state.door = () => (drops-- > 0 ? 'offline' : 200)
    const sent = await Promise.race([
      submit(b.client, 'alice', 'page1', envelope('click-drops-0001'), () => true, undefined, [photo(100)]),
      new Promise((resolve) => setTimeout(() => resolve('still not sent'), 15_000)),
    ])
    expect(sent).toEqual({ actionId: 'a1' })
    expect(b.state.uploads.map((u) => u.n)).toEqual([1])
    expect(stored()).toEqual([])
  }, 30_000)

  test('waits out a dropped connection while its page is there, and does not send again a file that had arrived', async () => {
    const b = it()
    let offline = 1
    // The first file arrives; the connection goes as the second is sent, and comes back
    b.state.door = (n) => (n === 2 && offline-- > 0 ? 'offline' : 200)
    const done = submit(b.client, 'alice', 'page1', envelope('click-files-03'), () => true, undefined, [photo(100), photo(200, 'b.jpg')])
    await expect(done).resolves.toEqual({ actionId: 'a1' })
    expect(b.state.uploads.map((u) => u.n)).toEqual([1, 2])
    expect(b.state.submitted).toHaveLength(1)
    expect(stored()).toEqual([])
  })

  describe('whose file is no longer what was chosen', () => {
    /** A file on the device, as a browser holds one: its bytes are read from there each time, and the copy it keeps is the same reference. */
    const onDevice = (name = 'report.pdf') => {
      const bytes = new Uint8Array(300).fill(7)
      const file = new File([bytes], name, { type: 'application/pdf' })
      const disk = { state: 'there' as 'there' | 'unreadable' | 'shorter', reads: 0 }
      file.slice = (from = 0, to = bytes.length) => {
        const [a, z] = [from < 0 ? bytes.length + from : from, Math.min(to, bytes.length)]
        return {
          size: z - a,
          arrayBuffer: async () => {
            disk.reads++
            if (disk.state === 'unreadable') throw new DOMException('The requested file could not be read.', 'NotReadableError')
            return bytes.slice(a, disk.state === 'shorter' ? Math.min(z, 100) : z).buffer
          },
        } as Blob
      }
      return { file, disk }
    }
    /**
     * What becomes of the file once it was chosen, read for its checksum and kept, and before any of
     * it is sent; and whether an upload of it then fails, as it mostly does. Settled once it has.
     */
    const changedTo = (b: ReturnType<typeof it>, disk: ReturnType<typeof onDevice>['disk'], state: 'unreadable' | 'shorter', uploads: 'fail' | 'go' = 'fail') =>
      new Promise<void>((done) => {
        b.state.prepare = () => {
          b.state.prepare = () => null
          disk.state = state
          if (uploads === 'fail') b.state.door = () => 'offline'
          done()
          return null
        }
      })
    const told = (sent: Promise<unknown>) =>
      sent.then(
        () => 'sent',
        (err) => (err as ConvexError<{ code: string; message: string }>).data,
      )
    const GONE = {
      code: 'invalid',
      message: `${theirs('report.pdf')} was changed, moved or deleted after it was chosen, so it cannot be sent. Choose it again.`,
    }
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }))
    afterEach(() => void vi.useRealTimers())

    test('fails after a minute, not hours, its page told why; nothing of it is kept, and what was done after it goes, once and in order', async () => {
      const b = it()
      const { file, disk } = onDevice()
      const changed = changedTo(b, disk, 'unreadable')
      let first: unknown
      void told(submit(b.client, 'alice', 'page1', envelope('click-gone-0001'), () => true, undefined, [file])).then((r) => (first = r))
      const after = [submit(b.client, 'alice', 'page1', envelope('click-after-001')), submit(b.client, 'alice', 'page1', envelope('click-after-002'))]
      await changed
      await vi.advanceTimersByTimeAsync(50_000)
      expect(first).toBeUndefined()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(first).toEqual(GONE)
      await Promise.all(after)
      expect(b.state.submitted.map((s) => (s.envelope as { clientActionId: string }).clientActionId)).toEqual(['click-after-001', 'click-after-002'])
      expect([b.state.uploads, stored(), bytes.held.size]).toEqual([[], [], 0])
    })

    test('that cannot be read for a moment is sent once it can, however often that happens', async () => {
      const b = it()
      const { file, disk } = onDevice()
      const changed = changedTo(b, disk, 'unreadable')
      let sent: unknown
      void told(submit(b.client, 'alice', 'page1', envelope('click-held-0001'), () => true, undefined, [file])).then((r) => (sent = r))
      await changed
      await vi.advanceTimersByTimeAsync(40_000)
      // It can be read again, and the connection goes instead: that starts the counting anew
      let away = 5
      b.state.door = () => (away-- > 0 ? 'offline' : 200)
      disk.state = 'there'
      await vi.advanceTimersByTimeAsync(3 * 60_000)
      expect(sent).toBe('sent')
      expect(b.state.uploads.map((u) => u.bytes)).toEqual([300])
    })

    test('that is shorter than it was fails at once, with nothing sent of it', async () => {
      const b = it()
      const { file, disk } = onDevice()
      const changed = changedTo(b, disk, 'shorter')
      const sent = told(submit(b.client, 'alice', 'page1', envelope('click-short-001'), () => true, undefined, [file]))
      await changed
      await vi.advanceTimersByTimeAsync(100)
      expect(await sent).toEqual(GONE)
      expect([b.state.uploads, stored()]).toEqual([[], []])
    })

    test('is sent all the same where the browser sends what it does not read, as WebKit does once only its date changed', async () => {
      const b = it()
      const { file, disk } = onDevice()
      const changed = changedTo(b, disk, 'unreadable', 'go')
      const sent = told(submit(b.client, 'alice', 'page1', envelope('click-touch-001'), () => true, undefined, [file]))
      await changed
      await vi.advanceTimersByTimeAsync(100)
      expect(await sent).toBe('sent')
    })

    test('is waited for as long after a sleep as before it, and is told on the site where its tab was hidden', async () => {
      const b = it()
      const { file, disk } = onDevice()
      const changed = changedTo(b, disk, 'unreadable')
      const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      let first: unknown
      void told(submit(b.client, 'alice', 'page1', envelope('click-slept-001'), () => true, undefined, [file])).then((r) => (first = r))
      await changed
      await vi.advanceTimersByTimeAsync(5000)
      // An hour set back, as a clock may be, holds up nothing
      vi.setSystemTime(Date.now() - 3600_000)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(first).toBeUndefined()
      await vi.advanceTimersByTimeAsync(90_000)
      expect(first).toEqual(GONE)
      expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
      seen.mockRestore()
    })

    test('is sent all the same where the browser kept its bytes themselves', async () => {
      const b = it()
      const { file, disk } = onDevice()
      const changed = changedTo(b, disk, 'unreadable', 'go')
      const put = bytes.put
      // One byte more than the file has, to tell it by
      bytes.put = async (key, _files, room) => put(key, [new Blob([new Uint8Array(301).fill(7)])], room)
      const sent = told(submit(b.client, 'alice', 'page1', envelope('click-bytes-001'), () => true, undefined, [file]))
      await changed
      await vi.advanceTimersByTimeAsync(100)
      expect(await sent).toBe('sent')
      expect(b.state.uploads.map((u) => u.bytes)).toEqual([301])
    })

    test('is sent all the same where that comes before its checksum is made, from the bytes the browser kept; and where it kept none, it is told at once', async () => {
      const b = it()
      const put = bytes.put
      for (const [id, copy] of [
        ['click-early-001', new Uint8Array(300).fill(8)],
        ['click-early-002', null],
      ] as const) {
        const { file, disk } = onDevice()
        file.arrayBuffer = () => file.slice().arrayBuffer()
        bytes.put = async (key, files, room) => {
          const said = await put(key, copy ? [new Blob([copy])] : files, room)
          disk.state = 'unreadable'
          return said
        }
        const sent = told(submit(b.client, 'alice', 'page1', envelope(id), () => true, undefined, [file]))
        await vi.advanceTimersByTimeAsync(100)
        expect(await sent).toEqual(copy ? 'sent' : { code: 'invalid', message: 'The requested file could not be read.' })
      }
      // What was sent is the copy, under the copy's own checksum
      expect(b.state.uploads.map((u) => [u.sha256, u.bytes])).toEqual([[createHash('sha256').update(Buffer.alloc(300, 8)).digest('hex'), 300]])
      expect([stored(), bytes.held.size]).toEqual([[], 0])
    })

    test('left by its page is tried for an hour, which it keeps count of for the next tab, and the person is then told of it as of any that could not be sent', async () => {
      const b = it()
      const { file, disk } = onDevice()
      let there = true
      b.state.door = () => 'offline'
      const done = submit(b.client, 'alice', 'page1', envelope('click-left-0001'), () => there, undefined, [file]).catch(() => 'left')
      await vi.waitFor(() => expect(disk.reads).toBeGreaterThan(0))
      await vi.advanceTimersByTimeAsync(500)
      there = false
      disk.state = 'unreadable'
      // However often it is tried meanwhile, as it is each time the connection comes back
      for (let k = 0; k < 20; k++) {
        void drain(b.client, 'alice')
        await vi.advanceTimersByTimeAsync(2000)
      }
      expect(JSON.parse(localStorage.getItem(stored()[0]!)!).unreadable.ms).toBeGreaterThan(30_000)
      // By now a try comes every five minutes. A night in which the device slept counts for nothing
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      vi.setSystemTime(Date.now() + 8 * 3600_000)
      await vi.advanceTimersByTimeAsync(20 * 60_000)
      expect([stored().length, givenUpFor('alice')]).toEqual([1, null])
      await vi.advanceTimersByTimeAsync(25 * 60_000)
      expect(await done).toBe('left')
      expect(givenUpFor('alice')).toEqual({ clicks: 1, messages: 0 })
      expect([stored(), bytes.held.size, b.state.submitted.length]).toEqual([[], 0, 0])
    })

    test('left by its page is sent, as it was chosen, where its disk is back after a while', async () => {
      const b = it()
      const { file, disk } = onDevice()
      let there = true
      b.state.door = () => 'offline'
      const done = submit(b.client, 'alice', 'page1', envelope('click-disk-0001'), () => there, undefined, [file]).catch(() => 'left')
      await vi.waitFor(() => expect(disk.reads).toBeGreaterThan(0))
      await vi.advanceTimersByTimeAsync(500)
      there = false
      disk.state = 'unreadable'
      await vi.advanceTimersByTimeAsync(40 * 60_000)
      disk.state = 'there'
      b.state.door = () => 200
      await vi.advanceTimersByTimeAsync(6 * 60_000)
      expect(await done).toBe('left')
      expect([b.state.uploads.map((u) => u.bytes), b.state.submitted.length, stored(), givenUpFor('alice')]).toEqual([[300], 1, [], null])
    })
  })

  test('stays kept, files and all, when its page goes while there is no connection, and is sent once it is back, from what was kept', async () => {
    const b = it()
    let there = true
    b.state.door = () => 'offline'
    const done = submit(b.client, 'alice', 'page1', envelope('click-files-04'), () => there, undefined, [photo(300)])
    await vi.waitFor(() => expect(b.state.prepared.length).toBeGreaterThan(0))
    there = false
    await expect(done).rejects.toBeInstanceOf(ConvexError)
    expect(stored()).toHaveLength(1)
    expect(bytes.held.size).toBe(1)
    expect(unsent('alice', 'page1')).toBe(1)
    // The connection comes back: what was left is sent, its file read from where it was kept
    b.state.door = () => 200
    await drain(b.client, 'alice')
    await vi.waitFor(() => expect(b.state.submitted).toEqual([expect.objectContaining({ attachment: 'att1' })]))
    await vi.waitFor(() => expect(stored()).toEqual([]))
    expect(bytes.held.size).toBe(0)
  })

  test('left by a tab that has gone, and not sent for want of a connection for its files, it still goes before what is done after it', async () => {
    const b = it()
    let there = true
    b.state.door = () => 'offline'
    const done = submit(b.client, 'alice', 'page1', envelope('click-files-06'), () => there, undefined, [photo(300)])
    await vi.waitFor(() => expect(b.state.prepared.length).toBeGreaterThan(0))
    there = false
    await expect(done).rejects.toBeInstanceOf(ConvexError)
    const next = submit(b.client, 'alice', 'page1', envelope('click-after-07'))
    await new Promise((r) => setTimeout(r, 300))
    expect(b.state.submitted).toEqual([])
    b.state.door = () => 200
    await next
    expect(b.state.submitted.map((c) => (c.envelope as Sent).clientActionId)).toEqual(['click-files-06', 'click-after-07'])
  })

  test('is not sent and not kept where its files are no longer kept in this browser', async () => {
    const b = it()
    const key = 'it.outbox.alice.page1.click-files-05'
    const files = [{ name: 'a.jpg', type: 'image/jpeg', size: 10, sha256: 'a'.repeat(64) }]
    localStorage.setItem(
      key,
      JSON.stringify({
        user: 'alice',
        artifactId: 'page1',
        envelope: envelope('click-files-05'),
        files,
        format: 2,
        session: null,
        at: Date.now() - 60_000,
        left: true,
      }),
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await drain(b.client, 'alice')
    expect(b.state.submitted).toEqual([])
    expect(stored()).toEqual([])
    vi.restoreAllMocks()
  })

  test('is held to what one action may carry, and to what this browser keeps unsent, before anything is kept or sent', async () => {
    const b = it()
    const send = (id: string, files: Blob[]) =>
      submit(b.client, 'alice', 'page1', envelope(id), () => true, undefined, files).then(
        () => 'sent',
        (e: Error) => e.message,
      )
    expect(
      await send(
        'click-many-001',
        Array.from({ length: 11 }, () => photo(1)),
      ),
    ).toBe('An action carries at most 10 files.')
    expect(await send('click-large-01', [sized(LIMITS.actionFileBytes + 1, 'big.mov')])).toBe('A file sent with an action is at most 1 GB.')
    expect(await send('click-large-02', [sized(LIMITS.actionFileBytes, 'a.mov'), sized(LIMITS.actionFileBytes, 'b.mov'), photo(1)])).toBe(
      'The files sent with one action come to at most 2 GB.',
    )
    // What is kept unsent already, of the person's, counts, whichever tab kept it: a browser does not fill with files
    bytes.held.set('it.outbox.alice.page2.click-waiting-1', { files: [{ size: 4 * 1024 * MB - MB } as Blob], at: Date.now() })
    // Another person's files are theirs, and take none of this person's room
    bytes.held.set('it.outbox.bob.page2.click-bobs-waiting', { files: [{ size: 4 * 1024 * MB - MB } as Blob], at: Date.now() })
    expect(await send('click-room-001', [photo(2 * 1024 * 1024)])).toMatch(/^Too many files are still waiting to be sent from this browser/)
    expect(b.state.prepared).toEqual([])
    expect(b.state.uploads).toEqual([])
  })

  test('sent several at once, from one tab or many, is held to the room this browser keeps for files all the same: the click past it is refused, and not kept', async () => {
    const b = it()
    // Nothing is answered, so that each click that is let in stays kept, as with no connection
    vi.mocked(fetch).mockImplementation(never)
    // Two of them fit in the room, which is the files of two of the largest actions, and three do not
    const half = () => [sized(768 * MB, 'a.mov'), sized(768 * MB, 'b.mov')]
    const sent = await Promise.allSettled(
      ['click-at-once-1', 'click-at-once-2', 'click-at-once-3'].map((id) =>
        Promise.race([
          submit(b.client, 'alice', 'page1', envelope(id), () => true, undefined, half()),
          new Promise((resolve) => setTimeout(() => resolve('still on its way'), 8000)),
        ]),
      ),
    )
    const said = sent.map((r) => (r.status === 'fulfilled' ? r.value : (r.reason as Error).message))
    expect(said.filter((s) => s === 'still on its way')).toHaveLength(2)
    expect(said.filter((s) => /^Too many files are still waiting to be sent from this browser/.test(String(s)))).toHaveLength(1)
    expect([...bytes.held.values()].map((v) => v.files.reduce((n, f) => n + f.size, 0))).toEqual([1536 * MB, 1536 * MB])
    expect(stored()).toHaveLength(2)
  }, 30_000)

  test.each([
    ['everything is erased', () => forgetAll('alice')],
    ['the browser is paired for someone else', () => outboxBelongsTo('bob')],
  ])('keeps nothing of itself where, while its files were being kept, %s', async (_what, meanwhile) => {
    const b = it()
    // The browser takes its time keeping the files, and the pairing ends in that time
    let release!: () => void
    const slow = {
      ...bytes,
      put: (key: string, files: Blob[], room: { under: string; most: number }) =>
        new Promise<void>((r) => (release = r)).then(() => bytes.put(key, files, room)),
    }
    keepBytesIn(slow)
    const sending = submit(b.client, 'alice', 'page1', envelope('click-meanwhile-1'), () => true, undefined, [photo(10)]).then(
      () => 'sent',
      (e: Error) => e.message,
    )
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    meanwhile()
    release()
    expect(await sending).toBe('This browser’s pairing has ended.')
    await vi.waitFor(() => expect([...bytes.held.keys()]).toEqual([]))
    expect(stored()).toEqual([])
    expect(b.state.prepared).toEqual([])
  })

  test.each([
    ['the browser is paired again', () => outboxBelongsTo('alice', 'session-new')],
    ['the browser finds it is paired for nobody', () => outboxBelongsTo(null)],
  ])('has its files let go of at once, however lately they were kept, where its pairing ends and %s', async (_what, ending) => {
    outboxBelongsTo('alice', 'session-old')
    const key = 'it.outbox.alice.page1.click-ended-0001'
    // Saved a moment ago, and its sender gone: the files are as new as the click
    await bytes.put(key, [photo(10)], ANY_ROOM)
    const files = [{ name: 'a.jpg', type: 'image/jpeg', size: 10, sha256: 'a'.repeat(64) }]
    localStorage.setItem(
      key,
      JSON.stringify({
        user: 'alice',
        artifactId: 'page1',
        envelope: envelope('click-ended-0001'),
        files,
        format: 2,
        session: 'session-old',
        at: Date.now(),
        left: true,
      }),
    )
    ending()
    await vi.waitFor(() => expect([...bytes.held.keys()]).toEqual([]))
    expect(stored()).toEqual([])
  })

  test('where this browser keeps no files, is sent from this tab while it is open, and said not to be saved meanwhile; with no connection it is refused at once', async () => {
    const b = it()
    keepBytesIn({ ...bytes, put: () => Promise.reject(new Error('no room')) })
    let release!: () => void
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(new Response(null, { status: 200 }))
        }),
    )
    const sending = submit(b.client, 'alice', 'page1', envelope('click-unkept-1'), () => true, undefined, [photo(10)])
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect([stored(), unsaved('alice', 'page1')]).toEqual([[], 1])
    b.state.holds = 1
    release()
    await expect(sending).resolves.toEqual({ actionId: 'a1' })
    expect(unsaved('alice', 'page1')).toBe(0)
    connected = false
    await expect(submit(b.client, 'alice', 'page1', envelope('click-unkept-2'), () => true, undefined, [photo(10)])).rejects.toThrow(
      'This could not be saved or sent. Check the connection and try again.',
    )
  })

  test('where this browser keeps no files, holds only so many bytes of them in the tab’s memory, and refuses one more past that at once', async () => {
    const b = it()
    keepBytesIn({ ...bytes, put: () => Promise.reject(new Error('no room')) })
    // Their uploads never finish, so what they carry stays in the tab
    vi.mocked(fetch).mockImplementation(never)
    void submit(b.client, 'alice', 'page1', envelope('click-memory-1'), () => true, undefined, [sized(200 * MB, 'a.mov')]).catch(() => {})
    await vi.waitFor(() => expect(unsaved('alice', 'page1')).toBe(1))
    await expect(submit(b.client, 'alice', 'page1', envelope('click-memory-2'), () => true, undefined, [sized(100 * MB, 'b.mov')])).rejects.toThrow(
      'Too many files are still waiting to be sent from this tab.',
    )
    expect(unsaved('alice', 'page1')).toBe(1)
    // A click on another page is not held back by them, as one on this page is for a while, to come after them (outbox.test.ts)
    expect(await submit(b.client, 'alice', 'page2', envelope('click-memory-3'))).toEqual({ actionId: 'a1' })
  })

  test('clicks with files sent at once each take their place before their files are kept, so that together they cannot go past what a page may have waiting', async () => {
    const b = it()
    for (let i = 0; i < 98; i++)
      localStorage.setItem(
        `it.outbox.alice.page-race.old-${String(i).padStart(5, '0')}`,
        JSON.stringify({ user: 'alice', artifactId: 'page-race', envelope: envelope(`old-${String(i).padStart(5, '0')}`), at: Date.now() - 60_000 }),
      )
    // The browser takes its time keeping each click's files
    const slow = {
      ...bytes,
      put: (key: string, files: Blob[], room: { under: string; most: number }) => new Promise((r) => setTimeout(r, 50)).then(() => bytes.put(key, files, room)),
    }
    keepBytesIn(slow)
    vi.mocked(fetch).mockImplementation(never)
    const sent = ['click-race-1', 'click-race-2', 'click-race-3', 'click-race-4'].map((id) =>
      Promise.race([
        submit(b.client, 'alice', 'page-race', envelope(id), () => true, undefined, [photo(10)]).then(
          () => 'sent',
          (e: Error) => e.message,
        ),
        new Promise((resolve) => setTimeout(() => resolve('still on its way'), 1000)),
      ]),
    )
    const said = await Promise.all(sent)
    expect(said.filter((s) => s === 'still on its way')).toHaveLength(2)
    expect(said.filter((s) => /too many are still waiting/.test(String(s)))).toHaveLength(2)
  })

  test('has its files let go of with everything else when everything is erased, and a file left with no click goes after a while', async () => {
    const key = 'it.outbox.alice.page1.click-erased-1'
    await bytes.put(key, [photo(10)], ANY_ROOM)
    await bytes.put('it.outbox.bob.page1.click-bobs-0001', [photo(10)], ANY_ROOM)
    localStorage.setItem(key, JSON.stringify({ user: 'alice', artifactId: 'page1', envelope: envelope('click-erased-1'), at: Date.now() }))
    forgetAll('alice')
    await vi.waitFor(() => expect([...bytes.held.keys()]).toEqual([]))
    // Bytes kept a moment before their click are left, and bytes whose click has gone are cleared once that moment is over
    await bytes.put('it.outbox.alice.page1.click-alone-01', [photo(10)], ANY_ROOM)
    await tidyBytes()
    expect([...bytes.held.keys()]).toEqual(['it.outbox.alice.page1.click-alone-01'])
    bytes.held.get('it.outbox.alice.page1.click-alone-01')!.at -= 120_000
    await tidyBytes()
    expect([...bytes.held.keys()]).toEqual([])
  })
})

describe('a message with files, typed to a workspace', () => {
  test('has its files taken for the workspace, uploaded, and found whole, and the message names them; with nothing typed it still goes', async () => {
    const b = it()
    vi.stubGlobal('XMLHttpRequest', undefined)
    await messageWorkspace(b.client, 'alice', 'wabcdefghijklmnop', 'typed-0000000001', '', [photo(3000, 'sketch.png')])
    // Taken under the message's own id, for the workspace and not a page
    expect(b.state.prepared[0]).toMatchObject({ workspace: 'wabcdefghijklmnop', clientActionId: 'typed-0000000001' })
    expect(b.state.prepared[0]!.artifactId).toBeUndefined()
    expect(b.state.uploads.map((u) => u.n)).toEqual([1])
    // Only once It has them whole is the message sent, naming them
    const sent = b.state.submitted.at(-1)!
    expect(sent).toMatchObject({ key: 'wabcdefghijklmnop', clientActionId: 'typed-0000000001', text: '', attachment: 'att1' })
    // And nothing of it is left behind here
    expect(pendingMessages('alice', workspaceOutbox('wabcdefghijklmnop'))).toEqual([])
    expect(stored()).toEqual([])
  })

  test('is kept here, files and all, while there is no connection, shown as waiting with what it carries, and sent once it is back', async () => {
    const b = it()
    vi.stubGlobal('XMLHttpRequest', undefined)
    b.state.door = () => 'offline'
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const going = messageWorkspace(b.client, 'alice', 'wabcdefghijklmnop', 'typed-0000000002', 'Use this one', [photo(2000, 'q4.csv')]).catch((e) => e)
      // The browser makes the file's checksum in time of its own, which no clock here stands for
      for (const until = Date.now() + 5000; Date.now() < until && !stored().length; ) await new Promise((r) => setImmediate(r))
      await vi.advanceTimersByTimeAsync(1)
      const held = pendingMessages('alice', workspaceOutbox('wabcdefghijklmnop'))
      expect(held).toHaveLength(1)
      expect(held[0]).toMatchObject({ text: 'Use this one', files: [{ name: 'q4.csv', type: 'image/jpeg', size: 2000 }] })
      // The connection comes back
      b.state.door = () => 200
      await vi.advanceTimersByTimeAsync(5_000)
      await going
    } finally {
      vi.useRealTimers()
    }
    await drain(b.client, 'alice')
    expect(b.state.submitted.some((s) => s.clientActionId === 'typed-0000000002' && s.attachment === 'att1')).toBe(true)
    expect(pendingMessages('alice', workspaceOutbox('wabcdefghijklmnop'))).toEqual([])
  })

  test('is refused before anything is kept where its files are more than a message may carry', async () => {
    const b = it()
    await expect(
      messageWorkspace(b.client, 'alice', 'wabcdefghijklmnop', 'typed-0000000003', 'all of them', [sized(LIMITS.actionFileBytes + 1, 'film.mov')]),
    ).rejects.toThrow('A file sent with an action is at most 1 GB.')
    expect(stored()).toEqual([])
    expect(b.state.prepared).toEqual([])
  })
})
