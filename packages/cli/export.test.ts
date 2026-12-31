import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'
import { chromium, firefox } from 'playwright'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as lib from './src/lib'
import { doorKey, type ServiceConfig } from './src/serve/config'
import { type Arrival, type Door, type DoorParts, makeDoor, startDoor } from './src/serve/door'
import { bases } from './test-ports'

const ports = bases(18400, 10)
const config: ServiceConfig = { port: 0, network: false, instanceSecret: 'fixture', sessionSecret: 'fixture', adminKey: 'fixture' }
const content = { close: async () => {} } as DoorParts['content']
let door: Door
let backend: net.Server
const sockets = new Set<net.Socket>()
let origin: string
let upstream: string
let clock: number
let revoked: boolean
let slow: boolean
let stalled: boolean
let cancelled: boolean
let broken: boolean
let deletionsBroken: boolean
const deletionCursors: (string | null)[] = []
let actionCalls: number
let tokens: number
let batches: number
/** The pages there are, those that have been deleted since the download began, those asked for, the answers held back, and how many of them there were at the most. */
let pages: string[]
let deleted: Set<string>
let asked: Set<string>
let held: (() => void)[]
let most: number
/** How long it is until the pages are read, by the door's own clock. */
let later: number
const calls: string[] = []
const pause = () => new Promise((resolve) => setTimeout(resolve, 10))
/** Waits for something, by the clock, and where it does not come says what it was and, with `seen`, what there was to be seen of it. */
const until = async (what: string, condition: () => boolean, ms = 10_000, seen = () => '') => {
  for (const end = performance.now() + ms; !condition(); await pause())
    if (performance.now() > end) throw new Error(`Waited ${ms / 1000} seconds for ${what}, which did not come.${seen()}`)
}
/** How long Bun is given to start the door. It first reads all of the door's source, which takes a busy Windows computer many seconds. */
const BUN_MS = 60_000
/** How long is waited where a browser is at work, which may be slow on such a computer. */
const BROWSER_MS = 30_000
const arrival = (target: string, method = 'GET', headers: Record<string, string> = {}, body?: unknown): Arrival => ({
  method,
  target,
  port: config.port,
  address: '127.0.0.1',
  headers: new Headers({ host: `127.0.0.1:${config.port}`, cookie: 'owner', ...headers }),
  body: body === undefined ? null : new Response(JSON.stringify(body)).body,
})
const prepare = (headers: Record<string, string> = {}, session = 'owner') =>
  door.answer(arrival('/session/export/start', 'POST', { origin, 'x-it-site': '1', ...headers }, { session }))
const link = async () => {
  const response = await prepare()
  expect(response.status).toBe(200)
  return (await response.json()).download as string
}

const underBun = 'Bun' in globalThis
const hasBun = underBun || spawnSync('bun', ['--version'], { stdio: 'ignore' }).status === 0
/**
 * What the site does to download the records, run by the page itself when it is opened with
 * `?download` in its address: it asks for a link, and follows it as a download. A test begins a
 * download by opening that address, and never by evaluating script in the page: after a
 * navigation Firefox can leave Playwright's evaluation unanswered, with nothing of it run.
 */
