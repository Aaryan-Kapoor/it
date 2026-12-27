// The content service's tests, with no browser but in the last group: what a stranger, a
// script, or a confused client would send. The service is called as the door calls it, with
// each request, the port it came in on and the address it came from. The backend is stood in
// for by a key pair whose public half is served the way the backend serves it.

import { spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import * as fsp from 'node:fs/promises'
import http from 'node:http'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pipeline, Readable } from 'node:stream'
import { gunzipSync } from 'node:zlib'
import { LIMITS, UPLOAD } from '@it/protocol'
import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose'
import { type Browser, type BrowserType, chromium, firefox } from 'playwright'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { prepareStill } from '../../runtime/src/prepare'
import { type Asked, apartFromStyles, type ContentSettings, createLog, limit, createContent as openContent, pagePolicy, stillPolicy } from './content'

type Content = ReturnType<typeof openContent>
/** Every service a test opened, so that each is closed before the folder they keep their files in is removed. */
const opened: Content[] = []
/** Opens a service as the program does, and keeps it in the list of those to close at the end. */
function createContent(settings: ContentSettings): Content {
  const content = openContent(settings)
  opened.push(content)
  return content
}

// The service opens every file and makes every folder through this, so that a test can make
// the disk fail under it, or do something of its own at the moment one is opened or made
vi.mock('node:fs/promises', async () => {
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  return { ...real, default: real, open: vi.fn(real.open), mkdir: vi.fn(real.mkdir), statfs: vi.fn(real.statfs) }
})
// And gives a file a second name through this, so that a test can have a disk that does not
vi.mock('node:fs', async () => {
  const real = await vi.importActual<typeof import('node:fs')>('node:fs')
  return { ...real, default: real, linkSync: vi.fn(real.linkSync) }
})
/**
 * Holds the service up at the next folder it makes, and gives two things: a promise that the
 * service has got that far, and what lets it go on. So a test can do something else at that
 * very moment, between what the service has looked at and what it is about to write.
 */
async function atTheNextFolder(): Promise<{ reached: Promise<void>; goOn(): void }> {
  const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).mkdir
  let arrive!: () => void
  let goOn!: () => void
  const reached = new Promise<void>((resolve) => {
    arrive = resolve
  })
  const waiting = new Promise<void>((resolve) => {
    goOn = resolve
  })
  vi.mocked(fsp.mkdir).mockImplementationOnce((async (...given: Parameters<typeof real>) => {
    arrive()
    await waiting
    return real(...given)
  }) as typeof real)
  return { reached, goOn }
}

// The port the site would be on. Nothing listens on it or on the one after it: a request is
// handed to the service with the port it is said to have come in on.
const BASE = 27300
/** The port pages are shown from. */
const PAGES = BASE + 1
const SITE = `http://localhost:${BASE}`
/** What a page may do, word for word: a change to it is a change to what keeps pages apart. */
const SANDBOX = 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock'
/** The policy on an answer to a request sent to `localhost`. */
const POLICY = `${SANDBOX}; frame-ancestors ${SITE}`
/** What a still copy may load besides It's own script, word for word. */
const STILL_POLICY = [
  "default-src 'none'",
  `style-src 'self' http://localhost:${PAGES} 'unsafe-inline'`,
  `img-src 'self' http://localhost:${PAGES} data: blob:`,
  `font-src 'self' http://localhost:${PAGES} data: blob:`,
  `connect-src 'self' http://localhost:${PAGES} data: blob:`,
  "media-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')
/** What a test hands to a browser itself has to come as it is: the browser does not unpack it then. */
const asIs = (headers: Record<string, string>) => ({ ...headers, 'accept-encoding': 'identity' })
/** What a browser says it will take when it opens a document. */
const DOCUMENT = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }
const now = () => Math.floor(Date.now() / 1000)
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const MEDIA = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251))
const INDEX = '<!doctype html><html><head><title>Plan</title></head><body><h1>Private page</h1><script src="asset.js"></script></body></html>'
const USER = 'user1'
const PREFIX = `u/${USER}/page1/1/`
const SEED = { 'index.html': INDEX, 'asset.js': 'window.loaded = true', 'media.bin': MEDIA, 'docs/read me.txt': 'spaces are fine' }

let ISSUER = ''
let keys: http.Server
let root: string
let signer: { privateKey: CryptoKey; jwk: JWK }
let stranger: { privateKey: CryptoKey }
/** The service the tests of the moment are asking. */
let content: Content
/** Everything any service wrote down, a line each, and where in it the service of the moment began. */
const lines: string[] = []
let began = 0
/** Whatever any service printed by itself, which is nothing. */
const printed: string[] = []

/** A service with folders of its own, or with the folders of one that ran before. */
function make(over: Partial<ContentSettings> = {}): { content: Content; settings: ContentSettings } {
  const home = mkdtempSync(path.join(root, 'service-'))
  const settings = {
    dir: path.join(home, 'content'),
    data: path.join(home, 'content-data'),
    basePort: BASE,
    backendSite: ISSUER,
    // The backend's stand-in is asked as any program asks one
    fetch: (address: string, init: RequestInit) => fetch(address, init),
    // Everything a service writes down is kept, so that it can be read back
    say: (line: string) => void lines.push(line),
    ...over,
  }
  return { content: createContent(settings), settings }
}
/** Gives the tests of one group a service of their own, so that each group has its own showings and its own allowances. */
function ownService(seed = true): void {
  beforeAll(async () => {
    began = lines.length
    content = make().content
    if (seed) await seedFiles(PREFIX, SEED)
    // A busy Windows runner has needed more than the ten seconds a hook is given
  }, 60_000)
  afterAll(() => content.close())
}

interface Reply {
  status: number
  headers: Headers
  buf: Buffer
  text: string
  json: () => any
}
interface Init {
  method?: string
  headers?: Record<string, string>
  body?: Buffer | string
  /** Sent without saying how long it is. */
  chunked?: boolean
  /** The host name the request is sent to, the port it comes in on, and the address it comes from. */
  host?: string
  port?: number
  address?: string
  on?: Content
}
function request(port: number, p: string, init: Init): Request {
  const headers = new Headers(init.headers)
  const body = init.body === undefined ? undefined : Buffer.from(init.body)
  if (body && !init.chunked && !headers.has('content-length')) headers.set('content-length', String(body.length))
  return new Request(`http://${init.host ?? 'localhost'}:${port}${p}`, {
    method: init.method ?? 'GET',
    headers,
    ...(body ? { body: init.chunked ? new Blob([body]).stream() : body, duplex: 'half' } : {}),
  } as RequestInit)
}
async function reply(response: Response): Promise<Reply> {
  const buf = Buffer.from(await response.arrayBuffer())
  return {
    status: response.status,
    headers: response.headers,
    buf,
    text: buf.toString(),
    json: () => JSON.parse(buf.toString()),
  }
}
/** A request that came in on the pages' port. */
const show = async (p: string, init: Init = {}) => {
  const port = init.port ?? PAGES
  return reply(await (init.on ?? content).showing(request(port, p, init), { port, address: init.address ?? '127.0.0.1' }))
}
/** A request that came in on the site's port, handed on as the door hands it on: uploads and the backend's messages, and nothing else. */
async function door(p: string, init: Init = {}): Promise<Reply> {
  const asked: Asked = { port: BASE, address: init.address ?? '127.0.0.1' }
  const service = init.on ?? content
  const part = p.startsWith('/control/') ? service.control : p.startsWith('/download/') ? service.download : service.upload
  return reply(await part(request(BASE, p, init), asked))
}
const newMount = () => randomBytes(16).toString('hex')

/** Signs as the backend would. */
function sign(
  audience: string,
  subject: string,
  claims: Record<string, unknown>,
  opts: { seconds?: number; key?: CryptoKey; iat?: number; issuer?: string; noJti?: boolean } = {},
) {
  const iat = opts.iat ?? now()
  let jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
    .setIssuer(opts.issuer ?? ISSUER)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt(iat)
    .setExpirationTime(iat + (opts.seconds ?? 60))
  if (!opts.noJti) jwt = jwt.setJti(randomUUID())
  return jwt.sign(opts.key ?? signer.privateKey)
}
/** The ticket for a mount. */
const ticket = (mount: string, over: Record<string, unknown> = {}, opts: Parameters<typeof sign>[3] = {}) =>
  sign('it-content', mount, { m: mount, a: 'page1', s: 'plan', v: '1', u: USER, d: 'display1', e: 0, p: PREFIX, ...over }, opts)
/** What the site's frame does with a ticket: it asks for the address the ticket is the last part of. */
const redeem = async (t: string | Promise<string>, init: Init = {}) => show(`/open/${await t}`, init)
/** Where an answer sends whoever asked. */
const sentTo = (r: Reply) => r.headers.get('location') ?? ''
/** A showing that has been opened: its mount, its token, and the path everything of it is under. */
interface Opened {
  m: string
  token: string
  at: string
}
async function open(over: Record<string, unknown> = {}, init: Init = {}): Promise<Opened> {
  const m = newMount()
  const r = await redeem(ticket(m, over), init)
  const token = /^\/s\/([^/]+)\/v\/[0-9]+\/index\.html$/.exec(sentTo(r))?.[1]
  if (r.status !== 303 || !token) throw new Error(`could not open a showing: ${r.status}`)
  return { m, token, at: `/s/${token}` }
}
/** A message from the backend: signed for that operation and for that exact body. */
const control = async (op: string, body: unknown, token?: string, init: Init = {}) => {
  const text = JSON.stringify(body)
  return door(`/control/${op}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token ?? (await sign('it-control', op, { h: sha256(text) }))}` },
    body: text,
    ...init,
  })
}
const entry = (path: string, data: Buffer | string) => ({ path, size: Buffer.from(data).length, sha256: sha256(Buffer.from(data)) })
/** Declares a version's files, as the backend does before it gives out a grant. */
const stage = (prefix: string, files: { path: string; size: number; sha256: string }[]) => control('stage', { prefix, files })
const grantFor = (prefix: string) => sign('it-upload', prefix, { p: prefix }, { seconds: 900 })
async function upload(file: string, data: Buffer | string, over: { grant?: string; sha?: string; prefix?: string; length?: string | null; on?: Content } = {}) {
  const prefix = over.prefix ?? PREFIX
  const headers: Record<string, string> = {
    authorization: `Bearer ${over.grant ?? (await grantFor(prefix))}`,
    'x-it-sha256': over.sha ?? sha256(Buffer.from(data)),
  }
  if (over.length !== undefined && over.length !== null) headers['content-length'] = over.length
  return door(`/upload/${file}`, { method: 'PUT', headers, body: data, on: over.on, ...(over.length === null ? { chunked: true } : {}) })
}
const inAddress = (file: string) => encodeURIComponent(file).replace(/%2F/g, '/')
/** Declares and uploads in one go, for tests that only need files to be there. */
async function seedFiles(prefix: string, files: Record<string, Buffer | string>, on?: Content) {
  const staged = await control(
    'stage',
    {
      prefix,
      files: Object.entries(files).map(([path, data]) => entry(path, data)),
    },
    undefined,
    { on },
  )
  if (staged.status !== 200) throw new Error(`could not declare ${prefix}: ${staged.status}`)
  for (const [path, data] of Object.entries(files)) {
    const r = await upload(inAddress(path), data, { prefix, on })
    if (r.status !== 200) throw new Error(`could not seed ${path}: ${r.status}`)
  }
}

/** The events written down since the service of the moment began: its own lines, which are JSON with a name. */
function written(): Record<string, any>[] {
  const events: Record<string, any>[] = []
  for (const line of lines.slice(began)) {
    if (!line.startsWith('{"event":')) continue
    events.push(JSON.parse(line))
  }
  return events
}
const wrote = (match: (e: Record<string, any>) => boolean) => written().find(match)
/** Every file under a folder, by its path from that folder. */
const filesUnder = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(path.join(dir, e.name)).map((f) => `${e.name}/${f}`) : [e.name]))
    : []

/**
 * Whether whoever runs the tests may make a link at all. Windows lets only some users, and a
 * test that has to make one to show what is done about it has nothing to show where none can
 * be made: it is left out there, with a line that says so, and no product code is at fault for that.
 */
const canLink = (() => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'it-link-'))
  try {
    symlinkSync(dir, path.join(dir, 'link'), 'dir')
    return true
  } catch {
    return false
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})()
if (!canLink)
  console.log(
    '  skip  the tests of a link in the content folder: whoever runs the tests may not make a link on this system, so there is none to show them with',
  )

/** What is arriving at the services that have the folder open: what is in their folders under `tmp` beside the note that says whose each folder is. */
const arrivingUnder = (tmp: string): string[] => filesUnder(tmp).filter((file) => !/^[^/]+\/holder$/.test(file))

/** A clock the test moves by hand, which everything the service reads the time from follows. */
const clock = {
  start: () => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }),
  pass: (seconds: number) => void vi.setSystemTime(Date.now() + seconds * 1000),
}
afterEach(() => void vi.useRealTimers())

/**
 * What every answer from the pages' port must carry, whatever it is an answer to: the sandbox,
 * with nothing in it that would give a page the origin of its address or let it move the tab it
 * is shown in, and with the windows it opens let out as ordinary tabs; no cookie; and what lets
 * a sandboxed page read and embed its own files.
 */
function expectConfined(kind: string, r: { headers: Headers }, policy = POLICY): void {
  const said = r.headers.get('content-security-policy') ?? ''
  expect([kind, said]).toEqual([kind, policy])
  expect([kind, said.startsWith(`${SANDBOX};`)]).toEqual([kind, true])
  for (const word of ['allow-same-origin', 'allow-top-navigation']) expect([kind, word, said.includes(word)]).toEqual([kind, word, false])
  expect([kind, said.split(';')[0]!.split(' ').includes('allow-popups-to-escape-sandbox')]).toEqual([kind, true])
  expect([kind, r.headers.getSetCookie(), r.headers.has('set-cookie')]).toEqual([kind, [], false])
  expect([
    kind,
    r.headers.get('x-content-type-options'),
    r.headers.get('referrer-policy'),
    r.headers.get('cross-origin-resource-policy'),
    r.headers.get('access-control-allow-origin'),
  ]).toEqual([kind, 'nosniff', 'no-referrer', 'cross-origin', '*'])
}

beforeAll(async () => {
  // The service says what it writes down to whoever made it, and nothing to the program's own output
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...said: unknown[]) => void printed.push(String(said[0])))
  const pair = await generateKeyPair('ES256', { extractable: true })
  signer = { privateKey: pair.privateKey as CryptoKey, jwk: { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'ES256', use: 'sig' } }
  stranger = { privateKey: (await generateKeyPair('ES256')).privateKey as CryptoKey }
  keys = http
    .createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(req.url === '/.well-known/jwks.json' ? JSON.stringify({ keys: [signer.jwk] }) : '{}')
    })
    .listen(0, '127.0.0.1')
  await new Promise((resolve) => keys.once('listening', resolve))
  ISSUER = `http://127.0.0.1:${(keys.address() as net.AddressInfo).port}`
  root = mkdtempSync(path.join(os.tmpdir(), 'it-content-test-'))
})

afterAll(async () => {
  keys?.close()
  // Windows removes no file that a program still holds open, and a service holds its records
  // open until it is closed. A group whose own hooks stopped early, as when one of them ran out
  // of time, may have left its service open, so every service is closed here, whether or not
  // it was closed already. Windows may still hold a file for a moment after it is let go, so
  // the folder is removed with a few tries.
  for (const content of opened) await content.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  vi.restoreAllMocks()
}, 60_000)

describe('tickets', () => {
  ownService()

  test('a good ticket opens a showing: whoever asked is sent on to the page under a token nobody can guess, and no cookie is set', async () => {
    const m = newMount()
    const t = await ticket(m)
    const r = await redeem(t)
    expect([r.status, r.buf.length]).toEqual([303, 0])
    expect(sentTo(r)).toMatch(/^\/s\/[A-Za-z0-9_-]{43}\/v\/1\/index\.html$/)
    expect(r.headers.getSetCookie()).toEqual([])
    // The token is made here, of 32 random bytes, and is nothing the ticket held
    const token = sentTo(r).split('/')[2]!
    expect(Buffer.from(token, 'base64url').length).toBe(32)
    expect(t.includes(token) || token.includes(m)).toBe(false)
    // Another showing of the same page, on the same display, is under another
    expect((await open()).token).not.toBe(token)
    expect((await show(sentTo(r), { headers: DOCUMENT })).text).toContain('<h1>Private page</h1>')
  })

  test('a ticket that ran out a moment ago is spent by nobody, though two clocks may differ by that much', async () => {
    began = lines.length
    // Its signature is still taken, since the clock that made it may be a few seconds behind this one
    const late = ticket(newMount(), {}, { iat: now() - 62 })
    const r = await redeem(late)
    expect([r.status, r.buf.length, sentTo(r)]).toEqual([401, 0, ''])
    expect(wrote((e) => e.event === 'ticket.refused' && e.reason === 'expired')).toMatchObject({ u: USER, d: 'display1' })
    // One with a few seconds left is spent as ever
    expect((await redeem(ticket(newMount(), {}, { iat: now() - 55 }))).status).toBe(303)
  })

  test('tickets that are not exactly right are refused', async () => {
    const m = newMount()
    const refused = async (t: Promise<string>) => {
      const r = await redeem(t)
      expect([r.status, r.buf.length, sentTo(r)]).toEqual([401, 0, ''])
    }
    await refused(ticket(m, {}, { key: stranger.privateKey }))
    await refused(ticket(m, {}, { issuer: 'https://someone-else.example' }))
    await refused(ticket(m, {}, { iat: now() - 120 }))
    await refused(ticket(m, {}, { seconds: 3600 }))
    await refused(ticket(m, {}, { noJti: true }))
    await refused(ticket(m, { m: newMount() }))
    await refused(ticket('not-a-mount'))
    await refused(ticket(m, { p: 'elsewhere/' }))
    await refused(ticket(m, { v: 'latest' }))
    await refused(ticket(m, { e: -1 }))
    await refused(ticket(m, { u: undefined }))
    await refused(sign('it-upload', m, { m, a: 'page1', s: 'plan', v: '1', u: USER, d: 'display1', e: 0, p: PREFIX }))
    await refused(sign('it-control', m, { m, a: 'page1', s: 'plan', v: '1', u: USER, d: 'display1', e: 0, p: PREFIX }))
    // Signed by the backend's own key, and saying that it was signed in another way than the one it signs in, or that there is more to know of
    const [head, body] = (await ticket(m)).split('.') as [string, string]
    for (const more of [{ alg: 'none' }, { alg: 'HS256' }, { alg: 'RS256' }, { alg: 'ES384' }, { crit: ['exp'], exp: 1 }]) {
      const said = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(head, 'base64url').toString()), ...more })).toString('base64url')}.${body}`
      const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer.privateKey, Buffer.from(said))
      await refused(Promise.resolve(`${said}.${Buffer.from(signed).toString('base64url')}`))
    }
    await refused(Promise.resolve('not.a.ticket'))
    await refused(Promise.resolve('nonsense'))
    // Nothing large is looked at, whatever it claims to hold
    await refused(ticket(m, { padding: 'x'.repeat(4000) }))
    // And a ticket is the last part of the address, with nothing after it
    for (const p of ['/open', '/open/', `/open/${await ticket(m)}/more`]) expect([p.slice(0, 7), (await show(p)).status]).toEqual([p.slice(0, 7), 404])
  })

  test('a ticket, a grant and a message that go 2,000 deep are refused, and the service goes on: whoever sends them could end it otherwise', async () => {
    // As much as is taken in an address
    const deep = (n: number) => `${Buffer.from(`{"a":${'['.repeat(n)}`).toString('base64url')}.a.b`
    const { at } = await open()
    expect((await redeem(deep(2000))).status).toBe(401)
    expect((await upload('a.txt', 'a', { grant: deep(2000) })).status).toBe(401)
    expect((await control('stage', {}, deep(2000))).status).toBe(401)
    expect((await show(`${at}/v/1/index.html`)).status).toBe(200)
  })

  test('a page whose files are as many folders deep as may be is stored and deleted', async () => {
    const [prefix, file] = [`u/${USER}/deep/1/`, `${'a/'.repeat(149)}b`]
    await seedFiles(prefix, { [file]: 'deep' })
    const gone = await control('delete', { prefix })
    expect([gone.status, JSON.parse(gone.text)]).toMatchObject([200, { more: false }])
    expect(existsSync(path.join(root, 'content', prefix))).toBe(false)
  })

  test('a ticket is spent only by the request a frame makes: asking in any other way leaves it good', async () => {
    const t = await ticket(newMount())
    expect((await show(`/open/${t}`, { method: 'HEAD' })).status).toBe(404)
    expect((await show(`/open/${t}`, { method: 'OPTIONS' })).status).toBe(404)
    expect((await show(`/open/${t}`, { method: 'POST', body: '{}' })).status).toBe(405)
    expect((await redeem(t)).status).toBe(303)
  })

  test('a ticket works once, even with fifty attempts at the same instant', async () => {
    const t = await ticket(newMount())
    const first = await redeem(t)
    const second = await redeem(t)
    expect([first.status, second.status]).toEqual([303, 401])
    // From fifty addresses at once
    const raced = await ticket(newMount())
    const race = await Promise.all(Array.from({ length: 50 }, (_, i) => redeem(raced, { address: `10.0.0.${i}` })))
    expect(race.filter((r) => r.status === 303).length).toBe(1)
    expect(race.filter((r) => r.status === 401).length).toBe(49)
  })

  test('a ticket works once when two services share the same records and both are asked at the same instant', async () => {
    // As when one is starting while the one before it has not yet stopped
    const one = make()
    const two = createContent(one.settings)
    try {
      await seedFiles(PREFIX, SEED, one.content)
      const t = await ticket(newMount())
      const race = await Promise.all(
        Array.from({ length: 40 }, (_, i) => ({ on: i % 2 ? one.content : two, i })).map(({ on, i }) => redeem(t, { on, address: `10.0.1.${i}` })),
      )
      expect([race.filter((r) => r.status === 303).length, race.filter((r) => r.status === 401).length]).toEqual([1, 39])
      // The showing is the one's that opened it, and the other knows nothing of it
      const keep = `${sentTo(race.find((r) => r.status === 303)!).split('/v/')[0]}/__it/keep`
      const answers = [(await show(keep, { on: one.content })).status, (await show(keep, { on: two })).status]
      expect(answers.sort()).toEqual([204, 401])
    } finally {
      await one.content.close()
      await two.close()
    }
  })

  test('a ticket that was spent stays spent when the service starts again, and the showing it opened is over', async () => {
    const first = make()
    const t = await ticket(newMount())
    const opened = await redeem(t, { on: first.content })
    expect(opened.status).toBe(303)
    const keep = `${sentTo(opened).split('/v/')[0]}/__it/keep`
    expect((await show(keep, { on: first.content })).status).toBe(204)
    await first.content.close()
    // The same folders, and nothing kept in between but what is in them
    const again = createContent(first.settings)
    try {
      expect((await redeem(t, { on: again })).status).toBe(401)
      // A showing is remembered only while the service runs: its page is told so, and the site shows it again
      expect((await show(keep, { on: again })).status).toBe(401)
      expect((await redeem(ticket(newMount()), { on: again })).status).toBe(303)
    } finally {
      await again.close()
    }
  })
})

describe('showings', () => {
  ownService()
  const OTHER = `u/${USER}/page2/1/`
  beforeAll(() => seedFiles(OTHER, { 'index.html': '<h1>Another page</h1>', 'secret.txt': 'ANOTHER_PAGE_SECRET' }))
  const other = () => open({ p: OTHER, a: 'page2', s: 'another' })

  test('a showing’s files are served under its token and nowhere else', async () => {
    const { token, at } = await open()
    expect((await show(`${at}/v/1/asset.js`)).text).toBe('window.loaded = true')
    for (const p of ['/v/1/asset.js', '/asset.js', `/${token}/v/1/asset.js`, `/v/1/asset.js?token=${token}`])
      expect([p.replace(token, 'token'), (await show(p)).status]).toEqual([p.replace(token, 'token'), 404])
    // A token that is not one of this service's, or is not a token at all
    const unknown = randomBytes(32).toString('base64url')
    for (const wrong of [unknown, token.slice(0, 42), `${token}A`, token.toUpperCase(), `${token.slice(0, 42)}.`, 'x', 'v']) {
      const r = await show(`/s/${wrong}/v/1/asset.js`)
      expect([wrong === unknown ? 'unknown' : wrong.replace(token, 'token'), r.status, r.buf.length]).toEqual([
        wrong === unknown ? 'unknown' : wrong.replace(token, 'token'),
        401,
        0,
      ])
    }
    // Under the token, only a file of the page or the address that keeps the showing
    for (const p of ['', '/', '/v/1', '/v/1/', '/v/latest/asset.js', '/asset.js', '/__it/keep/x', '/__it/runtime.js', '/open/x'])
      expect([p, (await show(`${at}${p}`)).status]).toEqual([p, 404])
  })

  test('the token is all that is asked: no cookie and nothing a request says of where it came from changes an answer', async () => {
    const { at } = await open()
    const said: Record<string, string>[] = [
      {},
      { cookie: 'it_session=anything; it_view=anything' },
      // As many cookies as a browser will hold for a host, of any names, as long as a request's headers may be
      { cookie: Array.from({ length: 180 }, (_, i) => `c${i}=${'x'.repeat(340)}`).join('; ') },
      { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' },
      { 'sec-fetch-site': 'same-site', 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'no-cors' },
      { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'serviceworker' },
      { origin: 'null' },
      { origin: 'http://evil.example', referer: 'http://evil.example/page' },
      { origin: SITE, referer: `${SITE}/p/plan` },
      { authorization: 'Bearer anything' },
    ]
    for (const headers of said) {
      const named = JSON.stringify(headers).slice(0, 120)
      expect([named, (await show(`${at}/v/1/asset.js`, { headers })).text]).toEqual([named, 'window.loaded = true'])
      expect([named, (await show(`${at}/__it/keep`, { headers })).status]).toEqual([named, 204])
      // And none of it stands in for a token
      const without = await show('/v/1/asset.js', { headers })
      expect([named, without.status, without.buf.length]).toEqual([named, 404, 0])
      expect([named, (await show(`/s/${randomBytes(32).toString('base64url')}/v/1/asset.js`, { headers })).status]).toEqual([named, 401])
    }
  })

  test('a link in a page to a file it has not got leads to a word that says so, with the way back to the page, and what is no document is answered with nothing', async () => {
    const { at } = await open()
    const gone = await show(`${at}/v/1/%3Cb%3Egone.html`, { headers: DOCUMENT })
    expect([gone.status, gone.headers.get('content-type')]).toEqual([404, 'text/html; charset=utf-8'])
    expect(gone.text).toContain('This page has no such file.')
    expect(gone.text).toContain(`<a href="${at}/v/1/index.html">Back to the page</a>`)
    // Nothing of the address that was asked for is in it, and it is held to what the page is held to
    expect(gone.text).not.toMatch(/gone\.html|<b>|<script/)
    const page = await show(`${at}/v/1/index.html`, { headers: DOCUMENT })
    expect(gone.headers.get('content-security-policy')).toBe(page.headers.get('content-security-policy'))
    expect((await show(`${at}/v/1/gone.html`)).buf.length).toBe(0)
  })

  test('a token is good for the page and the version its ticket named, and for no other', async () => {
    const mine = await open()
    const theirs = await other()
    expect((await show(`${theirs.at}/v/1/secret.txt`)).text).toBe('ANOTHER_PAGE_SECRET')
    // The other page's file is not among this showing's, by any path that might be thought to lead to it
    for (const p of ['/v/1/secret.txt', '/v/1/..%2F..%2Fpage2%2F1%2Fsecret.txt', '/v/1/%2e%2e/%2e%2e/page2/1/secret.txt', `/v/1/${OTHER}secret.txt`]) {
      const r = await show(`${mine.at}${p}`)
      expect([p, r.status, r.buf.length]).toEqual([p, 404, 0])
    }
    // A showing is of one version
    expect((await show(`${mine.at}/v/2/index.html`)).status).toBe(404)
    expect((await show(`${mine.at}/v/01/index.html`)).status).toBe(404)
    expect((await show(`${mine.at}/v/1/index.html`)).status).toBe(200)
  })

  test('a showing left open is ended by none of the showings that follow it, and reads none of their files', async () => {
    const first = await open()
    const own = async () => [(await show(`${first.at}/v/1/asset.js`)).status, (await show(`${first.at}/__it/keep`)).status]
    expect(await own()).toEqual([200, 204])
    // Forty more, of another page, each with a token of its own
    const later: Opened[] = []
    for (let i = 0; i < 40; i++) later.push(await other())
    expect(new Set([first.token, ...later.map((s) => s.token)]).size).toBe(41)
    expect(await own()).toEqual([200, 204])
    // What is still running in the first showing's document asks under the only token it holds
    const reached = await show(`${first.at}/v/1/secret.txt`)
    expect([reached.status, reached.buf.length]).toEqual([404, 0])
    // And every one of the forty is still open, the earliest of them included
    for (const s of later) expect((await show(`${s.at}/v/1/secret.txt`)).text).toBe('ANOTHER_PAGE_SECRET')
  })

  test('a ticket made earlier and traded later opens a showing of its own, and ends no other', async () => {
    const delayed = await ticket(newMount())
    const newer = await open()
    const older = await redeem(delayed)
    expect(older.status).toBe(303)
    expect((await show(`${newer.at}/__it/keep`)).status).toBe(204)
    expect((await show(`${newer.at}/v/1/asset.js`)).status).toBe(200)
    expect((await show(sentTo(older))).status).toBe(200)
  })

  test('a showing ends when nothing has asked under it for ten minutes, and asking keeps it', async () => {
    clock.start()
    const kept = await open()
    const idle = await open()
    for (let minutes = 0; minutes < 30; minutes += 3) {
      clock.pass(180)
      expect((await show(`${kept.at}/__it/keep`)).status).toBe(204)
    }
    expect((await show(`${kept.at}/v/1/asset.js`)).status).toBe(200)
    const over = await show(`${idle.at}/v/1/asset.js`)
    expect([over.status, over.buf.length]).toEqual([401, 0])
    expect((await show(`${idle.at}/__it/keep`)).status).toBe(401)
    // A request for a file keeps it as well as the script's own asking does
    clock.pass(599)
    expect((await show(`${kept.at}/v/1/asset.js`)).status).toBe(200)
    clock.pass(599)
    expect((await show(`${kept.at}/__it/keep`)).status).toBe(204)
    clock.pass(600)
    expect((await show(`${kept.at}/__it/keep`)).status).toBe(401)
    // What has ended does not come back by being asked for again
    expect((await show(`${kept.at}/__it/keep`)).status).toBe(401)
  })

  test('a showing ends when it is a day old, however often it was asked under', async () => {
    clock.start()
    const { at } = await open()
    for (let minutes = 5; minutes < 24 * 60; minutes += 5) {
      clock.pass(300)
      const r = await show(`${at}/__it/keep`)
      if (r.status !== 204) throw new Error(`ended after ${minutes} minutes`)
    }
    clock.pass(300)
    expect((await show(`${at}/__it/keep`)).status).toBe(401)
    expect((await show(`${at}/v/1/asset.js`)).status).toBe(401)
  })

  test('the site’s address is worked out for each request, from the host name it was sent to and the site’s port', async () => {
    const { at, token } = await open()
    // A page is told the site's own address. A policy cannot name an IPv6 address, or a name
    // with an underscore in it, so for those it names every host under as much of the name's
    // ending as it can say, on the site's port, and any host where it can say none of it
    for (const [host, site, framedBy = site] of [
      ['localhost', `http://localhost:${BASE}`],
      ['192.168.1.20', `http://192.168.1.20:${BASE}`],
      ['Kitchen-PC.local', `http://kitchen-pc.local:${BASE}`],
      ['[::1]', `http://[::1]:${BASE}`, `http://*:${BASE}`],
      ['[0:0:0:0:0:0:0:1]', `http://[::1]:${BASE}`, `http://*:${BASE}`],
      ['[FD00::12:34]', `http://[fd00::12:34]:${BASE}`, `http://*:${BASE}`],
      ['Living_Room', `http://living_room:${BASE}`, `http://*:${BASE}`],
      ['living_room.local', `http://living_room.local:${BASE}`, `http://*.local:${BASE}`],
      ['It_Review.localhost', `http://it_review.localhost:${BASE}`, `http://*.localhost:${BASE}`],
      ['my_tv.kitchen.home.arpa', `http://my_tv.kitchen.home.arpa:${BASE}`, `http://*.kitchen.home.arpa:${BASE}`],
      ['tv.living_room.local', `http://tv.living_room.local:${BASE}`, `http://*.local:${BASE}`],
      ['tv.living_room', `http://tv.living_room:${BASE}`, `http://*:${BASE}`],
    ] as const) {
      const page = await show(`${at}/v/1/index.html`, { host, headers: DOCUMENT })
      expectConfined(host, page, `${SANDBOX}; frame-ancestors ${framedBy}`)
      expect(page.text).toContain(`window.__IT__={"app":"${site}","id":"plan","version":1,"keep":"/s/${token}/__it/keep"}`)
      expectConfined(host, await show('/nothing', { host }), `${SANDBOX}; frame-ancestors ${framedBy}`)
    }
    // The name a browser sent in its Host header is the one that counts, whatever the request was handed on as
    const handedOn = await show(`${at}/v/1/index.html`, { host: '127.0.0.1', headers: { ...DOCUMENT, host: `screen.home:${PAGES}` } })
    expect(handedOn.text).toContain(`"app":"http://screen.home:${BASE}"`)
    // What is no host name is written nowhere: nothing is served, and nothing may frame the answer
    for (const host of ["x'; script-src *", 'a b', '"', '<script>', 'x/y', '', '[', '-x-', 'a'.repeat(300)]) {
      const r = await show(`${at}/v/1/index.html`, { headers: { ...DOCUMENT, host } })
      expect([host, r.status, r.buf.length]).toEqual([host, 404, 0])
      expectConfined(host, r, `${SANDBOX}; frame-ancestors 'none'`)
    }
  })

  test('the policy is the same words for whoever works it out, and names the site only by a host name', () => {
    expect(pagePolicy(BASE, `localhost:${PAGES}`)).toBe(POLICY)
    expect(pagePolicy(BASE, 'localhost')).toBe(POLICY)
    expect(pagePolicy(BASE, `LOCALHOST:${PAGES}`)).toBe(POLICY)
    expect(pagePolicy(4700, '[fe80::1]:4701')).toBe(`${SANDBOX}; frame-ancestors http://*:4700`)
    // Over https the site is where Tailscale takes https for the door's port, two above it
    expect(pagePolicy(4700, '[::1]:4703', true)).toBe(`${SANDBOX}; frame-ancestors https://*:4702`)
    // A site on the port a browser leaves out is named without it
    expect(pagePolicy(80, 'localhost:81')).toBe(`${SANDBOX}; frame-ancestors http://localhost`)
    expect(pagePolicy(80, '[::1]:81')).toBe(`${SANDBOX}; frame-ancestors http://*`)
    expect(pagePolicy(4700, 'my_pc.local:4701')).toBe(`${SANDBOX}; frame-ancestors http://*.local:4700`)
    expect(pagePolicy(4700, 'my_pc:4701')).toBe(`${SANDBOX}; frame-ancestors http://*:4700`)
    expect(pagePolicy(80, 'my_pc.den.local:81')).toBe(`${SANDBOX}; frame-ancestors http://*.den.local`)
    expect(pagePolicy(4700, 'my_pc.local:4703', true)).toBe(`${SANDBOX}; frame-ancestors https://*.local:4702`)
    expect(pagePolicy(BASE, `localhost:${PAGES + 2}`, true)).toBe(`${SANDBOX}; frame-ancestors https://localhost:${BASE + 2}`)
    for (const host of [null, '', 'a b', "x'; sandbox allow-same-origin", 'x; frame-ancestors *', '*', 'http://x', 'a'.repeat(300)])
      expect([host, pagePolicy(BASE, host)]).toEqual([host, `${SANDBOX}; frame-ancestors 'none'`])
  })

  test('only the port after the site’s is the pages’', async () => {
    const { at } = await open()
    expect((await show(`${at}/v/1/asset.js`)).status).toBe(200)
    for (const port of [BASE, PAGES + 1, BASE + 32, BASE - 1, 0, 80]) {
      const r = await show(`${at}/v/1/asset.js`, { port })
      expect([port, r.status, r.buf.length]).toEqual([port, 404, 0])
      expect([port, (await redeem(ticket(newMount()), { port })).status]).toEqual([port, 404])
    }
  })
})

