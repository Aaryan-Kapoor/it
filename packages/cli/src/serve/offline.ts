// Pictures of pages drawn on the machine It runs on, of every page that has no picture of it as
// it is now, whether or not anyone opened it: so that a card shows its page and not only its name,
// for a page whose look its scripts make too, which a still copy in a browser cannot draw. A page
// that a still copy can draw is drawn there too, where the person opens it.
//
// A page is drawn here in a browser that has no network at all. The browser is one installed on
// this machine, Chrome or Chromium, and never the person's own: it is started afresh for the
// pictures, with a profile of its own that is thrown away, inside a sandbox (bubblewrap) that
// gives it no network but a loopback of its own with nothing on it, no home, and nothing of the
// disk but what a browser needs to run, read only. Its own sandbox is left on inside that one. It
// is spoken to over two pipes, and listens on no port. Each page is opened in a context of its own,
// at an address of its own that is no site's, and is given its own files and It's script, with its
// kept state, and nothing else: every other request it makes is refused before it leaves the
// browser, and could go nowhere if it did. Nothing it does reaches an agent: there is no site at
// the other end of its channel, only the state it is given once. The top of what it shows, as
// wide as a computer's screen, is the picture, kept only where the page is still as it was drawn.
//
// Only on Linux, with bubblewrap, and with Chrome or Chromium installed where a system installs
// it: elsewhere, or with `IT_OFFLINE_PICTURES=0`, nothing is drawn here, and a page has a picture
// only once a still copy has drawn one where it was opened. Nothing is downloaded or installed for it.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { inflateSync } from 'node:zlib'
import { RUNTIME, withTags } from '@it/content'
import { contentType, isSafePath, PICTURE } from '@it/protocol'

/** Where a page drawn here is, which is no site's: nothing there is anything but what It gives. */
export const ORIGIN = 'https://page.invalid'
/** The page's size as it is laid out, and the picture's. */
const ACROSS = 1280
const DOWN = 800
/** How long a page has, each, to load, to settle once loaded, and once more where it is still blank. */
const LOAD_MS = 8000
const SETTLE_MS = 900
const AGAIN_MS = 1800
/** The longest a page is given in all, past which the browser is ended. */
const PAGE_MS = 20_000
/** How much of a page, at a quarter of its size, must differ from its first point for it to show something. */
const SHOWN_POINTS = 40
/** The largest picture kept, and of a page's files, each and together, what is given to it. */
const PICTURE_BYTES = PICTURE.bytes
const FILE_BYTES = 16 * 1024 * 1024
const PAGE_BYTES = 64 * 1024 * 1024
/**
 * How often the service looks for pages to draw when it found none to draw last time, and how
 * soon it looks again while there are more; how many of the pages changed last it asks for at
 * once; how many of those it has tried it remembers, and tells the backend of; and how many pages
 * one browser draws before it is ended and another started.
 */
const EVERY_MS = 30_000
const AGAIN_SOON_MS = 250
const AT_ONCE = 4
const REMEMBERED = 2000
const TOLD = 500
const PER_BROWSER = 40
/** How long a page that could not be drawn for a reason of the moment waits to be tried again: longer each time, up to the last. */
const RETRY_MS = [60_000, 300_000, 900_000, 1_800_000] as const

/** Where a system puts Chrome or Chromium, in the order they are looked for. A browser installed as a snap is passed over: it does not run in another sandbox. */
const BROWSERS = [
  '/opt/google/chrome/chrome',
  '/opt/google/chrome-beta/chrome',
  '/usr/lib/chromium/chromium',
  '/usr/lib/chromium-browser/chromium-browser',
  '/usr/lib64/chromium-browser/chromium-browser',
  '/opt/chromium.org/chromium/chromium',
]
const SANDBOXES = ['/usr/bin/bwrap', '/bin/bwrap']

export type Renderer = { bwrap: string; browser: string } | { why: string }

