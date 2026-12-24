// The files a page sends with a click, as the site's outbox keeps and sends them: taken by It,
// uploaded and found whole before the click is sent; kept in this browser, apart from the click,
// while they are not; and let go of with it.
import { fileName, fileType, LIMITS, UPLOAD } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { inMemory, keepBytesIn } from './kept'
import { backendNow, forgetAll, keepFor, learnClock, learnTakes } from './lib'
import {
  drain,
  FILE_IN_FRONT_MS,
  filesGoing,
  filesReadying,
  IN_FRONT_MS,
  onItsWayUntil,
  outboxBelongsTo,
  type Sent,
  submit,
  tidyBytes,
  unsaved,
  unsent,
} from './outbox'

const envelope = (id: string, payload = '{"photo":{"file":1}}'): Sent => ({ v: 1, clientActionId: id, name: 'receipt', payload, contentVersion: 1 })
const photo = (size = 5000, name = 'receipt.jpg') => new File([new Uint8Array(size).fill(7)], name, { type: 'image/jpeg' })
const stored = () => Object.keys(localStorage).filter((k) => k.startsWith('it.outbox.'))
let connected = true
/** Room enough for anything, where a test only means to put files there. */
const ANY_ROOM = { under: '', most: Number.POSITIVE_INFINITY }
const MB = 1024 * 1024
/** A file that says it is so large, and holds nothing: the room a browser keeps for files is counted by what they say of themselves. */
const sized = (size: number, name: string) => Object.defineProperty(new File([], name), 'size', { value: size }) as File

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
    door: (_n: number, _offset?: number, _grant?: string): number | 'offline' => 200,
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
    state.submitted.push(args)
    return { actionId: 'a1' }
  })
  // With no way of hearing how far it has got, an upload goes by `fetch`
  vi.stubGlobal('XMLHttpRequest', undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const n = Number(String(url).split('/upload/')[1])
      const headers = init.headers as Record<string, string>
      const offset = headers['x-it-offset'] === undefined ? undefined : Number(headers['x-it-offset'])
      const grant = headers.authorization!.slice(7)
      const said = state.door(n, offset, grant)
      if (said === 'offline') throw new TypeError('Failed to fetch')
      const bytes = (init.body as Blob).size
      state.uploads.push({ n, grant, sha256: headers['x-it-sha256']!, bytes, ...(offset === undefined ? {} : { offset }) })
      // A file sent in parts is whole once its last part has arrived
      const size = ((state.prepared.at(-1)?.files as { size: number }[] | undefined) ?? [])[n - 1]?.size
      if (said === 200 && (offset === undefined || offset + bytes === size)) state.holds = Math.max(state.holds, n)
      return new Response(null, { status: said })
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
afterEach(() => vi.unstubAllGlobals())

describe('what a file is said to be', () => {
  test('is what the person’s file is called and what kind the browser says it is, unchanged', () => {
    for (const name of ['IMG_0412.HEIC', 'Beleg März (2).jpg', ' spaced  out .png', 'фото.jpeg', '写真.png', `${'a'.repeat(251)}.jpg`])
      expect(fileName(name)).toBe(name)
    for (const type of ['image/heic', 'image/svg+xml', 'audio/webm;codecs=opus', 'video/webm; codecs="vp8, opus"', 'video/mp4;codecs=avc1.42e01e,mp4a.40.2'])
      expect(fileType(type)).toBe(type)
    // A page may give any text for either: what is no file's name, or no kind, is not taken for one
    expect([fileName('/home/me/a.jpg'), fileName('a\nb.jpg'), fileName('  '), fileName(undefined)]).toEqual(['a.jpg', 'ab.jpg', 'file', 'file'])
    expect([fileType(''), fileType('a photo'), fileType('image/png; x'), fileType(undefined)]).toEqual(Array(4).fill('application/octet-stream'))
  })
})

describe('a large file on its way', () => {
  /** Uploads that go as far as the test says, and end when it says so. */
  function uploads() {
    const going: { sent: (bytes: number) => void; done: () => void; fail: () => void }[] = []
    class Xhr {
      upload = {} as { onprogress?: (e: { loaded: number }) => void }
      status = 0
      responseText = ''
      onload?: () => void
      onerror?: () => void
      open() {}
      setRequestHeader() {}
      send() {
        going.push({
          sent: (loaded) => this.upload.onprogress?.({ loaded }),
          done: () => {
            this.status = 200
            this.onload?.()
          },
          fail: () => this.onerror?.(),
        })
      }
    }
    vi.stubGlobal('XMLHttpRequest', Xhr)
    return going
  }

  test('says how far it has got for as long as it gets further, and nothing once it stands still or has gone', async () => {
    const b = it()
    const going = uploads()
    const done = submit(b.client, 'alice', 'page1', envelope('click-large-1'), () => true, undefined, [photo(8000)])
    await vi.waitFor(() => expect(going).toHaveLength(1))
    expect(filesGoing('alice', 'page1')).toBeNull()
    going[0]!.sent(2000)
    expect([filesGoing('alice', 'page1'), filesGoing('alice', 'page2'), filesGoing('bob', 'page1')]).toEqual([0.25, null, null])
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6000)
    try {
      expect(filesGoing('alice', 'page1')).toBeNull()
      going[0]!.sent(6000)
      expect(filesGoing('alice', 'page1')).toBe(0.75)
    } finally {
      now.mockRestore()
    }
    b.state.holds = 1
    going[0]!.done()
    await done
    expect(filesGoing('alice', 'page1')).toBeNull()
  })

  let runs = 0
  /** What has gone once a press made after a large file has waited for `ms`, with `each` told every `every` milliseconds of that. */
  async function waitedFor(ms: number, every: number, each: (at: number, going: ReturnType<typeof uploads>) => void, then: (went: string[]) => void) {
    // Nothing of a run before is left, which this one would send too
    localStorage.clear()
    localStorage.setItem('it.display', 'a-display-key-000001')
    const b = it()
    const going = uploads()
    outboxBelongsTo('alice')
    const run = ++runs
    void submit(b.client, 'alice', 'page1', envelope(`click-large-${run}`), () => true, undefined, [photo(1_000_000)]).catch(() => {})
    await vi.waitFor(() => expect(going).toHaveLength(1))
    vi.useFakeTimers()
    try {
      void submit(b.client, 'alice', 'page1', envelope(`click-after-${run}`)).catch(() => {})
      for (let at = 0; at < ms; at += every) {
        each(at, going)
        await vi.advanceTimersByTimeAsync(every)
      }
      then(b.state.submitted.map((s) => (s.envelope as Sent).clientActionId.replace(/-\d+$/, '')))
    } finally {
      vi.useRealTimers()
      outboxBelongsTo(null)
    }
  }
  /** Gets a little further each time it is told, and never to the end. */
  const further = (at: number, going: ReturnType<typeof uploads>) => going.at(-1)!.sent(1000 + at)

  // A slow connection says how far it has got only now and then: the wait is as long all the same
  test.each([100, 1000, 3000])(
    'that goes on arriving, and says so every %i ms, is waited for by what was done after it for five minutes and no longer',
    async (every) => {
      await waitedFor(FILE_IN_FRONT_MS - 6000, every, further, (went) => expect(went).toEqual([]))
      await waitedFor(FILE_IN_FRONT_MS + 6000, every, further, (went) => expect(went).toEqual(['click-after']))
    },
  )

  test('that stands still is waited for no longer than anything else', async () => {
    const nothing = () => {}
    await waitedFor(IN_FRONT_MS - 3000, 500, nothing, (went) => expect(went).toEqual([]))
    await waitedFor(IN_FRONT_MS + 3000, 500, nothing, (went) => expect(went).toEqual(['click-after']))
  })

  test('whose sending fails each time is waited for no longer than one that stands still, though each time it gets as far as before, and a little further', async () => {
    let failed = 0
    // Each time a second on its way, to the half of it, and then cut off
    const fails = (at: number, going: ReturnType<typeof uploads>) => {
      const last = going.at(-1)!
      last.sent(at % 1000 === 0 ? 250_000 : 500_000 + going.length * 5000)
      if (at % 1000 === 500) {
        failed++
        last.fail()
      }
    }
    await waitedFor(IN_FRONT_MS + 6000, 500, fails, (went) => expect(went).toEqual(['click-after']))
    expect(failed).toBeGreaterThan(3)
  })
})