describe('a showing moved on to a newer version', () => {
  ownService()
  const NEXT = `u/${USER}/page1/2/`
  const THIRD = `u/${USER}/page1/3/`
  const styled = (look: string, more = '') =>
    INDEX.replace('</head>', `<style>${look}</style><style media="print">p { margin: 0 }</style></head>`).replace('</h1>', `</h1>${more}`)
  /** The versions of a page whose document has styles: each is opened as the version shown, and moved on to the next. */
  const LOOKS = `u/${USER}/looks/`
  beforeAll(async () => {
    await seedFiles(NEXT, { 'index.html': INDEX, 'asset.js': 'window.loaded = 2', 'style.css': 'h1 { color: green }' })
    await seedFiles(THIRD, { 'index.html': INDEX, 'style.css': 'h1 { color: blue }' })
    await seedFiles(`u/${USER}/page2/2/`, { 'index.html': '<h1>Another page, again</h1>' })
    await seedFiles(`${LOOKS}1/`, { 'index.html': styled('h1 { color: red }'), 'sub/more.html': '<style>a{}</style><p>more</p>', 'notes.txt': 'one' })
    await seedFiles(`${LOOKS}2/`, {
      'index.html': styled('h1 { color: green }\r\nh2 { color: red }'),
      'sub/more.html': '<style>b{}</style><p>more</p>',
      'notes.txt': 'two',
    })
  })
  /** What the backend asks to have an open showing moved on, and what it is answered. */
  const ask = (s: Opened, over: Record<string, unknown> = {}) => ({
    mount: s.m,
    userId: USER,
    displayId: 'display1',
    epoch: 0,
    from: PREFIX,
    prefix: NEXT,
    ...over,
  })
  const onward = async (s: Opened, over: Record<string, unknown> = {}) => {
    const r = await control('advance', ask(s, over))
    return { status: r.status, said: r.status === 200 ? (JSON.parse(r.text) as { moved: boolean; styles?: [string, string][]; why?: string }) : null }
  }
  const asDocument = { headers: { accept: 'text/html,application/xhtml+xml' } }
  /** Which version a showing is of, by what its addresses give. */
  const versionOf = async (s: Opened) => /"version":(\d+)/.exec((await show(`${s.at}/v/1/index.html`, asDocument)).text)?.[1]
  /** A showing of a page with styles, and what is answered when it is to be moved on to a second version with `document` as its file. */
  const restyle = async (document: string | Buffer, h = 'index.html', first: string | Buffer = styled('h1 { color: red }')) => {
    const n = randomBytes(4).readUInt32BE()
    const [from, to] = [`u/${USER}/looks${n}/1/`, `u/${USER}/looks${n}/2/`]
    await seedFiles(from, { 'index.html': first })
    await seedFiles(to, { 'index.html': document })
    const s = await open({ a: `looks${n}`, p: from })
    return { s, ...(await onward(s, { from, prefix: to, h })) }
  }

  test('the backend has the showing moved on: the addresses it was opened under give the new version’s files', async () => {
    const s = await open()
    const moved = await onward(s)
    // No document of the page differs, the backend says: there are no styles to answer with
    expect(moved).toEqual({ status: 200, said: { moved: true, styles: [] } })
    expect((await show(`${s.at}/v/1/style.css`)).text).toBe('h1 { color: green }')
    expect((await show(`${s.at}/v/2/style.css`)).text).toBe('h1 { color: green }')
    expect((await show(`${s.at}/v/1/media.bin`)).status).toBe(404)
    // A document opened under it now is the new version's, and is told so
    expect(await versionOf(s)).toBe('2')
    expect((await show(`${s.at}/__it/keep`)).status).toBe(204)
    // Asked again, as when an answer was lost, it is moved no further: it is not of the version it is to be moved on from
    expect((await onward(s)).said).toEqual({ moved: false, why: 'of_another_version' })
    // And on again, from the version it is of now
    expect((await onward(s, { from: NEXT, prefix: THIRD })).said).toEqual({ moved: true, styles: [] })
    expect((await show(`${s.at}/v/1/style.css`)).text).toBe('h1 { color: blue }')
    expect((await show(`${s.at}/v/2/style.css`)).text).toBe('h1 { color: blue }')
    expect((await show(`${s.at}/v/4/style.css`)).status).toBe(404)
    expect(wrote((e) => e.event === 'showing.advanced' && e.mount === s.m && e.to === '2')).toMatchObject({ u: USER, d: 'display1', from: '1' })
  })

  test('where a document of the page differs, it is compared here, and the answer is the styles that differ, as a browser reads them', async () => {
    const s = await open({ a: 'looks', p: `${LOOKS}1/` })
    const moved = await onward(s, { from: `${LOOKS}1/`, prefix: `${LOOKS}2/`, h: 'index.html' })
    expect(moved.said).toEqual({ moved: true, styles: [['h1 { color: red }', 'h1 { color: green }\nh2 { color: red }']] })
    expect(await versionOf(s)).toBe('2')
    // A document in a folder of the page, the same
    const deep = await open({ a: 'looks', p: `${LOOKS}1/` })
    expect((await onward(deep, { from: `${LOOKS}1/`, prefix: `${LOOKS}2/`, h: 'sub/more.html' })).said).toEqual({ moved: true, styles: [['a{}', 'b{}']] })
  })

  test('nothing is moved where anything but the words of its styles differs', async () => {
    const more: [string, string | Buffer][] = [
      ['a word of the page', styled('h1 { color: red }').replace('Private page', 'Public page')],
      ['an element more', styled('h1 { color: red }', '<p>More</p>')],
      ['a script', styled('h1 { color: green }').replace('asset.js', 'other.js')],
      ['what a `<style>` is for', styled('h1 { color: red }').replace('media="print"', 'media="screen"')],
      ['a `<style>` more', styled('h1 { color: red }').replace('</head>', '<style>b { }</style></head>')],
      ['a `<style>` with something in it that could begin an element', styled('h1 { color: red } </style><script>x()</script><style>')],
      ['a `<style>` that is not ended', styled('h1 { color: red }').replace('</style></head>', '</head>')],
      ['what is not written as UTF-8', Buffer.concat([Buffer.from(styled('h1 { color: green }')), Buffer.from([0xff, 0xfe])])],
    ]
    for (const [what, document] of more) {
      const { s, said } = await restyle(document)
      expect([what, said]).toEqual([what, { moved: false, why: 'more_than_styles' }])
      expect(await versionOf(s)).toBe('1')
    }
    expect(wrote((e) => e.event === 'advance.refused' && e.reason === 'more_than_styles')).toBeTruthy()
    // Styles that only look alike inside a script are a script that differs
    const inScript = (css: string) => `<h1>x</h1><script>document.write("<style>" + '${css}' + "</style>")</script>`
    expect((await restyle(inScript('b { }'), 'index.html', inScript('a { }'))).said?.moved).toBe(false)
    // An element written into a drawing, whose attribute only looks like the end of a title and a style after it
    const inDrawing = (does: string) => `<svg><title><img src=x onerror="/*</title><style>*/${does}/*</style>*/"></svg>`
    expect((await restyle(inDrawing('steal()'), 'index.html', inDrawing('void 0'))).said?.moved).toBe(false)
    // A document the new version does not have
    expect((await restyle(styled('h1 { color: green }'), 'gone.html')).said?.moved).toBe(false)
    // One that is no document, or is named as no file of the page is, is nothing the backend asks
    const s = await open({ a: 'looks', p: `${LOOKS}1/` })
    for (const h of ['notes.txt', '../../page1/2/index.html', 7])
      expect([h, (await onward(s, { from: `${LOOKS}1/`, prefix: `${LOOKS}2/`, h })).status]).toEqual([h, 400])
    expect(await versionOf(s)).toBe('1')
  })

  test('a `<style>` that had the same words as another of the file is not changed where the page stands', async () => {
    // The page's script finds a style by its words: the other may be where the browser did not put it, or not made at all
    const twins = (look: string) =>
      `<template><style>${look}</style><p>row</p></template><select><option><style>a</style>one</select><style>p { color: red }</style><style>a</style>`
    expect((await restyle(twins('p { color: blue }'), 'index.html', twins('p { color: red }'))).said).toEqual({ moved: false, why: 'styles_alike' })
    expect(wrote((e) => e.event === 'advance.refused' && e.reason === 'styles_alike')).toBeTruthy()
    // Twins that stay as they were are nothing to it, and a style that becomes the twin of another is found by the words it had
    const one = (look: string) => `<style>a</style><style>a</style><style>${look}</style>`
    expect((await restyle(one('a'), 'index.html', one('b'))).said).toEqual({ moved: true, styles: [['b', 'a']] })
  })

  test('a document too long to be compared, or with more styles than are answered, is shown afresh', async () => {
    const long = (look: string) => `${styled(look)}<!--${'x'.repeat(4 * 1024 * 1024)}-->`
    const { s, said } = await restyle(long('h1 { color: green }'), 'index.html', long('h1 { color: red }'))
    expect(said?.moved).toBe(false)
    expect(await versionOf(s)).toBe('1')
    const many = (colour: string) => styled(`h1 { color: ${colour} } /*${'x'.repeat(300 * 1024)}*/`)
    const big = await restyle(many('green'), 'index.html', many('red'))
    expect(big.said).toEqual({ moved: false, why: 'styles_too_long' })
    expect(await versionOf(big.s)).toBe('1')
    // Short styles, but more of them changed than the page is given at once
    const countless = (n: number, colour: string) => Array.from({ length: n }, (_, i) => `<style>.c${i} { color: ${colour} }</style>`).join('')
    const most = await restyle(countless(501, 'green'), 'index.html', countless(501, 'red'))
    expect(most.said).toEqual({ moved: false, why: 'styles_too_long' })
    expect(await versionOf(most.s)).toBe('1')
    expect((await restyle(countless(500, 'green'), 'index.html', countless(500, 'red'))).said?.moved).toBe(true)
  })

  test('the styles of a document are told apart from the rest of it, as a browser would read the file', () => {
    const apart = (html: string) => apartFromStyles(html)
    expect(apart('<!doctype html><style>a{}</style><p>x</p><STYLE media="print">b{}</STYLE >')).toEqual({
      rest: '<!doctype html><style></style><p>x</p><STYLE media="print"></STYLE >',
      styles: ['a{}', 'b{}'],
    })
    // Two files that are the same but for their styles are the same apart from them, empty or not, whatever their line ends
    expect(apart('<style></style>')?.rest).toBe(apart('<style>a{}</style>')?.rest)
    expect(apart('<style>a{}</style>\r\n<p>\r')?.rest).toBe('<style></style>\n<p>\n')
    // What is taken out holds no `<`, so it can begin and end nothing
    expect(apart('<style>a{}<b></style><p>')?.styles).toEqual([])
    // Not an element that is only named alike, and one named in capitals the same
    expect(apart('<styled>a{}</styled><style-x>b</style-x>')?.styles).toEqual([])
    expect(apart('<style>a{}</STYLE>')?.styles).toEqual(['a{}'])
    expect(apart('<style>a{}</styled></style>')?.styles).toEqual([])
    // Nothing that only looks like a `<style>`: in a script, a comment, an attribute or a field's words
    const looksLike = '<style>X</style>'
    for (const within of [
      `<script>document.write("${looksLike}")</script>`,
      `<script type="module">a = '${looksLike}'</script >`,
      `<!-- ${looksLike} -->`,
      `<p title="${looksLike}">`,
      `<p title='${looksLike}'>`,
      `<p title = "a>b ${looksLike}">`,
      `<p data-a=">" onclick="draw('${looksLike}')">`,
      `<p =x" title="${looksLike}">`,
      `<p a="1"b="${looksLike}">`,
      `<br/ title="${looksLike}">`,
      `</p title="${looksLike}">`,
      `<textarea>${looksLike}</textarea>`,
      `<title>${looksLike}</title>`,
      `<xmp>${looksLike}</xmp>`,
      `<noscript>${looksLike}</noscript>`,
      `<iframe>${looksLike}</iframe>`,
      `<script>x</script x="${looksLike}">`,
    ])
      expect([within, apart(`<p>a</p>${within}<p>b</p>`)?.styles]).toEqual([within, []])
    // And one that stands after any of those is still found
    for (const before of [
      '<script>a = "</style>"</script>',
      '<!-- <style> -->',
      '<p title="<style>">',
      '<textarea><style></textarea>',
      '<!doctype html>',
      '<?x <style> ?>',
      '</ <style> >',
      '</>',
      '< a <',
      '<p a=b>',
    ])
      expect([before, apart(`${before}${looksLike}`)?.styles]).toEqual([before, ['X']])
    // A template is read as any other element, and so is a script that speaks of a shadow root
    expect(apart('<template id="row"><p>x</p></template><script>el.shadowRoot</script><style>a{}</style>')?.styles).toEqual(['a{}'])
    // An attribute with no quotes ends at a space or at the tag's end, and a quote in it is only a letter
    expect(apart(`<p a=b"c>${looksLike}`)?.styles).toEqual(['X'])
    expect(apart(`<p a="b>${looksLike}`)).toBeNull()
    // What cannot be read with certainty is not read at all
    for (const unsure of [
      '<p',
      '<!-- never ended',
      '<!--> <style>a{}</style>',
      '<!---> <style>a{}</style>',
      '<!-- a --!> <style>a{}</style> -->',
      '<!-- <!-- --> <style>a{}</style>',
      '<script><!-- </script> --> "<style>" + x + "</style>" </script>',
      '<svg><title><script>x</script></title></svg>',
      '<select><textarea><SCRIPT>x</script></textarea>',
      '<plaintext>',
      '<svg><![CDATA[ x ]]></svg>',
      '<frameset>',
      // Written as closing itself, it holds nothing in a drawing, and what follows is the page's own
      '<svg><style/><a onclick="x()">OLD</a></style></svg>',
      '<svg><script/><style>a{}</style></svg>',
      // A shadow root written into the file, open or closed, and as older browsers wrote it
      '<div><template shadowrootmode="closed"><style>a{}</style></template></div>',
      '<div><TEMPLATE id=x\nShadowRootMode=open><style>a{}</style></template></div>',
      '<div><template shadowroot="open"><style>a{}</style></template></div>',
      // or one where the word is found anywhere in the tag, since how its attributes run together is not read here
      '<div><template a="x"shadowrootmode=open><style>a{}</style></template></div>',
      '<div><template data-x="shadowrootmode"><style>a{}</style></template></div>',
      // A style or a script never ended, which a browser ends at the file's end
      '<style>a{}',
      '<p>a</p><script>x = 1',
    ])
      expect([unsure, apart(unsure)]).toEqual([unsure, null])
  })

  test('in a file with a drawing, a formula or a list to choose from, what a browser may read as elements is never taken for words', () => {
    // Inside any of the three, a browser reads these as elements: the tag in each is a tag, and its attribute holds what looks like styles
    const handler = (does: string) => `/*</title><style>*/${does}/*</style>*/`
    for (const [open, close] of [
      ['<svg><title>', '</svg>'],
      ['<svg><desc><title>', '</svg>'],
      ['<math><title>', '</math>'],
      ['<SVG viewBox="0 0 1 1"><title>', '</SVG>'],
      ['<select><title>', '</select>'],
    ]) {
      const file = (does: string) => `<p>a</p>${open}<img src=x onerror="${handler(does)}">${close}`
      expect([open, apartFromStyles(file('void 0'))]).toEqual([open, null])
    }
    for (const unsure of [
      '<svg><script><a onclick="/*</script><style>W</style>*/"></svg>',
      '<math><textarea><img onerror="/*</textarea><style>W</style>*/"></math>',
      '<svg><style><a onclick="/*</style><style>W</style>*/"></svg>',
      '<select><xmp><input onfocus="</xmp><style>W</style>"></select>',
      '<svg><noscript><a onclick="</noscript><style>W</style>"></svg>',
      // Anywhere in the file, since where a drawing ends is not gone into either
      '<svg></svg><script>if (a < b) draw()</script><style>W</style>',
      '<script>if (a < b) draw()</script><style>W</style><svg/>',
      // And a style holding a character reference, which a browser reads as one where the style is no raw text
      '<svg><style>a::after { content: "&lt;" }</style></svg>',
      '<select><option>x</option></select><style>a{}&amp;</style>',
    ])
      expect([unsure, apartFromStyles(unsure)]).toEqual([unsure, null])
    // With nothing in them that could begin an element, they are the same words however they are read
    expect(apartFromStyles('<svg><title>A drawing</title><style>a{}</style></svg><script>draw(1 > 0)</script><style>b{}</style>')?.styles).toEqual([
      'a{}',
      'b{}',
    ])
    expect(apartFromStyles('<select><option>One</option></select><textarea>a > b</textarea><style>b{}</style>')?.styles).toEqual(['b{}'])
    // And a file with none of the three is read as it always was
    expect(apartFromStyles('<script>if (a < b) draw("<p>")</script><style>W</style><p class="svg">')?.styles).toEqual(['W'])
  })

  test('only the showing the backend means is moved, and only on to a later version of its own page', async () => {
    const s = await open()
    const another = await open()
    const wrong: [string, Record<string, unknown>, 'no_showing' | 'not_that_showing' | 'of_another_version' | 400][] = [
      ['no showing there is', { mount: 'f'.repeat(32) }, 'no_showing'],
      ['another person’s', { userId: 'user2' }, 'not_that_showing'],
      ['another display’s', { displayId: 'display2' }, 'not_that_showing'],
      ['from before a sign-out', { epoch: 1 }, 'not_that_showing'],
      ['from a version it is not of', { from: NEXT, prefix: THIRD }, 'of_another_version'],
      ['of another page', { from: `u/${USER}/page2/1/`, prefix: `u/${USER}/page2/2/` }, 'of_another_version'],
      ['on to another page', { prefix: `u/${USER}/page2/2/` }, 400],
      ['on to another person’s page', { prefix: 'u/user2/page1/2/' }, 400],
      ['on to the version it is of', { prefix: PREFIX }, 400],
      ['on to an earlier version', { from: NEXT, prefix: PREFIX }, 400],
      ['on to a place that is no version’s', { prefix: `u/${USER}/page1/` }, 400],
      ['from a place that is no version’s', { from: `u/${USER}/page1/` }, 400],
      ['named as no showing is', { mount: 'nonsense' }, 400],
      ['with no person', { userId: undefined }, 400],
      ['with a sign-out number that is none', { epoch: '0' }, 400],
    ]
    for (const [what, over, answer] of wrong) {
      const r = await onward(s, over)
      expect([what, r.status === 200 ? r.said : r.status]).toEqual([what, answer === 400 ? 400 : { moved: false, why: answer }])
    }
    expect(await versionOf(s)).toBe('1')
    expect(await versionOf(another)).toBe('1')
    // Only the backend asks: signed by it, for this and for this exact body, and from this machine
    const body = ask(s)
    const stranger = await generateKeyPair('ES256')
    const signedBy = (opts: Parameters<typeof sign>[3], op = 'advance', audience = 'it-control', what: unknown = body) =>
      sign(audience, op, { h: sha256(JSON.stringify(what)) }, opts)
    for (const [what, token] of [
      ['signed by someone else', signedBy({ key: stranger.privateKey })],
      ['signed for another thing asked', signedBy({}, 'verify')],
      ['signed for another body', signedBy({}, 'advance', 'it-control', ask(another))],
      ['a ticket that opens a showing', ticket(s.m, { v: '2', p: NEXT })],
      ['signed for the pages’ port', signedBy({}, 'advance', 'it-content')],
    ] as [string, Promise<string>][])
      expect([what, (await control('advance', body, await token)).status]).toEqual([what, 401])
    expect((await control('advance', body, undefined, { address: '192.168.1.77' })).status).toBe(404)
    // And nothing a page can reach moves a showing: there is no address under its own for it
    for (const method of ['GET', 'POST']) {
      const r = await show(`${s.at}/__it/advance/${await signedBy({})}`, { method, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) })
      expect([method, r.status]).toEqual([method, method === 'GET' ? 404 : 405])
    }
    expect(
      (await show(`/control/advance`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${await signedBy({})}` } })).status,
    ).not.toBe(200)
    expect(await versionOf(s)).toBe('1')
  })

  test('a showing that has ended, or whose display was signed out, is not moved on', async () => {
    const s = await open({ d: 'display-out' })
    expect((await control('revoke', { userId: USER, displayId: 'display-out', epoch: 1 })).status).toBe(200)
    const r = await onward(s, { displayId: 'display-out' })
    expect(r.said?.moved).toBe(false)
    expect((await onward(s, { displayId: 'display-out', epoch: 1 })).said?.moved).toBe(false)
  })

  test('a version deleted since is not moved on to', async () => {
    const prefix = `u/${USER}/page1/9/`
    await seedFiles(prefix, { 'index.html': INDEX })
    const s = await open()
    expect((await control('delete', { prefix })).status).toBe(200)
    expect((await onward(s, { prefix })).said).toEqual({ moved: false, why: 'deleted' })
    expect(await versionOf(s)).toBe('1')
  })
})

describe('bytes', () => {
  ownService()
  let at: string
  let token: string
  beforeAll(async () => {
    ;({ at, token } = await open())
  })
  const get = (p: string, headers: Record<string, string> = {}, init: Init = {}) => show(p, { headers, ...init })

  test('nothing is served without a token, and a refusal carries no bytes', async () => {
    for (const p of ['/v/1/index.html', '/v/1/asset.js', '/v/1/media.bin']) {
      const r = await get(`/s/${randomBytes(32).toString('base64url')}${p}`, DOCUMENT)
      expect([r.status, r.buf.length, r.headers.get('content-length')]).toEqual([401, 0, '0'])
    }
    expect((await get(`/s/${'A'.repeat(43)}/v/1/media.bin`, { range: 'bytes=0-9' })).status).toBe(401)
  })

  test('a still copy opens It’s own document and not the page, which runs only its own script, named for that one answer', async () => {
    const still = await open({ k: 'still' })
    const r = await get(`${still.at}/v/1/index.html`, DOCUMENT)
    expect(r.status).toBe(200)
    // Nothing of the page, and nothing of It's script for pages
    expect([r.text.includes('Private page'), r.text.includes('asset.js'), r.text.includes('__IT__'), r.text.includes('runtime.')]).toEqual([
      false,
      false,
      false,
      false,
    ])
    const nonce = /'nonce-([^']*)'/.exec(r.headers.get('content-security-policy')!)?.[1]
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{32}$/)
    const policy = `sandbox allow-scripts; script-src 'nonce-${nonce}'; ${STILL_POLICY}; frame-ancestors ${SITE}`
    expect(r.headers.get('content-security-policy')).toBe(policy)
    expect(stillPolicy(BASE, `localhost:${PAGES}`, false, nonce)).toBe(policy)
    expect(r.headers.get('x-dns-prefetch-control')).toBe('off')
    const src = /<script nonce="([^"]+)" src="(\/__it\/still\.[0-9a-f]+\.js)"><\/script>/.exec(r.text)
    expect(src?.[1]).toBe(nonce)
    expect(r.text).toContain(`data-it='{"app":"${SITE}","width":800,"height":500,"across":1280}'`)
    // Made afresh for each answer
    expect((await get(`${still.at}/v/1/index.html`, DOCUMENT)).headers.get('content-security-policy')).not.toContain(nonce)
    const script = await get(src![2]!)
    expect([script.status, script.headers.get('content-type'), script.buf.length > 1000]).toEqual([200, 'text/javascript; charset=utf-8', true])
    // The page itself is read as text, as any of its files, under a policy that runs no script at all
    const text = await get(`${still.at}/v/1/index.html`, { accept: 'text/plain' })
    expect(text.text).toBe(INDEX)
    expect(text.headers.get('content-security-policy')).toBe(`sandbox allow-scripts; script-src 'none'; ${STILL_POLICY}; frame-ancestors ${SITE}`)
    expect(stillPolicy(BASE, `localhost:${PAGES}`)).toContain("script-src 'none'")
    // A page opened as a page is no still copy
    const page = await get(`${at}/v/1/index.html`, DOCUMENT)
    expect(page.headers.get('content-security-policy')).toBe(POLICY)
    expect(page.text).toContain('Private page')
  })

  test('a still copy is given the page as the text it is, of which its own script makes what it draws', async () => {
    const still = await open({ k: 'still' })
    // The page here has a script and no place for its state: its look is its script's, and nothing of it is drawn
    expect(prepareStill((await get(`${still.at}/v/1/index.html`, { accept: '*/*' })).text)).toEqual({ why: 'scripted' })
    const prefix = `u/${USER}/page3/1/`
    await seedFiles(prefix, { 'index.html': '<h1 data-it-bind="t" onclick="go()">Plan</h1><script type="application/json">{}</script>' })
    const plain = await open({ k: 'still', p: prefix, a: 'page3', s: 'plain' })
    expect(prepareStill((await get(`${plain.at}/v/1/index.html`, { accept: '*/*' })).text)).toEqual({
      tree: {
        t: 'html',
        a: [],
        c: [
          { t: 'head', a: [], c: [] },
          { t: 'body', a: [], c: [{ t: 'h1', a: [['data-it-bind', 't']], c: ['Plan'] }] },
        ],
      },
    })
  })

  test('a still copy is only ever of a version of a page, and lasts no longer than it takes to draw', async () => {
    // A ticket that says some other kind, or a still copy of the small page of a call, opens nothing
    expect((await redeem(ticket(newMount(), { k: 'live' }))).status).toBe(401)
    expect((await redeem(ticket(newMount(), { k: 'still', p: `u/${USER}/page1/cabc/` }))).status).toBe(401)
    clock.start()
    const still = await open({ k: 'still' })
    clock.pass(119)
    expect((await show(`${still.at}/__it/keep`)).status).toBe(204)
    clock.pass(2)
    expect((await show(`${still.at}/v/1/asset.js`)).status).toBe(401)
  })

  test('a page opened as a document has It placed first in it, and is told where to keep its showing going', async () => {
    const r = await get(`${at}/v/1/index.html`, DOCUMENT)
    expect(r.status).toBe(200)
    expect(r.text).toContain('<h1>Private page</h1>')
    // Inside <head>, ahead of everything else, the page's own script included
    const html = r.text.indexOf('<head>'),
      it = r.text.indexOf('window.__IT__='),
      own = r.text.indexOf('<script src="asset.js">')
    expect(it).toBeGreaterThan(html)
    expect(it).toBeLessThan(r.text.indexOf('<title>'))
    expect(own).toBeGreaterThan(it)
    expect(r.text).toContain(`window.__IT__={"app":"${SITE}","id":"plan","version":1,"keep":"${at}/__it/keep"}`)
    // How long it is with It in it is not said: that is known only once the whole page has been read
    expect(r.headers.get('content-length')).toBeNull()
    const src = /<script src="(\/__it\/runtime\.[0-9a-f]+\.js)">/.exec(r.text)![1]!
    const runtime = await get(src)
    expect(runtime.status).toBe(200)
    expect(runtime.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(runtime.headers.get('cache-control')).toContain('immutable')
    expect(runtime.text).toContain('it:hello')
    // The script is the same for every page, and holds nothing of any
    expect(runtime.text.includes(token)).toBe(false)
  })

  test('It’s own script goes packed to whoever takes gzip, and as it is to anybody else, with the same headers', async () => {
    const src = /<script src="(\/__it\/runtime\.[0-9a-f]+\.js)">/.exec((await get(`${at}/v/1/index.html`, DOCUMENT)).text)![1]!
    const plain = await get(src, { 'accept-encoding': 'identity' })
    expect(plain.headers.get('content-encoding')).toBeNull()
    const said = (r: Reply) =>
      Object.fromEntries([...r.headers].filter(([name]) => !['content-encoding', 'content-length', 'date', 'transfer-encoding'].includes(name)))
    for (const takes of ['gzip', 'gzip, deflate, br', 'br, GZIP;q=0.5', '*']) {
      const packed = await get(src, { 'accept-encoding': takes })
      expect([takes, packed.status, packed.headers.get('content-encoding')]).toEqual([takes, 200, 'gzip'])
      expect(packed.buf.length * 2).toBeLessThan(plain.buf.length)
      expect(gunzipSync(packed.buf).equals(plain.buf)).toBe(true)
      expect(said(packed)).toEqual(said(plain))
    }
    for (const takes of ['', 'br', 'gzip;q=0', 'gzip; q=0.000, *']) {
      const r = await get(src, { 'accept-encoding': takes })
      expect([takes, r.status, r.headers.get('content-encoding'), r.buf.equals(plain.buf)]).toEqual([takes, 200, null, true])
    }
    // Whoever keeps an answer for others is told that it depends on what they take
    expect(plain.headers.get('vary')?.toLowerCase()).toBe('accept-encoding')
  })

  test('a page’s own script that fetches one of its HTML files is given the file as it was published', async () => {
    expect((await get(`${at}/v/1/index.html`, { accept: '*/*' })).text).toBe(INDEX)
    expect((await get(`${at}/v/1/index.html`)).text).toBe(INDEX)
    expect((await get(`${at}/v/1/index.html`, { accept: 'application/json' })).text).toBe(INDEX)
    // Whatever the browser says the request is for: only what it says it will take is looked at
    expect((await get(`${at}/v/1/index.html`, { accept: '*/*', 'sec-fetch-dest': 'iframe' })).text).toBe(INDEX)
  })

  test('a page with no head or html tag still gets It before its own script', async () => {
    const prefix = `u/${USER}/page2/1/`
    await seedFiles(prefix, { 'index.html': '<h1>bare</h1><script>window.own = true</script>' })
    const bare = await open({ p: prefix, a: 'page2', s: 'bare' })
    const r = await get(`${bare.at}/v/1/index.html`, DOCUMENT)
    expect(r.text.indexOf('window.__IT__=')).toBe('<script>'.length)
    expect(r.text.indexOf('window.__IT__=')).toBeLessThan(r.text.indexOf('window.own'))
  })

  test('a page with no element in it at all still gets It, so that it can say it has loaded', async () => {
    const prefix = `u/${USER}/page3/1/`
    await seedFiles(prefix, { 'index.html': 'only words, and <!-- a comment -->' })
    const words = await open({ p: prefix, a: 'page3', s: 'words' })
    const r = await get(`${words.at}/v/1/index.html`, DOCUMENT)
    expect(r.text.startsWith('only words')).toBe(true)
    expect(r.text.indexOf('window.__IT__=')).toBeGreaterThan(-1)
    expect(r.text).toMatch(/<script src="\/__it\/runtime\.[0-9a-f]+\.js"><\/script>$/)
  })

  test('It goes where a browser would find the page’s first element, whatever comes before it and however the file is read', async () => {
    const prefix = `u/${USER}/page4/1/`
    const tags = /<script>window\.__IT__=.*?<\/script><script src="[^"]+"><\/script>/
    // Each page as it is sent, with a mark where It is. What a browser does not count as an
    // element (a doctype, comments of every shape, a closing tag, a stray "<") is passed over
    const sent: Record<string, string> = {
      'doctype.html': '<!DOCTYPE html>\n<!-- a <b>comment</b> --><html lang="en"><head>@<script>1</script></head></html>',
      'quoted.html': `<html data-a="x>y" data-b='<head>' data-c=u/v>@<body><script>1</script></body></html>`,
      'head.html': '<!---><!----><!--a--!><HEAD >@<title>t</title></HEAD>',
      'slash.html': '<html/>@<p>x</p>',
      'other.html': '</p>< 1 <? pi ?><!x>text @<main id="m"><script>1</script></main>',
      'closing.html': `</a=b='>@<script>1</script>'><script>2</script>`,
      'named-like.html': '@<htmlx><head></head></htmlx>',
      // A file is read 64 KB at a time: here the first element's tag lies across the end of one piece
      'across.html': `<!--${'-'.repeat(65_536 - 16)}--><html data-across="${'a>'.repeat(40)}"><head>@</head></html>`,
      'late.html': `${'words '.repeat(40_000)}@<p>after a quarter of a megabyte</p>`,
      // A tag the page ends in the middle of is thrown away by a browser: It goes before it
      'unclosed-tag.html': 'words @<html lang="en',
      'unclosed-name.html': 'words @<section',
    }
    const files = Object.fromEntries(Object.entries(sent).map(([name, page]) => [name, page.replace('@', '')]))
    // A comment the page never finished is finished for it, so that It is not read as part of it
    files['unclosed-comment.html'] = '<!-- never closed <html><script>1</script>'
    sent['unclosed-comment.html'] = '<!-- never closed <html><script>1</script>-->@'
    // And a page in UTF-16, which a browser reads as that whatever it is told, is sent as UTF-8
    const marked = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<html><p>é</p></html>', 'utf16le')])
    sent['utf-16.html'] = '<html>@<p>é</p></html>'
    await seedFiles(prefix, { ...files, 'utf-16.html': marked })
    const placed = await open({ p: prefix, a: 'page4', s: 'placed' })
    for (const [name, page] of Object.entries(sent)) {
      const r = await get(`${placed.at}/v/1/${name}`, DOCUMENT)
      expect([name, r.text.replace(tags, '@') === page, tags.exec(r.text)?.index], name).toEqual([name, true, page.indexOf('@')])
      expect([name, r.headers.get('content-type')]).toEqual([name, 'text/html; charset=utf-8'])
    }
    // Fetched by the page's own script, each is the file as it was published
    expect((await get(`${placed.at}/v/1/unclosed-comment.html`)).text).toBe(files['unclosed-comment.html'])
    expect((await get(`${placed.at}/v/1/utf-16.html`)).buf.equals(marked)).toBe(true)
  })

  test('a page that sits still keeps its showing by asking, and can read the answer that says it is over', async () => {
    const mine = await open()
    const fresh = await get(`${mine.at}/__it/keep`)
    expect([fresh.status, fresh.buf.length, fresh.headers.getSetCookie(), fresh.headers.has('content-length')]).toEqual([204, 0, [], false])
    // A sandboxed page is another origin to its own address: it is told the answer only because the answer says any origin may read it
    expect(fresh.headers.get('access-control-allow-origin')).toBe('*')
    clock.start()
    clock.pass(601)
    const over = await get(`${mine.at}/__it/keep`)
    expect([over.status, over.buf.length, over.headers.get('access-control-allow-origin')]).toEqual([401, 0, '*'])
  })

  test('ranges return exactly the bytes asked for', async () => {
    const range = (r: string) => get(`${at}/v/1/media.bin`, { range: r })
    const whole = await get(`${at}/v/1/media.bin`)
    expect([whole.status, whole.headers.get('content-length'), whole.headers.get('accept-ranges'), whole.buf.equals(MEDIA)]).toEqual([
      200,
      '4096',
      'bytes',
      true,
    ])
    const mid = await range('bytes=10-19')
    expect([mid.status, mid.headers.get('content-range'), mid.headers.get('content-length'), mid.buf.equals(MEDIA.subarray(10, 20))]).toEqual([
      206,
      'bytes 10-19/4096',
      '10',
      true,
    ])
    const tail = await range('bytes=-5')
    expect([tail.status, tail.headers.get('content-range'), tail.buf.equals(MEDIA.subarray(4091))]).toEqual([206, 'bytes 4091-4095/4096', true])
    const open = await range('bytes=4090-')
    expect([open.status, open.buf.equals(MEDIA.subarray(4090))]).toEqual([206, true])
    const past = await range('bytes=5000-')
    expect([past.status, past.buf.length, past.headers.get('content-range')]).toEqual([416, 0, 'bytes */4096'])
    const many = await range('bytes=0-1,4-5')
    expect([many.status, many.buf.equals(MEDIA)]).toEqual([200, true])
  })

  test('a part is given only of the very file a request has the rest of', async () => {
    const whole = await get(`${at}/v/1/media.bin`)
    const etag = whole.headers.get('etag')!
    expect(etag).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/)
    const part = (ifRange: string, range = 'bytes=10-19') => get(`${at}/v/1/media.bin`, { range, 'if-range': ifRange })
    const same = await part(etag)
    expect([same.status, same.headers.get('content-range'), same.buf.equals(MEDIA.subarray(10, 20))]).toEqual([206, 'bytes 10-19/4096', true])
    // It has the rest of some other file, or of this one as it was: it is given the whole of this one as it is
    for (const other of ['"not-this-file"', `W/${etag}`, etag.slice(1, -1), 'Sun, 04 Oct 2026 10:00:00 GMT', '']) {
      const r = await part(other)
      expect([other, r.status, r.headers.get('content-range'), r.buf.equals(MEDIA)]).toEqual([other, 200, null, true])
    }
    // Even where the part it asked for is past the end of this one
    expect((await part('"not-this-file"', 'bytes=9999-')).status).toBe(200)
    expect((await part(etag, 'bytes=9999-')).status).toBe(416)
  })

  test('a page’s HTML is given whole, with It in it for a document, whatever part of it was asked for', async () => {
    const whole = await get(`${at}/v/1/index.html`, DOCUMENT)
    for (const headers of [
      { range: 'bytes=0-' },
      { range: 'bytes=0-9' },
      { range: 'bytes=-5' },
      { range: 'bytes=0-', 'if-range': '"not-this-file"' },
      { range: 'bytes=99999-' },
    ]) {
      const named = JSON.stringify(headers)
      const document = await get(`${at}/v/1/index.html`, { ...DOCUMENT, ...headers })
      expect([named, document.status, document.headers.get('content-range'), document.text]).toEqual([named, 200, null, whole.text])
      expect(document.text).toContain('window.__IT__=')
      expect([named, document.headers.get('accept-ranges'), document.headers.get('content-length')]).toEqual([named, 'none', null])
      // And for the page's own script, the file as it was published, whole as well
      const fetched = await get(`${at}/v/1/index.html`, headers)
      expect([named, fetched.status, fetched.headers.get('content-range'), fetched.headers.get('accept-ranges'), fetched.text]).toEqual([
        named,
        200,
        null,
        'none',
        INDEX,
      ])
    }
    // The file's own mark is said of the file, and never of the file with It in it
    expect([(await get(`${at}/v/1/index.html`)).headers.has('etag'), whole.headers.has('etag')]).toEqual([true, false])
    expect((await get(`${at}/v/1/media.bin`)).headers.get('accept-ranges')).toBe('bytes')
  })

  test('a file larger than a piece is passed on whole, and so is any range of it', async () => {
    const prefix = `u/${USER}/page5/1/`
    const big = randomBytes(300_000)
    await seedFiles(prefix, { 'big.bin': big })
    const large = await open({ p: prefix, a: 'page5', s: 'big' })
    const whole = await get(`${large.at}/v/1/big.bin`)
    expect([whole.status, whole.buf.equals(big)]).toEqual([200, true])
    // Across the end of one piece and the start of the next
    const across = await get(`${large.at}/v/1/big.bin`, { range: 'bytes=65000-200000' })
    expect([across.status, across.headers.get('content-length'), across.buf.equals(big.subarray(65_000, 200_001))]).toEqual([206, '135001', true])
  })

  test('paths are decoded and kept inside the page', async () => {
    expect((await get(`${at}/v/1/docs/read%20me.txt`)).text).toBe('spaces are fine')
    for (const p of ['/v/1/..%2F..%2Fpage2%2F1%2Findex.html', '/v/1/%2e%2e/secret', '/v/1/a//b', '/v/1/%00', '/v/1/%E0%A4%A', '/v/1/docs%5Cread%20me.txt'])
      expect((await get(`${at}${p}`)).status, p).toBe(404)
    expect((await get(`${at}/v/1/missing.txt`)).status).toBe(404)
  })

  test('a file whose name ends in a word every object has is served as any file of no known kind is', async () => {
    const prefix = `u/${USER}/named/1/`
    const names = ['asset.constructor', 'constructor', 'asset.__proto__', '__proto__', 'asset.toString', 'asset.hasOwnProperty']
    await seedFiles(prefix, { 'index.html': INDEX, ...Object.fromEntries(names.map((name) => [name, `the bytes of ${name}`])) })
    const named = await open({ p: prefix, a: 'named', s: 'named' })
    for (const name of names) {
      const r = await get(`${named.at}/v/1/${name}`)
      expect([name, r.status, r.headers.get('content-type'), r.text]).toEqual([name, 200, 'application/octet-stream', `the bytes of ${name}`])
    }
  })

  test('a request that asks only what the answer would be is given its headers and no bytes', async () => {
    const head = (p: string, headers: Record<string, string> = {}) => get(p, headers, { method: 'HEAD' })
    const file = await head(`${at}/v/1/media.bin`)
    expect([file.status, file.buf.length, file.headers.get('content-length'), file.headers.get('content-type')]).toEqual([
      200,
      0,
      '4096',
      'application/octet-stream',
    ])
    const part = await head(`${at}/v/1/media.bin`, { range: 'bytes=0-9' })
    expect([part.status, part.buf.length, part.headers.get('content-range')]).toEqual([206, 0, 'bytes 0-9/4096'])
    const page = await head(`${at}/v/1/index.html`, DOCUMENT)
    expect([page.status, page.buf.length, page.headers.get('content-length')]).toEqual([
      200,
      0,
      (await get(`${at}/v/1/index.html`, DOCUMENT)).headers.get('content-length'),
    ])
    expect((await head(`${at}/v/1/missing.txt`)).status).toBe(404)
    expect((await head(`/s/${'A'.repeat(43)}/v/1/media.bin`)).status).toBe(401)
    // The file is let go of each time: it can be asked for as often as anyone likes
    for (let i = 0; i < 300; i++) if ((await head(`${at}/v/1/media.bin`)).status !== 200) throw new Error('a file was not let go of')
    const script = await head(/src="(\/__it\/runtime\.[0-9a-f]+\.js)"/.exec((await get(`${at}/v/1/index.html`, DOCUMENT)).text)![1]!)
    expect([script.status, script.buf.length]).toEqual([200, 0])
  })

  test('a page’s script that sends a header of its own is told that it may read, under a live token and nowhere else', async () => {
    const ask = (p: string) =>
      get(p, { origin: 'null', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-own' }, { method: 'OPTIONS' })
    const may = await ask(`${at}/v/1/media.bin`)
    expect([may.status, may.buf.length]).toEqual([204, 0])
    expect([
      may.headers.get('access-control-allow-origin'),
      may.headers.get('access-control-allow-methods'),
      may.headers.get('access-control-allow-headers'),
      may.headers.get('access-control-allow-credentials'),
    ]).toEqual(['*', 'GET, HEAD', '*', null])
    for (const p of [`/s/${'A'.repeat(43)}/v/1/media.bin`, '/v/1/media.bin', '/open/x', '/']) {
      const r = await ask(p)
      expect([p, r.status < 300, r.headers.get('access-control-allow-methods')]).toEqual([p, false, null])
    }
  })

  test('nothing is done on the pages’ port but reading: every other method is refused, with what may be asked', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      for (const p of [`${at}/v/1/asset.js`, `${at}/__it/keep`, '/open/x', '/anything']) {
        const r = await show(p, { method, body: 'x' })
        expect([method, p.replace(at, ''), r.status, r.buf.length, r.headers.get('allow')]).toEqual([method, p.replace(at, ''), 405, 0, 'GET, HEAD, OPTIONS'])
      }
    }
    expect((await show(`${at}/v/1/asset.js`)).text).toBe('window.loaded = true')
  })

  test('every kind of answer the pages’ port gives carries the sandbox, sets no cookie, and is kept by no browser', async () => {
    const closed = make().content
    await closed.close()
    const away = make({ backendSite: 'http://127.0.0.1:9' }).content
    const runtime = /src="(\/__it\/runtime\.[0-9a-f]+\.js)"/.exec((await get(`${at}/v/1/index.html`, DOCUMENT)).text)![1]!
    const unknown = `/s/${randomBytes(32).toString('base64url')}`
    const kinds: Record<string, Reply> = {
      'a page': await get(`${at}/v/1/index.html`, DOCUMENT),
      'a file': await get(`${at}/v/1/asset.js`),
      'a part of a file': await get(`${at}/v/1/media.bin`, { range: 'bytes=0-1' }),
      'a part past the end': await get(`${at}/v/1/media.bin`, { range: 'bytes=9999-' }),
      'only the headers': await get(`${at}/v/1/media.bin`, {}, { method: 'HEAD' }),
      'a missing file': await get(`${at}/v/1/nothing`),
      'another version': await get(`${at}/v/2/index.html`),
      'a path that leads out': await get(`${at}/v/1/%2e%2e/secret`),
      'a refused token': await get(`${unknown}/v/1/index.html`, DOCUMENT),
      'a token that is not one': await get('/s/x/v/1/index.html'),
      'keeping a showing': await get(`${at}/__it/keep`),
      'keeping one that is over': await get(`${unknown}/__it/keep`),
      'a ticket taken': await redeem(ticket(newMount())),
      'a ticket refused': await redeem(ticket(newMount(), {}, { key: stranger.privateKey })),
      'a ticket taken twice': await (async () => {
        const t = await ticket(newMount())
        await redeem(t)
        return redeem(t)
      })(),
      'the script It puts in a page': await get(runtime),
      'an earlier script': await get('/__it/runtime.000000000000.js'),
      'may I': await get(`${at}/v/1/asset.js`, { origin: 'null', 'access-control-request-method': 'GET' }, { method: 'OPTIONS' }),
      'may I, with no token': await get(`${unknown}/v/1/asset.js`, { origin: 'null', 'access-control-request-method': 'GET' }, { method: 'OPTIONS' }),
      'a method that is not reading': await show(`${at}/v/1/asset.js`, { method: 'POST', body: 'x' }),
      'a method nobody knows': await show(`${at}/v/1/asset.js`, { method: 'PROPFIND' }),
      'nothing at all': await get('/'),
      'the site’s own routes': await show('/control/revoke', { method: 'POST', body: '{}' }),
      'another port': await get(`${at}/v/1/asset.js`, {}, { port: BASE }),
      'a fault': await redeem(ticket(newMount()), { on: closed }),
      'the backend out of reach': await redeem(ticket(newMount(), {}, { issuer: 'http://127.0.0.1:9' }), { on: away }),
    }
    await away.close()
    expect(Object.fromEntries(Object.entries(kinds).map(([kind, r]) => [kind, r.status]))).toEqual({
      'a page': 200,
      'a file': 200,
      'a part of a file': 206,
      'a part past the end': 416,
      'only the headers': 200,
      'a missing file': 404,
      'another version': 404,
      'a path that leads out': 404,
      'a refused token': 401,
      'a token that is not one': 401,
      'keeping a showing': 204,
      'keeping one that is over': 401,
      'a ticket taken': 303,
      'a ticket refused': 401,
      'a ticket taken twice': 401,
      'the script It puts in a page': 200,
      'an earlier script': 404,
      'may I': 204,
      'may I, with no token': 401,
      'a method that is not reading': 405,
      'a method nobody knows': 405,
      'nothing at all': 404,
      'the site’s own routes': 405,
      'another port': 404,
      'a fault': 500,
      'the backend out of reach': 503,
    })
    for (const [kind, r] of Object.entries(kinds)) {
      expectConfined(kind, r)
      // Only the script It puts in a page, which is the same for every page, may be kept
      expect([kind, r.headers.get('cache-control')]).toEqual([
        kind,
        kind === 'the script It puts in a page' ? 'public, max-age=31536000, immutable' : 'no-store',
      ])
      // An answer that is not a file says nothing
      if (r.status >= 300) expect([kind, r.buf.length, r.headers.get('content-length')]).toEqual([kind, 0, '0'])
    }
  })

  test('what the site’s port answers forbids caching, sniffing, embedding and framing', async () => {
    const kinds: Record<string, Reply> = {
      upload: await door('/upload/x', { method: 'PUT', body: 'x' }),
      control: await door('/control/revoke', { method: 'POST', body: '{}' }),
      'not an upload': await door('/upload/x'),
      asked: await control('revoke', { userId: 'x', displayId: 'y', epoch: 0 }),
    }
    for (const [kind, r] of Object.entries(kinds)) {
      expect([
        kind,
        r.headers.get('cache-control'),
        r.headers.get('x-content-type-options'),
        r.headers.get('referrer-policy'),
        r.headers.get('cross-origin-resource-policy'),
        r.headers.get('content-security-policy'),
        r.headers.get('access-control-allow-origin'),
        r.headers.getSetCookie(),
      ]).toEqual([kind, 'no-store', 'nosniff', 'no-referrer', 'same-origin', "default-src 'none'; frame-ancestors 'none'", null, []])
    }
  })
})

describe('sign-outs', () => {
  ownService(false)

  test("raising a display's number ends its showings and refuses its older tickets, and the number never goes down", async () => {
    const user = `user-${randomUUID()}`
    const prefix = `u/${user}/page/1/`
    await seedFiles(prefix, { 'index.html': INDEX })
    const claims = { u: user, d: 'kitchen', p: prefix }
    const { at } = await open(claims)
    const study = await open({ ...claims, d: 'study' })
    expect((await show(`${at}/v/1/index.html`)).status).toBe(200)
    expect((await control('revoke', { userId: user, displayId: 'kitchen', epoch: 3 })).json()).toEqual({ epoch: 3 })
    const over = await show(`${at}/v/1/index.html`)
    expect([over.status, over.buf.length]).toEqual([401, 0])
    expect((await show(`${at}/__it/keep`)).status).toBe(401)
    expect((await redeem(ticket(newMount(), { ...claims, e: 2 }))).status).toBe(401)
    expect((await redeem(ticket(newMount(), { ...claims, e: 3 }))).status).toBe(303)
    expect((await control('revoke', { userId: user, displayId: 'kitchen', epoch: 1 })).json()).toEqual({ epoch: 3 })
    // Another display of the same person is unaffected
    expect((await show(`${study.at}/v/1/index.html`)).status).toBe(200)
    expect((await redeem(ticket(newMount(), { ...claims, d: 'study', e: 0 }))).status).toBe(303)
  })

  test('a sign-out that never reached the service takes effect with the next ticket that carries it', async () => {
    const user = `user-${randomUUID()}`
    const prefix = `u/${user}/page/1/`
    await seedFiles(prefix, { 'index.html': INDEX })
    const claims = { u: user, d: 'hall', p: prefix }
    const { at } = await open(claims)
    expect((await show(`${at}/v/1/index.html`)).status).toBe(200)
    // The person signed out. The backend raised the number to 1, and its message to the service was lost.
    // They pair the browser again and open a page: its ticket says 1.
    const after = await open({ ...claims, e: 1 })
    // The showing from before the sign-out is over, and the one after it is not
    expect((await show(`${at}/v/1/index.html`)).status).toBe(401)
    expect((await show(`${at}/__it/keep`)).status).toBe(401)
    expect((await show(`${after.at}/v/1/index.html`)).status).toBe(200)
  })

  test('a sign-out is remembered when the service starts again', async () => {
    const first = make()
    const user = `user-${randomUUID()}`
    const claims = { u: user, d: 'porch' }
    expect((await redeem(ticket(newMount(), claims), { on: first.content })).status).toBe(303)
    expect((await control('revoke', { userId: user, displayId: 'porch', epoch: 2 }, undefined, { on: first.content })).status).toBe(200)
    await first.content.close()
    const again = createContent(first.settings)
    try {
      expect((await redeem(ticket(newMount(), { ...claims, e: 1 }), { on: again })).status).toBe(401)
      expect((await control('revoke', { userId: user, displayId: 'porch', epoch: 1 }, undefined, { on: again })).json()).toEqual({ epoch: 2 })
      expect((await redeem(ticket(newMount(), { ...claims, e: 2 }), { on: again })).status).toBe(303)
    } finally {
      await again.close()
    }
  })
})

describe('what is remembered', () => {
  /** How many of one kind a service remembers now. */
  const rows = async (own: Content, kind: 'signed_out' | 'spent' | 'deleted') => (await own.noted())[kind]

  test('what is remembered is one file of lines that another service reads, and one beside it by which only one changes it at a time', async () => {
    const own = make()
    try {
      await control('revoke', { userId: USER, displayId: 'd0', epoch: 2 }, undefined, { on: own.content })
    } finally {
      await own.content.close()
    }
    // Held open, the folder could not be removed on Windows
    expect(readdirSync(own.settings.data).sort()).toEqual(['records', 'records.lock'])
    const kept = readFileSync(path.join(own.settings.data, 'records'), 'utf8').trim().split('\n')
    expect(kept.map((line) => JSON.parse(line))).toEqual([['out', USER, 'd0', 2, expect.any(Number)]])
  })

  test('what was signed before an update that brought these records opens nothing: they do not know what of it was spent, signed out or deleted', async () => {
    const own = make()
    await own.content.close()
    rmSync(path.join(own.settings.data, 'records'))
    // As the release before kept it
    writeFileSync(path.join(own.settings.data, 'content.sqlite'), '')
    const again = createContent(own.settings)
    try {
      await seedFiles(PREFIX, SEED, again)
      const iat = now() - 3
      expect((await redeem(ticket(newMount(), {}, { iat }), { on: again })).status).toBe(401)
      expect(lines.at(-1)).toContain('from_before_an_update')
      expect((await redeem(ticket(newMount()), { on: again })).status).toBe(303)
    } finally {
      await again.close()
    }
  })

  test('a sign-out is remembered for as long as anything from before it could still be good, and is then cleared away', async () => {
    clock.start()
    began = lines.length
    const own = make()
    const on = own.content
    try {
      const user = `user-${randomUUID()}`
      const prefix = `u/${user}/page/1/`
      await seedFiles(prefix, { 'index.html': INDEX }, on)
      const claims = { u: user, p: prefix }
      // A showing opened a moment before its display is signed out, and a ticket made then and not yet used
      const before = await open({ ...claims, d: 'd0' }, { on })
      for (let i = 0; i < 100; i++)
        expect((await control('revoke', { userId: user, displayId: `d${i}`, epoch: 2 }, undefined, { on })).json()).toEqual({ epoch: 2 })
      expect(await rows(own.content, 'signed_out')).toBe(100)
      expect((await show(`${before.at}/__it/keep`, { on })).status).toBe(401)
      // A day on, which is as long as any showing lasts: the number has not gone down
      clock.pass(24 * 3600)
      expect((await redeem(ticket(newMount(), { ...claims, d: 'd1', e: 1 }), { on })).status).toBe(401)
      expect((await control('revoke', { userId: user, displayId: 'd1', epoch: 1 }, undefined, { on })).json()).toEqual({ epoch: 2 })
      expect(await rows(own.content, 'signed_out')).toBe(100)
      // Past that, and past the minute a ticket lasts, nothing from before the sign-outs is left
      // to refuse. The backend gives a display its number with every ticket, so the next one says it again.
      clock.pass(3600)
      const next = await open({ ...claims, d: 'd1', e: 2 }, { on })
      expect((await show(`${next.at}/v/1/index.html`, { on })).status).toBe(200)
      expect(await rows(own.content, 'signed_out')).toBe(1)
      // Said as something learned, and not as word that was lost: nothing was known to compare it with
      expect(wrote((e) => e.event === 'revocation.learned' && e.d === 'd1')).toEqual({
        event: 'revocation.learned',
        u: user,
        d: 'd1',
        from: 0,
        to: 2,
        by: 'ticket',
      })
      // A lower number is remembered here, so a higher one in a ticket means word of a sign-out was lost
      await open({ ...claims, d: 'd1', e: 3 }, { on })
      expect(wrote((e) => e.event === 'revocation.learned' && e.to === 3)).toMatchObject({ level: 'warn', from: 2 })
      // And the showing from before it is over
      expect((await show(`${next.at}/v/1/index.html`, { on })).status).toBe(401)
    } finally {
      await on.close()
    }
  })

  test('a deletion is remembered for an hour, and is then cleared away', async () => {
    clock.start()
    const own = make()
    const on = own.content
    try {
      const person = `u/forgotten-${randomUUID()}/`
      for (let n = 0; n < 20; n++) expect((await control('delete', { prefix: `${person}page${n}/` }, undefined, { on })).status).toBe(200)
      expect(await rows(own.content, 'deleted')).toBe(20)
      // Within the hour each is still refused, and none has been cleared away
      clock.pass(3500)
      expect((await control('stage', { prefix: `${person}page0/1/`, files: [entry('index.html', 'x')] }, undefined, { on })).status).toBe(409)
      expect(await rows(own.content, 'deleted')).toBe(20)
      // Past it, the next deletion clears them: only that one is left
      clock.pass(200)
      expect((await control('delete', { prefix: `${person}another/` }, undefined, { on })).status).toBe(200)
      expect(await rows(own.content, 'deleted')).toBe(1)
    } finally {
      await on.close()
    }
  })

  test('a spent ticket is remembered until it could not be used anyway, and is then cleared away', async () => {
    clock.start()
    const own = make()
    const on = own.content
    try {
      const tickets = await Promise.all(Array.from({ length: 30 }, () => ticket(newMount())))
      for (const t of tickets) expect((await redeem(t, { on })).status).toBe(303)
      expect(await rows(own.content, 'spent')).toBe(30)
      clock.pass(30)
      expect((await redeem(tickets[0]!, { on })).status).toBe(401)
      clock.pass(600)
      expect((await redeem(ticket(newMount()), { on })).status).toBe(303)
      expect(await rows(own.content, 'spent')).toBe(1)
    } finally {
      await on.close()
    }
  })
})

describe('what only the backend may ask', () => {
  ownService()

  test("control messages need the backend's signature, for control, for that very operation and that very body", async () => {
    const body = { userId: 'x', displayId: 'y', epoch: 1 }
    const h = sha256(JSON.stringify(body))
    expect((await control('revoke', body, 'nonsense')).status).toBe(401)
    expect((await control('revoke', body, await sign('it-control', 'revoke', { h }, { key: stranger.privateKey }))).status).toBe(401)
    expect((await control('revoke', body, await sign('it-content', 'revoke', { h }))).status).toBe(401)
    expect((await control('revoke', body, await sign('it-control', 'delete', { h }))).status).toBe(401)
    expect((await control('revoke', body, await sign('it-control', 'revoke', { h }, { iat: now() - 600 }))).status).toBe(401)
    expect((await door('/control/revoke', { method: 'POST', body: JSON.stringify(body) })).status).toBe(401)
    // A message that was signed for one body cannot be sent with another
    expect((await control('revoke', { ...body, epoch: 99 }, await sign('it-control', 'revoke', { h }))).status).toBe(401)
    expect((await control('revoke', body, await sign('it-control', 'revoke', {}))).status).toBe(401)
    expect((await control('revoke', body, await sign('it-control', 'revoke', { h }))).status).toBe(200)
    expect((await control('revoke', { userId: 'x' })).status).toBe(400)
    // And they are not the pages' port's to take
    const onThePagesPort = await show('/control/revoke', {
      method: 'POST',
      headers: { authorization: `Bearer ${await sign('it-control', 'revoke', { h })}` },
      body: JSON.stringify(body),
    })
    expect(onThePagesPort.status).toBe(405)
  })

  test('a message that did not come from this machine is not looked at, however it is signed', async () => {
    const body = { userId: 'x', displayId: 'away', epoch: 5 }
    for (const address of ['192.168.1.9', '10.0.0.1', '::ffff:192.168.1.9', 'fe80::1', '127.0.0.1.evil.example', '']) {
      const r = await control('revoke', body, undefined, { address })
      expect([address, r.status, r.buf.length]).toEqual([address, 404, 0])
    }
    // Nothing was raised
    expect((await control('revoke', { ...body, epoch: 0 })).json()).toEqual({ epoch: 0 })
    for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.0.0.53'])
      expect((await control('revoke', body, undefined, { address })).json(), address).toEqual({ epoch: 5 })
  })

  test('a version’s files can only be declared whole and well formed', async () => {
    const prefix = `u/${USER}/declare/1/`
    const ok = [entry('index.html', 'x')]
    expect((await stage(prefix, ok)).status).toBe(200)
    expect((await stage(`u/${USER}/declare/`, ok)).status).toBe(400)
    expect((await stage(prefix, [])).status).toBe(400)
    expect((await stage(prefix, [{ path: '../x', size: 1, sha256: sha256('x') }])).status).toBe(400)
    expect((await stage(prefix, [{ path: 'x', size: -1, sha256: sha256('x') }])).status).toBe(400)
    expect((await stage(prefix, [{ path: 'x', size: 1, sha256: 'nope' }])).status).toBe(400)
  })

  test('verify reports files that are missing, the wrong size, changed, or there without having been declared', async () => {
    const files = [
      entry('index.html', INDEX),
      entry('asset.js', 'window.loaded = true'),
      entry('media.bin', MEDIA),
      entry('docs/read me.txt', 'spaces are fine'),
    ]
    expect((await control('verify', { prefix: PREFIX, files })).json()).toEqual({ ok: true, missing: [] })
    const bad = [
      files[0]!,
      files[2]!,
      { path: 'never-uploaded.js', size: 1, sha256: sha256('x') },
      { path: 'asset.js', size: 999, sha256: sha256('window.loaded = true') },
      { path: 'docs/read me.txt', size: 15, sha256: sha256('different') },
    ]
    expect((await control('verify', { prefix: PREFIX, files: bad })).json()).toEqual({
      ok: false,
      missing: ['never-uploaded.js', 'asset.js', 'docs/read me.txt'],
    })
    expect((await control('verify', { prefix: PREFIX, files: files.slice(0, 3) })).json()).toEqual({ ok: false, missing: ['(not declared) docs/read me.txt'] })
    expect((await control('verify', { prefix: `u/${USER}/page1/`, files })).status).toBe(400)
  })

  test('verify reads what is on the disk now, so a file that was changed there after it arrived is found out', async () => {
    const own = make()
    try {
      const prefix = `u/${USER}/kept/1/`
      const files = [entry('index.html', 'as it was published')]
      expect((await control('stage', { prefix, files }, undefined, { on: own.content })).status).toBe(200)
      expect((await upload('index.html', 'as it was published', { prefix, on: own.content })).status).toBe(200)
      expect((await control('verify', { prefix, files }, undefined, { on: own.content })).json()).toEqual({ ok: true, missing: [] })
      // The same length, and other words
      const [kept] = filesUnder(path.join(own.settings.dir, 'u'))
      writeFileSync(path.join(own.settings.dir, 'u', kept!), 'as it was publishe!')
      expect((await control('verify', { prefix, files }, undefined, { on: own.content })).json()).toEqual({ ok: false, missing: ['index.html'] })
    } finally {
      await own.content.close()
    }
  })

  test('delete removes everything under a prefix and nothing beside it, and refuses a prefix that is too wide', async () => {
    const user = `user-${randomUUID()}`
    const keep = `u/${user}/keep/1/`,
      gone = `u/${user}/gone/1/`
    await seedFiles(keep, { 'index.html': 'keep' })
    await seedFiles(gone, { 'index.html': 'gone', 'deep/file.txt': 'gone too' })
    // Two files, and the list of what was declared for them
    expect((await control('delete', { prefix: `u/${user}/gone/` })).json()).toEqual({ removed: 3, more: false })
    // With the declaration gone, the grant for that version allows nothing any more
    expect((await upload('index.html', 'gone', { prefix: gone })).status).toBe(403)
    expect((await control('verify', { prefix: gone, files: [] })).json()).toEqual({ ok: true, missing: [] })
    const one = (prefix: string, text: string) =>
      control('verify', { prefix, files: [{ path: 'index.html', size: text.length, sha256: sha256(text) }] }).then((r) => r.json().ok)
    expect([await one(keep, 'keep'), await one(gone, 'gone')]).toEqual([true, false])
    for (const prefix of ['', 'u/', '/', 'u', `u/${user}`, `u/${user}/../`, 'elsewhere/x/', '../', `u/${user}/keep/1/../../`])
      expect((await control('delete', { prefix })).status, prefix).toBe(400)
    // Asked again, there is nothing left to remove
    expect((await control('delete', { prefix: `u/${user}/gone/` })).json()).toEqual({ removed: 0, more: false })
    // Everything of one person's goes the same way
    expect((await control('delete', { prefix: `u/${user}/` })).json()).toEqual({ removed: 2, more: false })
    expect(await one(keep, 'keep')).toBe(false)
  })
})

describe('everything of one person’s, deleted', () => {
  test('is told to whoever runs the service once the last of it is gone, by the person’s id, and of nothing less than a whole person', async () => {
    const told: string[] = []
    const own = make({ erased: (person) => void told.push(person) })
    const on = own.content
    try {
      const person = `erased-${randomUUID()}`
      await seedFiles(`u/${person}/page/1/`, { 'index.html': 'x' }, on)
      await seedFiles(`u/${person}/page/2/`, { 'index.html': 'y' }, on)
      await seedFiles(`u/${person}/another/1/`, { 'index.html': 'z' }, on)
      // A version and a page are not a person
      expect((await control('delete', { prefix: `u/${person}/page/1/` }, undefined, { on })).status).toBe(200)
      expect((await control('delete', { prefix: `u/${person}/page/` }, undefined, { on })).status).toBe(200)
      expect(told).toEqual([])
      expect((await control('delete', { prefix: `u/${person}/` }, undefined, { on })).json()).toEqual({ removed: 2, more: false })
      expect(told).toEqual([person])
      // Asked again, as the backend asks until it is answered, it is told again
      expect((await control('delete', { prefix: `u/${person}/` }, undefined, { on })).json()).toEqual({ removed: 0, more: false })
      expect(told).toEqual([person, person])
      // A message that does not check out tells nothing
      expect((await control('delete', { prefix: `u/${person}/` }, 'nonsense', { on })).status).toBe(401)
      expect((await control('delete', { prefix: `u/${person}/` }, undefined, { on, address: '192.168.1.9' })).status).toBe(404)
      expect(told).toHaveLength(2)
    } finally {
      await on.close()
    }
  })

  test('is not answered as done while whoever runs the service could not do its part, so that the backend asks again', async () => {
    let fails = true
    const told: string[] = []
    const own = make({
      erased: async (person) => {
        told.push(person)
        if (fails) throw Object.assign(new Error('a private path'), { code: 'EBUSY' })
      },
    })
    const on = own.content
    began = lines.length
    try {
      const person = `erased-${randomUUID()}`
      await seedFiles(`u/${person}/page/1/`, { 'index.html': 'x' }, on)
      const failed = await control('delete', { prefix: `u/${person}/` }, undefined, { on })
      expect([failed.status, failed.buf.length]).toEqual([500, 0])
      // Written down by the kind of trouble it was, and nothing of its own words
      expect(written().at(-1)).toMatchObject({ event: 'unexpected', level: 'error', part: 'control', kind: 'EBUSY' })
      expect(JSON.stringify(written())).not.toContain('a private path')
      fails = false
      expect((await control('delete', { prefix: `u/${person}/` }, undefined, { on })).json()).toEqual({ removed: 0, more: false })
      expect(told).toEqual([person, person])
    } finally {
      await on.close()
    }
  })
})

describe('a version that was deleted', () => {
  ownService(false)

  test('stays deleted: the message that declared its files, sent again, declares nothing, and its grant uploads nothing', async () => {
    const prefix = `u/${USER}/replayed/1/`
    const data = 'revived'
    const body = { prefix, files: [entry('index.html', data)] }
    const message = await sign('it-control', 'stage', { h: sha256(JSON.stringify(body)) })
    const grant = await grantFor(prefix)
    expect((await control('stage', body, message)).status).toBe(200)
    expect((await upload('index.html', data, { prefix, grant })).status).toBe(200)
    expect((await control('delete', { prefix })).json()).toEqual({ removed: 2, more: false })
    expect((await upload('index.html', data, { prefix, grant })).status).toBe(403)
    // The very message, while it is still good: it arrived late, or someone kept it
    const again = await control('stage', body, message)
    expect([again.status, again.buf.length]).toEqual([409, 0])
    expect((await upload('index.html', data, { prefix, grant })).status).toBe(403)
    // Nor does one the backend signs afresh
    expect((await control('stage', body)).status).toBe(409)
    expect((await upload('index.html', data, { prefix, grant })).status).toBe(403)
    expect(wrote((e) => e.event === 'control.refused' && e.reason === 'version_deleted')).toMatchObject({ op: 'stage' })
    expect((await control('verify', { prefix, files: [] })).json()).toEqual({ ok: true, missing: [] })
    // Another version of the same page is declared as usual
    expect((await stage(`u/${USER}/replayed/2/`, [entry('index.html', data)])).status).toBe(200)
  })

  // What a folder lets its owner do is another thing on Windows, and whoever may do anything is stopped by none of it
  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'whose folder cannot be removed is not answered as a deletion that got part of the way: the backend is told it failed, each time, until the folder can be',
    async () => {
      const own = make()
      const on = own.content
      began = lines.length
      const prefix = `u/${USER}/stuck/1/`
      // The folder above the version's, where what was declared is kept, may be read and not written: the version's own folder cannot be taken out of it
      const above = path.join(own.settings.dir, 'manifest', 'u', USER, 'stuck')
      try {
        await seedFiles(prefix, { 'index.html': INDEX }, on)
        chmodSync(above, 0o500)
        for (let i = 0; i < 3; i++) {
          const told = await control('delete', { prefix }, undefined, { on })
          expect([told.status, told.buf.length]).toEqual([500, 0])
        }
        expect(wrote((e) => e.event === 'unexpected' && e.part === 'control')).toMatchObject({ kind: 'EACCES' })
        // It is deleted all the same to whoever asks for it: nothing of it is shown or taken
        expect((await redeem(ticket(newMount(), { p: prefix }), { on })).status).toBe(401)
        expect((await upload('index.html', INDEX, { prefix, on })).status).toBe(403)
        chmodSync(above, 0o700)
        expect((await control('delete', { prefix }, undefined, { on })).json()).toEqual({ removed: 1, more: false })
        expect(filesUnder(path.join(own.settings.dir, 'u', USER, 'stuck'))).toEqual([])
      } finally {
        chmodSync(above, 0o700)
        await on.close()
      }
    },
  )

  test('deleted at the very moment its files are being declared: nothing stays declared, and a message that comes after writes nothing at all', async () => {
    const own = make()
    const on = own.content
    began = lines.length
    try {
      const prefix = `u/${USER}/raced/1/`
      const body = { prefix, files: [entry('index.html', 'x')] }
      // The message has been looked at, and its version was not deleted then. Before anything is written, it is
      const held = await atTheNextFolder()
      const staging = control('stage', body, undefined, { on })
      await held.reached
      expect((await control('delete', { prefix }, undefined, { on })).json()).toEqual({ removed: 0, more: false })
      held.goOn()
      const staged = await staging
      expect([staged.status, staged.buf.length]).toEqual([409, 0])
      expect(wrote((e) => e.event === 'control.refused' && e.reason === 'version_deleted')).toMatchObject({ op: 'stage' })
      // What was written in between is gone again, and nothing can be uploaded under it
      expect(filesUnder(path.join(own.settings.dir, 'manifest'))).toEqual([])
      expect((await upload('index.html', 'x', { prefix, on })).status).toBe(403)
      // Told again now that it is deleted, the service does not so much as make a folder
      const made = vi.mocked(fsp.mkdir).mock.calls.length
      expect((await control('stage', body, undefined, { on })).status).toBe(409)
      expect(vi.mocked(fsp.mkdir).mock.calls.length).toBe(made)
    } finally {
      await on.close()
    }
  })

  test('deleted with everything of its person’s while one of its files is arriving: at no moment is the file on the disk, for a service that ended just then to leave there for good', async () => {
    const own = make()
    const on = own.content
    began = lines.length
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open
    try {
      const person = 'erased-late'
      const prefix = `u/${person}/arriving/1/`
      expect((await control('stage', { prefix, files: [entry('index.html', 'hello')] }, undefined, { on })).status).toBe(200)
      // The upload has read what was declared, and found its file there. Before it writes anything, everything of the person's is deleted,
      // and the backend is told so: from then it asks for nothing of theirs to be deleted again
      const held = await atTheNextFolder()
      const uploading = upload('index.html', 'hello', { prefix, on })
      await held.reached
      expect((await control('delete', { prefix: `u/${person}/` }, undefined, { on })).json()).toEqual({ removed: 1, more: false })
      // Whatever the service opens from here on, it is looked at whether a file of the person's lies under the folder at that moment
      let lay = false
      vi.mocked(fsp.open).mockImplementation((async (...given: Parameters<typeof real>) => {
        if (filesUnder(path.join(own.settings.dir, 'u')).length > 0) lay = true
        return real(...given)
      }) as typeof real)
      held.goOn()
      const uploaded = await uploading
      expect([uploaded.status, uploaded.buf.length]).toEqual([403, 0])
      expect(lay).toBe(false)
      expect(filesUnder(path.join(own.settings.dir, 'u'))).toEqual([])
      expect(existsSync(path.join(own.settings.dir, 'u', person))).toBe(false)
      expect(arrivingUnder(path.join(own.settings.dir, 'tmp'))).toEqual([])
    } finally {
      vi.mocked(fsp.open).mockImplementation(real)
      await on.close()
    }
  })

  test.each([0, 3601])(
    'two uploads arriving while their person is deleted leave no bytes in a recreated folder, even after waiting %i seconds',
    async (delay) => {
      clock.start()
      const own = make()
      const on = own.content
      const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
      const pause = () => {
        let release!: () => void
        const promise = new Promise<void>((resolve) => {
          release = resolve
        })
        return { promise, release }
      }
      const [firstWaiting, firstResume, secondWaiting, secondResume, secondMade, secondContinue] = Array.from({ length: 6 }, pause)
      const uploads: ReturnType<typeof upload>[] = []
      const found: string[] = []
      const person = 'erased-two-uploads'
      const prefix = `u/${person}/arriving/1/`
      const below = path.join(own.settings.dir, 'u', person)
      let deleted = false
      let first = true
      try {
        expect((await control('stage', { prefix, files: [entry('index.html', 'private bytes')] }, undefined, { on })).status).toBe(200)
        vi.mocked(fsp.open).mockImplementation((async (...given: Parameters<typeof real.open>) => {
          // The first upload has checked its declaration, but has not yet written its temporary file.
          if (first && String(given[0]).startsWith(path.join(own.settings.dir, 'tmp') + path.sep)) {
            first = false
            firstWaiting!.release()
            await firstResume!.promise
          }
          // Opening the version folder follows the rename and precedes the upload handler's cleanup.
          if (deleted) for (const file of filesUnder(below)) found.push(readFileSync(path.join(below, file), 'utf8'))
          return real.open(...given)
        }) as typeof real.open)
        uploads.push(upload('index.html', 'private bytes', { prefix, on }))
        await firstWaiting!.promise
        vi.mocked(fsp.mkdir).mockImplementationOnce((async (...given: Parameters<typeof real.mkdir>) => {
          secondWaiting!.release()
          await secondResume!.promise
          const made = await real.mkdir(...given)
          secondMade!.release()
          await secondContinue!.promise
          return made
        }) as typeof real.mkdir)
        uploads.push(upload('index.html', 'private bytes', { prefix, on }))
        await secondWaiting!.promise
        expect((await control('delete', { prefix: `u/${person}/` }, undefined, { on })).json()).toEqual({ removed: 1, more: false })
        deleted = true
        // The second upload recreates the folder, then the first finishes before the second checks its declaration again.
        secondResume!.release()
        await secondMade!.promise
        clock.pass(delay)
        firstResume!.release()
        expect((await uploads[0]!).status).toBe(403)
        secondContinue!.release()
        expect((await uploads[1]!).status).toBe(403)
        expect(found).toEqual([])
        expect(filesUnder(below)).toEqual([])
        expect(arrivingUnder(path.join(own.settings.dir, 'tmp'))).toEqual([])
      } finally {
        firstResume!.release()
        secondResume!.release()
        secondContinue!.release()
        vi.mocked(fsp.open).mockImplementation(real.open)
        vi.mocked(fsp.mkdir).mockImplementation(real.mkdir)
        await Promise.allSettled(uploads)
        await on.close()
      }
    },
  )

  test('deleted at the very moment one of its files is arriving: the file is not kept', async () => {
    const own = make()
    const on = own.content
    began = lines.length
    try {
      const prefix = `u/${USER}/arriving/1/`
      expect((await control('stage', { prefix, files: [entry('index.html', 'hello')] }, undefined, { on })).status).toBe(200)
      // The upload has read what was declared, and found its file there. Before it writes anything, the version is deleted
      const held = await atTheNextFolder()
      const uploading = upload('index.html', 'hello', { prefix, on })
      await held.reached
      expect((await control('delete', { prefix }, undefined, { on })).json()).toEqual({ removed: 1, more: false })
      held.goOn()
      const uploaded = await uploading
      expect([uploaded.status, uploaded.buf.length]).toEqual([403, 0])
      expect(wrote((e) => e.event === 'upload.refused' && e.reason === 'version_deleted_meanwhile')).toMatchObject({ prefix })
      // Neither the file nor the folders made for it are left
      expect(filesUnder(path.join(own.settings.dir, 'u'))).toEqual([])
      expect(existsSync(path.join(own.settings.dir, 'u', USER, 'arriving'))).toBe(false)
      expect(arrivingUnder(path.join(own.settings.dir, 'tmp'))).toEqual([])
    } finally {
      await on.close()
    }
  })

  test('takes nothing new when it was its page, or its person, that was deleted', async () => {
    const files = [entry('index.html', 'x')]
    const person = `u/gone-${randomUUID()}/`
    expect((await stage(`${person}page/1/`, files)).status).toBe(200)
    expect((await control('delete', { prefix: `${person}page/` })).status).toBe(200)
    expect((await stage(`${person}page/1/`, files)).status).toBe(409)
    expect((await stage(`${person}page/2/`, files)).status).toBe(409)
    // Another page of the same person is untouched
    expect((await stage(`${person}another/1/`, files)).status).toBe(200)
    expect((await control('delete', { prefix: person })).status).toBe(200)
    expect((await stage(`${person}another/2/`, files)).status).toBe(409)
    expect((await stage(`${person}new/1/`, files)).status).toBe(409)
    // And a person whose name only begins the same is another person
    expect((await stage(`${person.slice(0, -1)}x/page/1/`, files)).status).toBe(200)
  })

  test('ends every showing of it at once, and a ticket made for it opens nothing, whether it was the version, its page or its person that was deleted', async () => {
    const person = `shown-${randomUUID()}`
    const [first, second, beside] = [`u/${person}/page/1/`, `u/${person}/page/2/`, `u/${person}/another/1/`]
    await seedFiles(first, { 'index.html': 'FIRST' })
    await seedFiles(second, { 'index.html': 'SECOND' })
    await seedFiles(beside, { 'index.html': 'BESIDE' })
    // A person whose name only begins the same is another person
    const neighbour = `u/${person}x/page/1/`
    await seedFiles(neighbour, { 'index.html': 'NEIGHBOUR' })
    const of = (prefix: string) => ({ u: prefix.split('/')[1]!, p: prefix, v: prefix.split('/')[3]! })
    const [one, two, other, next] = [await open(of(first)), await open(of(second)), await open(of(beside)), await open(of(neighbour))]
    const going = async (shown: Opened) => (await show(`${shown.at}/__it/keep`)).status
    // Tickets the site was given and has not yet used
    const [forFirst, forSecond, forBeside] = [ticket(newMount(), of(first)), ticket(newMount(), of(second)), ticket(newMount(), of(beside))]
    expect([await going(one), await going(two), await going(other), await going(next)]).toEqual([204, 204, 204, 204])

    // One version: its showing is over, and the document that is still open hears so when it asks to be kept
    expect((await control('delete', { prefix: first })).status).toBe(200)
    expect([await going(one), (await show(`${one.at}/v/1/index.html`)).status]).toEqual([401, 401])
    expect((await redeem(forFirst)).status).toBe(401)
    expect([await going(two), await going(other)]).toEqual([204, 204])
    // Its page: every version's
    expect((await control('delete', { prefix: `u/${person}/page/` })).status).toBe(200)
    expect([await going(two), (await show(`${two.at}/v/2/index.html`)).status]).toEqual([401, 401])
    expect((await redeem(forSecond)).status).toBe(401)
    // Nor does a ticket signed after it was deleted open anything
    expect((await redeem(ticket(newMount(), of(second)))).status).toBe(401)
    expect(await going(other)).toBe(204)
    // Its person: everything of theirs
    expect((await control('delete', { prefix: `u/${person}/` })).status).toBe(200)
    expect(await going(other)).toBe(401)
    expect((await redeem(forBeside)).status).toBe(401)
    // And nobody else's
    expect([await going(next), (await show(`${next.at}/v/1/index.html`)).text]).toEqual([204, 'NEIGHBOUR'])
    expect((await redeem(ticket(newMount(), of(neighbour)))).status).toBe(303)
    // It is written down that they ended, and why a ticket was refused
    expect(wrote((e) => e.event === 'control.delete' && e.prefix === first)).toMatchObject({ showings: 1 })
    expect(wrote((e) => e.event === 'control.delete' && e.prefix === `u/${person}/page/`)).toMatchObject({ showings: 1 })
    expect(wrote((e) => e.event === 'ticket.refused' && e.reason === 'deleted')).toMatchObject({ u: person, d: 'display1' })
  })

  test('ends a showing that another service has open on the same folder, which was not the one told of the deletion', async () => {
    const one = make()
    const two = createContent(one.settings)
    try {
      const prefix = `u/shared-${randomUUID()}/page/1/`
      await seedFiles(prefix, { 'index.html': 'x' }, one.content)
      const shown = await open({ u: prefix.split('/')[1]!, p: prefix }, { on: one.content })
      expect((await show(`${shown.at}/__it/keep`, { on: one.content })).status).toBe(204)
      expect((await control('delete', { prefix }, undefined, { on: two })).status).toBe(200)
      expect((await show(`${shown.at}/__it/keep`, { on: one.content })).status).toBe(401)
      expect((await show(`${shown.at}/v/1/index.html`, { on: one.content })).status).toBe(401)
      expect(wrote((e) => e.event === 'showing.refused' && e.reason === 'deleted')).toMatchObject({ d: 'display1' })
    } finally {
      await one.content.close()
      await two.close()
    }
  })

  test('is still deleted when the service starts again', async () => {
    const first = make()
    const prefix = `u/${USER}/remembered/1/`
    const body = { prefix, files: [entry('index.html', 'x')] }
    const message = await sign('it-control', 'stage', { h: sha256(JSON.stringify(body)) })
    expect((await control('stage', body, message, { on: first.content })).status).toBe(200)
    expect((await control('delete', { prefix }, undefined, { on: first.content })).status).toBe(200)
    await first.content.close()
    const again = createContent(first.settings)
    try {
      expect((await control('stage', body, message, { on: again })).status).toBe(409)
      expect((await upload('index.html', 'x', { prefix, on: again })).status).toBe(403)
    } finally {
      await again.close()
    }
  })

  test('is remembered for longer than anything signed before it was deleted stays good', async () => {
    clock.start()
    const prefix = `u/${USER}/later/1/`
    const body = { prefix, files: [entry('index.html', 'x')] }
    const message = await sign('it-control', 'stage', { h: sha256(JSON.stringify(body)) })
    const grant = await grantFor(prefix)
    expect((await control('stage', body, message)).status).toBe(200)
    expect((await control('delete', { prefix })).status).toBe(200)
    // The grant is good for a quarter of an hour, and the message for a minute
    clock.pass(16 * 60)
    expect((await control('stage', body)).status).toBe(409)
    expect((await control('stage', body, message)).status).toBe(401)
    expect((await upload('index.html', 'x', { prefix, grant })).status).toBe(401)
  })
})

describe('files sent with actions', () => {
  ownService(false)
  const PHOTO = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7) % 256))
  const NOTES = Buffer.from('a,b\n1,2\n')
  const filePrefix = (id: string, page = 'page1') => `u/${USER}/${page}/f${id}/`
  const readGrant = (prefix: string, opts: Parameters<typeof sign>[3] = {}) => sign('it-download', prefix, { p: prefix }, opts)
  const download = async (prefix: string, over: { grant?: string | null; name?: string; range?: string } = {}) =>
    door(`/download/${over.name ?? '1'}`, {
      headers: {
        ...(over.grant === null ? {} : { authorization: `Bearer ${over.grant ?? (await readGrant(prefix))}` }),
        ...(over.range ? { range: over.range } : {}),
      },
    })

  test('are read back in parts by where each begins and ends, for a file larger than one answer carries', async () => {
    const prefix = filePrefix('ranges')
    await stage(prefix, [entry('1', PHOTO)])
    expect((await upload('1', PHOTO, { prefix })).status).toBe(200)
    const first = await download(prefix, { range: 'bytes=0-99999' })
    expect([first.status, first.headers.get('content-range'), first.headers.get('content-length'), first.buf.equals(PHOTO.subarray(0, 100_000))]).toEqual([
      206,
      `bytes 0-99999/${PHOTO.length}`,
      '100000',
      true,
    ])
    const rest = await download(prefix, { range: `bytes=100000-${PHOTO.length + 5000}` })
    expect([rest.status, rest.headers.get('content-range'), rest.buf.equals(PHOTO.subarray(100_000))]).toEqual([
      206,
      `bytes 100000-${PHOTO.length - 1}/${PHOTO.length}`,
      true,
    ])
    const past = await download(prefix, { range: `bytes=${PHOTO.length}-` })
    expect([past.status, past.headers.get('content-range'), past.buf.length]).toEqual([416, `bytes */${PHOTO.length}`, 0])
    // Asked for with no range, it is given whole, and says that it may be asked for in parts
    const whole = await download(prefix)
    expect([whole.status, whole.headers.get('accept-ranges'), whole.buf.equals(PHOTO)]).toEqual([200, 'bytes', true])
  })

  test('are declared by their numbers in order, and held to what one action may carry', async () => {
    const prefix = filePrefix('declared')
    const big = (size: number, path: string) => ({ path, size, sha256: sha256('x') })
    expect((await stage(prefix, [entry('photo.jpg', PHOTO)])).status).toBe(400)
    expect((await stage(prefix, [entry('2', PHOTO)])).status).toBe(400)
    expect((await stage(prefix, [entry('1', PHOTO), entry('3', NOTES)])).status).toBe(400)
    expect((await stage(prefix, [big(LIMITS.actionFileBytes + 1, '1')])).status).toBe(400)
    expect((await stage(prefix, [big(LIMITS.actionFileBytes, '1'), big(LIMITS.actionFileBytes, '2'), big(1, '3')])).status).toBe(400)
    expect(
      (
        await stage(
          prefix,
          Array.from({ length: 11 }, (_, i) => big(1, String(i + 1))),
        )
      ).status,
    ).toBe(400)
    // A prefix that names no file, or names one with something more after it, is no place for one
    expect((await stage(`u/${USER}/page1/f/`, [entry('1', PHOTO)])).status).toBe(400)
    expect((await stage(`u/${USER}/page1/fx/y/`, [entry('1', PHOTO)])).status).toBe(400)
    expect((await stage(prefix, [entry('1', PHOTO), entry('2', NOTES)])).status).toBe(200)
  })

  test('are uploaded under their grant, checked as they arrive, and read back whole by a machine with a grant to read them', async () => {
    const prefix = filePrefix('read')
    const files = [entry('1', PHOTO), entry('2', NOTES)]
    await stage(prefix, files)
    expect((await upload('1', PHOTO.subarray(1), { prefix, sha: sha256(PHOTO) })).status).toBe(400)
    expect((await upload('1', PHOTO, { prefix })).status).toBe(200)
    expect((await control('verify', { prefix, files })).json()).toEqual({ ok: false, missing: ['2'] })
    expect((await upload('2', NOTES, { prefix })).status).toBe(200)
    expect((await control('verify', { prefix, files })).json()).toEqual({ ok: true, missing: [] })
    const got = await download(prefix)
    expect(got.status).toBe(200)
    expect(sha256(got.buf)).toBe(sha256(PHOTO))
    expect((await download(prefix, { name: '2' })).text).toBe(NOTES.toString())
    // Bytes to be saved, never something to be shown on the site's port
    expect(got.headers.get('content-type')).toBe('application/octet-stream')
    expect(got.headers.get('content-disposition')).toBe('attachment')
    expect(got.headers.get('content-length')).toBe(String(PHOTO.length))
    expect(got.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox; frame-ancestors 'none'")
    expect([got.headers.get('x-content-type-options'), got.headers.get('cache-control'), got.headers.has('set-cookie')]).toEqual(['nosniff', 'no-store', false])
    // A number that was not declared is not there
    expect((await download(prefix, { name: '3' })).status).toBe(404)
  })

  test('are read only with a grant for reading those very files, signed by the backend', async () => {
    const prefix = filePrefix('guarded')
    await seedFiles(prefix, { '1': PHOTO })
    const other = filePrefix('someone-else')
    const refusals = {
      none: (await download(prefix, { grant: null })).status,
      nonsense: (await download(prefix, { grant: 'nonsense' })).status,
      toUpload: (await download(prefix, { grant: await grantFor(prefix) })).status,
      ofAStranger: (await download(prefix, { grant: await readGrant(prefix, { key: stranger.privateKey }) })).status,
      forAVersion: (await download(prefix, { grant: await sign('it-download', PREFIX, { p: PREFIX }) })).status,
      saidOfAnother: (await download(prefix, { grant: await sign('it-download', other, { p: prefix }) })).status,
      expired: (await download(prefix, { grant: await readGrant(prefix, { iat: now() - 120, seconds: 60 }) })).status,
      underAnotherName: (await download(prefix, { name: 'index.html' })).status,
      outOfTheFolder: (await download(prefix, { name: '..%2F1' })).status,
    }
    expect(refusals).toEqual({
      none: 401,
      nonsense: 401,
      toUpload: 401,
      ofAStranger: 401,
      forAVersion: 401,
      saidOfAnother: 401,
      expired: 401,
      underAnotherName: 401,
      outOfTheFolder: 401,
    })
    // Not by any other method, and not on the pages' port, where a page could ask for it
    expect((await door('/download/1', { method: 'POST', headers: { authorization: `Bearer ${await readGrant(prefix)}` }, body: '{}' })).status).toBe(404)
    expect((await show('/download/1', { headers: { authorization: `Bearer ${await readGrant(prefix)}` } })).status).toBe(404)
    // A file that was declared and never arrived is not there to read
    const empty = filePrefix('never-arrived')
    await stage(empty, [entry('1', PHOTO)])
    expect((await download(empty)).status).toBe(404)
    // And nothing of a grant or a file's name is written down: where it was going, and why it was refused
    const said = lines.slice(began).join('\n')
    expect(said).toContain('"event":"download.refused"')
    expect(said).not.toContain('nonsense')
  })

  test('arriving whole after their grant ran out, are not kept, and are answered so that a fresh grant is asked for, which takes them', async () => {
    const prefix = filePrefix('slow-line')
    await stage(prefix, [entry('1', PHOTO)])
    let send!: ReadableStreamDefaultController<Uint8Array>
    let reading!: () => void
    const reached = new Promise<void>((resolve) => {
      reading = resolve
    })
    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          send = controller
        },
        pull() {
          reading()
        },
      },
      { highWaterMark: 0 },
    )
    clock.start()
    const request = new Request(`${SITE}/upload/1`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${await sign('it-upload', prefix, { p: prefix }, { seconds: 60 })}`,
        'content-length': String(PHOTO.length),
        'x-it-sha256': sha256(PHOTO),
      },
      body: stream,
      duplex: 'half',
    } as RequestInit)
    const uploading = content.upload(request, { port: BASE, address: '127.0.0.1' })
    await reached
    // The line is slow: the grant runs out while the bytes are on their way
    clock.pass(120)
    send.enqueue(PHOTO)
    send.close()
    expect((await uploading).status).toBe(401)
    expect((await control('verify', { prefix, files: [entry('1', PHOTO)] })).json()).toEqual({ ok: false, missing: ['1'] })
    expect(wrote((e) => e.event === 'upload.refused' && e.reason === 'grant_expired_meanwhile')).toBeTruthy()
    // A fresh grant takes the same bytes
    expect((await upload('1', PHOTO, { prefix })).status).toBe(200)
    expect((await control('verify', { prefix, files: [entry('1', PHOTO)] })).json()).toEqual({ ok: true, missing: [] })
  })

  test('are gone once their action is deleted: they read as not there, and their grant to upload puts nothing back', async () => {
    const prefix = filePrefix('deleted')
    await seedFiles(prefix, { '1': PHOTO })
    const grant = await grantFor(prefix)
    expect((await control('delete', { prefix })).json()).toEqual({ removed: 2, more: false })
    expect((await download(prefix)).status).toBe(404)
    expect((await upload('1', PHOTO, { prefix, grant })).status).toBe(403)
    expect((await control('stage', { prefix, files: [entry('1', PHOTO)] })).status).toBe(409)
  })

  test('go with their page, and with everything of their person’s, beside the page’s versions', async () => {
    const onPage = filePrefix('with-page', 'goes')
    const version = `u/${USER}/goes/1/`
    await seedFiles(onPage, { '1': PHOTO })
    await seedFiles(version, { 'index.html': INDEX })
    expect((await control('delete', { prefix: `u/${USER}/goes/` })).json().more).toBe(false)
    expect((await download(onPage)).status).toBe(404)
    const kept = filePrefix('kept', 'stays')
    await seedFiles(kept, { '1': PHOTO })
    expect((await download(kept)).status).toBe(200)
    const person = 'user-erased'
    const theirs = `u/${person}/page1/fphoto/`
    await seedFiles(theirs, { '1': PHOTO })
    expect((await control('delete', { prefix: `u/${person}/` })).json().more).toBe(false)
    expect((await download(theirs)).status).toBe(404)
    // What was kept for another page, of the person whose files these tests read, is still there
    expect((await download(kept)).status).toBe(200)
  })
})