/** What draws pictures here on this machine, or why nothing does. */
export function findRenderer(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Renderer {
  if (env.IT_OFFLINE_PICTURES === '0') return { why: 'turned_off' }
  if (platform !== 'linux') return { why: 'not_linux' }
  const bwrap = SANDBOXES.find((p) => existsSync(p))
  if (!bwrap) return { why: 'no_bubblewrap' }
  for (const named of env.IT_OFFLINE_BROWSER ? [env.IT_OFFLINE_BROWSER] : BROWSERS) {
    try {
      const real = realpathSync(named)
      if (real.startsWith('/snap/') || !statSync(real).isFile()) continue
      return { bwrap, browser: real }
    } catch {}
  }
  return { why: 'no_browser' }
}

/**
 * The sandbox the browser runs in: every namespace its own, so that it has no network but a
 * loopback with nothing on it, sees no other process, and is ended with the service; the system's
 * programs and fonts, and the browser's own folder, read only; and an empty folder for its
 * profile and its home, which goes with it.
 */
export function sandboxArgs(browser: string): string[] {
  const folder = path.dirname(browser)
  return [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--ro-bind',
    '/usr',
    '/usr',
    ...(folder.startsWith('/usr/') ? [] : ['--ro-bind', folder, folder]),
    '--symlink',
    'usr/bin',
    '/bin',
    '--symlink',
    'usr/sbin',
    '/sbin',
    '--symlink',
    'usr/lib',
    '/lib',
    '--symlink',
    'usr/lib64',
    '/lib64',
    '--ro-bind-try',
    '/etc/fonts',
    '/etc/fonts',
    '--ro-bind-try',
    '/var/cache/fontconfig',
    '/var/cache/fontconfig',
    '--ro-bind-try',
    '/etc/ld.so.cache',
    '/etc/ld.so.cache',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--tmpfs',
    '/dev/shm',
    '--tmpfs',
    '/run',
    '--clearenv',
    '--setenv',
    'HOME',
    '/tmp',
    '--setenv',
    'PATH',
    '/usr/bin:/bin',
    '--setenv',
    'LANG',
    'C.UTF-8',
    '--chdir',
    '/tmp',
  ]
}

/** What the browser is started with: no window, a profile that goes with it, nothing of its own that reaches out, and its debugging over two pipes and no port. */
const BROWSER_ARGS = [
  '--headless=new',
  '--remote-debugging-pipe',
  '--user-data-dir=/tmp/profile',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-sync',
  '--disable-extensions',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-domain-reliability',
  '--disable-breakpad',
  '--metrics-recording-only',
  '--no-pings',
  '--mute-audio',
  '--disable-gpu',
  '--hide-scrollbars',
  `--window-size=${ACROSS},${DOWN}`,
  'about:blank',
]

interface Message {
  id?: number
  method?: string
  params?: Record<string, unknown>
  sessionId?: string
  result?: Record<string, unknown>
  error?: { message?: string }
}

/** How long an ended browser's process is waited for before it is taken to be gone all the same. */
const GONE_MS = 5000

/**
 * A browser started for pictures, spoken to over its pipes. Whatever ends it ends it for good, and
 * is answered here and goes no further: the process ending or closing, its sandbox or the browser
 * not starting at all, either pipe failing. What was asked of it then, and anything asked after,
 * is refused at once.
 */
class Browser {
  private next = 0
  private readonly waiting = new Map<number, (m: Message) => void>()
  private readonly hearers = new Set<(m: Message) => void>()
  private held = Buffer.alloc(0)
  private over = false
  readonly ended: Promise<void>
  private gone: () => void = () => {}

  constructor(
    private readonly child: ChildProcess,
    private readonly out: Writable | null,
    input: Readable | null,
  ) {
    this.ended = new Promise((resolve) => {
      this.gone = resolve
    })
    child.once('exit', () => this.finish())
    child.once('close', () => this.finish())
    // A sandbox that cannot be started is said here, and not thrown at whoever runs the service
    child.once('error', () => this.finish(true))
    out?.on('error', () => this.finish(true))
    input?.on('error', () => this.finish(true))
    if (!out || !input) {
      this.finish(true)
      return
    }
    input.on('data', (chunk: Buffer) => {
      this.held = Buffer.concat([this.held, chunk])
      for (let at = this.held.indexOf(0); at >= 0; at = this.held.indexOf(0)) {
        const text = this.held.subarray(0, at).toString('utf8')
        this.held = this.held.subarray(at + 1)
        let m: Message
        try {
          m = JSON.parse(text)
        } catch {
          continue
        }
        if (m.id !== undefined && this.waiting.has(m.id)) {
          this.waiting.get(m.id)?.(m)
          this.waiting.delete(m.id)
        } else for (const hear of [...this.hearers]) hear(m)
      }
    })
  }

  /** It is over: everything waiting is refused, and the process, where there is one still, is ended. */
  private finish(kill = false): void {
    if (!this.over) {
      this.over = true
      for (const answer of this.waiting.values()) answer({ error: { message: 'ended' } })
      this.waiting.clear()
    }
    if (kill && this.child.pid !== undefined && this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL')
    // A process that never started has no exit to wait for
    if (this.child.pid === undefined || this.child.exitCode !== null || this.child.signalCode !== null) this.gone()
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (this.over || !this.out) return reject(new Error('ended'))
      const id = ++this.next
      this.waiting.set(id, (m) => (m.error ? reject(new Error(m.error.message ?? 'refused')) : resolve(m.result ?? {})))
      this.out.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`, (err) => {
        if (err) this.finish(true)
      })
    })
  }

  hear(fn: (m: Message) => void): () => void {
    this.hearers.add(fn)
    return () => void this.hearers.delete(fn)
  }

  /** Ends the browser, and its sandbox with it, at once, and waits until it has gone, or a few seconds at most. */
  async end(): Promise<void> {
    this.finish(true)
    await Promise.race([this.ended, new Promise((resolve) => setTimeout(resolve, GONE_MS).unref?.())])
  }
}

/** How much of what the sandbox and the browser write of themselves is kept, the latest, to say why one did not start. */
const TOLD_BYTES = 16 * 1024

/**
 * The browser refused to run because its own sandbox cannot be set up inside bubblewrap: so it
 * is wherever a system lets bubblewrap make its namespaces but takes from what it runs the means
 * to make more, as Ubuntu's AppArmor does from 25.04, and nothing on this machine is drawn here.
 * The browser is never run without its own sandbox instead.
 */
export class NoSandboxInside extends Error {}

/** Of what the browser wrote as it ended, the line that says why: where its own sandbox could not be set up, that one. */
export function whyNotStarted(told: string): { line: string; sandbox: boolean } {
  const lines = told
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const sandbox = lines.find((l) => /FATAL:(sandbox\/|[^\]]*zygote_host)/.test(l) || l.includes('No usable sandbox'))
  const line = sandbox ?? lines.findLast((l) => l.includes('FATAL') || l.startsWith('bwrap:')) ?? lines.at(-1) ?? ''
  return { line: line.slice(0, 300), sandbox: sandbox !== undefined }
}

/**
 * The browser is spoken to over descriptors 3 and 4, and is given them by a shell, which moves its
 * own input and output there and then becomes the sandbox. They are not asked of `spawn` as pipes
 * of their own: Bun, which the standalone program runs under, closes such a pipe's number once when
 * the process ends and again when what is left of it is collected, by when the number may be that
 * of a file being written, whose write then fails with EBADF.
 */
const OVER_3_AND_4 = 'exec "$@" 3<&0 4>&1 </dev/null >/dev/null'

/** Starts the browser in its sandbox, or throws where it does not come up, with the line that says why. */
export async function launch(renderer: { bwrap: string; browser: string }): Promise<Browser> {
  const sandboxed = [renderer.bwrap, ...sandboxArgs(renderer.browser), '--', renderer.browser, ...BROWSER_ARGS]
  const child = spawn('/bin/sh', ['-c', OVER_3_AND_4, 'sh', ...sandboxed], { stdio: ['pipe', 'pipe', 'pipe'] })
  // Read all along, so that it never fills; only the latest is kept
  let told = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    told = (told + chunk.toString('utf8')).slice(-TOLD_BYTES)
  })
  child.stderr?.on('error', () => {})
  const browser = new Browser(child, child.stdin, child.stdout)
  let waited: NodeJS.Timeout | undefined
  const up = await Promise.race([
    browser.send('Browser.getVersion').then(
      () => true,
      () => false,
    ),
    new Promise<boolean>((resolve) => {
      waited = setTimeout(() => resolve(false), 15_000)
    }),
  ])
  clearTimeout(waited)
  if (!up) {
    await browser.end()
    // What it wrote as it ended may come after it has ended: waited for a moment at most
    await Promise.race([
      new Promise((resolve) => (child.stderr && !child.stderr.closed ? child.stderr.once('close', resolve) : resolve(null))),
      new Promise((resolve) => setTimeout(resolve, 1000).unref?.()),
    ])
    const why = whyNotStarted(told)
    const said = `browser did not start${why.line ? `: ${why.line}` : ''}`
    throw why.sandbox ? new NoSandboxInside(said) : new Error(said)
  }
  return browser
}

/** A page to draw: its files, by path, its version, and its kept state as It's script is given it. */
export interface PageToDraw {
  read(file: string, most: number): Promise<Uint8Array | null>
  version: number
  revision: number
  state: unknown
}

/** Draws a page in a context of its own: the picture, as WebP, or why there is none. */
export async function draw(browser: Browser, page: PageToDraw, most: number = PICTURE_BYTES): Promise<{ picture: Buffer } | { why: string }> {
  const context = (await browser.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId as string
  let given = 0
  const stops: (() => void)[] = []
  try {
    await browser.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId: context })
    const targetId = (await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: context })).targetId as string
    const session = (await browser.send('Target.attachToTarget', { targetId, flatten: true })).sessionId as string
    const ask = (method: string, params: Record<string, unknown> = {}) => browser.send(method, params, session)
    let loaded: () => void = () => {}
    const load = new Promise<void>((resolve) => {
      loaded = resolve
    })
    stops.push(
      browser.hear((m) => {
        if (m.sessionId !== session) return
        if (m.method === 'Page.loadEventFired') loaded()
        else if (m.method === 'Page.javascriptDialogOpening') void ask('Page.handleJavaScriptDialog', { accept: false }).catch(() => {})
        else if (m.method === 'Fetch.requestPaused')
          void answer(m.params as { requestId: string; request: { url: string; method: string }; resourceType: string })
      }),
    )
    /** Every request the page makes: its own files, It's script and its state, and nothing else at all. */
    const answer = async (asked: { requestId: string; request: { url: string; method: string }; resourceType: string }) => {
      const refuse = () => ask('Fetch.failRequest', { requestId: asked.requestId, errorReason: 'BlockedByClient' }).catch(() => {})
      const give = (body: Uint8Array | string, type: string, status = 200) =>
        ask('Fetch.fulfillRequest', {
          requestId: asked.requestId,
          responseCode: status,
          responseHeaders: [
            { name: 'content-type', value: type },
            { name: 'cache-control', value: 'no-store' },
          ],
          body: Buffer.from(body).toString('base64'),
        }).catch(() => {})
      let at: URL
      try {
        at = new URL(asked.request.url)
      } catch {
        return refuse()
      }
      if (at.origin !== ORIGIN || (asked.request.method !== 'GET' && asked.request.method !== 'HEAD')) return refuse()
      let file: string
      try {
        file = decodeURIComponent(at.pathname).replace(/^\/+/, '') || 'index.html'
      } catch {
        return refuse()
      }
      if (file === '__it/runtime.js') return give(RUNTIME, 'text/javascript; charset=utf-8')
      if (file === '__it/state.js') return give(stateScript(page.state, page.revision), 'text/javascript; charset=utf-8')
      if (file === '__it/keep') return give('', 'text/plain', 204)
      if (!isSafePath(file)) return give('', 'text/plain', 404)
      const bytes = await page.read(file, Math.min(FILE_BYTES, PAGE_BYTES - given))
      if (!bytes) return give('', 'text/plain', 404)
      given += bytes.byteLength
      const type = contentType(file)
      if (type.startsWith('text/html') && asked.resourceType === 'Document') return give(await withIt(bytes, page.version), type)
      return give(bytes, type)
    }
    await ask('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
    await ask('Page.enable')
    await ask('Emulation.setDeviceMetricsOverride', { width: ACROSS, height: DOWN, deviceScaleFactor: 1, mobile: false })
    await ask('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
    await ask('Page.navigate', { url: `${ORIGIN}/index.html` })
    await Promise.race([load, new Promise((resolve) => setTimeout(resolve, LOAD_MS))])
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    /** The top of the page as WebP, at the size a picture is drawn at, the given part of the page's own. */
    const shoot = async (scale: number) =>
      Buffer.from(
        (await ask('Page.captureScreenshot', { format: 'webp', quality: 82, clip: { x: 0, y: 0, width: ACROSS, height: DOWN, scale } })).data as string,
        'base64',
      )
    /** Whether the page shows anything yet: more than a few points of it differ from the first, at a quarter of its size. */
    const shows = async () => {
      const small = Buffer.from(
        (await ask('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: ACROSS, height: DOWN, scale: 0.25 } })).data as string,
        'base64',
      )
      return differing(small) >= SHOWN_POINTS
    }
    // A page still drawing itself is given a moment more
    if (!(await shows())) {
      await new Promise((resolve) => setTimeout(resolve, AGAIN_MS))
      if (!(await shows())) return { why: 'blank' }
    }
    // As large as a picture is drawn, and smaller only where that does not fit
    let picture = await shoot(PICTURE.width / ACROSS)
    if (picture.byteLength > most) picture = await shoot(PICTURE.smaller.width / ACROSS)
    if (picture.byteLength > most || picture.toString('ascii', 8, 12) !== 'WEBP') return { why: 'picture' }
    return { picture }
  } finally {
    for (const stop of stops) stop()
    await browser.send('Target.disposeBrowserContext', { browserContextId: context }).catch(() => {})
  }
}

/**
 * How many points of a PNG differ from its first by more than a little, in any colour: none for a
 * page of one colour. Only what a browser makes is read: eight bits to a colour, RGB or RGBA, and
 * not interlaced. Anything else counts as nothing shown.
 */
export function differing(png: Buffer): number {
  if (png.length < 33 || png.toString('ascii', 12, 16) !== 'IHDR') return 0
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const [depth, kind, , , interlace] = [png[24], png[25], png[26], png[27], png[28]]
  const each = kind === 6 ? 4 : kind === 2 ? 3 : 0
  if (depth !== 8 || !each || interlace !== 0 || width * height > 4_000_000) return 0
  const parts: Buffer[] = []
  for (let at = 8; at + 8 <= png.length; ) {
    const length = png.readUInt32BE(at)
    const type = png.toString('ascii', at + 4, at + 8)
    if (type === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + length))
    if (type === 'IEND') break
    at += 12 + length
  }
  let raw: Buffer
  try {
    raw = inflateSync(Buffer.concat(parts))
  } catch {
    return 0
  }
  const stride = width * each
  if (raw.length < height * (stride + 1)) return 0
  const rows = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const byte = raw[y * (stride + 1) + 1 + x]!
      const left = x >= each ? rows[y * stride + x - each]! : 0
      const up = y > 0 ? rows[(y - 1) * stride + x]! : 0
      const corner = x >= each && y > 0 ? rows[(y - 1) * stride + x - each]! : 0
      const guess = left + up - corner
      const paeth =
        Math.abs(guess - left) <= Math.abs(guess - up) && Math.abs(guess - left) <= Math.abs(guess - corner)
          ? left
          : Math.abs(guess - up) <= Math.abs(guess - corner)
            ? up
            : corner
      rows[y * stride + x] = (byte + (filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth : 0)) & 0xff
    }
  }
  let count = 0
  for (let at = 0; at < rows.length; at += each)
    if (Math.abs(rows[at]! - rows[0]!) + Math.abs(rows[at + 1]! - rows[1]!) + Math.abs(rows[at + 2]! - rows[2]!) > 24) count++
  return count
}

/** It's script and the page's state, put first in the page as the content service puts It in a page. */
async function withIt(bytes: Uint8Array, version: number): Promise<Uint8Array> {
  const config = JSON.stringify({ app: ORIGIN, id: 'page', version, keep: '/__it/keep' }).replace(/</g, '\\u003c')
  const tags = new TextEncoder().encode(
    `<script>window.__IT__=${config}</script><script src="/__it/runtime.js"></script><script src="/__it/state.js"></script>`,
  )
  const stream = withTags(new Blob([new Uint8Array(bytes)]).stream(), tags)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** What gives It's script in the page its channel and the page's kept state, once, and takes nothing back. */
function stateScript(state: unknown, revision: number): string {
  return `(() => {
  const channel = new MessageChannel()
  channel.port1.onmessage = () => {}
  window.postMessage({ type: 'it:port', v: 2 }, location.origin, [channel.port2])
  channel.port1.postMessage({ type: 'it:state', state: ${JSON.stringify(state ?? {})}, revision: ${Number(revision) || 0} })
})()`
}

/** A page the backend says has no picture of it as it is now. */
interface Wanted {
  artifactId: string
  version: number
  revision: number
  prefix: string
  state: string
}

/**
 * Looks for pages with no picture of them as they are now and draws them on this machine, one at
 * a time: every page there is, in turn, from the newest to the oldest, and again from the newest
 * once every page has been come to, with those changed last looked at each time. While there are
 * more it goes on at once; once there are none it looks again every little while. The browser is
 * started when there is something to draw, started afresh every so many pages, and ended when
 * there is nothing to draw. Each page is tried once for each version and state of it. Ends with
 * `stop`.
 */
export function startOffline({
  read,
  ask,
  say,
  renderer = findRenderer(),
  every = EVERY_MS,
}: {
  read: (prefix: string, file: string, most: number) => Promise<Uint8Array | null>
  ask: (name: string, args: Record<string, unknown>) => Promise<unknown>
  say: (line: string) => void
  renderer?: Renderer
  every?: number
}): { stop(): Promise<void>; idle(): Promise<void> } {
  if ('why' in renderer) {
    // Turned off where it is run is said by whoever turned it off, and nothing more is said of it
    if (renderer.why !== 'turned_off') say(`pictures: not drawn on this machine (${renderer.why})`)
    return { stop: async () => {}, idle: async () => {} }
  }
  say('pictures: drawn on this machine where a page needs it, in a browser with no network')
  /** What has come to an end for a version and state of a page: kept, drawn too late, blank, or no picture It keeps. */
  const tried = new Set<string>()
  /** What could not be drawn for a reason of the moment, by when it may be tried again and how often it has failed. */
  const failed = new Map<string, { at: number; times: number }>()
  let browser: Browser | null = null
  let drawnBy = 0
  let cursor: string | null = null
  let stopped = false
  let running: Promise<void> = Promise.resolve()
  let timer: NodeJS.Timeout | null = null
  /** How often in a row the browser has not started, and until when none is started again: a browser that does not start is no page's fault. */
  let notStarted = 0
  let startAt = 0
  const remember = (key: string) => {
    failed.delete(key)
    tried.delete(key)
    tried.add(key)
    if (tried.size > REMEMBERED) tried.delete(tried.values().next().value as string)
  }
  /** A page not drawn for a reason of the moment: passed over for a while, longer each time, and the others go on meanwhile. */
  const later = (key: string) => {
    const times = (failed.get(key)?.times ?? 0) + 1
    failed.delete(key)
    failed.set(key, { at: Date.now() + RETRY_MS[Math.min(times, RETRY_MS.length) - 1]!, times })
    if (failed.size > REMEMBERED) failed.delete(failed.keys().next().value as string)
  }
  /** What the backend is told to pass over: what is waiting to be tried again, and what has come to an end, the latest first. */
  const passedOver = () => {
    const now = Date.now()
    const waiting = [...failed].filter(([, f]) => f.at > now).map(([key]) => key)
    return [...waiting, ...[...tried].reverse()].slice(0, TOLD)
  }
  const endBrowser = async () => {
    const b = browser
    browser = null
    drawnBy = 0
    await b?.end()
  }
  /** Draws what one asking gives. Whether there may be more to draw at once. */
  const once = async (): Promise<boolean> => {
    // While the browser is waited on to be started again, nothing is asked for: there is nothing to draw with
    if (!browser && Date.now() < startAt) return false
    const said = (await ask('pictures:_offlineWanted', { most: AT_ONCE, skip: passedOver(), cursor }).catch(() => null)) as {
      wanted: Wanted[]
      cursor: string | null
    } | null
    if (!said) return false
    cursor = said.cursor
    let attempted = false
    for (const w of said.wanted) {
      if (stopped) return false
      const key = `${w.artifactId}:${w.version}:${w.revision}`
      // The skip list sent to the backend is shorter than the list kept here.
      if (tried.has(key) || (failed.get(key)?.at ?? 0) > Date.now()) continue
      attempted = true
      // A page too large to read quickly is drawn by neither kind of copy, and one not read now is tried again later
      const html = await read(w.prefix, 'index.html', 2 * 1024 * 1024).catch(() => null)
      if (!html) {
        later(key)
        continue
      }
      const began = Date.now()
      if (browser && drawnBy >= PER_BROWSER) await endBrowser()
      if (!browser) {
        try {
          browser = await launch(renderer)
          notStarted = 0
          // Stopped while it was starting, when there was no browser yet to end: nothing is drawn, and it is ended now
          if (stopped) return false
        } catch (err) {
          // A machine that does not let the browser's own sandbox run inside bubblewrap draws nothing here, now or later
          if (err instanceof NoSandboxInside) {
            say(`pictures: not drawn on this machine (no_sandbox_inside: ${err.message})`)
            stopped = true
            return false
          }
          // Any other way of not starting: the page is left as it is, and no browser is started for a while, longer each time
          notStarted += 1
          const wait = RETRY_MS[Math.min(notStarted, RETRY_MS.length) - 1]!
          startAt = Date.now() + wait
          say(`pictures: ${err instanceof Error ? err.message : String(err)} (tried again in ${Math.round(wait / 60_000)} min)`)
          return false
        }
      }
      let came: { picture: Buffer } | { why: string }
      try {
        drawnBy += 1
        came = await Promise.race([
          draw(browser, { read: (file, most) => read(w.prefix, file, most), version: w.version, revision: w.revision, state: JSON.parse(w.state) }),
          new Promise<{ why: string }>((resolve) => setTimeout(() => resolve({ why: 'slow' }), PAGE_MS)),
        ])
        // A page that did not finish in time ends the browser it was drawn in
        if ('why' in came && came.why === 'slow') await endBrowser()
      } catch {
        came = { why: 'browser' }
        await endBrowser()
      }
      // Handed to the backend: kept, or not kept as no longer the page as it is; or null, not handed over at all
      let kept: boolean | null = false
      if ('picture' in came && !stopped) {
        const bytes = came.picture.buffer.slice(came.picture.byteOffset, came.picture.byteOffset + came.picture.byteLength)
        const answer = (await ask('pictures:_keepOffline', { artifactId: w.artifactId, version: w.version, revision: w.revision, scheme: 'dark', bytes }).catch(
          () => null,
        )) as { kept: boolean } | null
        kept = answer ? answer.kept : null
      }
      // A browser that failed or took too long, and a picture not handed over, are of the moment; anything else is the page's own
      if (('why' in came && (came.why === 'browser' || came.why === 'slow')) || kept === null || stopped) later(key)
      else remember(key)
      say(
        `pictures: drew a page here in ${Date.now() - began} ms (${'picture' in came ? (kept ? 'kept' : kept === null ? 'not handed over' : 'not kept') : came.why})`,
      )
    }
    // More where some were given, or where every page has not been come to yet
    return attempted || said.cursor !== null
  }
  const tick = () => {
    if (stopped) return
    let more = false
    running = running
      .then(once)
      .then(
        (m) => {
          more = m
        },
        () => {},
      )
      .then(async () => {
        // Nothing left to draw: the browser is ended until there is
        if (!more) await endBrowser()
      })
    void running.then(() => {
      if (stopped) return
      timer = setTimeout(tick, more ? AGAIN_SOON_MS : every)
      timer.unref?.()
    })
  }
  timer = setTimeout(tick, Math.min(every, 10_000))
  timer.unref?.()
  return {
    idle: () => running,
    async stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      await endBrowser()
      await running
    },
  }
}
