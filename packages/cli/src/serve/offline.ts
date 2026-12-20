// Draw missing pictures in the service, whether anyone has opened the page or not. Prefer
// bubblewrap on Linux. Elsewhere use an installed browser with its own sandbox, in a fresh
// profile, or the Mac's WebKit. Only the published files, runtime and saved state are supplied.
// There is no agent or site on the other end of the page's channel.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { inflateSync } from 'node:zlib'
import { RUNTIME, withTags } from '@it/content'
import { contentType, isSafePath, PICTURE, STILL_POLICY } from '@it/protocol'
import { webkit } from './webkit'
import { windowsPictures } from './windows-pictures'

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

/** Executables in the usual installation folders. A snap must be started by its own name. */
export function candidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (env.IT_OFFLINE_BROWSER) return [env.IT_OFFLINE_BROWSER]
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((p): p is string => !!p && path.win32.isAbsolute(p))
    return [
      'Microsoft/Edge/Application/msedge.exe',
      'Google/Chrome/Application/chrome.exe',
      'BraveSoftware/Brave-Browser/Application/brave.exe',
      'Chromium/Application/chrome.exe',
      'Vivaldi/Application/vivaldi.exe',
    ].flatMap((file) => roots.map((root) => path.win32.join(root, file)))
  }
  if (platform === 'darwin')
    return ['Google Chrome', 'Microsoft Edge', 'Chromium', 'Brave Browser', 'Vivaldi'].flatMap((name) =>
      ['/Applications', path.join(os.homedir(), 'Applications')].map((root) => path.join(root, `${name}.app`, 'Contents/MacOS', name)),
    )
  return platform === 'linux'
    ? [
        '/opt/google/chrome/chrome',
        '/opt/google/chrome-beta/chrome',
        '/usr/lib/chromium/chromium',
        '/usr/lib/chromium-browser/chromium-browser',
        '/usr/lib64/chromium-browser/chromium-browser',
        '/usr/lib64/chromium/chromium',
        '/opt/chromium.org/chromium/chromium',
        '/opt/microsoft/msedge/msedge',
        '/opt/brave.com/brave/brave',
        '/opt/vivaldi/vivaldi-bin',
        '/snap/bin/chromium',
      ]
    : []
}

type Installed = { browser: string; bwrap?: string; retryDirect?: boolean }
export type Renderer = Installed | { webkit: true } | { why: string }