describe('the small page of a call', () => {
  ownService(false)
  const SMALL = '<p>Move 312 files to the Trash?</p><button onclick="It.action(\'move\')">Move them</button>'
  const callPrefix = (id: string, page = 'page1') => `u/${USER}/${page}/c${id}/`

  test('is declared as one file under its own name, no larger than a call may carry, and in a folder that names one call', async () => {
    const prefix = callPrefix('declared')
    const big = (size: number) => ({ path: 'index.html', size, sha256: sha256('x') })
    expect((await stage(prefix, [entry('page.html', SMALL)])).status).toBe(400)
    expect((await stage(prefix, [entry('index.html', SMALL), entry('more.js', 'x')])).status).toBe(400)
    expect((await stage(prefix, [big(LIMITS.attentionBytes + 1)])).status).toBe(400)
    expect((await stage(`u/${USER}/page1/c/`, [entry('index.html', SMALL)])).status).toBe(400)
    expect((await stage(`u/${USER}/page1/cx/y/`, [entry('index.html', SMALL)])).status).toBe(400)
    expect((await stage(prefix, [big(LIMITS.attentionBytes)])).status).toBe(200)
    expect((await stage(prefix, [entry('index.html', SMALL)])).status).toBe(200)
  })

  test('is uploaded under its grant, checked as it arrives, and nothing else is taken into its folder', async () => {
    const prefix = callPrefix('uploaded')
    const files = [entry('index.html', SMALL)]
    await stage(prefix, files)
    expect((await upload('index.html', `${SMALL}!`, { prefix, sha: sha256(SMALL) })).status).toBe(400)
    expect((await upload('more.js', 'x', { prefix })).status).toBe(403)
    // A grant for another call's folder, or for the page's own version, writes nothing here
    expect((await upload('index.html', SMALL, { prefix, grant: await grantFor(callPrefix('another')) })).status).toBe(403)
    expect((await control('verify', { prefix, files })).json()).toEqual({ ok: false, missing: ['index.html'] })
    expect((await upload('index.html', SMALL, { prefix })).status).toBe(200)
    expect((await control('verify', { prefix, files })).json()).toEqual({ ok: true, missing: [] })
    // No grant to read a file sent with an action reads it: it is shown, and never handed out
    const read = await sign('it-download', prefix, { p: prefix })
    expect((await door('/download/1', { headers: { authorization: `Bearer ${read}` } })).status).toBe(401)
  })

  test('is shown as a page is: from the pages’ port, under a token of its own, sandboxed, with It placed first and bound to the page the call is for', async () => {
    const prefix = callPrefix('shown')
    await seedFiles(prefix, { 'index.html': SMALL })
    // The page's own version is there beside it, and is no part of this showing
    await seedFiles(`u/${USER}/page1/7/`, { 'index.html': INDEX, 'asset.js': 'window.loaded = true' })
    const s = await open({ p: prefix, v: '7' })
    const r = await show(`${s.at}/v/7/index.html`, { headers: DOCUMENT })
    expect(r.status).toBe(200)
    expectConfined('the small page', r)
    // It is first, before the fragment's own markup, and says the page and the version the call is for
    expect(r.text.indexOf('window.__IT__=')).toBeLessThan(r.text.indexOf('<p>Move 312 files'))
    expect(r.text).toContain(`window.__IT__={"app":"${SITE}","id":"plan","version":7,"keep":"${s.at}/__it/keep"}`)
    expect(r.text).toContain(SMALL)
    expect((await show(`${s.at}/__it/keep`)).status).toBe(204)
    // Nothing of the page's version is served under the call's showing, and nothing of the call under the page's
    expect((await show(`${s.at}/v/7/asset.js`)).status).toBe(404)
    const page = await open({ p: `u/${USER}/page1/7/`, v: '7' })
    expect((await show(`${page.at}/v/7/index.html`, { headers: DOCUMENT })).text).toContain('<h1>Private page</h1>')
    expect(wrote((e) => e.event === 'showing.opened' && e.mount === s.m)).toMatchObject({ call: true, page: 'page1', version: '7' })
    expect(wrote((e) => e.event === 'showing.opened' && e.mount === page.m)?.call).toBeUndefined()
  })

  test('ends its showings when the call goes, and goes with its page and with everything of its person’s', async () => {
    const prefix = callPrefix('ended')
    await seedFiles(prefix, { 'index.html': SMALL })
    const s = await open({ p: prefix })
    expect((await control('delete', { prefix })).json()).toMatchObject({ more: false })
    expect((await show(`${s.at}/v/1/index.html`, { headers: DOCUMENT })).status).toBe(401)
    // A ticket made for it before it went opens nothing, and nothing is declared or uploaded under it again
    expect((await redeem(ticket(newMount(), { p: prefix }))).status).toBe(401)
    expect((await stage(prefix, [entry('index.html', SMALL)])).status).toBe(409)
    const onPage = callPrefix('with-page', 'goes')
    await seedFiles(onPage, { 'index.html': SMALL })
    const shown = await open({ p: onPage, a: 'goes' })
    expect((await control('delete', { prefix: `u/${USER}/goes/` })).json().more).toBe(false)
    expect((await show(`${shown.at}/v/1/index.html`, { headers: DOCUMENT })).status).toBe(401)
    expect((await control('verify', { prefix: onPage, files: [entry('index.html', SMALL)] })).json()).toEqual({ ok: false, missing: ['index.html'] })
  })
})