const DOWNLOAD = `if (new URLSearchParams(location.search).has('download'))
  addEventListener('load', async () => {
    const response = await fetch('/session/export/start', { method: 'POST', headers: { 'x-it-site': '1' }, body: JSON.stringify({ session: 'owner' }) })
    const { download } = await response.json()
    const link = Object.assign(document.createElement('a'), { href: download, download: '' })
    document.body.append(link)
    link.click()
  })
`
async function browserDoor(runtime: 'Node' | 'Bun') {
  const parts = {
    site: {
      'index.html': {
        type: 'text/html',
        bytes: Buffer.from('<!doctype html><title>Download test</title><script src="/download.js"></script>').toString('base64'),
      },
      'download.js': { type: 'text/javascript', bytes: Buffer.from(DOWNLOAD).toString('base64') },
    },
  }
  if (runtime === 'Node') return startDoor(config, { site: upstream, api: upstream } as never, () => {}, { ...parts, content })
  const child = spawn(
    'bun',
    [
      '--eval',
      `import { startDoor } from ${JSON.stringify(new URL('./src/serve/door.ts', import.meta.url).href)};
      const door = await startDoor(${JSON.stringify(config)}, ${JSON.stringify({ site: upstream, api: upstream })}, () => {}, {
        ...${JSON.stringify(parts)}, content: { close: async () => {} }
      });
      const stop = () => void door.stop().then(() => process.exit(0), () => process.exit(1));
      process.stdin.on('end', stop).on('close', stop).resume();
      process.on('SIGTERM', stop);
      process.stdout.write('ready\\n');`,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
  let output = ''
  let error = ''
  let ended = false
  child.stdout.on('data', (bytes: Buffer) => {
    output += bytes.toString()
  })
  child.stderr.on('data', (bytes: Buffer) => {
    error = (error + bytes.toString()).slice(-2000)
  })
  child.on('error', (failure) => {
    error = failure.message
  })
  const exited = new Promise<void>((resolve) =>
    child.once('close', () => {
      ended = true
      resolve()
    }),
  )
  const stop = async () => {
    child.stdin.end()
    const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
    await exited.finally(() => clearTimeout(timer))
  }
  try {
    const wrote = () => ` Bun wrote: ${JSON.stringify(output)}, and as errors: ${JSON.stringify(error)}`
    // A word on its error output is no end: it may be a warning, and the rest of an error comes before it has ended
    await until('the door to start under Bun', () => output.includes('ready\n') || ended, BUN_MS, wrote)
    if (!output.includes('ready\n')) throw new Error(`The door did not start under Bun, which ended (${child.signalCode ?? child.exitCode}).${wrote()}`)
  } catch (error) {
    await stop()
    throw error
  }
  return { stop }
}

beforeEach(async () => {
  config.port = await ports.next()
  origin = `http://127.0.0.1:${config.port}`
  clock = Date.now()
  revoked = slow = stalled = cancelled = false
  actionCalls = tokens = 0
  batches = 3
  pages = ['page']
  deleted = new Set()
  asked = new Set()
  held = []
  most = later = 0
  broken = deletionsBroken = false
  deletionCursors.length = 0
  calls.length = 0
  // A raw TCP backend also observes disconnects under Bun, whose node:http compatibility
  // layer does not report the close of a request after its body has been consumed.
  backend = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
    let bytes = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      bytes = Buffer.concat([bytes, chunk])
      const end = bytes.indexOf('\r\n\r\n')
      if (end < 0) return
      const [first, ...lines] = bytes.subarray(0, end).toString().split('\r\n')
      const headers = Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]))
      if (bytes.length < end + 4 + Number(headers['content-length'] ?? 0)) return
      socket.removeAllListeners('data')
      const request = { url: first!.split(' ')[1], headers, socket }
      const body = JSON.parse(bytes.subarray(end + 4).toString() || '{}')
      let status = 200
      const answer = (value: unknown) => {
        const body = JSON.stringify(value)
        socket.end(`HTTP/1.1 ${status} OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
      }
      if (request.url === '/session/token') {
        expect(request.headers['x-it-door']).toBe(doorKey(config))
        expect(request.headers['x-it-site']).toBe('1')
        tokens++
        if (!request.headers.cookie || revoked) {
          status = 401
          return answer({ error: 'not paired' })
        }
        const id = request.headers.cookie.replace(/^it_test=/, '')
        return answer({ token: id, session: id, user: 'person', role: id === 'screen' ? 'screen' : 'owner' })
      }
      expect(request.headers.cookie).toBeUndefined()
      expect(request.headers.authorization).toBe('Bearer owner')
      expect(body.format).toBe('json')
      const name = body.path as string
      calls.push(name)
      if (revoked) return answer({ status: 'error' })
      let value: unknown
      switch (name) {
        case 'account:exportStart':
          value = { owner: 'person', exportedAt: 1_800_000_000_000, displays: [{ name: 'Kitchen' }], pages, workspaces: ['wplan0000000000000000'] }
          break
        case 'account:exportWorkspace':
          expect(body.args).toEqual({ owner: 'person', key: 'wplan0000000000000000' })
          value = { key: 'wplan0000000000000000', title: 'Plan the trip', harness: 'codex', folder: '/work/trip' }
          break
        case 'account:exportWorkspaceMessages':
          value =
            body.args.cursor === null
              ? { messages: [{ who: 'person', text: 'Plan the trip', at: 1 }], next: 'more' }
              : { messages: [{ who: 'agent', text: 'On it', at: 2 }], next: null }
          break
        case 'account:exportMachines':
          value = { machines: [{ name: 'Laptop', revoked: true }], next: null }
          clock += later
          break
        case 'account:exportPage': {
          const id = body.args.artifactId
          asked.add(id)
          if (deleted.has(id)) answer({ status: 'error', errorData: { code: 'not_found', message: 'No such page.' } })
          else held.push(() => answer({ status: 'success', value: { slug: 'plan', state: '{"step":2}', versions: [], id } }))
          most = Math.max(most, held.length)
          // They are answered a moment after eight wait or none is left to ask for, in which a ninth would be asked for, and the last first
          if (held.length === 8 || asked.size === pages.length)
            setTimeout(() => {
              for (const go of held.splice(0).reverse()) go()
            }, 20)
          return
        }
        case 'account:exportActions': {
          actionCalls++
          if (slow) {
            stalled = true
            request.socket.on('close', () => {
              cancelled = true
            })
            return
          }
          const n = Number(body.args.cursor ?? 0)
          if (deleted.has(body.args.artifactId)) return answer({ status: 'error', errorData: { code: 'not_found', message: 'No such page.' } })
          if (broken && n === 1) return answer({ status: 'error' })
          value = {
            actions: Array.from({ length: 100 }, (_, i) => ({ name: 'pick', payload: JSON.stringify({ n: n * 100 + i, text: 'x'.repeat(1024) }) })),
            next: n + 1 < batches ? String(n + 1) : null,
          }
          break
        }
        case 'account:exportDeletions':
          deletionCursors.push(body.args.cursor)
          if (body.args.cursor === null) value = { deletions: [{ job: 'one', state: 'pending' }], next: 'next-receipt' }
          else {
            if (deletionsBroken) return answer({ status: 'error' })
            value = { deletions: [{ job: 'two', state: 'completed' }], next: null }
          }
          break
        case 'account:exportNotifications':
          value = { notifications: [{ text: 'Done', answer: 'yes' }], next: null }
          break
      }
      answer({ status: 'success', value })
    })
  })
  await new Promise<void>((resolve) => backend.listen(0, '127.0.0.1', resolve))
  upstream = `http://127.0.0.1:${(backend.address() as { port: number }).port}`
  door = makeDoor(config, { site: upstream, api: upstream } as never, () => {}, { content, now: () => clock })
})
afterEach(async () => {
  await door.close()
  for (const socket of sockets) socket.destroy()
  await new Promise<void>((resolve) => backend.close(() => resolve()))
  await ports.release()
})

describe('streamed record downloads', () => {
  test('only the owner on the same origin can prepare a link, and a link still needs its original session', async () => {
    expect((await prepare({ origin: 'http://elsewhere.test' })).status).toBe(403)
    expect((await prepare({ 'x-it-site': '' })).status).toBe(403)
    expect((await prepare({ cookie: '' })).status).toBe(401)
    expect((await prepare({ cookie: 'screen' }, 'screen')).status).toBe(403)
    expect((await prepare({}, 'earlier-session')).status).toBe(409)
    const path = await link()
    expect((await door.answer(arrival(path, 'GET', { origin: 'http://elsewhere.test' }))).status).toBe(403)
    expect((await door.answer(arrival(path, 'GET', { 'sec-fetch-site': 'same-site' }))).status).toBe(403)
    expect((await door.answer(arrival(path, 'GET', { cookie: 'another' }))).status).toBe(403)
    expect((await door.answer(arrival(path))).status).toBe(404)
    const next = await link()
    expect((await door.answer(arrival(next, 'GET', { cookie: '', authorization: 'Bearer owner' }))).status).toBe(401)
  })

  test.each([false, true])('deletion receipts are read to the end before the download is complete, when the last batch fails: %s', async (fail) => {
    deletionsBroken = fail
    const response = await door.answer(arrival(await link()))
    if (fail) {
      const error = await response.text().then(
        () => undefined,
        (error: unknown) => error,
      )
      expect(error).toBeInstanceOf(Error)
    } else
      expect(await response.json()).toMatchObject({
        deletions: [
          { job: 'one', state: 'pending' },
          { job: 'two', state: 'completed' },
        ],
        complete: true,
      })
    expect(deletionCursors).toEqual([null, 'next-receipt'])
  })

  test('an unused link expires and a session can hold only one export', async () => {
    const path = await link()
    expect((await prepare()).status).toBe(429)
    clock += 60_001
    expect((await door.answer(arrival(path))).status).toBe(404)
    expect((await prepare()).status).toBe(200)
  })

  test('the first bytes arrive before any history is read, no more than one batch is kept, and every record reaches valid JSON', async () => {
    const response = await door.answer(arrival(await link()))
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="it-export-2027-01-15.json"')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const reader = response.body!.getReader()
    let text = new TextDecoder().decode((await reader.read()).value)
    expect(text).toContain('exportedAt')
    expect(actionCalls).toBe(0)
    while (!text.includes('"actions": [')) text += new TextDecoder().decode((await reader.read()).value)
    expect(actionCalls).toBe(1)
    // The first hundred, which came with the page, and no more of them until the browser takes more
    text += new TextDecoder().decode((await reader.read()).value)
    expect(text.match(/"name":"pick"/g)).toHaveLength(100)
    await pause()
    expect(actionCalls).toBe(1)
    // A download longer than a token's lifetime renews the original session without changing owners.
    clock += 300_000
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      text += new TextDecoder().decode(next.value)
    }
    const data = JSON.parse(text)
    expect(tokens).toBe(3)
    expect(data).toMatchObject({ displays: [{ name: 'Kitchen' }], machines: [{ name: 'Laptop', revoked: true }], complete: true })
    expect(data.pages[0].state).toEqual({ step: 2 })
    expect(data.pages[0].actions).toHaveLength(300)
    expect(data.pages[0].actions[299].payload.n).toBe(299)
    expect(data.notifications).toEqual([{ text: 'Done', answer: 'yes' }])
    // Each workspace, with every one of its messages, batch after batch
    expect(data.workspaces).toEqual([
      {
        key: 'wplan0000000000000000',
        title: 'Plan the trip',
        harness: 'codex',
        folder: '/work/trip',
        messages: [
          { who: 'person', text: 'Plan the trip', at: 1 },
          { who: 'agent', text: 'On it', at: 2 },
        ],
      },
    ])
  })

  test('pages are read a few at once, never more than eight, stand in the file in their order, and renew the session once for all of them', async () => {
    pages = Array.from({ length: 30 }, (_, n) => `page-${n}`)
    batches = 1
    const response = await door.answer(arrival(await link()))
    const reader = response.body!.getReader()
    let text = new TextDecoder().decode((await reader.read()).value)
    await pause()
    expect(most).toBe(0)
    later = 300_000
    for (let next = await reader.read(); !next.done; next = await reader.read()) text += new TextDecoder().decode(next.value)
    const data = JSON.parse(text)
    expect(data.pages.map((page: { id: string }) => page.id)).toEqual(pages)
    expect(data.pages.every((page: { actions: unknown[] }) => page.actions.length === 100)).toBe(true)
    expect(data.complete).toBe(true)
    expect(most).toBe(8)
    // Once to ask for the link, once to follow it, and once more though the renewing was due for sixteen askings together
    expect(tokens).toBe(3)
  })

  test('a page deleted while the download runs is left out, or stands with what was read of it and says so, and the rest is whole', async () => {
    pages = Array.from({ length: 12 }, (_, n) => `page-${n}`)
    const response = await door.answer(arrival(await link()))
    const reader = response.body!.getReader()
    let text = ''
    // The first has given a hundred of its three hundred records as it is deleted, with one that was not begun
    while ((text.match(/"name":"pick"/g)?.length ?? 0) < 100) text += new TextDecoder().decode((await reader.read()).value)
    deleted.add('page-0').add('page-11')
    for (let next = await reader.read(); !next.done; next = await reader.read()) text += new TextDecoder().decode(next.value)
    const data = JSON.parse(text)
    expect(data.pages.map((page: { id: string }) => page.id)).toEqual(pages.slice(0, 11))
    expect(data.pages.map((page: { actions: unknown[] }) => page.actions.length)).toEqual([100, ...Array(10).fill(300)])
    expect(data.pages.map((page: { deletedMeanwhile?: boolean }) => page.deletedMeanwhile)).toEqual([true, ...Array(10).fill(undefined)])
    expect(data.complete).toBe(true)
  })

  test('revocation or a failed batch breaks the response without a completion marker', async () => {
    const response = await door.answer(arrival(await link()))
    const reader = response.body!.getReader()
    const first = await reader.read()
    revoked = true
    // Await the socket-driven rejection before asserting. Bun's promise matchers can
    // re-enter its socket event loop and crash on macOS and Windows.
    const error = await reader.read().then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ status: 409 })
    expect(new TextDecoder().decode(first.value)).not.toContain('"complete"')
  })

  test('cancelling a download aborts a pending backend read and releases its slot', async () => {
    const response = await door.answer(arrival(await link()))
    const reader = response.body!.getReader()
    slow = true
    const drain = (async () => {
      while (!(await reader.read()).done) {}
    })()
    await until('the read of the backend that is held up', () => stalled)
    await reader.cancel()
    await drain
    await until('that read to be given up', () => cancelled)
    slow = false
    expect((await prepare()).status).toBe(200)
  })

  test.each(['fails', 'finishes'])('a cancelled query that later %s cannot release a replacement export', async (outcome) => {
    let entered!: () => void
    const querying = new Promise<void>((resolve) => {
      entered = resolve
    })
    let finish!: (response: Response) => void
    let fail!: (error: Error) => void
    const query = new Promise<Response>((resolve, reject) => {
      finish = resolve
      fail = reject
    })
    const direct = lib.direct
    const request = vi.spyOn(lib, 'direct').mockImplementation((url, options) => {
      if (JSON.parse(String(options?.body ?? '{}')).path === 'account:exportMachines') {
        entered()
        return query
      }
      return direct(url, options)
    })
    try {
      const response = await door.answer(arrival(await link()))
      const reader = response.body!.getReader()
      await reader.read()
      const pending = reader.read()
      await querying
      await reader.cancel()
      expect((await pending).done).toBe(true)
      const replacement = await link()

      // Let the old pull settle only after the replacement owns this session.
      if (outcome === 'fails') fail(new Error('The cancelled query failed.'))
      else finish(Response.json({ status: 'success', value: { machines: [], next: null } }))
      expect((await prepare()).status).toBe(429)

      // Cancelling the replacement still releases its own slot.
      const next = await door.answer(arrival(replacement))
      expect(next.status).toBe(200)
      await next.body!.cancel()
      expect((await prepare()).status).toBe(200)
    } finally {
      finish(Response.json({ status: 'success', value: { machines: [], next: null } }))
      request.mockRestore()
    }
  })

  // Playwright runs under Node, including when the door runs under Bun. Its browser
  // driver stalls under Bun on Windows; a child door still exercises Bun's HTTP path.
  for (const [runtime, browserType] of [
    ['Node', chromium],
    ['Node', firefox],
    ['Bun', chromium],
    ['Bun', firefox],
  ] as const) {
    test.skipIf(underBun || (runtime === 'Bun' && !hasBun) || !existsSync(browserType.executablePath()))(
      `${browserType.name()} downloads through ${runtime} before the last batch, cancels a stalled read, and never completes a broken stream`,
      async () => {
        const running = await browserDoor(runtime)
        let browser: Awaited<ReturnType<typeof browserType.launch>> | undefined
        try {
          browser = await browserType.launch({ headless: true })
          const context = await browser.newContext({ acceptDownloads: true })
          await context.addCookies([{ name: 'it_test', value: 'owner', url: origin }])
          const page = await context.newPage()
          await page.goto(origin)
          slow = true
          let downloads = 0
          const begin = async () => {
            const download = page.waitForEvent('download')
            await page.goto(`${origin}/?download=${++downloads}`)
            return download
          }
          const file = await begin()
          await until('the read of the backend that is held up', () => stalled, BROWSER_MS)
          expect(file.suggestedFilename()).toMatch(/^it-export-\d{4}-\d{2}-\d{2}\.json$/)
          expect(calls).not.toContain('account:exportNotifications')
          await file.cancel()
          expect(await file.failure()).not.toBeNull()
          await until('that read to be given up', () => cancelled, BROWSER_MS)
          await new Promise((resolve) => setTimeout(resolve, 100))
          expect(actionCalls).toBe(1)
          slow = false
          const complete = await begin()
          expect(await complete.failure()).toBeNull()
          const data = JSON.parse(readFileSync((await complete.path())!, 'utf8'))
          expect(data.complete).toBe(true)
          expect(data.pages[0].actions).toHaveLength(300)
          broken = true
          const failed = await begin()
          // Gecko's automation driver may leave an interrupted download pending. Neither
          // a pending download nor a failed one may be reported as a successfully saved file.
          const outcome =
            browserType === chromium
              ? await failed.failure()
              : await Promise.race([failed.failure(), new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 2_000))])
          expect(outcome).not.toBeNull()
          if (outcome === 'pending') await failed.cancel()
        } finally {
          await browser?.close()
          await running.stop()
        }
      },
      120_000,
    )
  }
})