export function findRenderer(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Renderer {
  if (env.IT_OFFLINE_PICTURES === '0') return { why: 'turned_off' }
  if (platform === 'darwin' && !env.IT_OFFLINE_BROWSER && existsSync('/usr/bin/osascript')) return { webkit: true }
  return findChromium(env, platform)
}

function findChromium(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Installed | { why: string } {
  const bwrap = platform === 'linux' && ['/usr/bin/bwrap', '/bin/bwrap'].find((p) => existsSync(p))
  for (const named of candidates(platform, env)) {
    try {
      const real = realpathSync(named)
      if (!statSync(real).isFile()) continue
      if (named.startsWith('/snap/bin/')) return { browser: named }
      if (bwrap && !real.startsWith('/snap/')) return { bwrap, browser: real, retryDirect: true }
      return { browser: real }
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
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--proxy-server=http://127.0.0.1:0',
  '--proxy-bypass-list=<-loopback>',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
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
    private readonly cleaned: Promise<void>,
    readonly inBubblewrap = false,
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
    // Let the Windows bridge see EOF and reap its browser before deleting the profile.
    if (process.platform === 'win32' && this.child.stdin && !this.over) {
      this.child.stdin.end()
      await Promise.race([this.ended, new Promise((resolve) => setTimeout(resolve, 2000).unref?.())])
    }
    this.finish(true)
    await Promise.race([this.cleaned, new Promise((resolve) => setTimeout(resolve, GONE_MS).unref?.())])
  }
}

/** How much of what the sandbox and the browser write of themselves is kept, the latest, to say why one did not start. */
const TOLD_BYTES = 16 * 1024

/**
 * The browser refused to run because its own sandbox cannot be set up inside bubblewrap: so it
 * is wherever a system lets bubblewrap make its namespaces but takes from what it runs the means
 * to make more. In that case try without bubblewrap, still with the browser's own sandbox.
 */
class OuterSandboxUnavailable extends Error {}
export class NoSandboxInside extends OuterSandboxUnavailable {}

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

/** Starts the browser in its sandbox, or throws where it does not come up, with the line that says why. */
export async function launch(renderer: Installed): Promise<Browser> {
  const { browser: program, bwrap } = renderer
  // A snap's /tmp isn't ours, so make its disposable profile where both can see it.
  let base = os.tmpdir()
  if (program === '/snap/bin/chromium') {
    base = path.join(os.homedir(), 'snap/chromium/common')
    await mkdir(base, { recursive: true, mode: 0o700 })
  }
  const profile = bwrap ? '/tmp/profile' : await mkdtemp(path.join(base, 'it-pictures-'))
  const clean = async () => {
    if (!bwrap) await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
  }
  const start = bwrap ? [...sandboxArgs(program), '--', program] : []
  const windows = process.platform === 'win32' && !bwrap
  const child: ChildProcess = (() => {
    try {
      const args = [...start, `--user-data-dir=${profile}`, ...BROWSER_ARGS]
      if (windows) return windowsPictures(program, args)
      return spawn(bwrap || program, args, {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
      })
    } catch (err) {
      void clean()
      throw err
    }
  })()
  // Run cleanup on early exits too. A normal stop waits for it before the service exits.
  const cleaned = new Promise<void>((resolve) => child.once('close', () => resolve(clean())))
  // Read all along, so that it never fills; only the latest is kept
  let told = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    told = (told + chunk.toString('utf8')).slice(-TOLD_BYTES)
  })
  child.stderr?.on('error', () => {})
  const browser = windows
    ? new Browser(child, child.stdin, child.stdout, cleaned)
    : new Browser(child, (child.stdio[3] as Writable | undefined) ?? null, (child.stdio[4] as Readable | undefined) ?? null, cleaned, !!bwrap)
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
    if (why.sandbox) throw new NoSandboxInside(said)
    if (bwrap && (child.pid === undefined || why.line.startsWith('bwrap:'))) throw new OuterSandboxUnavailable(said)
    throw new Error(said)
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
            // Inside a network namespace keep supporting local workers and compiled templates.
            ...(browser.inBubblewrap ? [] : [{ name: 'content-security-policy', value: `script-src 'self' 'unsafe-inline'; ${STILL_POLICY}` }]),
            { name: 'x-dns-prefetch-control', value: 'off' },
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
async function withIt(bytes: Uint8Array, version: number, mac = false): Promise<Uint8Array> {
  const config = JSON.stringify({ picture: true, app: ORIGIN, id: 'page', version, keep: '/__it/keep' }).replace(/</g, '\\u003c')
  const policy = mac
    ? `<meta http-equiv="Content-Security-Policy" content="script-src it-page: 'unsafe-inline'; ${STILL_POLICY.replaceAll("'self'", 'it-page:')}">`
    : ''
  const tags = new TextEncoder().encode(
    `${policy}<script>window.__IT__=${config}</script><script src="/__it/runtime.js"></script><script src="/__it/state.js"></script>`,
  )
  // A policy in a meta element only counts in the head. Even text before the first tag
  // would start a body. Put the policy before any page bytes, keeping standards mode.
  if (mac) return Buffer.concat([Buffer.from('<!doctype html>'), tags, bytes])
  const stream = withTags(new Blob([new Uint8Array(bytes)]).stream(), tags)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** Give the copy its state once. Nothing listens to it. */
function stateScript(state: unknown, revision: number): string {
  return `window.dispatchEvent(new CustomEvent('it:picture',{detail:{type:'it:state',state:JSON.parse(${JSON.stringify(JSON.stringify(state ?? {}))}),revision:${Number(revision) || 0}}}))`
}

async function drawWebKit(page: PageToDraw, signal: AbortSignal) {
  let given = 0
  const picture = await webkit(
    async (url) => {
      const at = new URL(url)
      if (at.protocol !== 'it-page:' || at.host !== 'local') return null
      const file = decodeURIComponent(at.pathname.slice(1))
      if (file === '__it/runtime.js') return { type: 'text/javascript', bytes: Buffer.from(RUNTIME) }
      if (file === '__it/state.js') return { type: 'text/javascript', bytes: Buffer.from(stateScript(page.state, page.revision)) }
      if (!isSafePath(file)) return null
      const bytes = await page.read(file, Math.min(FILE_BYTES, PAGE_BYTES - given))
      if (!bytes) return null
      given += bytes.byteLength
      const type = contentType(file).split(';')[0]!
      return { type, bytes: type === 'text/html' ? await withIt(bytes, page.version, true) : bytes }
    },
    signal,
    (png) => differing(png) >= SHOWN_POINTS,
  )
  if (picture.length === 0) return { why: 'blank' }
  return picture.length <= PICTURE_BYTES && picture[0] === 255 && picture[1] === 216 ? { picture } : { why: 'picture' }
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
  let installed = 'browser' in renderer ? renderer : null
  const cancel = new AbortController()
  say(`pictures: drawing with ${installed ? (installed.bwrap ? 'a browser in bubblewrap' : 'an installed browser') : 'WebKit'}`)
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
      if (installed && !browser) {
        try {
          try {
            browser = await launch(installed)
          } catch (err) {
            if (!installed.retryDirect || stopped || !(err instanceof OuterSandboxUnavailable)) throw err
            say('pictures: the browser could not start inside bubblewrap, trying its own sandbox alone')
            installed = { browser: installed.browser }
            browser = await launch(installed)
          }
          notStarted = 0
        } catch (err) {
          // No way left to run the browser with its own sandbox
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
        if (stopped) {
          await endBrowser()
          return false
        }
        const page: PageToDraw = { read: (file, most) => read(w.prefix, file, most), version: w.version, revision: w.revision, state: JSON.parse(w.state) }
        const timeout = AbortSignal.timeout(PAGE_MS)
        came = await Promise.race([
          browser ? draw(browser, page) : drawWebKit(page, AbortSignal.any([cancel.signal, timeout])),
          new Promise<{ why: string }>((resolve) => timeout.addEventListener('abort', () => resolve({ why: 'slow' }), { once: true })),
        ])
        // A page that did not finish in time ends the browser it was drawn in
        if ('why' in came && came.why === 'slow') await endBrowser()
      } catch {
        came = { why: 'browser' }
        await endBrowser()
      }
      // A Mac with no window session may be unable to start WebKit. Do not start a failing
      // helper once per page in a large library. Try a local browser or wait before trying again.
      if (!installed && !stopped) {
        if ('why' in came && (came.why === 'browser' || came.why === 'slow')) {
          if (++notStarted >= 2) {
            const other = findChromium({}, 'darwin')
            if ('browser' in other) {
              installed = other
              notStarted = 0
              say('pictures: WebKit could not draw, trying an installed browser')
            } else {
              startAt = Date.now() + RETRY_MS[Math.min(notStarted - 2, RETRY_MS.length - 1)]!
              say('pictures: WebKit could not draw, waiting before trying again')
            }
            return false
          }
        } else notStarted = 0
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
      cancel.abort()
      if (timer) clearTimeout(timer)
      await endBrowser()
      await running
    },
  }
}