describe('files a version is given from an earlier one', () => {
  let settings: ContentSettings
  beforeAll(() => {
    began = lines.length
    const made = make()
    content = made.content
    settings = made.settings
  })
  afterEach(async () => {
    vi.mocked(linkSync).mockImplementation((await vi.importActual<typeof import('node:fs')>('node:fs')).linkSync)
  })
  afterAll(() => content.close())
  let pages = 0
  const pageOf = () => `u/${USER}/shared${++pages}`
  const large = randomBytes(3 * 1024 * 1024)
  /** Where a file of a version lies on the disk, and which file that is. */
  const at = (prefix: string, file: string, on = settings) => path.join(on.dir, ...prefix.split('/').filter(Boolean), sha256(file))
  const inode = (prefix: string, file: string, on = settings) => lstatSync(at(prefix, file, on), { bigint: true }).ino
  const have = async (prefix: string, files: ReturnType<typeof entry>[], on?: Content) =>
    (await control('stage', { prefix, files }, undefined, { on })).json().have
  const verified = async (prefix: string, files: ReturnType<typeof entry>[], on?: Content) =>
    (await control('verify', { prefix, files }, undefined, { on })).json()
  const WHOLE = { ok: true, missing: [] }

  test('are the same files, and only what is new has to be sent', async () => {
    const page = pageOf()
    await seedFiles(`${page}/1/`, { 'index.html': 'one', 'film.webm': large, 'app.js': 'app()' })
    const files = [entry('index.html', 'two'), entry('film.webm', large), entry('app.js', 'app()')]
    const next = `${page}/2/`
    expect(await have(next, files)).toEqual([1, 2])
    expect(inode(next, 'film.webm')).toBe(inode(`${page}/1/`, 'film.webm'))
    expect(await verified(next, files)).toEqual({ ok: false, missing: ['index.html'] })
    expect((await upload('index.html', 'two', { prefix: next })).status).toBe(200)
    expect(await verified(next, files)).toEqual(WHOLE)
    const { at: shown } = await open({ p: next, v: '2' })
    expect((await show(`${shown}/v/2/film.webm`)).buf.equals(large)).toBe(true)
    // The earlier version is as it was, and can go: what they share stays
    expect((await show(`${(await open({ p: `${page}/1/`, v: '1' })).at}/v/1/index.html`)).text).toBe('one')
    expect((await control('delete', { prefix: `${page}/1/` })).json()).toEqual({ removed: 4, more: false })
    expect(await verified(next, files)).toEqual(WHOLE)
    expect((await show(`${shown}/v/2/film.webm`)).buf.equals(large)).toBe(true)
    // The version after that has them from this one, and has them when it is declared again, as a publish that is gone on with is
    for (let i = 0; i < 2; i++) expect(await have(`${page}/3/`, files)).toEqual([0, 1, 2])
    // A command that sends one all the same replaces it in its own version alone
    expect((await upload('film.webm', large, { prefix: `${page}/3/` })).status).toBe(200)
    expect(inode(`${page}/3/`, 'film.webm')).not.toBe(inode(next, 'film.webm'))
    for (const n of [2, 3]) expect(await verified(`${page}/${n}/`, files)).toEqual(WHOLE)
  })

  test('are not looked for in another page, in another person’s, or among the files of actions', async () => {
    const page = pageOf()
    const words = entry('1', 'secret words')
    await seedFiles(`${page}/1/`, { '1': 'secret words' })
    for (const prefix of [`${pageOf()}/2/`, 'u/someone-else/shared1/2/', `${page}/fabc/`]) expect(await have(prefix, [words]), prefix).toEqual([])
    await seedFiles(`${pageOf()}/f1/`, { '1': 'sent with an action' })
    expect(await have(`u/${USER}/shared${pages}/2/`, [entry('1', 'sent with an action')])).toEqual([])
  })

  test('are never what was changed on the disk since, whether or not the service saw it arrive', async () => {
    const own = make()
    const page = pageOf()
    try {
      await seedFiles(`${page}/1/`, { 'index.html': 'one', 'film.webm': large }, own.content)
      const other = Buffer.from(large)
      other[100] = other[100]! ^ 1
      writeFileSync(at(`${page}/1/`, 'film.webm', own.settings), other)
      const files = [entry('index.html', 'one'), entry('film.webm', large)]
      expect(await have(`${page}/2/`, files, own.content)).toEqual([0])
      // A service that has only just started reads what it finds, and is held to that
      const later = createContent(own.settings)
      expect(await have(`${page}/3/`, files, later)).toEqual([0])
      expect(await verified(`${page}/3/`, files, later)).toEqual({ ok: false, missing: ['film.webm'] })
    } finally {
      await own.content.close()
    }
  })

  test('are copied where the disk gives no file a second name, and sent where the copy fails', async () => {
    const page = pageOf()
    const files = [entry('index.html', 'one'), entry('film.webm', large)]
    await seedFiles(`${page}/1/`, { 'index.html': 'one', 'film.webm': large })
    vi.mocked(linkSync).mockImplementation(() => {
      throw Object.assign(new Error('not here'), { code: 'EPERM' })
    })
    expect(await have(`${page}/2/`, files)).toEqual([0, 1])
    expect(inode(`${page}/2/`, 'film.webm')).not.toBe(inode(`${page}/1/`, 'film.webm'))
    expect(await verified(`${page}/2/`, files)).toEqual(WHOLE)
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open
    // The disk fills up once what the version is to have is declared
    const declared = path.join(settings.dir, 'manifest', ...`${page}/3`.split('/'), 'files.json')
    vi.mocked(fsp.open).mockImplementation(async (file, flags, ...rest) => {
      if (flags === 'wx' && existsSync(declared)) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
      return real(file, flags, ...rest)
    })
    try {
      expect(await have(`${page}/3/`, files)).toEqual([])
    } finally {
      vi.mocked(fsp.open).mockImplementation(real)
    }
    expect(arrivingUnder(path.join(settings.dir, 'tmp'))).toEqual([])
  })

  /** How often a stored file was opened to be read while something was done. */
  async function readsIn(on: ContentSettings, work: () => Promise<unknown>): Promise<number> {
    vi.mocked(fsp.open).mockClear()
    await work()
    return vi.mocked(fsp.open).mock.calls.filter(([file, flags]) => typeof flags === 'number' && String(file).startsWith(path.join(on.dir, 'u'))).length
  }
  const several = (count: number, of = 'n') => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${i}.js`, `${of}(${i})`]))
  const entries = (files: Record<string, string>) => Object.entries(files).map(([name, data]) => entry(name, data))

  test('are not read again for a version after the oldest one went', async () => {
    const page = pageOf()
    const files = entries(several(20))
    await seedFiles(`${page}/1/`, several(20))
    for (const n of [2, 3]) expect(await have(`${page}/${n}/`, files)).toHaveLength(20)
    expect((await control('delete', { prefix: `${page}/1/` })).json().more).toBe(false)
    let last: unknown[] = []
    expect(
      await readsIn(settings, async () => {
        last = await have(`${page}/4/`, files)
        expect(await verified(`${page}/4/`, files)).toEqual(WHOLE)
      }),
    ).toBe(0)
    expect(last).toHaveLength(20)
    // What was written to since is not remembered for having lost a name
    writeFileSync(at(`${page}/4/`, '3.js'), 'N(3)')
    expect((await control('delete', { prefix: `${page}/2/` })).json().more).toBe(false)
    expect(await have(`${page}/5/`, files)).toHaveLength(19)
  })

  test('are taken from an old version one after another, with others answered in between and a new version given them meanwhile', async () => {
    const page = pageOf()
    const files = entries(several(400))
    await seedFiles(`${page}/1/`, several(400))
    expect(await have(`${page}/2/`, files)).toHaveLength(400)
    const { at } = await open()
    let done = false
    const going = control('delete', { prefix: `${page}/1/` }).finally(() => {
      done = true
    })
    const given = have(`${page}/3/`, files)
    // How often somebody else was answered while it went on: each file is taken in a turn of its own
    let answered = 0
    while (!done) {
      expect((await show(`${at}/__it/keep`)).status).toBe(204)
      answered += 1
    }
    expect((await going).json()).toEqual({ removed: 401, more: false })
    expect(answered).toBeGreaterThan(2)
    expect(await given).toHaveLength(400)
    for (const n of [2, 3]) expect(await verified(`${page}/${n}/`, files)).toEqual(WHOLE)
  })

  test('are looked for no longer than a few seconds, and what was found by then is given', async () => {
    const own = make()
    const page = pageOf()
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open
    try {
      await seedFiles(`${page}/1/`, several(60), own.content)
      // It is started again, so it remembers nothing, and on a disk that takes a second for each file
      const later = createContent(own.settings)
      clock.start()
      vi.mocked(fsp.open).mockImplementation(async (file, flags, ...rest) => {
        if (typeof flags === 'number' && String(file).startsWith(path.join(own.settings.dir, 'u'))) clock.pass(1)
        return real(file, flags, ...rest)
      })
      let given: unknown[] = []
      expect(await readsIn(own.settings, async () => (given = await have(`${page}/2/`, entries(several(60)), later)))).toBeLessThanOrEqual(16)
      expect(given.length).toBeLessThan(20)
    } finally {
      vi.mocked(fsp.open).mockImplementation(real)
      await own.content.close()
    }
  })

  test('are given up on where a page of the same shape holds something else', async () => {
    const own = make()
    const page = pageOf()
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open
    try {
      await seedFiles(`${page}/1/`, several(60), own.content)
      const later = createContent(own.settings)
      clock.start()
      vi.mocked(fsp.open).mockImplementation(async (file, flags, ...rest) => {
        if (typeof flags === 'number' && String(file).startsWith(path.join(own.settings.dir, 'u'))) vi.setSystemTime(Date.now() + 100)
        return real(file, flags, ...rest)
      })
      const other = entries(several(60, 'm'))
      expect(await readsIn(own.settings, () => have(`${page}/2/`, other, later))).toBeLessThan(30)
    } finally {
      vi.mocked(fsp.open).mockImplementation(real)
      await own.content.close()
    }
  })

  test('are not given to a version that was deleted while they were looked for', async () => {
    const page = pageOf()
    await seedFiles(`${page}/1/`, { 'index.html': 'one' })
    const files = [entry('index.html', 'one')]
    // Declaring makes the first folder, and giving the version its files the second
    const first = await atTheNextFolder()
    const staging = control('stage', { prefix: `${page}/2/`, files })
    await first.reached
    const second = await atTheNextFolder()
    first.goOn()
    await second.reached
    expect((await control('delete', { prefix: `${page}/2/` })).json().more).toBe(false)
    second.goOn()
    expect((await staging).json().have).toEqual([])
    expect(existsSync(at(`${page}/2/`, 'index.html'))).toBe(false)
    expect((await control('verify', { prefix: `${page}/1/`, files })).json()).toEqual(WHOLE)
  })
})

describe('uploads', () => {
  ownService(false)

  test('an upload needs a grant for that very folder', async () => {
    const prefix = `u/${USER}/up/1/`
    await stage(prefix, [entry('index.html', 'hello')])
    expect((await upload('index.html', 'hello', { prefix })).status).toBe(200)
    expect((await upload('index.html', 'hello', { prefix, grant: 'nonsense' })).status).toBe(401)
    expect((await upload('index.html', 'hello', { prefix, grant: await sign('it-content', prefix, { p: prefix }) })).status).toBe(401)
    expect((await upload('index.html', 'hello', { prefix, grant: await sign('it-upload', prefix, { p: prefix }, { key: stranger.privateKey }) })).status).toBe(
      401,
    )
    expect((await upload('index.html', 'hello', { prefix, grant: await sign('it-upload', 'u/other/x/1/', { p: prefix }) })).status).toBe(401)
    expect((await upload('index.html', 'hello', { prefix, grant: await sign('it-upload', 'u/', { p: 'u/' }) })).status).toBe(401)
    expect((await upload('index.html', 'hello', { prefix, grant: await sign('it-upload', '../../x/1/', { p: '../../x/1/' }) })).status).toBe(401)
  })

  test('a version declared where files of an earlier publish of that number still lie has the files it declares and no others, and is found whole', async () => {
    const prefix = `u/${USER}/put-back/2/`
    await seedFiles(prefix, { 'index.html': 'the page as it was', 'old-asset.js': 'old()', 'kept.css': 'body{}' })
    // The database was put back from a copy made before that publish, which the files are no part of: the next publish is given the same number
    const files = [entry('index.html', 'the page as it is now'), entry('kept.css', 'body{}')]
    expect((await stage(prefix, files)).status).toBe(200)
    // What is declared again as it was is there still, and what is declared anew is written over what lay under its name
    expect((await upload('index.html', 'the page as it is now', { prefix })).status).toBe(200)
    expect((await control('verify', { prefix, files })).json()).toEqual({ ok: true, missing: [] })
    // That a file was found there and removed is written down, by how many
    expect(wrote((e) => e.event === 'control.stage' && e.prefix === prefix && e.left === 1)).toBeTruthy()
    const { at } = await open({ p: prefix, v: '2' })
    expect((await show(`${at}/v/2/index.html`)).text).toBe('the page as it is now')
    expect((await show(`${at}/v/2/kept.css`)).text).toBe('body{}')
    expect((await show(`${at}/v/2/old-asset.js`)).status).toBe(404)
    expect((await control('delete', { prefix })).json()).toEqual({ removed: 3, more: false })
  })

  test.each(['old-asset.js', 'index.html'])('a stale upload cannot restore %s after its declaration is replaced', async (file) => {
    const prefix = `u/${USER}/stale-replacement/2/`
    const old = 'old bytes'
    await seedFiles(prefix, { 'index.html': old, 'old-asset.js': old })
    let send!: ReadableStreamDefaultController<Uint8Array>
    let reading!: () => void
    const reached = new Promise<void>((resolve) => {
      reading = resolve
    })
    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          send = controller
        },
        pull() {
          reading()
        },
      },
      { highWaterMark: 0 },
    )
    const request = new Request(`${SITE}/upload/${file}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${await grantFor(prefix)}`, 'content-length': String(old.length), 'x-it-sha256': sha256(old) },
      body: stream,
      duplex: 'half',
    } as RequestInit)
    const uploading = content.upload(request, { port: BASE, address: '127.0.0.1' })
    await reached
    const files = [entry('index.html', 'replacement')]
    expect((await stage(prefix, files)).status).toBe(200)
    expect((await upload('index.html', 'replacement', { prefix })).status).toBe(200)
    send.enqueue(Buffer.from(old))
    send.close()
    expect((await uploading).status).toBe(403)
    expect((await control('verify', { prefix, files })).json()).toEqual({ ok: true, missing: [] })
  })

  test('a grant allows exactly the files that were declared: that path, that size, those bytes', async () => {
    const prefix = `u/${USER}/exact/1/`
    await stage(prefix, [entry('index.html', 'hello'), entry('app.js', 'let a = 1')])
    // Nothing that was not declared, however small
    expect((await upload('extra.js', 'x', { prefix })).status).toBe(403)
    expect((await upload('index.htm', 'hello', { prefix })).status).toBe(403)
    for (const p of ['..%2Fescape.html', '%2Fabsolute', 'a%2F..%2F..%2Fb']) expect((await upload(p, 'x', { prefix })).status).toBe(403)
    // Not a different size, not other bytes, not a checksum of the sender's choosing
    expect((await upload('index.html', 'hello world', { prefix })).status).toBe(400)
    expect((await upload('index.html', 'HELLO', { prefix })).status).toBe(400)
    expect((await upload('index.html', 'HELLO', { prefix, sha: sha256('hello') })).status).toBe(400)
    expect((await upload('index.html', 'hello', { prefix, sha: 'not-a-checksum' })).status).toBe(400)
    // Nor more or fewer bytes than it said it would send
    expect((await upload('index.html', 'hello and more', { prefix, sha: sha256('hello'), length: '5' })).status).toBe(400)
    expect((await upload('index.html', 'hell', { prefix, sha: sha256('hello'), length: '5' })).status).toBe(400)
    // And it must say how long it is: a body of unknown length is not read
    expect((await upload('index.html', 'hello', { prefix, length: null })).status).toBe(400)
    // A version with no declaration at all accepts nothing
    expect((await upload('index.html', 'hello', { prefix: `u/${USER}/undeclared/1/` })).status).toBe(403)
    // None of that left anything behind
    expect((await control('verify', { prefix, files: [] })).json()).toEqual({ ok: true, missing: [] })
    expect((await upload('index.html', 'hello', { prefix })).status).toBe(200)
    expect((await upload('app.js', 'let a = 1', { prefix })).status).toBe(200)
    expect((await control('verify', { prefix, files: [entry('index.html', 'hello'), entry('app.js', 'let a = 1')] })).json().ok).toBe(true)
  })

  test('a version cannot be changed once it is live: the same grant can only write the same bytes again', async () => {
    const prefix = `u/${USER}/sealed/1/`
    const grant = await grantFor(prefix)
    await stage(prefix, [entry('index.html', 'the verified page')])
    expect((await upload('index.html', 'the verified page', { prefix, grant })).status).toBe(200)
    expect((await control('verify', { prefix, files: [entry('index.html', 'the verified page')] })).json().ok).toBe(true)
    // After verification, with the grant still good for minutes
    expect((await upload('index.html', 'the replaced page', { prefix, grant })).status).toBe(400)
    expect((await upload('index.html', 'the replaced page', { prefix, grant, sha: sha256('the verified page') })).status).toBe(400)
    expect((await upload('late-addition.js', 'x', { prefix, grant })).status).toBe(403)
    expect((await upload('index.html', 'the verified page', { prefix, grant })).status).toBe(200)
    expect((await control('verify', { prefix, files: [entry('index.html', 'the verified page')] })).json().ok).toBe(true)
  })

  test('an empty file can be published like any other', async () => {
    const prefix = `u/${USER}/empties/1/`
    await stage(prefix, [entry('empty.css', ''), entry('index.html', INDEX)])
    expect((await upload('empty.css', '', { prefix, length: '0' })).status).toBe(200)
    expect((await upload('index.html', INDEX, { prefix })).status).toBe(200)
    expect((await control('verify', { prefix, files: [entry('empty.css', ''), entry('index.html', INDEX)] })).json()).toEqual({ ok: true, missing: [] })
    const { at } = await open({ p: prefix })
    const empty = await show(`${at}/v/1/empty.css`)
    expect([empty.status, empty.buf.length, empty.headers.get('content-type')]).toEqual([200, 0, 'text/css; charset=utf-8'])
  })

  test('a file’s name cannot lead out of the folder, whatever it holds', async () => {
    const own = make()
    try {
      const on = own.content
      const prefix = `u/${USER}/names/1/`
      // A name that climbs out, starts at the root, or hides a way out is never declared, and never stored
      for (const bad of [
        '../escape.txt',
        '../../../escape.txt',
        '/etc/escape.txt',
        'a/../../escape.txt',
        'a\\..\\..\\escape.txt',
        'a/./b',
        'a//b',
        'x\0y',
        '..',
        '.',
      ])
        expect((await control('stage', { prefix, files: [entry(bad, 'x')] }, undefined, { on })).status, bad).toBe(400)
      // Names a page may have, each of which some filesystem would take to mean something else:
      // a way up spelled in a way nothing decodes, a drive, a device, two that differ only in
      // case, one that is also a folder's, one as long as a path may be
      const odd: Record<string, string> = {
        '..%2f..%2fescape.txt': 'percent signs are only characters',
        '...': 'three dots',
        '~': 'home',
        'C:escape.txt': 'a drive',
        con: 'a device',
        'aux.txt': 'another',
        'Read.me': 'capitals',
        'read.me': 'and none',
        dir: 'a file',
        'dir/inside': 'and a folder of the same name',
        'trailing dot.': 'a dot at the end',
        ' leading space': 'a space at the start',
        [`${'long'.repeat(70)}/${'x'.repeat(19)}`]: 'three hundred bytes',
        'ünïcödé/файл.txt': 'other alphabets',
      }
      const files = Object.entries(odd).map(([p, data]) => entry(p, data))
      expect((await control('stage', { prefix, files }, undefined, { on })).status).toBe(200)
      for (const [p, data] of Object.entries(odd)) expect((await upload(inAddress(p), data, { prefix, on })).status, p).toBe(200)
      expect((await control('verify', { prefix, files }, undefined, { on })).json()).toEqual({ ok: true, missing: [] })
      // Each comes back as it went in
      const { at } = await open({ p: prefix }, { on })
      for (const [p, data] of Object.entries(odd)) {
        const r = await show(`${at}/v/1/${inAddress(p)}`, { on })
        expect([p, r.status, r.text]).toEqual([p, 200, data])
      }
      // And what is on the disk is one plain file for each, in the version's own folder, under a
      // name that holds nothing of the path: nothing beside the folder, and nothing above it
      const home = path.dirname(own.settings.dir)
      expect(readdirSync(home).sort()).toEqual(['content', 'content-data'])
      expect(readdirSync(own.settings.dir).sort()).toEqual(['manifest', 'tmp', 'u'])
      const kept = filesUnder(path.join(own.settings.dir, 'u'))
      expect(kept.length).toBe(files.length)
      for (const f of kept) expect(f).toMatch(new RegExp(`^${USER}/names/1/[0-9a-f]{64}$`))
      // A page is private on the disk as well: its files and its folders are the person's alone
      // to read. That is looked at where a file has a mode that says who may read it. Windows
      // keeps that in another way, and gives every file the same mode whoever may read it, so
      // there the modes are not looked at, and no test here says who may read a file on it.
      if (process.platform !== 'win32') {
        const mode = (...parts: string[]) => statSync(path.join(own.settings.dir, ...parts)).mode & 0o777
        expect([mode('u', kept[0]!), mode('manifest', 'u', USER, 'names', '1', 'files.json')]).toEqual([0o600, 0o600])
        for (const folder of [[], ['u'], ['u', USER, 'names', '1'], ['manifest', 'u', USER], ['tmp']]) expect(mode(...folder) & 0o077, folder.join('/')).toBe(0)
        expect(statSync(own.settings.data).mode & 0o077).toBe(0)
      }
      expect(filesUnder(path.join(own.settings.dir, 'manifest'))).toEqual([`u/${USER}/names/1/files.json`])
      expect(arrivingUnder(path.join(own.settings.dir, 'tmp'))).toEqual([])
      expect(readdirSync(root).filter((name) => !name.startsWith('service-'))).toEqual([])
    } finally {
      await own.content.close()
    }
  })

  test('an upload that is refused, or cut short, leaves nothing on the disk', async () => {
    const own = make()
    try {
      const on = own.content
      const prefix = `u/${USER}/partial/1/`
      await control('stage', { prefix, files: [entry('index.html', 'hello')] }, undefined, { on })
      expect((await upload('index.html', 'HELLO', { prefix, sha: sha256('hello'), on })).status).toBe(400)
      // The sender stops part of the way through
      const cut = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(Buffer.from('he'))
          controller.error(new Error('the connection dropped'))
        },
      })
      const headers = { authorization: `Bearer ${await grantFor(prefix)}`, 'x-it-sha256': sha256('hello'), 'content-length': '5' }
      const broken = await on.upload(
        new Request(`http://localhost:${BASE}/upload/index.html`, { method: 'PUT', headers, body: cut, duplex: 'half' } as RequestInit),
        {
          port: BASE,
          address: '127.0.0.1',
        },
      )
      expect(broken.status).toBe(400)
      expect(filesUnder(path.join(own.settings.dir, 'u'))).toEqual([])
      expect(arrivingUnder(path.join(own.settings.dir, 'tmp'))).toEqual([])
    } finally {
      await own.content.close()
    }
  })

  test('what was still arriving at a service that has ended is cleared away when another starts, and what is arriving at one that is running is left', async () => {
    const own = make()
    await own.content.close()
    const tmp = path.join(own.settings.dir, 'tmp')
    // A program that has ended: its number is no running program's
    const ended = spawnSync(process.execPath, ['-e', '']).pid
    // And one that is running, which is not this one
    const running = process.ppid
    /** A folder as a service of that program would have left it: under the name a service gives one, with the note that says so, and half a file. */
    const left = (pid: number) => {
      const name = `${pid}-${randomUUID()}`
      mkdirSync(path.join(tmp, name), { recursive: true })
      writeFileSync(path.join(tmp, name, 'holder'), name)
      writeFileSync(path.join(tmp, name, 'half-a-file'), 'half')
      return name
    }
    const theirs = left(running)
    left(ended)
    // This very program's number, from an earlier life of it
    left(process.pid)
    const again = createContent(own.settings)
    try {
      const names = readdirSync(tmp)
      expect(names.filter((name) => name !== theirs)).toEqual([expect.stringMatching(new RegExp(`^${process.pid}-[0-9a-f-]{36}$`))])
      expect(arrivingUnder(tmp)).toEqual([`${theirs}/half-a-file`])
    } finally {
      await again.close()
    }
    // It takes its own away when it closes, and still not the other's
    expect(readdirSync(tmp)).toEqual([theirs])
  })

  test('nothing in the folder for what is arriving is removed but a folder a service made there: whatever else is in it is somebody’s own, whatever it is called', async () => {
    const own = make()
    await own.content.close()
    const tmp = path.join(own.settings.dir, 'tmp')
    const ended = spawnSync(process.execPath, ['-e', '']).pid
    const named = () => `${ended}-${randomUUID()}`
    const outside = mkdtempSync(path.join(root, 'outside-'))
    writeFileSync(path.join(outside, 'valuable.txt'), 'KEEP')
    // A folder and a file of a person's own
    mkdirSync(path.join(tmp, 'family-photos'))
    writeFileSync(path.join(tmp, 'family-photos', 'precious'), 'not made by It')
    writeFileSync(path.join(tmp, 'a-stray-file'), 'stray')
    // A folder under the name a service gives one, of a program that has ended, with no note in it
    const noted = { none: named(), another: named(), aFolder: named(), long: named() }
    mkdirSync(path.join(tmp, noted.none))
    writeFileSync(path.join(tmp, noted.none, 'mine'), 'kept here by hand')
    // One whose note is for a folder of another name, as a copy of a folder would hold
    mkdirSync(path.join(tmp, noted.another))
    writeFileSync(path.join(tmp, noted.another, 'holder'), named())
    // One whose note is no file, and one whose note says more than the name
    mkdirSync(path.join(tmp, noted.aFolder, 'holder'), { recursive: true })
    mkdirSync(path.join(tmp, noted.long))
    writeFileSync(path.join(tmp, noted.long, 'holder'), `${noted.long}\n`)
    // A file under such a name
    const file = named()
    writeFileSync(path.join(tmp, file), 'a file')
    // And a link under such a name, to a folder elsewhere that holds the very note, where whoever runs the tests may make a link
    const link = named()
    if (canLink) {
      writeFileSync(path.join(outside, 'holder'), link)
      symlinkSync(outside, path.join(tmp, link), 'dir')
    }
    const before = readdirSync(tmp).sort()
    for (const runs of [1, 2]) {
      const again = createContent(own.settings)
      await again.close()
      expect([runs, readdirSync(tmp).sort()]).toEqual([runs, before])
    }
    expect(filesUnder(path.join(tmp, 'family-photos'))).toEqual(['precious'])
    expect(readFileSync(path.join(tmp, noted.none, 'mine'), 'utf8')).toBe('kept here by hand')
    expect(readFileSync(path.join(outside, 'valuable.txt'), 'utf8')).toBe('KEEP')
    if (canLink) expect(lstatSync(path.join(tmp, link)).isSymbolicLink()).toBe(true)
  })

  test('a disk that fails as a file is made safe, closed or moved leaves nothing of the file behind', async () => {
    const own = make()
    const on = own.content
    const tmp = path.join(own.settings.dir, 'tmp')
    const prefix = `u/${USER}/disk/1/`
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open
    await control('stage', { prefix, files: [entry('index.html', 'hello'), entry('other.html', 'other')] }, undefined, { on })
    /** Opens files as usual, with one thing a file being written is asked to do made to fail as a full disk does. */
    const failing = (what: 'sync' | 'close' | 'write') =>
      vi.mocked(fsp.open).mockImplementation(async (...args: Parameters<typeof real>) => {
        const handle = await real(...args)
        if (args[1] !== 'wx') return handle
        const usual = handle[what].bind(handle) as (...given: unknown[]) => Promise<unknown>
        ;(handle as unknown as Record<string, unknown>)[what] = async (...given: unknown[]) => {
          // A file is still closed when closing it is what fails, as the system does it
          if (what === 'close') await usual(...given)
          throw Object.assign(new Error('a private word about the disk'), { code: 'ENOSPC' })
        }
        return handle
      })
    try {
      const before = written().length
      for (const what of ['sync', 'close', 'write'] as const) {
        failing(what)
        const r = await upload('index.html', 'hello', { prefix, on })
        expect([what, r.status, r.buf.length]).toEqual([what, 503, 0])
        expect([what, arrivingUnder(tmp), filesUnder(path.join(own.settings.dir, 'u'))]).toEqual([what, [], []])
      }
      // Said as the disk's trouble, by its kind and with none of its words
      const said = written().slice(before)
      expect(said.at(-1)).toMatchObject({ event: 'unavailable', level: 'error', part: 'upload', reason: 'storage', kind: 'ENOSPC' })
      expect(JSON.stringify(said)).not.toMatch(/private word/)
      // And what is declared for a version leaves nothing behind either when it cannot be kept
      failing('sync')
      expect((await control('stage', { prefix: `u/${USER}/disk/2/`, files: [entry('index.html', 'x')] }, undefined, { on })).status).toBe(500)
      expect(arrivingUnder(tmp)).toEqual([])
    } finally {
      vi.mocked(fsp.open).mockImplementation(real)
    }
    // With the disk as it should be, the same upload goes through
    expect((await upload('index.html', 'hello', { prefix, on })).status).toBe(200)
    await on.close()
  })

  test('a second service started on the same folders leaves what is arriving at the first', async () => {
    const one = make()
    const tmp = path.join(one.settings.dir, 'tmp')
    const prefix = `u/${USER}/two-services/1/`
    const data = 'one whole upload'
    const files = [entry('index.html', data)]
    await control('stage', { prefix, files }, undefined, { on: one.content })
    let send!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        send = controller
      },
    })
    const headers = { authorization: `Bearer ${await grantFor(prefix)}`, 'x-it-sha256': sha256(data), 'content-length': String(data.length) }
    const arriving = one.content.upload(
      new Request(`http://localhost:${BASE}/upload/index.html`, { method: 'PUT', headers, body, duplex: 'half' } as RequestInit),
      { port: BASE, address: '127.0.0.1' },
    )
    send.enqueue(Buffer.from(data.slice(0, 9)))
    // Part of the file is on the disk, and the rest has not come
    for (let i = 0; i < 400 && arrivingUnder(tmp).length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5))
    expect(arrivingUnder(tmp).length).toBe(1)
    const two = createContent(one.settings)
    try {
      expect(arrivingUnder(tmp).length).toBe(1)
      send.enqueue(Buffer.from(data.slice(9)))
      send.close()
      expect((await arriving).status).toBe(200)
      for (const on of [one.content, two]) expect((await control('verify', { prefix, files }, undefined, { on })).json()).toEqual({ ok: true, missing: [] })
      // And the second takes uploads of its own beside it
      const other = `u/${USER}/two-services/2/`
      await seedFiles(other, { 'index.html': 'through the second' }, two)
      expect(arrivingUnder(tmp)).toEqual([])
    } finally {
      await two.close()
      await one.content.close()
    }
    expect(readdirSync(tmp)).toEqual([])
  })
})