describe('files that take a while to read', () => {
  test('are said to be made ready until they are kept, and are on their way for as long after that as anything is', async () => {
    const b = it()
    b.state.door = () => 'offline'
    const file = photo()
    let read: () => void = () => {}
    const slice = file.slice.bind(file)
    file.slice = (...part: Parameters<Blob['slice']>) => {
      const piece = slice(...part)
      return { arrayBuffer: () => new Promise<void>((r) => (read = r)).then(() => piece.arrayBuffer()) } as Blob
    }
    const start = Date.now()
    let now = start
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const says = () => [filesReadying('alice', 'page1'), onItsWayUntil('alice', 'page1')]
    try {
      void submit(b.client, 'alice', 'page1', envelope('click-read-1'), () => true, undefined, [file]).catch(() => {})
      await new Promise((r) => setTimeout(r, 20))
      // Over in a moment, as for a small file, it is not said
      expect(says()).toEqual([false, null])
      now = start + 9000
      expect(says()).toEqual([true, null])
      read()
      await vi.waitFor(() => expect(unsent('alice', 'page1')).toBe(1))
      expect(says()).toEqual([false, now + 4000])
    } finally {
      vi.restoreAllMocks()
      outboxBelongsTo(null)
    }
  })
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
      const slice = file.slice.bind(file)
      file.slice = (...part: Parameters<Blob['slice']>) => {
        const piece = slice(...part)
        const arrayBuffer = async () => {
          await reading
          return piece.arrayBuffer()
        }
        return { arrayBuffer } as Blob
      }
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

  test('sends a file larger than one request carries in parts, each saying where it begins, and goes on from where it had got to under a fresh grant', async () => {
    const b = it()
    const take = new File([new Uint8Array(2 * UPLOAD.partBytes + 100).map((_, i) => i % 251)], 'take-3.webm', { type: 'video/webm' })
    // The first grant runs out after the first part
    b.state.door = (_n, offset, grant) => (grant === 'grant-1' && (offset ?? 0) > 0 ? 401 : 200)
    await submit(b.client, 'alice', 'page1', envelope('click-take-001', '{"take":{"file":1}}'), () => true, undefined, [take])
    expect(b.state.uploads.map((u) => [u.grant, u.offset, u.bytes])).toEqual([
      ['grant-1', 0, UPLOAD.partBytes],
      ['grant-1', UPLOAD.partBytes, UPLOAD.partBytes],
      ['grant-2', UPLOAD.partBytes, UPLOAD.partBytes],
      ['grant-2', 2 * UPLOAD.partBytes, 100],
    ])
    expect(b.state.submitted).toHaveLength(1)
  }, 30_000)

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
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}))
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
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}))
    void submit(b.client, 'alice', 'page1', envelope('click-memory-1'), () => true, undefined, [sized(200 * MB, 'a.mov')])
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
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}))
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
    const { messageWorkspace, pendingMessages, workspaceOutbox } = await import('./outbox')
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
    const { messageWorkspace, pendingMessages, workspaceOutbox, drain } = await import('./outbox')
    b.state.door = () => 'offline'
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const going = messageWorkspace(b.client, 'alice', 'wabcdefghijklmnop', 'typed-0000000002', 'Use this one', [photo(2000, 'q4.csv')]).catch((e) => e)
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
    const { messageWorkspace } = await import('./outbox')
    await expect(
      messageWorkspace(b.client, 'alice', 'wabcdefghijklmnop', 'typed-0000000003', 'all of them', [sized(LIMITS.actionFileBytes + 1, 'film.mov')]),
    ).rejects.toThrow('A file sent with an action is at most 1 GB.')
    expect(stored()).toEqual([])
    expect(b.state.prepared).toEqual([])
  })
})