describe('an upload that goes on past what it said', () => {
  ownService(false)

  test('is stopped as soon as it has sent more than was declared, and is not read to its end', async () => {
    const prefix = `u/${USER}/toolong/1/`
    await stage(prefix, [entry('index.html', 'hello')])
    began = lines.length
    let [asked, letGo] = [0, false]
    // It says five bytes, as was declared, sends more than that, and then never ends
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        asked += 1
        if (asked === 1) return controller.enqueue(Buffer.from('hello, and a good deal more than was said'))
        return new Promise<void>(() => {})
      },
      cancel() {
        letGo = true
      },
    })
    const sent = new Request(`http://localhost:${BASE}/upload/index.html`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${await grantFor(prefix)}`, 'x-it-sha256': sha256('hello'), 'content-length': '5' },
      body,
      duplex: 'half',
    } as RequestInit)
    const answered = await Promise.race([
      content.upload(sent, { port: BASE, address: '127.0.0.1' }),
      new Promise<null>((r) => setTimeout(() => r(null), 20_000)),
    ])
    expect(answered?.status).toBe(400)
    expect(letGo).toBe(true)
    expect(wrote((e) => e.event === 'upload.refused' && e.reason === 'size_differs')).toMatchObject({ prefix })
    // Nothing of it is kept, where files are kept or where they arrive
    expect((await control('verify', { prefix, files: [entry('index.html', 'hello')] })).json()).toEqual({ ok: false, missing: ['index.html'] })
  })
})

// Left out where whoever runs the tests may not make a link: see `canLink`
describe.skipIf(!canLink)('a link in the content folder', () => {
  // Nothing the service does makes one. These are put there by hand, as someone with the
  // machine's files could, each pointing at a folder outside the content folder.
  let own: ReturnType<typeof make>
  let on: Content
  let outside: string
  const said = () => written().filter((e) => e.event === 'unexpected' || e.event === 'unavailable')
  beforeAll(async () => {
    began = lines.length
    own = make()
    on = own.content
    outside = mkdtempSync(path.join(root, 'outside-'))
    mkdirSync(path.join(outside, 'page', '1'), { recursive: true })
    writeFileSync(path.join(outside, 'valuable.txt'), 'KEEP')
    writeFileSync(path.join(outside, 'page', '1', 'valuable.txt'), 'KEEP TOO')
  })
  afterAll(() => on.close())
  const intact = () => [readFileSync(path.join(outside, 'valuable.txt'), 'utf8'), readFileSync(path.join(outside, 'page', '1', 'valuable.txt'), 'utf8')]
  const sha = (name: string) => createHash('sha256').update(name).digest('hex')

  test('where a page’s folder should be: nothing is deleted through it, and deleting what holds it removes the link and nothing it points to', async () => {
    mkdirSync(path.join(own.settings.dir, 'u', 'linker'), { recursive: true })
    const link = path.join(own.settings.dir, 'u', 'linker', 'linked')
    symlinkSync(outside, link, 'dir')
    for (const prefix of ['u/linker/linked/', 'u/linker/linked/1/']) {
      const r = await control('delete', { prefix }, undefined, { on })
      expect([prefix, r.status, r.buf.length]).toEqual([prefix, 500, 0])
    }
    expect(intact()).toEqual(['KEEP', 'KEEP TOO'])
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    // What is written down is the kind of trouble, and nothing of where
    expect(said().at(-1)).toMatchObject({ event: 'unexpected', level: 'error', part: 'control', kind: 'LINKED' })
    expect(JSON.stringify(said())).not.toMatch(/outside|linker|valuable/)
    // The person's own folder is a folder. Deleting it removes the link in it, as the link it is
    expect((await control('delete', { prefix: 'u/linker/' }, undefined, { on })).json()).toEqual({ removed: 1, more: false })
    expect(existsSync(path.join(own.settings.dir, 'u', 'linker'))).toBe(false)
    expect(intact()).toEqual(['KEEP', 'KEEP TOO'])
  })

  test('where a person’s folder should be: nothing is declared, uploaded, checked or read through it', async () => {
    symlinkSync(outside, path.join(own.settings.dir, 'u', 'person'), 'dir')
    mkdirSync(path.join(own.settings.dir, 'manifest', 'u'), { recursive: true })
    symlinkSync(outside, path.join(own.settings.dir, 'manifest', 'u', 'person'), 'dir')
    const prefix = 'u/person/page/1/'
    const files = [entry('valuable.txt', 'KEEP TOO'), entry('new.txt', 'new')]
    expect((await control('stage', { prefix, files }, undefined, { on })).status).toBe(500)
    expect((await control('verify', { prefix, files }, undefined, { on })).status).toBe(500)
    expect((await upload('new.txt', 'new', { prefix, on })).status).toBe(500)
    // A showing whose files would be there is given none of what the link leads to
    renameSync(path.join(outside, 'page', '1', 'valuable.txt'), path.join(outside, 'page', '1', sha('valuable.txt')))
    const { at } = await open({ p: prefix, u: 'person' }, { on })
    const r = await show(`${at}/v/1/valuable.txt`, { on })
    expect([r.status, r.buf.length]).toEqual([500, 0])
    expectConfined('a fault', r)
    renameSync(path.join(outside, 'page', '1', sha('valuable.txt')), path.join(outside, 'page', '1', 'valuable.txt'))
    // Nor is anything deleted through it. That it was to be deleted is noted all the same, and its showing is over
    expect((await control('delete', { prefix }, undefined, { on })).status).toBe(500)
    expect((await show(`${at}/__it/keep`, { on })).status).toBe(401)
    expect(intact()).toEqual(['KEEP', 'KEEP TOO'])
    expect(readdirSync(outside).sort()).toEqual(['page', 'valuable.txt'])
    expect(readdirSync(path.join(outside, 'page', '1'))).toEqual(['valuable.txt'])
  })

  test('where a file should be: it is no file, and deleting the version removes the link and not what it points to', async () => {
    const prefix = `u/${USER}/withlink/1/`
    await seedFiles(prefix, { 'real.txt': 'a real file' }, on)
    // A link under the name a declared file would be kept by, to a file outside
    symlinkSync(path.join(outside, 'valuable.txt'), path.join(own.settings.dir, 'u', USER, 'withlink', '1', sha('linked.txt')), 'file')
    // And a link to a folder, among the version's files
    symlinkSync(outside, path.join(own.settings.dir, 'u', USER, 'withlink', '1', 'folder'), 'dir')
    const { at } = await open({ p: prefix }, { on })
    expect((await show(`${at}/v/1/real.txt`, { on })).text).toBe('a real file')
    const through = await show(`${at}/v/1/linked.txt`, { on })
    expect([through.status, through.buf.length]).toEqual([404, 0])
    // It is not counted among what is stored, and is not checked as if it were
    const checked = await control('verify', { prefix, files: [entry('real.txt', 'a real file'), entry('linked.txt', 'KEEP')] }, undefined, { on })
    expect(checked.json()).toEqual({ ok: false, missing: ['linked.txt'] })
    expect((await control('delete', { prefix }, undefined, { on })).json()).toEqual({ removed: 4, more: false })
    expect(existsSync(path.join(own.settings.dir, 'u', USER, 'withlink', '1'))).toBe(false)
    expect(intact()).toEqual(['KEEP', 'KEEP TOO'])
  })

  // Without the system's own word for it, on Windows, a file is opened by what was looked at a moment before
  test.skipIf(process.platform === 'win32')(
    'put where a file was between the look at the file and the opening of it: it is not followed, and nothing it points to is given',
    async () => {
      const prefix = `u/${USER}/swapped/1/`
      await seedFiles(prefix, { 'real.txt': 'a real file' }, on)
      const kept = path.join(own.settings.dir, 'u', USER, 'swapped', '1', sha('real.txt'))
      const { at } = await open({ p: prefix }, { on })
      const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open
      // The file was looked at, and was a file. As it is opened it is one no more: a link to a file outside is there
      vi.mocked(fsp.open).mockImplementationOnce((async (...given: Parameters<typeof real>) => {
        rmSync(kept)
        symlinkSync(path.join(outside, 'valuable.txt'), kept, 'file')
        return real(...given)
      }) as typeof real)
      const r = await show(`${at}/v/1/real.txt`, { on })
      expect([r.status, r.buf.length]).toEqual([404, 0])
      expectConfined('a link put where a file was', r)
      expect(lstatSync(kept).isSymbolicLink()).toBe(true)
      expect((await control('delete', { prefix }, undefined, { on })).json()).toEqual({ removed: 2, more: false })
      expect(intact()).toEqual(['KEEP', 'KEEP TOO'])
    },
  )

  test('the content folder itself may be reached through a link, as a person may keep it elsewhere', async () => {
    const kept = mkdtempSync(path.join(root, 'kept-elsewhere-'))
    const link = path.join(root, `link-${randomUUID()}`)
    symlinkSync(kept, link, 'dir')
    const through = make({ dir: path.join(link, 'content') }).content
    try {
      const prefix = `u/${USER}/through/1/`
      await seedFiles(prefix, { 'index.html': INDEX }, through)
      const { at } = await open({ p: prefix }, { on: through })
      expect((await show(`${at}/v/1/index.html`, { on: through })).text).toBe(INDEX)
      expect((await control('delete', { prefix }, undefined, { on: through })).json()).toEqual({ removed: 2, more: false })
    } finally {
      await through.close()
    }
  })
})

describe('large files', () => {
  ownService(false)
  // Larger than one part, and no larger than a file of a page has ever been allowed to be
  const FILM = randomBytes(UPLOAD.partBytes + 12_345)
  const filmPrefix = (id: string) => `u/${USER}/${id}/1/`
  const asked: Asked = { port: BASE, address: '127.0.0.1' }
  /** One part of a file, as the command and the site send one: where it begins, beside the checksum of the whole file. */
  async function part(
    prefix: string,
    whole: Buffer,
    offset: number,
    length: number,
    over: { on?: Content; body?: ReadableStream<Uint8Array>; length?: number } = {},
  ) {
    const headers = new Headers({
      authorization: `Bearer ${await grantFor(prefix)}`,
      'x-it-sha256': sha256(whole),
      'x-it-offset': String(offset),
      'content-length': String(over.length ?? length),
    })
    const body = over.body ?? new Blob([whole.subarray(offset, offset + length)]).stream()
    return reply(
      await (over.on ?? content).upload(new Request(`${SITE}/upload/film.webm`, { method: 'PUT', headers, body, duplex: 'half' } as RequestInit), asked),
    )
  }
  /** Where a stored file is kept on the disk. */
  const keptAt = (on: { settings: ContentSettings }, prefix: string, file: string) =>
    path.join(on.settings.dir, ...prefix.split('/').filter(Boolean), sha256(file))

  test('a file larger than one request carries arrives in parts, each answered with where the next begins, and is shown whole and in any part a browser asks for', async () => {
    const prefix = filmPrefix('film')
    const files = [entry('index.html', '<video src="film.webm"></video>'), entry('film.webm', FILM)]
    expect((await stage(prefix, files)).status).toBe(200)
    expect((await upload('index.html', '<video src="film.webm"></video>', { prefix })).status).toBe(200)
    const said = []
    for (let at = 0; at < FILM.length; at += UPLOAD.partBytes) {
      const r = await part(prefix, FILM, at, Math.min(UPLOAD.partBytes, FILM.length - at))
      said.push([r.status, r.json()])
    }
    expect(said).toEqual([
      [200, { ok: true, next: UPLOAD.partBytes }],
      [200, { ok: true }],
    ])
    expect((await control('verify', { prefix, files })).json()).toEqual({ ok: true, missing: [] })
    const { at } = await open({ p: prefix, a: 'film', s: 'film' })
    const whole = await show(`${at}/v/1/film.webm`)
    expect([whole.status, whole.buf.length, sha256(whole.buf) === sha256(FILM)]).toEqual([200, FILM.length, true])
    // Where a viewer skips to, past the first part
    const from = FILM.length - 100_000
    const skipped = await show(`${at}/v/1/film.webm`, { headers: { range: `bytes=${from}-` } })
    expect([skipped.status, skipped.headers.get('content-range'), skipped.buf.equals(FILM.subarray(from))]).toEqual([
      206,
      `bytes ${from}-${FILM.length - 1}/${FILM.length}`,
      true,
    ])
  })

  test('a part that is not the one that comes next is told where that is, one cut off leaves the file as it was, and a file begun again is begun afresh', async () => {
    const prefix = filmPrefix('order')
    const small = randomBytes(30)
    await stage(prefix, [entry('index.html', 'x'), entry('film.webm', small)])
    const json = async (r: Promise<Reply>) => {
      const got = await r
      return [got.status, got.json()]
    }
    expect(await json(part(prefix, small, 10, 10))).toEqual([409, { error: 'out_of_order', next: 0 }])
    expect(await json(part(prefix, small, 0, 10))).toEqual([200, { ok: true, next: 10 }])
    expect(await json(part(prefix, small, 20, 10))).toEqual([409, { error: 'out_of_order', next: 10 }])
    // Sent again after its answer was lost: it is not taken twice
    expect(await json(part(prefix, small, 10, 10))).toEqual([200, { ok: true, next: 20 }])
    expect(await json(part(prefix, small, 10, 10))).toEqual([409, { error: 'out_of_order', next: 20 }])
    // Cut off part of the way: the file is as it was before that part, which may be sent again
    const cut = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(small.subarray(20, 25))
        controller.error(new Error('the connection dropped'))
      },
    })
    expect((await part(prefix, small, 20, 10, { body: cut })).status).toBe(400)
    expect(await json(part(prefix, small, 20, 5))).toEqual([200, { ok: true, next: 25 }])
    // Begun again from the start, what had arrived goes, and it arrives whole all the same
    expect(await json(part(prefix, small, 0, 15))).toEqual([200, { ok: true, next: 15 }])
    expect(await json(part(prefix, small, 15, 15))).toEqual([200, { ok: true }])
    expect((await control('verify', { prefix, files: [entry('film.webm', small)] })).json()).toEqual({ ok: true, missing: [] })
  })

  /**
   * Holds the service up at the next file it opens to write where parts arrive, and gives a
   * promise that it has got that far and what lets it go on, or makes that one opening fail as a
   * full disk does. Opened again afterwards, a file is opened as usual.
   */
  async function atTheNextArrival(on: { settings: ContentSettings }, fails = false) {
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open
    const tmp = path.join(on.settings.dir, 'tmp') + path.sep
    let arrive!: () => void
    let goOn!: () => void
    const reached = new Promise<void>((resolve) => {
      arrive = resolve
    })
    const waiting = new Promise<void>((resolve) => {
      goOn = resolve
    })
    let met = false
    vi.mocked(fsp.open).mockImplementation((async (...given: Parameters<typeof real>) => {
      if (met || given[1] !== 'wx' || !String(given[0]).startsWith(tmp)) return real(...given)
      met = true
      arrive()
      if (fails) throw Object.assign(new Error('a private word about the disk'), { code: 'ENOSPC' })
      await waiting
      return real(...given)
    }) as typeof real)
    return { reached, goOn, usual: () => vi.mocked(fsp.open).mockImplementation(real) }
  }

  test('two first parts of one file that come at the same moment begin one file between them, and nothing of the other is left where parts arrive', async () => {
    const own = make()
    const on = own.content
    const tmp = path.join(own.settings.dir, 'tmp')
    const prefix = filmPrefix('twice')
    const small = randomBytes(30)
    const files = [entry('index.html', 'x'), entry('film.webm', small)]
    await control('stage', { prefix, files }, undefined, { on })
    const held = await atTheNextArrival(own)
    try {
      // The first has its place and is opening its file when the second comes
      const first = part(prefix, small, 0, 10, { on })
      await held.reached
      const second = await part(prefix, small, 0, 10, { on })
      expect([second.status, second.json()]).toEqual([409, { error: 'out_of_order', next: 0 }])
      held.goOn()
      const begun = await first
      expect([begun.status, begun.json()]).toEqual([200, { ok: true, next: 10 }])
      // One file is arriving, and it is the one the rest is added to
      expect(arrivingUnder(tmp)).toHaveLength(1)
      expect((await part(prefix, small, 10, 20, { on })).json()).toEqual({ ok: true })
      expect(arrivingUnder(tmp)).toEqual([])
      expect((await control('verify', { prefix, files: files.slice(1) }, undefined, { on })).json()).toEqual({ ok: true, missing: [] })
    } finally {
      held.usual()
      await on.close()
    }
  })

  test('a first part whose file cannot be opened leaves the file free to be begun again, and one let go of while its file is opened leaves nothing behind', async () => {
    const own = make()
    const on = own.content
    const tmp = path.join(own.settings.dir, 'tmp')
    const prefix = filmPrefix('unopened')
    const small = randomBytes(30)
    const files = [entry('index.html', 'x'), entry('film.webm', small)]
    await control('stage', { prefix, files }, undefined, { on })
    const failing = await atTheNextArrival(own, true)
    try {
      expect((await part(prefix, small, 0, 10, { on })).status).toBe(503)
      expect(arrivingUnder(tmp)).toEqual([])
      // Sent again, it is taken: the place it had is not held by the part that failed
      expect((await part(prefix, small, 0, 10, { on })).json()).toEqual({ ok: true, next: 10 })
      expect((await part(prefix, small, 10, 20, { on })).json()).toEqual({ ok: true })
      expect(arrivingUnder(tmp)).toEqual([])
    } finally {
      failing.usual()
    }
    // The version is deleted while the first part of another file of it is opening its file
    const again = filmPrefix('unopened-deleted')
    await control('stage', { prefix: again, files }, undefined, { on })
    const held = await atTheNextArrival(own)
    try {
      const first = part(again, small, 0, 10, { on })
      await held.reached
      expect((await control('delete', { prefix: again }, undefined, { on })).status).toBe(200)
      held.goOn()
      const answered = await first
      expect([answered.status, answered.json()]).toEqual([409, { error: 'out_of_order', next: 0 }])
      // The file that was made after the deletion had looked is removed by the part that made it
      expect(arrivingUnder(tmp)).toEqual([])
      expect((await part(again, small, 0, 10, { on })).status).toBe(403)
    } finally {
      held.usual()
    }
    // And one deleted after the part's sender read what was declared, and before the file has its place among those arriving
    const early = filmPrefix('unopened-deleted-early')
    await control('stage', { prefix: early, files }, undefined, { on })
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).statfs
    let asked!: () => void
    let answer!: () => void
    const reached = new Promise<void>((resolve) => {
      asked = resolve
    })
    const waiting = new Promise<void>((resolve) => {
      answer = resolve
    })
    vi.mocked(fsp.statfs).mockImplementationOnce((async (...given: Parameters<typeof real>) => {
      asked()
      await waiting
      return real(...given)
    }) as typeof real)
    try {
      const first = part(early, small, 0, 10, { on })
      await reached
      expect((await control('delete', { prefix: early }, undefined, { on })).json()).toMatchObject({ more: false })
      answer()
      // Nothing of it is begun: no part is answered as taken, and no file is made for one
      expect((await first).status).toBe(403)
      expect(arrivingUnder(tmp)).toEqual([])
    } finally {
      vi.mocked(fsp.statfs).mockImplementation(real)
      await on.close()
    }
  })

  test('a file sent in parts whose bytes are not the ones declared is not kept, and parts are held to the file and to what a request carries', async () => {
    const prefix = filmPrefix('wrong')
    const right = randomBytes(40)
    const wrong = Buffer.from(right)
    wrong[35] ^= 1
    await stage(prefix, [entry('index.html', 'x'), entry('film.webm', right)])
    expect((await part(prefix, right, 0, 20)).status).toBe(200)
    const last = await door('/upload/film.webm', {
      method: 'PUT',
      headers: { authorization: `Bearer ${await grantFor(prefix)}`, 'x-it-sha256': sha256(right), 'x-it-offset': '20' },
      body: wrong.subarray(20),
    })
    expect(last.status).toBe(400)
    expect((await control('verify', { prefix, files: [entry('film.webm', right)] })).json()).toEqual({ ok: false, missing: ['film.webm'] })
    // Begun again, since nothing of it is kept
    expect((await part(prefix, right, 20, 20)).json()).toEqual({ error: 'out_of_order', next: 0 })
    // A part that goes past the end of the file, one larger than a request carries, and one that begins nowhere
    expect((await part(prefix, right, 30, 20)).status).toBe(400)
    expect((await part(prefix, right, 0, 10, { length: UPLOAD.requestBytes + 1 })).status).toBe(400)
    const nowhere = await door('/upload/film.webm', {
      method: 'PUT',
      headers: { authorization: `Bearer ${await grantFor(prefix)}`, 'x-it-sha256': sha256(right), 'x-it-offset': '-1' },
      body: right.subarray(0, 10),
    })
    expect(nowhere.status).toBe(400)
  })

  test('nothing is declared or taken that would leave the disk with less free than It leaves, and the answer says how much that is', async () => {
    const roomy = make({ keepFree: 0 })
    const prefix = filmPrefix('room')
    const files = [entry('index.html', 'x'), entry('film.webm', FILM)]
    try {
      expect((await control('stage', { prefix, files }, undefined, { on: roomy.content })).status).toBe(200)
      expect((await upload('index.html', 'x', { prefix, on: roomy.content })).status).toBe(200)
      // The same folders, with It leaving more of the disk free than any disk has
      const tight = createContent({ ...roomy.settings, keepFree: Number.MAX_SAFE_INTEGER })
      try {
        const refused = await control('stage', { prefix: filmPrefix('room-2'), files }, undefined, { on: tight })
        expect([refused.status, refused.json()]).toEqual([507, { error: 'no_room', keepFree: Number.MAX_SAFE_INTEGER }])
        // What arrived already takes no more room, so declaring it again asks for none
        const arrived = filmPrefix('room-arrived')
        await control('stage', { prefix: arrived, files: files.slice(0, 1) }, undefined, { on: roomy.content })
        expect((await upload('index.html', 'x', { prefix: arrived, on: roomy.content })).status).toBe(200)
        expect((await control('stage', { prefix: arrived, files: files.slice(0, 1) }, undefined, { on: tight })).status).toBe(200)
        // Nor is a file taken, whole or in parts, that has no room
        const whole = await upload('film.webm', FILM, { prefix, on: tight })
        expect([whole.status, whole.json()]).toEqual([507, { error: 'no_room', keepFree: Number.MAX_SAFE_INTEGER }])
        expect((await part(prefix, FILM, 0, UPLOAD.partBytes, { on: tight })).status).toBe(507)
        expect(written().some((e) => e.event === 'disk.full')).toBe(true)
      } finally {
        await tight.close()
      }
    } finally {
      await roomy.content.close()
    }
  })

  test('a disk whose answer cannot be right, as Bun’s on an Intel Mac is (oven-sh/bun#31133), is taken to have room, and that it could not say is written down', async () => {
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).statfs
    // It leaves more of the disk free than any disk has: whatever free space an answer came to, the write would be refused for it
    const own = make({ keepFree: Number.MAX_SAFE_INTEGER })
    const files = [entry('index.html', 'x')]
    // What Bun 1.3.11 gives on an Intel Mac, with 111 GB free: macOS's own fields, each a place
    // further on, and a block size of 0. Then a block size and free blocks that are no number,
    // and a size and a count below nothing.
    const answers = [
      { type: 0, bsize: 0, blocks: 4096, bfree: 1048576, bavail: 85112822, files: 27933598, ffree: 27933598 },
      { bavail: 85112822 },
      { bavail: Number.NaN, bsize: 4096 },
      { bavail: 85112822, bsize: -4096 },
      { bavail: -1046435111, bsize: 4096 },
    ]
    const before = written().length
    try {
      for (const [n, answer] of answers.entries()) {
        vi.mocked(fsp.statfs).mockImplementation((async () => answer) as unknown as typeof real)
        const prefix = filmPrefix(`unsure-${n}`)
        expect((await control('stage', { prefix, files }, undefined, { on: own.content })).status, JSON.stringify(answer)).toBe(200)
        expect((await upload('index.html', 'x', { prefix, on: own.content })).status, JSON.stringify(answer)).toBe(200)
      }
      const since = written().slice(before)
      expect(since.some((e) => e.event === 'disk.unknown' && e.kind === 'statfs_shape')).toBe(true)
      expect(since.some((e) => e.event === 'disk.full')).toBe(false)
    } finally {
      vi.mocked(fsp.statfs).mockImplementation(real)
      await own.content.close()
    }
  })

  test('a disk with more blocks free than 32 bits hold is seen to have them, though Bun cuts a plain count to 32 bits (oven-sh/bun#31510)', async () => {
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).statfs
    const own = make()
    const files = [entry('index.html', 'x')]
    // 12.1 TB free, which Bun 1.3.11 gives as a count below nothing, and 16 TiB and a block, which it gives as one block
    const free = [3_248_532_185n, 2n ** 32n + 1n]
    const before = written().length
    try {
      for (const [n, blocks] of free.entries()) {
        vi.mocked(fsp.statfs).mockImplementation((async (_dir: string, how?: { bigint?: boolean }) =>
          how?.bigint ? { bavail: blocks, bsize: 4096n } : { bavail: Number(BigInt.asIntN(32, blocks)), bsize: 4096 }) as unknown as typeof real)
        expect((await control('stage', { prefix: filmPrefix(`large-${n}`), files }, undefined, { on: own.content })).status, String(blocks)).toBe(200)
      }
      expect(
        written()
          .slice(before)
          .filter((e) => e.event === 'disk.unknown' || e.event === 'disk.full'),
      ).toEqual([])
    } finally {
      vi.mocked(fsp.statfs).mockImplementation(real)
      await own.content.close()
    }
  })

  test('a part on which nothing arrives any more is given up on after a minute, however long it might have taken, and its file goes on, while one that goes on arriving has its time', async () => {
    // Two seconds for the minute here. A part of a megabyte may take 112 seconds in all
    const own = make({ still: 2000 })
    const on = own.content
    const film = randomBytes(2 * 1024 * 1024)
    const [half, prefix] = [film.length / 2, filmPrefix('dies')]
    const put = async (from: number, sends: (c: ReadableStreamDefaultController<Uint8Array>) => unknown) => {
      const headers = {
        host: `localhost:${BASE}`,
        authorization: `Bearer ${await grantFor(prefix)}`,
        'x-it-sha256': sha256(film),
        'content-length': String(half),
        'x-it-offset': String(from),
      }
      const init = { method: 'PUT', headers, body: new ReadableStream<Uint8Array>({ start: (c) => void sends(c) }), duplex: 'half' } as RequestInit
      const r = await reply(await on.door(new Request(`${SITE}/upload/film.webm`, init), { port: BASE, address: '127.0.0.1' }))
      return [r.status, r.text && r.json()]
    }
    const all = (from: number) => (c: ReadableStreamDefaultController<Uint8Array>) => {
      c.enqueue(film.subarray(from, from + half))
      c.close()
    }
    try {
      await control('stage', { prefix, files: [entry('film.webm', film)] }, undefined, { on })
      expect((await put(0, (c) => c.enqueue(film.subarray(0, 5))))[0]).toBe(400)
      expect(await put(0, all(0))).toEqual([200, { ok: true, next: half }])
      const slowly = async (c: ReadableStreamDefaultController<Uint8Array>) => {
        for (let at = half; at < film.length; at += half / 4) {
          c.enqueue(film.subarray(at, at + half / 4))
          await new Promise((r) => setTimeout(r, 700))
        }
        c.close()
      }
      expect(await put(half, slowly)).toEqual([200, { ok: true }])
    } finally {
      await on.close()
    }
  }, 30_000)

  test('a file arriving in parts that is declared again, for a fresh grant, is asked room only for what is still to come of it', async () => {
    // A disk with room for the file and the 2 GB It leaves free, and a little more: as each part
    // arrives, it has that much less
    let free = FILM.length + 2 * 1024 ** 3 + 1024 * 1024
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).statfs
    vi.mocked(fsp.statfs).mockImplementation((async () => ({ bavail: free, bsize: 1 })) as unknown as typeof real)
    const own = make()
    const prefix = filmPrefix('renewed')
    const files = [entry('index.html', 'x'), entry('film.webm', FILM)]
    try {
      expect((await control('stage', { prefix, files }, undefined, { on: own.content })).status).toBe(200)
      expect((await part(prefix, FILM, 0, UPLOAD.partBytes, { on: own.content })).status).toBe(200)
      free -= UPLOAD.partBytes
      // Declared again, as the site does when a grant runs out part of the way: what has arrived is no more to come
      expect((await control('stage', { prefix, files }, undefined, { on: own.content })).status).toBe(200)
      expect((await part(prefix, FILM, UPLOAD.partBytes, FILM.length - UPLOAD.partBytes, { on: own.content })).json()).toEqual({ ok: true })
      // Where what has arrived is not the file declared now, it is no part of it, and all of the file is to come
      free = FILM.length + 2 * 1024 ** 3 + 1024 * 1024
      const other = randomBytes(FILM.length)
      const again = filmPrefix('renewed-other')
      await control('stage', { prefix: again, files: [entry('film.webm', FILM)] }, undefined, { on: own.content })
      expect((await part(again, FILM, 0, UPLOAD.partBytes, { on: own.content })).status).toBe(200)
      free -= UPLOAD.partBytes
      expect((await control('stage', { prefix: again, files: [entry('film.webm', other)] }, undefined, { on: own.content })).status).toBe(507)
    } finally {
      vi.mocked(fsp.statfs).mockImplementation(real)
      await own.content.close()
    }
  })

  test('a file the service checked as it arrived is not read again to be checked, and one that has changed since is', async () => {
    const own = make()
    const prefix = filmPrefix('vouched')
    const files = [entry('index.html', 'x'), entry('film.webm', FILM)]
    const at = keptAt(own, prefix, 'film.webm')
    try {
      await control('stage', { prefix, files }, undefined, { on: own.content })
      for (let from = 0; from < FILM.length; from += UPLOAD.partBytes)
        expect((await part(prefix, FILM, from, Math.min(UPLOAD.partBytes, FILM.length - from), { on: own.content })).status).toBe(200)
      expect((await upload('index.html', 'x', { prefix, on: own.content })).status).toBe(200)
      // Nothing is left of it where its parts arrived
      expect(arrivingUnder(path.join(own.settings.dir, 'tmp'))).toEqual([])
      // Found as it arrived, without being opened
      const opens = () => vi.mocked(fsp.open).mock.calls.filter(([file]) => file === at).length
      const before = opens()
      expect((await control('verify', { prefix, files }, undefined, { on: own.content })).json()).toEqual({ ok: true, missing: [] })
      expect(opens()).toBe(before)
      // A service started again on the same folders has not seen it arrive, and reads it
      const again = createContent(own.settings)
      try {
        expect((await control('verify', { prefix, files }, undefined, { on: again })).json()).toEqual({ ok: true, missing: [] })
        expect(opens()).toBe(before + 1)
      } finally {
        await again.close()
      }
      // Its bytes changed where it lies, with its size the same: read again, and found not to be what was declared
      const changed = readFileSync(at)
      changed[0] ^= 1
      writeFileSync(at, changed)
      expect((await control('verify', { prefix, files }, undefined, { on: own.content })).json()).toEqual({ ok: false, missing: ['film.webm'] })
    } finally {
      await own.content.close()
    }
  })
})

describe('anything else', () => {
  ownService()

  test('a path the service has no use for is told nothing, on the pages’ port or on the site’s', async () => {
    for (const p of [
      '/',
      '/health',
      '/install.sh',
      '/latest/SHA256SUMS',
      '/v/1',
      '/v/1/index.html',
      '/boot',
      '/session',
      '/session/check',
      '/__it/keep',
      '/__it/runtime.js',
      '/.well-known/jwks.json',
      '/s',
      '/s/',
    ]) {
      const r = await show(p)
      expect([p, r.status, r.buf.length]).toEqual([p, 404, 0])
    }
    // An upload or a message from the backend is the site's port's to take, never the pages'
    expect((await show('/upload/x', { method: 'PUT', body: 'x' })).status).toBe(405)
    expect((await show('/upload/x')).status).toBe(404)
    expect((await door('/upload/x')).status).toBe(404)
    expect((await door('/upload/', { method: 'PUT', body: 'x' })).status).toBe(404)
    expect((await door('/health')).status).toBe(404)
    expect((await door('/control/revoke')).status).toBe(404)
    expect((await door('/control/anything', { method: 'POST', body: '{}' })).status).toBe(404)
  })
})

describe('everything of one person’s, deleted', () => {
  test('takes with it what was counted under their id and what was remembered of having been said about them, and nobody else’s', async () => {
    // A count is kept under whose it is: a person, a showing of theirs on a display, a version of a page of theirs
    const reads = limit(2)
    const keys = ['erased', 'erased:display:mount', 'upload:u/erased/page/1/', 'upload:erased']
    for (const key of [...keys, 'stays', 'upload:u/stays/erased-page/1/x']) expect([reads(key), reads(key), reads(key)]).toEqual([false, false, true])
    reads.forget('erased')
    // Each of theirs is counted afresh, as one never counted is, and another person's is as it was
    for (const key of keys) expect([key, reads(key)]).toEqual([key, false])
    expect([reads('stays'), reads('upload:u/stays/erased-page/1/x')]).toEqual([true, true])

    // What was said about them is said again at once when it happens again: nothing is remembered of having said it
    const said: string[] = []
    const log = createLog((line) => said.push(line))
    log.seldom('showing.refused', 'erased:display', { u: 'erased' })
    log.seldom('showing.refused', 'erased:display', { u: 'erased' })
    log.seldom('showing.refused', 'stays:display', { u: 'stays' })
    expect(said).toHaveLength(2)
    log.forget('erased')
    log.seldom('showing.refused', 'erased:display', { u: 'erased' })
    log.seldom('showing.refused', 'stays:display', { u: 'stays' })
    expect(said.map((line) => JSON.parse(line))).toEqual([
      { event: 'showing.refused', level: 'warn', u: 'erased' },
      { event: 'showing.refused', level: 'warn', u: 'stays' },
      { event: 'showing.refused', level: 'warn', u: 'erased' },
    ])
  })

  /**
   * What a service holds in its memory under an id: each count of a limit and each line it
   * remembers having said, by the name it is kept under. The service keeps them in maps of its
   * own, which are found here as they are first written to.
   */
  function memory() {
    const maps = new Set<Map<unknown, unknown>>()
    const set = Map.prototype.set
    const watching = vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (typeof key === 'string' && value !== null && typeof value === 'object' && ('count' in value || 'held' in value)) maps.add(this)
      return set.call(this, key, value)
    })
    return {
      /** The names of what is kept that have this id as one of their parts. */
      naming: (id: string) =>
        [...maps]
          .flatMap((map) => [...map.keys()])
          .filter((key): key is string => typeof key === 'string' && key.split(/[:/]/).includes(id))
          .sort(),
      stop: () => watching.mockRestore(),
    }
  }
  /** Gives a person everything the service counts and remembers under an id: files uploaded, a showing read from, an upload refused and a ticket tried twice. */
  async function busy(person: string, on: Content) {
    const prefix = `u/${person}/page/1/`
    await seedFiles(prefix, { 'index.html': 'x' }, on)
    const m = newMount()
    const t = await ticket(m, { u: person, p: prefix })
    const opened = await redeem(t, { on })
    expect([opened.status, (await show(`${sentTo(opened).split('/v/')[0]}/__it/keep`, { on })).status]).toEqual([303, 204])
    expect([(await upload('undeclared.txt', 'x', { prefix, on })).status, (await redeem(t, { on })).status]).toEqual([403, 401])
    return { prefix, m, under: sentTo(opened).split('/v/')[0]! }
  }

  test('is done by the service itself when the last of their files has gone: every count and every remembered line under their id goes, no other person’s does, and asking again changes nothing', async () => {
    const kept = memory()
    const on = make().content
    try {
      const [erased, stays] = [`erased-${randomUUID()}`, `stays-${randomUUID()}`]
      const theirs = await busy(erased, on)
      await busy(stays, on)
      // Reads by showing and by person, uploads by version and by person, and the two refusals that were said
      expect(kept.naming(erased)).toEqual(
        [
          erased,
          `${erased}:display1:${theirs.m}`,
          `upload:${erased}`,
          `upload:${theirs.prefix}`,
          `ticket.refused:${erased}:display1:spent`,
          `upload.refused:${theirs.prefix}:not_declared`,
        ].sort(),
      )
      const others = kept.naming(stays)
      expect(others).toHaveLength(6)
      expect((await control('delete', { prefix: `u/${erased}/` }, undefined, { on })).json()).toMatchObject({ more: false })
      expect([kept.naming(erased), kept.naming(stays)]).toEqual([[], others])
      // Asked again, as the backend asks until it is answered
      expect((await control('delete', { prefix: `u/${erased}/` }, undefined, { on })).json()).toEqual({ removed: 0, more: false })
      expect([kept.naming(erased), kept.naming(stays)]).toEqual([[], others])
    } finally {
      kept.stop()
      await on.close()
    }
  })

  test('counts nothing afterwards, and remembers nothing, under the id of a person whose grant to upload or whose ticket was made before', async () => {
    const kept = memory()
    const on = make().content
    began = lines.length
    try {
      const person = `erased-${randomUUID()}`
      const { prefix } = await busy(person, on)
      const [grant, late] = [await grantFor(prefix), await ticket(newMount(), { u: person, p: prefix })]
      expect((await control('delete', { prefix: `u/${person}/` }, undefined, { on })).status).toBe(200)
      const before = written().length
      // The grant is good for a quarter of an hour yet, and the ticket for a minute: each is refused, as often as it is tried
      for (let n = 0; n < 3; n++) {
        expect([(await upload('index.html', 'x', { prefix, grant, on })).status, (await upload('undeclared.txt', 'x', { prefix, grant, on })).status]).toEqual([
          403, 403,
        ])
        expect((await redeem(late, { on })).status).toBe(401)
      }
      expect(kept.naming(person)).toEqual([])
      // Each is said once, by what it was refused for, with nothing of whose it was
      expect(written().slice(before)).toEqual([
        { event: 'upload.refused', level: 'warn', reason: 'deleted' },
        { event: 'ticket.refused', level: 'warn', reason: 'deleted' },
      ])
      // A version of a page that was deleted, of a person who is still there, is refused and said as ever
      const stays = `stays-${randomUUID()}`
      const theirs = await busy(stays, on)
      expect((await control('delete', { prefix: theirs.prefix }, undefined, { on })).status).toBe(200)
      expect((await upload('index.html', 'x', { prefix: theirs.prefix, on })).status).toBe(403)
      expect(kept.naming(stays)).toEqual(expect.arrayContaining([`upload:${stays}`, `upload:${theirs.prefix}`, `upload.refused:${theirs.prefix}:not_declared`]))
    } finally {
      kept.stop()
      await on.close()
    }
  })

  test('counts nothing for an upload whose grant was still being checked when the last of the person’s files went', async () => {
    const kept = memory()
    let release!: () => void
    const held = new Promise<void>((go) => {
      release = go
    })
    let ask!: () => void
    const asked = new Promise<void>((go) => {
      ask = go
    })
    // Two services with the one folder: the first is slow to read the backend's keys, and the second is the one told to delete
    const first = make({
      fetch: async (address: string, init: RequestInit) => {
        ask()
        await held
        return fetch(address, init)
      },
    })
    const second = createContent({ ...first.settings, fetch: (address: string, init: RequestInit) => fetch(address, init) })
    try {
      const person = `erased-${randomUUID()}`
      const prefix = `u/${person}/page/1/`
      await seedFiles(prefix, { 'index.html': 'x' }, second)
      expect(kept.naming(person)).not.toEqual([])
      const uploading = upload('index.html', 'x', { prefix, on: first.content })
      await asked
      expect((await control('delete', { prefix: `u/${person}/` }, undefined, { on: second })).json()).toMatchObject({ more: false })
      expect(kept.naming(person)).toEqual([])
      release()
      expect((await uploading).status).toBe(403)
      expect(kept.naming(person)).toEqual([])
    } finally {
      kept.stop()
      await first.content.close()
      await second.close()
    }
  })

  test('is learned of by a service that was not the one told, from what marks the files as removed, and it lets go of what it held under their id then', async () => {
    const kept = memory()
    const first = make()
    const second = createContent(first.settings)
    try {
      const person = `erased-${randomUUID()}`
      const { under, prefix, m } = await busy(person, first.content)
      expect(kept.naming(person)).toContain(`${person}:display1:${m}`)
      // The other service, with the same folder open, is the one the backend tells
      expect((await control('delete', { prefix: `u/${person}/` }, undefined, { on: second })).json()).toMatchObject({ more: false })
      expect(kept.naming(person)).not.toEqual([])
      // The first learns of it the next time its showing asks to be kept, refuses, and holds nothing more under their id
      expect((await show(`${under}/__it/keep`, { on: first.content })).status).toBe(401)
      expect(kept.naming(person)).toEqual([])
      expect((await upload('index.html', 'x', { prefix, on: first.content })).status).toBe(403)
      expect(kept.naming(person)).toEqual([])
    } finally {
      kept.stop()
      await first.content.close()
      await second.close()
    }
  })
})

describe('limits', () => {
  ownService()

  test('a page that asks without end is slowed down, for that showing only', async () => {
    const greedy = await open({ u: 'greedy' })
    const sameDisplay = await open({ u: 'greedy' })
    const otherDisplay = await open({ u: 'greedy', d: 'display2' })
    const someoneElse = await open()
    const statuses: number[] = []
    // Fifty at a time until it is told to slow down. The allowance is for a minute from the first one counted
    for (let sent = 0; sent < 4000 && !statuses.includes(429); sent += 50) {
      const batch = await Promise.all(Array.from({ length: 50 }, () => show(`${greedy.at}/__it/keep`)))
      statuses.push(...batch.map((r) => r.status))
    }
    expect(statuses.filter((n) => n === 204).length).toBe(3000)
    expect(statuses.filter((n) => n === 429).length).toBe(50)
    // The refusal carries nothing, and the page's bytes are refused the same way
    const refused = await show(`${greedy.at}/v/1/index.html`, { headers: DOCUMENT })
    expect([refused.status, refused.buf.length]).toEqual([429, 0])
    expectConfined('slowed down', refused)
    // Another showing on the same display is not held up: one page cannot use up what the next one needs
    expect((await show(`${sameDisplay.at}/__it/keep`)).status).toBe(204)
    // Nor is the same person on another display, or another person
    expect((await show(`${otherDisplay.at}/__it/keep`)).status).toBe(204)
    expect((await show(`${someoneElse.at}/v/1/asset.js`)).status).toBe(200)
  })

  test('everything one person has open is slowed down together past what a person may ask, though no showing of theirs has asked too much', async () => {
    // Twelve showings on twelve displays, each asking well within what one showing may
    const crowd = await Promise.all(Array.from({ length: 12 }, (_, n) => open({ u: 'crowded', d: `display${n}` })))
    const someoneElse = await open({ u: 'alone' })
    const statuses = crowd.map(() => [] as number[])
    const keep = (shown: Opened) => content.showing(request(PAGES, `${shown.at}/__it/keep`, {}), { port: PAGES, address: '127.0.0.1' }).then((r) => r.status)
    for (let round = 0; round < 26; round++)
      for (const [n, shown] of crowd.entries()) statuses[n]!.push(...(await Promise.all(Array.from({ length: 100 }, () => keep(shown)))))
    const all = statuses.flat()
    // 2,600 from each, which is 31,200: the first 30,000 are answered and the rest are not
    expect(statuses.every((of) => of.length === 2600)).toBe(true)
    expect([all.filter((n) => n === 204).length, all.filter((n) => n === 429).length]).toEqual([30_000, 1200])
    expect(await keep(crowd[0]!)).toBe(429)
    expect(wrote((e) => e.event === 'rate_limited' && e.key === 'crowded')).toMatchObject({ limiter: 'READS_PERSON' })
    // And nobody else is slowed by it
    expect(await keep(someoneElse)).toBe(204)
  }, 60_000)

  test('what is asked without a showing’s token is counted against no showing, however much of it there is', async () => {
    const mine = await open({ u: 'patient' })
    // What another page in the same browser, or anyone who can reach the port, can send: far
    // more than a showing is allowed in a minute, at addresses that are not this showing's
    const guess = `/s/${randomBytes(32).toString('base64url')}`
    const forged = await ticket(newMount(), {}, { key: stranger.privateKey })
    for (let sent = 0; sent < 3400; sent += 200) {
      const batch = await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          show([`${guess}/__it/keep`, `${guess}/v/1/index.html`, '/open/nonsense', `/open/${forged}`][i % 4]!, {
            headers: { cookie: 'it_view=anything', referer: `http://localhost:${PAGES}${mine.at}/v/1/index.html` },
          }),
        ),
      )
      if (batch.some((r) => r.status !== 401)) throw new Error('something was answered that should not have been')
    }
    // The showing's own page is still answered, and a new one still opens from the same address
    expect((await show(`${mine.at}/v/1/asset.js`)).status).toBe(200)
    expect((await show(`${mine.at}/__it/keep`)).status).toBe(204)
    expect((await redeem(ticket(newMount()))).status).toBe(303)
  })

  test('uploads are counted by the version they are for, and a version that sends too many is slowed down by itself', async () => {
    const prefix = `u/uploader/busy/1/`
    await stage(prefix, [entry('index.html', 'hello')])
    const grant = await grantFor(prefix)
    const statuses: number[] = []
    // Each is counted before it is looked at, so one that will be refused for what it holds counts like any other
    for (let sent = 0; sent < 1600; sent += 100)
      statuses.push(...(await Promise.all(Array.from({ length: 100 }, () => upload('not-declared.js', 'x', { prefix, grant })))).map((r) => r.status))
    expect([statuses.filter((n) => n === 403).length, statuses.filter((n) => n === 429).length]).toEqual([1500, 100])
    expect((await upload('index.html', 'hello', { prefix, grant })).status).toBe(429)
    // Another version of the same person's is not held up
    const other = `u/uploader/calm/1/`
    await stage(other, [entry('index.html', 'hello')])
    expect((await upload('index.html', 'hello', { prefix: other })).status).toBe(200)
  })
})

describe('a file of a version that another service on the same folder has just noted as deleted', () => {
  test('is not put in place, though what was declared for the version is still there', async () => {
    const own = make()
    const prefix = 'u/leaver/page/1/'
    try {
      await control('stage', { prefix, files: [entry('index.html', 'hello'), entry('a.js', 'x')] }, undefined, { on: own.content })
      expect((await upload('index.html', 'hello', { prefix, on: own.content })).status).toBe(200)
      const before = filesUnder(path.join(own.settings.dir, 'u'))
      // It writes that down first, and only then takes away what is there
      appendFileSync(path.join(own.settings.data, 'records'), `${JSON.stringify(['deleted', prefix, now()])}\n`)
      expect((await upload('a.js', 'x', { prefix, on: own.content })).status).toBe(403)
      expect(filesUnder(path.join(own.settings.dir, 'u'))).toEqual(before)
      // Nor is a file sent with an action read any more, by a grant that was made before
      const sent = 'u/leaver/page/fsent/'
      await seedFiles(sent, { '1': 'hello' }, own.content)
      const grant = await sign('it-download', sent, { p: sent })
      const read = () => door('/download/1', { headers: { authorization: `Bearer ${grant}` }, on: own.content })
      expect((await read()).status).toBe(200)
      appendFileSync(path.join(own.settings.data, 'records'), `${JSON.stringify(['deleted', sent, now()])}\n`)
      expect((await read()).status).toBe(404)
    } finally {
      await own.content.close()
    }
  })
})

describe('what one person’s machines may read of what was sent with actions', () => {
  ownService(false)

  test('is held to so many files in a minute, and another person’s are not held up by it', async () => {
    const statuses: number[] = []
    const reads = async (prefix: string, many: number) => {
      const grant = await sign('it-download', prefix, { p: prefix })
      return (await Promise.all(Array.from({ length: many }, () => door('/download/1', { headers: { authorization: `Bearer ${grant}` } })))).map(
        (r) => r.status,
      )
    }
    for (const action of ['one', 'two', 'three', 'four']) {
      const prefix = `u/reader/page/f${action}/`
      await seedFiles(prefix, { '1': 'hello' })
      statuses.push(...(await reads(prefix, 160)))
    }
    expect([statuses.filter((n) => n === 200).length, statuses.filter((n) => n === 429).length]).toEqual([600, 40])
    await seedFiles('u/another-reader/page/fone/', { '1': 'hello' })
    expect(await reads('u/another-reader/page/fone/', 1)).toEqual([200])
  })
})

describe('what one person may send, however many versions it is for', () => {
  ownService(false)

  test('is held to so many files in a minute, and another person is not held up by it', async () => {
    const statuses: number[] = []
    for (let version = 1; version <= 5; version++) {
      const prefix = `u/sender/busy/${version}/`
      await stage(prefix, [entry('index.html', 'hello')])
      const grant = await grantFor(prefix)
      for (let sent = 0; sent < 1300; sent += 100)
        statuses.push(...(await Promise.all(Array.from({ length: 100 }, () => upload('not-declared.js', 'x', { prefix, grant })))).map((r) => r.status))
    }
    expect([statuses.filter((n) => n === 403).length, statuses.filter((n) => n === 429).length]).toEqual([6000, 500])
    const other = `u/another-sender/calm/1/`
    await stage(other, [entry('index.html', 'hello')])
    expect((await upload('index.html', 'hello', { prefix: other })).status).toBe(200)
  })
})

describe('the backend’s keys', () => {
  test('when they cannot be fetched, a caller is told to try again, not that its token is bad, and what is written is the kind of trouble and none of its words', async () => {
    // Nothing listens at this address
    const away = 'http://127.0.0.1:9'
    const other = make({ backendSite: away }).content
    try {
      const m = newMount()
      const good = await sign('it-content', m, { m, a: 'page1', s: 'plan', v: '1', u: USER, d: 'display1', e: 0, p: PREFIX }, { issuer: away })
      expect((await redeem(good, { on: other })).status).toBe(503)
      const grant = await sign('it-upload', PREFIX, { p: PREFIX }, { issuer: away, seconds: 900 })
      expect((await upload('index.html', INDEX, { grant, on: other })).status).toBe(503)
      // What is plainly not a token is still refused outright
      expect((await redeem('nonsense', { on: other })).status).toBe(401)
      const line = wrote((e) => e.event === 'unavailable' && e.part === 'a showing')
      expect(line).toMatchObject({ method: 'GET', reason: 'backend_keys' })
      expect(Object.keys(line!).sort()).toEqual(['event', 'kind', 'level', 'method', 'part', 'reason'])
      expect(JSON.stringify(written().filter((e) => e.event === 'unavailable'))).not.toMatch(/127\.0\.0\.1|fetch failed|ECONNREFUSED: /)
    } finally {
      await other.close()
    }
  })

  test('a trailing slash on the backend’s address changes nothing', async () => {
    const other = make({ backendSite: `${ISSUER}/` }).content
    try {
      expect((await redeem(ticket(newMount()), { on: other })).status).toBe(303)
    } finally {
      await other.close()
    }
  })
})

describe('settings', () => {
  test('a service is not made without the site’s port', () => {
    const settings = { dir: path.join(root, 'never'), data: path.join(root, 'never-data'), basePort: BASE, backendSite: ISSUER, say: () => {} }
    expect(() => createContent({ ...settings, basePort: Number.NaN })).toThrow()
    expect(() => createContent({ ...settings, basePort: 0 })).toThrow()
    expect(existsSync(settings.dir)).toBe(false)
  })
})

describe('what is written down', () => {
  ownService()

  test('a showing that opens, a ticket tried twice, a forged one, and what the backend asked are each a line, with ids and no credential', async () => {
    const m = newMount()
    const t = await ticket(m, { a: 'page-for-the-log', d: 'display-for-the-log' })
    const first = await redeem(t)
    expect(first.status).toBe(303)
    const opened = wrote((e) => e.event === 'showing.opened' && e.mount === m)
    expect(opened).toMatchObject({ u: USER, d: 'display-for-the-log', page: 'page-for-the-log', version: '1' })
    expect(Object.keys(opened!).sort()).toEqual(['d', 'event', 'mount', 'page', 'u', 'version'])
    expect((await redeem(t)).status).toBe(401)
    expect(wrote((e) => e.event === 'ticket.refused' && e.mount === m)).toMatchObject({ reason: 'already_used', u: USER })
    const forged = await ticket(newMount(), {}, { key: stranger.privateKey })
    expect((await redeem(forged)).status).toBe(401)
    // A refusal a stranger can cause as often as they like is said by its reason, once in a while
    expect(Object.keys(wrote((e) => e.event === 'ticket.refused' && e.reason === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED')!).sort()).toEqual([
      'event',
      'level',
      'reason',
    ])

    // A showing that is asked under after its display was signed out
    const token = sentTo(first).split('/')[2]!
    expect((await control('revoke', { userId: USER, displayId: 'display-for-the-log', epoch: 1 })).status).toBe(200)
    expect((await show(`/s/${token}/__it/keep`)).status).toBe(401)
    expect(wrote((e) => e.event === 'showing.refused' && e.reason === 'signed_out')).toMatchObject({ u: USER, d: 'display-for-the-log' })
    // A token nobody here made is not a line at all: anyone can send one
    const before = written().length
    expect((await show(`/s/${randomBytes(32).toString('base64url')}/__it/keep`)).status).toBe(401)
    expect(written().length).toBe(before)

    // What the backend asks, and what is refused because it did not come from the backend
    expect((await control('revoke', { userId: 'user-for-the-log', displayId: 'd1', epoch: 3 })).status).toBe(200)
    expect(wrote((e) => e.event === 'control.revoke' && e.u === 'user-for-the-log')).toMatchObject({ d: 'd1', epoch: 3 })
    const body = { userId: 'user-for-the-log', displayId: 'd1', epoch: 9 }
    const signedForAnother = await sign('it-control', 'revoke', { h: sha256(JSON.stringify({ ...body, epoch: 4 })) })
    expect((await control('revoke', body, signedForAnother)).status).toBe(401)
    expect(wrote((e) => e.event === 'control.refused' && e.reason === 'body_not_the_one_signed')).toMatchObject({ op: 'revoke' })
    expect((await control('revoke', body, undefined, { address: '192.168.1.77' })).status).toBe(404)
    expect(wrote((e) => e.event === 'control.refused' && e.reason === 'not_this_machine')).toMatchObject({ op: 'revoke' })

    // An upload that is refused says where it was going and why, and not which file
    const prefix = `u/${USER}/page-for-the-log/1/`
    await stage(prefix, [entry('a private name.txt', 'declared')])
    expect((await upload('another%20private%20name.txt', 'x', { prefix })).status).toBe(403)
    expect(wrote((e) => e.event === 'upload.refused' && e.prefix === prefix)).toMatchObject({ reason: 'not_declared' })
    expect((await upload('a%20private%20name.txt', 'declare!', { prefix, sha: sha256('declared') })).status).toBe(400)
    expect(wrote((e) => e.event === 'upload.refused' && e.prefix === prefix && e.reason === 'bytes_differ')).toBeTruthy()
    expect((await control('verify', { prefix, files: [entry('a private name.txt', 'declared')] })).json().ok).toBe(false)
    expect(wrote((e) => e.event === 'control.verify' && e.prefix === prefix)).toMatchObject({ ok: false, missing: 1, notDeclared: 0 })

    const all = lines.join('\n')
    expect(written().length).toBeGreaterThan(8)
    // Neither the ticket nor the token it was traded for, which is as good as the page itself
    for (const secret of [t, t.split('.')[2]!, token, forged, signedForAnother, 'private name', 'eyJ', '192.168.1.77', '127.0.0.1'])
      expect(all.includes(secret), `a line holds ${secret.slice(0, 12)}`).toBe(false)
  })

  test('every line goes to whoever made the service, as one JSON object, and none to the program’s own output', async () => {
    const said: string[] = []
    const own = make({ say: (line) => void said.push(line) }).content
    try {
      expect((await redeem(ticket(newMount()), { on: own })).status).toBe(303)
      expect((await redeem('not.a.ticket', { on: own })).status).toBe(401)
      expect((await control('revoke', { userId: 'u', displayId: 'd', epoch: 1 }, 'nonsense', { on: own })).status).toBe(401)
      const events = said.map((line) => JSON.parse(line) as Record<string, unknown>)
      // What happened is a line; what was refused says that someone may ask about it; what needs a person to look says so
      expect(events.map((e) => [e.event, e.level])).toEqual([
        ['showing.opened', undefined],
        ['ticket.refused', 'warn'],
        ['control.refused', 'error'],
      ])
      for (const line of said) expect(line).toMatch(/^\{"event":"[a-z_.]+"[^\n]*\}$/)
    } finally {
      await own.close()
    }
    expect(printed).toEqual([])
    // A line that cannot be taken costs whoever asked nothing
    const deaf = make({
      say: () => {
        throw new Error('the log is full')
      },
    }).content
    try {
      expect((await redeem(ticket(newMount()), { on: deaf })).status).toBe(303)
      expect((await redeem('not.a.ticket', { on: deaf })).status).toBe(401)
    } finally {
      await deaf.close()
    }
  })

  test('what anyone can send as often as they like is said once in a while, not each time', async () => {
    const count = (event: string, reason: string) => written().filter((e) => e.event === event && e.reason === reason).length
    const before = {
      control: count('control.refused', 'none_sent'),
      upload: count('upload.refused', 'grant:none_sent'),
      away: count('control.refused', 'not_this_machine'),
      ticket: count('ticket.refused', 'ERR_JWS_INVALID'),
    }
    // No signature and no grant: nothing is checked, and nothing limits how often this is asked
    const many = (one: () => Promise<Reply>) => Promise.all(Array.from({ length: 200 }, one))
    const refused = await many(() => door('/control/revoke', { method: 'POST', body: '{}' }))
    const uploads = await many(() => door('/upload/x.txt', { method: 'PUT', body: 'x' }))
    const away = await many(() => door('/control/revoke', { method: 'POST', body: '{}', address: `192.168.7.${Math.floor(Math.random() * 250)}` }))
    const tickets = await many(() => redeem('not.a.ticket', { address: `192.168.8.${Math.floor(Math.random() * 250)}` }))
    expect([...new Set([...refused, ...uploads, ...tickets].map((r) => r.status))]).toEqual([401])
    expect([...new Set(away.map((r) => r.status))]).toEqual([404])
    expect(wrote((e) => e.event === 'control.refused' && e.reason === 'none_sent')).toMatchObject({ op: 'revoke' })
    // One line when it began, and at most one more if the ten seconds ran out part of the way through
    expect(count('control.refused', 'none_sent') - before.control).toBeLessThanOrEqual(2)
    expect(count('upload.refused', 'grant:none_sent') - before.upload).toBeLessThanOrEqual(2)
    expect(count('control.refused', 'not_this_machine') - before.away).toBeLessThanOrEqual(2)
    expect(count('upload.refused', 'grant:none_sent')).toBeGreaterThan(0)
    expect(count('ticket.refused', 'ERR_JWS_INVALID') - before.ticket).toBeGreaterThan(0)
    expect(count('ticket.refused', 'ERR_JWS_INVALID') - before.ticket).toBeLessThanOrEqual(2)
  })

  test('a page that is slowed down is said once, not once for every request', async () => {
    const { at } = await open({ u: 'user-slowed-for-the-log' })
    let slowed = 0
    for (let i = 0; i < 40 && slowed < 300; i++) {
      const batch = await Promise.all(Array.from({ length: 100 }, () => show(`${at}/__it/keep`)))
      slowed += batch.filter((r) => r.status === 429).length
    }
    expect(slowed).toBeGreaterThanOrEqual(300)
    const said = written().filter((e) => e.event === 'rate_limited' && String(e.key).includes('user-slowed-for-the-log'))
    expect(said[0]).toMatchObject({ limiter: 'READS' })
    // Hundreds of refusals are a line or two: one for each ten seconds it went on
    expect(said.length).toBeLessThanOrEqual(2)
  })

  test('a service that has been closed answers that it cannot, and what is written is the kind of trouble and none of its words', async () => {
    const closed = make().content
    await closed.close()
    const before = written().length
    const r = await redeem(ticket(newMount()), { on: closed })
    expect([r.status, r.buf.length]).toEqual([500, 0])
    const line = written()
      .slice(before)
      .find((e) => e.event === 'unexpected')
    expect(line).toMatchObject({ part: 'a showing', method: 'GET' })
    expect(Object.keys(line!).sort()).toEqual(['event', 'kind', 'level', 'method', 'part'])
    expect([line!.level, String(line!.kind)]).toEqual(['error', 'RECORDS_CLOSED'])
  })
})

describe('behind a real server', () => {
  // The service as the door runs it: a server on the site's port and one on the pages', each
  // handing a request on with the port it came in on and the address it came from. The ports
  // are the system's to choose. The pages' port must be the one after the site's, so the site's
  // is taken to be the one before whichever the system gave the pages.
  let pages: http.Server
  let site: http.Server
  let behind: Content
  let S = 0
  let D = 0

  /** Hands a request on to the service and its answer back, a piece at a time both ways. */
  const serve = (handle: (request: Request, asked: Asked) => Promise<Response>) =>
    new Promise<http.Server>((resolve) => {
      const server = http.createServer(async (req, res) => {
        const headers = new Headers()
        for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
        const sends = req.method !== 'GET' && req.method !== 'HEAD'
        const asked = new Request(`http://${req.headers.host}${req.url}`, {
          method: req.method,
          headers,
          ...(sends ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: 'half' } : {}),
        } as RequestInit)
        const response = await handle(asked, { port: req.socket.localPort!, address: req.socket.remoteAddress! })
        res.writeHead(response.status, [...response.headers].flat())
        // A reader that goes away part of the way through ends the reading of the file as well
        if (response.body) pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res, () => {})
        else res.end()
      })
      server.listen(0, '127.0.0.1', () => resolve(server))
    })

  beforeAll(async () => {
    pages = await serve((request, asked) => behind.showing(request, asked))
    S = (pages.address() as net.AddressInfo).port
    behind = make({ basePort: S - 1 }).content
    site = await serve((request, asked) => (new URL(request.url).pathname.startsWith('/control/') ? behind.control : behind.upload)(request, asked))
    D = (site.address() as net.AddressInfo).port
  })
  afterAll(async () => {
    pages?.close()
    site?.close()
    await behind?.close()
  })

  test('a page is declared, uploaded, opened with a ticket and read, range and all, over HTTP', async () => {
    const prefix = `u/${USER}/served/1/`
    const film = randomBytes(200_000)
    const files = [entry('index.html', INDEX), entry('film.mp4', film)]
    const body = JSON.stringify({ prefix, files })
    const staged = await fetch(`http://127.0.0.1:${D}/control/stage`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await sign('it-control', 'stage', { h: sha256(body) })}` },
      body,
    })
    expect(staged.status).toBe(200)
    const grant = await grantFor(prefix)
    for (const [name, data] of [
      ['index.html', Buffer.from(INDEX)],
      ['film.mp4', film],
    ] as const) {
      const put = await fetch(`http://127.0.0.1:${D}/upload/${name}`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${grant}`, 'x-it-sha256': sha256(data) },
        body: data,
      })
      expect([name, put.status]).toEqual([name, 200])
    }
    // An upload that does not say how long it is, as one sent a piece at a time does not
    const unsized = await new Promise<number>((resolve, reject) => {
      const sending = http.request(
        { host: '127.0.0.1', port: D, path: '/upload/index.html', method: 'PUT', headers: { authorization: `Bearer ${grant}`, 'x-it-sha256': sha256(INDEX) } },
        (res) => res.resume().on('end', () => resolve(res.statusCode!)),
      )
      sending.on('error', reject)
      sending.write(INDEX.slice(0, 20))
      sending.end(INDEX.slice(20))
    })
    expect(unsized).toBe(400)

    const t = await sign('it-content', 'a'.repeat(32), { m: 'a'.repeat(32), a: 'served', s: 'served', v: '1', u: USER, d: 'display1', e: 0, p: prefix })
    const here = `http://127.0.0.1:${S}`
    const policy = `${SANDBOX}; frame-ancestors http://127.0.0.1:${S - 1}`
    const traded = await fetch(`${here}/open/${t}`, { redirect: 'manual' })
    expect([traded.status, traded.headers.getSetCookie()]).toEqual([303, []])
    expectConfined('the ticket taken', traded, policy)
    const first = traded.headers.get('location')!
    expect(first).toMatch(/^\/s\/[A-Za-z0-9_-]{43}\/v\/1\/index\.html$/)
    const at = `${here}${first.split('/v/')[0]}`

    // As a frame opens it, and as a browser follows the answer to a ticket
    const page = await fetch(`${here}${first}`, { headers: DOCUMENT })
    expectConfined('the page', page, policy)
    expect(await page.text()).toContain(
      `window.__IT__={"app":"http://127.0.0.1:${S - 1}","id":"served","version":1,"keep":"${first.split('/v/')[0]}/__it/keep"}`,
    )
    const whole = await fetch(`${at}/v/1/film.mp4`)
    expect([whole.status, whole.headers.get('content-type'), whole.headers.get('content-length')]).toEqual([200, 'video/mp4', '200000'])
    expectConfined('the film', whole, policy)
    expect(Buffer.from(await whole.arrayBuffer()).equals(film)).toBe(true)
    const part = await fetch(`${at}/v/1/film.mp4`, { headers: { range: 'bytes=100000-100999' } })
    expect([part.status, part.headers.get('content-range'), part.headers.get('content-length')]).toEqual([206, 'bytes 100000-100999/200000', '1000'])
    expect(Buffer.from(await part.arrayBuffer()).equals(film.subarray(100_000, 101_000))).toBe(true)
    const head = await fetch(`${at}/v/1/film.mp4`, { method: 'HEAD' })
    expect([head.status, head.headers.get('content-length'), (await head.arrayBuffer()).byteLength]).toEqual([200, '200000', 0])
    // The same address without the token, or with another, shows nothing
    const copied = await fetch(`${here}/v/1/index.html`, { headers: DOCUMENT })
    expect([copied.status, (await copied.arrayBuffer()).byteLength]).toEqual([404, 0])
    const guessed = await fetch(`${here}/s/${randomBytes(32).toString('base64url')}/v/1/index.html`, { headers: DOCUMENT })
    expect([guessed.status, (await guessed.arrayBuffer()).byteLength]).toEqual([401, 0])
    expectConfined('a guess', guessed, policy)
    // A reader that stops part of the way through a file leaves the service able to serve it again
    const dropped = await fetch(`${at}/v/1/film.mp4`)
    await dropped.body!.cancel()
    expect((await fetch(`${at}/v/1/film.mp4`, { headers: { range: 'bytes=0-0' } })).status).toBe(206)
  })
})

// The one group that has a browser in it. What a page is sent is what the service sends, and
// what the browser asks for in return is handed to the service, or, when it is for anywhere
// else, written down and answered with nothing: no request leaves the browser. The browsers
// are run where Playwright has them installed, and under Node, which is what Playwright runs under.
const installed = (type: BrowserType) => {
  try {
    return existsSync(type.executablePath())
  } catch {
    return false
  }
}
const BROWSERS = [
  ['Chromium', chromium],
  ['Firefox', firefox],
] as const
for (const [name, type] of BROWSERS) {
  const why = `Playwright has no ${name} installed on this machine`
  if (!installed(type)) console.log(`  skip  the tests of where a page in ${name} sends its showing’s token: ${why}`)
}
describe.each(BROWSERS)('a page as %s shows it', (_name, type) => {
  ownService()
  /** The name the pages' port is reached by here, which is no machine's. */
  const HOST = 'pages.invalid'
  const OWN = `http://${HOST}:${PAGES}`
  let browser: Browser
  // A browser is slow to start on a machine that is busy, and Firefox can be slow to close on
  // Windows, longer than the ten seconds a hook is given unless it says otherwise
  beforeAll(async () => {
    if (installed(type)) browser = await type.launch({ timeout: 0 })
  }, 300_000)
  afterAll(() => browser?.close(), 120_000)

  test.skipIf(!installed(type))(
    'a page that takes its addresses from another site still keeps its showing at its own, and that site is asked for nothing that holds the showing’s token',
    async () => {
      const prefix = `u/${USER}/based/1/`
      // A page that takes what it is made of from another site, as a page may: every address in
      // it is read from there, and what it links to is opened in a window of its own
      await seedFiles(prefix, {
        'index.html':
          '<!doctype html><html><head><base href="http://elsewhere.invalid/assets/" target="_blank"><script src="app.js"></script></head>' +
          '<body><img src="logo.png"><a id="out" href="next.html">next</a><form id="ask"><input name="q" value="x"></form></body></html>',
      })
      const { at, token } = await open({ p: prefix, a: 'based', s: 'based' })
      const context = await browser.newContext()
      /** Everything the browser asked for: where, and what it said with it. */
      const asked: { url: string; said: Record<string, string> }[] = []
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        asked.push({ url: url.href, said: route.request().headers() })
        if (url.origin !== OWN) return route.fulfill({ status: 404, body: '' })
        const r = await show(`${url.pathname}${url.search}`, { host: HOST, headers: asIs(route.request().headers()) })
        await route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: r.buf })
      })
      const tab = await context.newPage()
      tab.setDefaultTimeout(120_000)
      await tab.goto(`${OWN}${at}/v/1/index.html`, { waitUntil: 'load' })
      const urls = () => asked.map((a) => a.url)
      // The page's own addresses are read from the other site, as it said
      expect(urls()).toEqual(expect.arrayContaining(['http://elsewhere.invalid/assets/app.js', 'http://elsewhere.invalid/assets/logo.png']))
      // It asks to keep its showing where it was shown from, which is the one place the token is for
      await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await expect.poll(() => urls().filter((url) => url.endsWith('/__it/keep')), { timeout: 60_000 }).toEqual([`${OWN}${at}/__it/keep`])
      // A link, which opens in a window of its own, and a form that names nowhere to go, which goes to the page's own address
      await Promise.all([context.waitForEvent('page'), tab.click('#out')])
      await expect.poll(urls, { timeout: 60_000 }).toContain('http://elsewhere.invalid/assets/next.html')
      await Promise.all([context.waitForEvent('page'), tab.evaluate(() => (document.getElementById('ask') as HTMLFormElement).submit())])
      await expect.poll(urls, { timeout: 60_000 }).toContain(`${OWN}${at}/v/1/index.html?q=x`)
      // Of everything asked of anywhere else, nothing holds the token: not the address, and not what was said with it
      const elsewhere = asked.filter((a) => !a.url.startsWith(`${OWN}/`))
      expect(elsewhere.length).toBeGreaterThanOrEqual(3)
      expect(elsewhere.filter((a) => JSON.stringify(a).includes(token))).toEqual([])
      await context.close()
    },
    300_000,
  )

  test.skipIf(!installed(type))(
    'It’s script arrives packed over a real connection, runs, and keeps the showing’s token from the site a link leads to',
    async () => {
      const prefix = `u/${USER}/packed/1/`
      const listen = async (answer: http.RequestListener) => {
        const server = http.createServer(answer)
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        return { server, at: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}` }
      }
      const told: string[] = []
      const elsewhere = await listen((req, res) => {
        if (req.url === '/target') told.push(JSON.stringify(req.headers))
        res.end('elsewhere')
      })
      const scripts: unknown[] = []
      const own = await listen(async (req, res) => {
        const r = await show(req.url!, { headers: req.headers as Record<string, string> })
        if (req.url!.startsWith('/__it/runtime.')) scripts.push(r.headers.get('content-encoding'))
        res.writeHead(r.status, Object.fromEntries(r.headers)).end(r.buf)
      })
      const context = await browser.newContext()
      try {
        await seedFiles(prefix, {
          'index.html': `<html><head><meta name="referrer" content="unsafe-url"></head><body><a id="go" target="_blank" href="${elsewhere.at}/target">go</a></body></html>`,
        })
        const { at, token } = await open({ p: prefix, a: 'packed', s: 'packed' })
        const tab = await context.newPage()
        tab.setDefaultTimeout(120_000)
        await tab.goto(`${own.at}${at}/v/1/index.html`, { waitUntil: 'load' })
        expect(scripts).toEqual(['gzip'])
        expect(await tab.evaluate(() => typeof (window as { It?: { action?: unknown } }).It?.action)).toBe('function')
        await tab.locator('#go').click({ noWaitAfter: true })
        await expect.poll(() => told.length, { timeout: 60_000 }).toBe(1)
        expect(told[0]).not.toContain(token)
      } finally {
        await context.close()
        for (const { server } of [own, elsewhere]) server.close()
      }
    },
    300_000,
  )

  test.skipIf(!installed(type))(
    'a link still leads where it names without auditing the click or telling another site the showing address',
    async () => {
      const prefix = `u/${USER}/auditing/1/`
      const ELSEWHERE = 'http://elsewhere.invalid:27302'
      const link = `<a id="go" href="${ELSEWHERE}/target" target="_blank" rel="noreferrer" referrerpolicy="no-referrer" ping="${ELSEWHERE}/ping"><span>go</span></a>`
      const pages: Record<string, string> = {
        'external.html': link,
        'fragment.html': `${link.replace(`${ELSEWHERE}/target`, '#end').replace('target="_blank"', '')}<p id="end">end</p>`,
        'area.html': `<img width="40" height="40" usemap="#map" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"><map name="map"><area id="go" shape="rect" coords="0,0,40,40" href="${ELSEWHERE}/target" target="_blank" ping="${ELSEWHERE}/ping"></map>`,
        'later.html': `<script>addEventListener('load', () => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(`<div>${link}</div>`)}))</script>`,
        'at-once.html': link,
        'middle.html': link,
        'plain.html': link.replace(` ping="${ELSEWHERE}/ping"`, ''),
      }
      await seedFiles(
        prefix,
        Object.fromEntries(
          Object.entries(pages).map(([file, body]) => [file, `<html><head><meta name="referrer" content="no-referrer"></head><body>${body}</body></html>`]),
        ),
      )
      const { at, token } = await open({ p: prefix, a: 'auditing', s: 'auditing' })
      const results: unknown[] = []
      for (const framed of [false, true])
        for (const file of Object.keys(pages)) {
          const context = await browser.newContext()
          try {
            const asked: { url: string; method: string; said: Record<string, string> }[] = []
            await context.route('**/*', async (route) => {
              const request = route.request()
              const url = new URL(request.url())
              const headers = await request.allHeaders()
              if (url.origin === ELSEWHERE) {
                asked.push({ url: url.href, method: request.method(), said: headers })
                return route.fulfill({ status: 200, contentType: 'text/html', body: 'elsewhere' })
              }
              if (url.origin === `http://${HOST}:${BASE}`)
                return route.fulfill({
                  status: 200,
                  contentType: 'text/html',
                  body: `<iframe id="page" sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock" referrerpolicy="no-referrer" src="${OWN}${at}/v/1/${file}"></iframe>`,
                })
              if (url.origin !== OWN) return route.fulfill({ status: 404, body: '' })
              const r = await show(`${url.pathname}${url.search}`, { host: HOST, headers: asIs(headers) })
              await route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: r.buf })
            })
            const tab = await context.newPage()
            tab.setDefaultTimeout(120_000)
            await tab.goto(framed ? `http://${HOST}:${BASE}/` : `${OWN}${at}/v/1/${file}`, { waitUntil: 'load' })
            const page = framed ? tab.frames().find((frame) => frame.url().startsWith(OWN))! : tab.mainFrame()
            if (file === 'at-once.html')
              await page.evaluate((ping) => {
                const link = document.getElementById('go') as HTMLAnchorElement
                link.ping = ping
                link.onclick = () => {
                  link.ping = ping
                }
                ;(link.firstElementChild as HTMLElement).click()
              }, `${ELSEWHERE}/ping`)
            else if (file === 'area.html') await page.locator('img').click({ position: { x: 10, y: 10 } })
            else await page.locator('#go').click({ button: file === 'middle.html' ? 'middle' : 'left', noWaitAfter: true })
            if (file === 'fragment.html') await expect.poll(() => page.url(), { timeout: 60_000 }).toContain('#end')
            else await expect.poll(() => asked.some((r) => r.url.endsWith('/target') && r.method === 'GET'), { timeout: 60_000 }).toBe(true)
            // An audit is sent separately from the navigation. Give either request time to reach the route.
            await tab.waitForTimeout(100)
            results.push([
              file,
              framed,
              asked.some((r) => r.method === 'POST' || 'ping-from' in r.said || 'ping-to' in r.said),
              JSON.stringify(asked).includes(token),
            ])
          } finally {
            await context.close()
          }
        }
      expect(results).toEqual([false, true].flatMap((framed) => Object.keys(pages).map((file) => [file, framed, false, false])))
    },
    300_000,
  )

  test.skipIf(!installed(type))(
    'links keep the showing token private except inside an embedded srcdoc document in Firefox',
    async () => {
      const prefix = `u/${USER}/telling/1/`
      const ELSEWHERE = 'http://elsewhere.invalid'
      const telling = (policy: string) => `<meta name="referrer" content="${policy}">`
      // Each page says it in a way of its own, and then leads to another site: in a window of
      // its own or in its own place, by a link, a form, a script, or by itself after a moment
      const pages: Record<string, string> = {
        'shadow.html': `<html><body><div><template shadowrootmode="open"><a id="go" target="_blank" referrerpolicy="unsafe-url" rel="opener" href="${ELSEWHERE}/shadow">go</a></template></div></body></html>`,
        'script-shadow.html': `<html><body><div id="host"></div><script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<a id="go" target="_blank" referrerpolicy="unsafe-url" rel="opener" href="${ELSEWHERE}/script-shadow">go</a>'</script></body></html>`,
        'srcdoc.html': `<html><body><iframe id="child" srcdoc='<a id="go" target="_blank" referrerpolicy="unsafe-url" rel="opener" href="${ELSEWHERE}/srcdoc">go</a>'></iframe></body></html>`,
        'meta.html': `<html><head>${telling('unsafe-url')}</head><body><a id="go" target="_blank" href="${ELSEWHERE}/meta">go</a></body></html>`,
        'old.html': `<html><head>${telling('no-referrer-when-downgrade')}</head><body><a id="go" href="${ELSEWHERE}/old">go</a></body></html>`,
        'link.html': `<html><body><a id="go" target="_blank" referrerpolicy="unsafe-url" href="${ELSEWHERE}/link">go</a></body></html>`,
        'form.html': `<html><head>${telling('unsafe-url')}</head><body><form action="${ELSEWHERE}/form"><button id="go">go</button></form></body></html>`,
        'opened.html': `<html><head>${telling('unsafe-url')}</head><body><a id="go" onclick="window.open('${ELSEWHERE}/opened')">go</a></body></html>`,
        // Said by the page's script, after the page was read: on the link, and then in the very moment before a window is opened
        'later.html': `<html><body><a id="go" target="_blank" href="${ELSEWHERE}/later">go</a><script>document.getElementById('go').referrerPolicy = 'unsafe-url'</script></body></html>`,
        'at-once.html': `<html><body><a id="go">go</a><script>document.getElementById('go').onclick = () => { document.head.insertAdjacentHTML('beforeend', '${telling('unsafe-url')}'); window.open('${ELSEWHERE}/at-once') }</script></body></html>`,
        'refresh.html': `<html><head>${telling('unsafe-url')}<meta http-equiv="refresh" content="0;url=${ELSEWHERE}/refresh"></head><body></body></html>`,
      }
      await seedFiles(prefix, { 'index.html': 'nothing', ...pages })
      const { at, token } = await open({ p: prefix, a: 'telling', s: 'telling' })
      /** What each page said to the other site, by itself in a tab and then framed, as the site frames a page. */
      const told: Record<string, unknown> = {}
      for (const framed of [false, true])
        for (const file of Object.keys(pages)) {
          const context = await browser.newContext()
          const asked: { url: string; said: Record<string, string> }[] = []
          await context.route('**/*', async (route) => {
            const url = new URL(route.request().url())
            if (url.origin === ELSEWHERE) {
              asked.push({ url: url.href, said: route.request().headers() })
              return route.fulfill({ status: 200, contentType: 'text/html', body: 'elsewhere' })
            }
            // What stands for the site: a page on the site's port that frames the page
            if (url.origin === `http://${HOST}:${BASE}`)
              return route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<iframe id="page" sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock" referrerpolicy="no-referrer" src="${OWN}${at}/v/1/${file}"></iframe>`,
              })
            if (url.origin !== OWN) return route.fulfill({ status: 404, body: '' })
            const r = await show(`${url.pathname}${url.search}`, { host: HOST, headers: asIs(route.request().headers()) })
            await route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: r.buf })
          })
          const tab = await context.newPage()
          tab.setDefaultTimeout(120_000)
          // A page that leaves by itself may have left before it is seen to have loaded
          await tab.goto(framed ? `http://${HOST}:${BASE}/` : `${OWN}${at}/v/1/${file}`, { waitUntil: 'commit' })
          if (file !== 'refresh.html') {
            const scope = framed ? tab.frameLocator('#page') : tab
            await (file === 'srcdoc.html' ? scope.frameLocator('#child').locator('#go') : scope.locator('#go')).click({ noWaitAfter: true })
          }
          const name = `${file}, ${framed ? 'framed' : 'by itself'}`
          await expect.poll(() => [name, asked.length], { timeout: 60_000 }).toEqual([name, 1])
          told[name] = JSON.stringify(asked).includes(token) ? 'its address, token and all' : 'nothing of its token'
          await context.close()
        }
      // This records the remaining limit in #81, not a protection: Firefox lets the embedded
      // document send the showing address. A fix must change this expectation to no disclosure.
      expect(told).toEqual(
        Object.fromEntries(
          Object.keys(told).map((name) => [name, type === firefox && name.startsWith('srcdoc.html,') ? 'its address, token and all' : 'nothing of its token']),
        ),
      )
    },
    600_000,
  )
})
