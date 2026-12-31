// Pictures of pages drawn on the machine It runs on, of every page that has no picture of it as
// it is now, whether or not anyone opened it: so that a card shows its page and not only its name,
// for a page whose look its scripts make too, which a still copy in a browser cannot draw. A page
// that a still copy can draw is drawn there too, where the person opens it.
//
// A page's scripts run here only where the page can reach nothing. The browser is one installed on
// this machine, and never the person's own profile of it: it is started afresh for the pictures,
// with a profile of its own that is thrown away, and its own sandbox is always on. On every system
// it is walled in by what it is told as it starts: no name is looked up, and every connection it
// would make goes to a proxy whose name is never looked up, this machine's own addresses included,
// with WebRTC sent only through that proxy and QUIC off. That these walls stand is tried each time it
// starts (`prove`), and it draws nothing where they are seen not to. An organisation that manages the
// browser may still say other than It of WebRTC, so WebRTC is taken from every page and frame before
// anything of the page runs there (`WITHOUT_WEBRTC`). On Linux it runs inside bubblewrap as well,
// where that can hold it, which gives it no network but a loopback of its own with nothing on it, no
// home, and nothing of the disk but what a browser needs to run, read only. On a Mac with no such
// browser, the system's own WebKit draws, behind walls of the same kind (webkit.ts). It runs below
// the priority of what the person is doing, and is ended with the service, as its pipes close.
//
// It is spoken to over two pipes, and listens on no port. Each page is opened in a context of its
// own, at an address of its own that is no site's, in a frame sandboxed as the site frames a page,
// with less allowed: it runs scripts and does nothing else, so that it opens no window, downloads
// nothing, sends no form, and opens no app for a link. It is given its own files and It's script,
// with its kept state, and nothing else: every other request it makes is refused before it leaves
// the browser, its policy lets it connect only to its own address, and it could go nowhere if it
// did. Nothing it does reaches an agent: there is no site at the other end of its channel, only
// the state it is given once. The top of what it shows, as wide as a computer's screen, is the
// picture, drawn as a screen set to dark shows it, and as one set to light shows it too where it
// looks other there. It is kept where the page is still at the version it was drawn of.
//
// Where there is nothing to draw with, or with `IT_OFFLINE_PICTURES=0`, nothing is drawn here. The
// backend is told so, and told of each page that was tried and could not be drawn: only those may a
// browser that shows the grid draw, with none of their scripts run (convex/pictures.ts). Nothing is
// downloaded or installed for any of it.
import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import dgram from 'node:dgram'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, statSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { inflateSync } from 'node:zlib'
import { RUNTIME, withTags } from '@it/content'
import { contentType, isSafePath, PICTURE } from '@it/protocol'
import { outOfTheWay } from '../priority'
import { OSASCRIPT, WebKit } from './webkit'
import { stepOf, windowsPictures } from './windows-pictures'

/** Where a page drawn here is, which is no site's: nothing there is anything but what It gives. */
export const ORIGIN = 'https://page.invalid'
/** The page's size as it is laid out, and the picture's. */
export const ACROSS = 1280
export const DOWN = 800
/** How long a page has, each, to load, to settle once loaded, and once more where it is still blank. */
export const LOAD_MS = 8000
const SETTLE_MS = 900
const AGAIN_MS = 1800
/**
 * How much longer a page has, once settled, that says it is still at work (`WATCH`) or is given a
 * file still, looked at every so often; and how long after it was begun none is waited for any more,
 * so that one drawn slowly on a busy computer is drawn all the same. A page that is ready waits for
 * none of this.
 */
const MORE_MS = 5000
const STEP_MS = 250
const ENOUGH_MS = 12_000
/** How long something that moves in later than the page opened may take in all to be waited for: what comes in, and no slide of a show. */
const COMES_LATER_MS = 1500
/** How long a page drawn in dark is shown in light, to see whether it looks other there. */
const LIGHT_MS = 300
/** The longest a page is given in all, past which the browser is ended. */
const PAGE_MS = 20_000
/** How much of a page, at a quarter of its size, must differ from its first point for it to show something. */
const SHOWN_POINTS = 40
/** Of a page's files, each and together, what is given to it. */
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
/**
 * How long is waited before a browser that did not come up in time is started again: never long, as
 * a computer that is busy may be free again a moment later. After this many such starts in a row it
 * is taken for one that cannot draw, and a grid may draw what it can.
 */
const SLOW_MS = [60_000, 120_000] as const
const SLOW_AT_MOST = 3
/**
 * How long after a page was drawn it is drawn again at the soonest, however often it changes: as
 * long as a still copy waits in a browser, and longer each time that what was drawn came too late
 * because the page had changed again meanwhile, up to the last. A page that changes every second
 * is drawn every few minutes at most, and not over and over.
 */
const PACE_MS = [15_000, 30_000, 60_000, 120_000, 240_000] as const

/** Chromium installed as a snap: started by this name alone, in no sandbox but the snap's and its own. */
const SNAP = '/snap/bin/chromium'
/** Where a system puts Chrome, Chromium and the browsers made of it on Linux, in the order they are looked for. */
const LINUX_BROWSERS = [
  '/opt/google/chrome/chrome',
  '/opt/google/chrome-beta/chrome',
  '/usr/lib/chromium/chromium',
  '/usr/lib/chromium-browser/chromium-browser',
  '/usr/lib64/chromium/chromium',
  '/usr/lib64/chromium-browser/chromium-browser',
  '/opt/chromium.org/chromium/chromium',
  '/opt/microsoft/msedge/msedge',
  '/opt/brave.com/brave/brave',
  '/opt/vivaldi/vivaldi-bin',
  SNAP,
]
const SANDBOXES = ['/usr/bin/bwrap', '/bin/bwrap']

/**
 * Where a browser is installed on Windows and macOS, in the order they are looked for: Chrome,
 * then Edge, which every Windows has, then Chromium, each where it is installed for the whole
 * computer and then where it is installed for one person; and last on a Mac what runs the system's
 * own WebKit, which every Mac has.
 */
export function browsersOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform === 'win32') {
    const drive = env.SystemDrive || 'C:'
    const whole = [env.ProgramFiles || `${drive}\\Program Files`, env['ProgramFiles(x86)'] || `${drive}\\Program Files (x86)`, env.ProgramW6432]
    const roots = [...new Set([...whole, env.LOCALAPPDATA].filter((r): r is string => Boolean(r)))]
    return ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'Chromium\\Application\\chrome.exe'].flatMap((app) =>
      roots.map((root) => path.win32.join(root, app)),
    )
  }
  if (platform === 'darwin') {
    const roots = ['/Applications', ...(env.HOME ? [path.posix.join(env.HOME, 'Applications')] : [])]
    return ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Chromium.app/Contents/MacOS/Chromium']
      .flatMap((app) => roots.map((root) => path.posix.join(root, app)))
      .concat(OSASCRIPT)
  }
  return LINUX_BROWSERS
}

/** A browser to draw with, with bubblewrap where it runs inside that; or why nothing draws here. */
export type Renderer = { browser: string; bwrap?: string } | { why: string }

/** Whether a file is there to be run: a file, and not a folder or nothing. */
const isFile = (at: string): boolean => {
  try {
    return statSync(at).isFile()
  } catch {
    return false
  }
}

/** Every browser on this machine that could draw, in the order they are taken; the first is the one used. */
export function findBrowsers(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  there: (at: string) => boolean = isFile,
): string[] {
  const named = env.IT_OFFLINE_BROWSER ? [env.IT_OFFLINE_BROWSER] : browsersOf(env, platform)
  if (platform !== 'linux') return named.filter((at) => there(at))
  const found: string[] = []
  for (const at of named) {
    try {
      const real = realpathSync(at)
      if (!there(real)) continue
      // A snap's program is one that starts every snap, by the name it is called by
      found.push(at === SNAP ? at : real)
    } catch {}
  }
  return found
}

/** What draws pictures here on this machine, or why nothing does. */
export function findRenderer(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  there: (at: string) => boolean = isFile,
): Renderer {
  if (env.IT_OFFLINE_PICTURES === '0') return { why: 'turned_off' }
  if (platform !== 'linux' && platform !== 'win32' && platform !== 'darwin') return { why: 'not_this_system' }
  const browser = findBrowsers(env, platform, there)[0]
  if (!browser) return { why: 'no_browser' }
  const bwrap = platform === 'linux' && browser !== SNAP ? SANDBOXES.find(isFile) : undefined
  return bwrap ? { bwrap, browser } : { browser }
}

/** The browser's name as the log says it. */
export function browserName(browser: string): string {
  if (browser === OSASCRIPT) return 'WebKit'
  const named = { Edge: /msedge|microsoft edge/i, Chromium: /chromium/i, Brave: /brave/i, Vivaldi: /vivaldi/i }
  return Object.entries(named).find(([, at]) => at.test(browser))?.[0] ?? 'Chrome'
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

/**
 * The proxy every connection the browser would make is sent to. Its name is in a domain that is
 * never anyone's, and is never looked up, as no name is: nothing gets past it, the browser's own
 * requests and a page's connections to this machine among them.
 */
const NOWHERE = 'http://nowhere.invalid:9'

/**
 * What the browser is started with: no window and no sound, a profile that goes with it, nothing of
 * its own that reaches out, and its debugging over two pipes and no port. And the walls that keep
 * whatever runs in it off every network: no name is looked up; every connection, to this machine
 * too, goes to a proxy that is nowhere; WebRTC goes through that proxy or not at all, and QUIC,
 * which is not sent through it, is off; and nothing looks for screens and speakers on the local
 * network, nor asks it for the name another browser would give in place of its address. Its own sandbox is never turned off.
 */
export function browserArgs(profile: string): string[] {
  return [
    '--headless=new',
    '--remote-debugging-pipe',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-extensions',
    '--disable-component-extensions-with-background-pages',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-domain-reliability',
    '--disable-breakpad',
    '--metrics-recording-only',
    '--no-pings',
    '--mute-audio',
    '--disable-gpu',
    '--hide-scrollbars',
    '--use-mock-keychain',
    '--password-store=basic',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    `--proxy-server=${NOWHERE}`,
    '--proxy-bypass-list=<-loopback>',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--disable-quic',
    '--disable-features=MediaRouter,DialMediaRouteProvider,WebRtcHideLocalIpsWithMdns',
    `--window-size=${ACROSS},${DOWN}`,
    'about:blank',
  ]
}

/** What a browser's profile is named, outside bubblewrap, with the service that made it: in the system's folder for what is thrown away. */
const PROFILE = 'it-pictures-'
/** And a snap's, which sees another such folder than the rest of the system does: in its own part of the person's home. */
const snapFolder = () => path.join(os.homedir(), 'snap/chromium/common')

/**
 * The browser's environment, on a system where it runs outside a sandbox of its own: what the
 * system needs to start a program, and nothing of the person's, with its temporary folder and its
 * home in its profile, which goes with it.
 */
export function browserEnv(profile: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (platform === 'win32') {
    const kept = new Set([
      'systemroot',
      'systemdrive',
      'windir',
      'programfiles',
      'programfiles(x86)',
      'programw6432',
      'commonprogramfiles',
      'commonprogramfiles(x86)',
      'commonprogramw6432',
      'programdata',
      'number_of_processors',
      'processor_architecture',
      'os',
      'pathext',
    ])
    const out: NodeJS.ProcessEnv = {}
    for (const [name, value] of Object.entries(env)) if (kept.has(name.toLowerCase())) out[name] = value
    const root = out.SystemRoot ?? out.SYSTEMROOT ?? 'C:\\Windows'
    return { ...out, PATH: `${root}\\System32;${root}`, TEMP: profile, TMP: profile }
  }
  return { HOME: profile, TMPDIR: profile, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' }
}

/** How long an ended browser's profile is tried to be removed for, and how often: on Windows a file cannot be while what had it open is still ending. */
const CLEAR_MS = 30_000
const CLEAR_EVERY_MS = 200

/**
 * Removes a folder, and tries again for this long while something in it cannot be removed yet, or it
 * is there again a moment later, as where what is ending still writes to it. The waiting is done
 * here: `rm` has settings for it, and Bun, which the standalone program runs under, passes over them
 * and gives up at once.
 */
export async function removeFolder(folder: string, ms: number = CLEAR_MS): Promise<void> {
  let gone = false
  for (const until = performance.now() + ms; ; ) {
    await rm(folder, { recursive: true, force: true }).catch(() => {})
    const before = gone
    gone = !existsSync(folder)
    if ((gone && before) || performance.now() >= until) return
    await new Promise((resolve) => setTimeout(resolve, CLEAR_EVERY_MS))
  }
}

/** The profiles of the browsers of this service that have not ended. */
const inUse = new Set<string>()

/**
 * Removes the profiles that nothing uses any more, each tried once: those of a service that is gone,
 * as one that was killed leaves its own, and those of this service's own browsers that have ended.
 * One of a browser that runs, or of another service that does, is left alone.
 */
export async function sweepProfiles(folder: string = os.tmpdir(), alive: (pid: number) => boolean = isAlive): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    const pid = Number(new RegExp(`^${PROFILE}(\\d+)-`).exec(name)?.[1])
    const at = path.join(folder, name)
    if (!pid || (pid === process.pid ? inUse.has(at) : alive(pid))) continue
    await removeFolder(at, 0)
  }
}
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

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
  /** What the system says of a program it could not start. */
  trouble = ''
  /** The number of the browser itself, as PowerShell gave it, where that is what was started here. Null on any other system. */
  itself: number | null = null
  /** Its profile taken away after it, where it has one on the disk. */
  cleared: Promise<void> = Promise.resolve()
  private gone: () => void = () => {}

  constructor(
    private readonly child: ChildProcess,
    private readonly out: Writable | null,
    input: Readable | null,
    /** Whether the browser's processes are numbered as this machine's are: not in bubblewrap. */
    readonly numbered = false,
  ) {
    this.ended = new Promise((resolve) => {
      this.gone = resolve
    })
    child.once('exit', () => this.finish())
    child.once('close', () => this.finish())
    // A sandbox that cannot be started is said here, and not thrown at whoever runs the service
    child.once('error', (err) => {
      this.trouble ||= err.message
      this.finish(true)
    })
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
    if (kill && this.child.pid !== undefined && this.child.exitCode === null && this.child.signalCode === null) {
      // First the browser, and then PowerShell, which holds on to it: so long as that runs, no other program is given the number
      if (this.itself !== null && this.child.kill(0))
        try {
          process.kill(this.itself, 'SIGKILL')
        } catch {}
      this.child.kill('SIGKILL')
    }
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

  /**
   * Puts every process of the browser below what the person is doing. Each starts so, from the
   * browser, but the browser raises some of its own as it goes, on Windows its drawing process
   * above the usual and a page's to the usual, and they are put back. Not in bubblewrap, whose
   * processes are numbered apart from this machine's, and where none can be raised.
   */
  async lower(): Promise<void> {
    if (!this.numbered) return
    const said = await this.send('SystemInfo.getProcessInfo').catch(() => null)
    for (const p of (said?.processInfo as { id: number }[] | undefined) ?? [])
      try {
        os.setPriority(p.id, os.constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {}
  }

  /** Ends the browser, and its sandbox with it, at once, and waits until it has gone, or a few seconds at most. */
  async end(): Promise<void> {
    this.finish(true)
    await Promise.race([this.ended.then(() => this.cleared), new Promise((resolve) => setTimeout(resolve, GONE_MS).unref?.())])
  }
}

/** How much of what the sandbox and the browser write of themselves is kept, the latest, to say why one did not start. */
const TOLD_BYTES = 16 * 1024

/**
 * The browser refused to run because its own sandbox cannot be set up inside bubblewrap: so it
 * is wherever a system lets bubblewrap make its namespaces but takes from what it runs the means
 * to make more, as Ubuntu's AppArmor does from 25.04; or bubblewrap may make none itself. The
 * browser is then started without bubblewrap, that once. It is never run without its own sandbox.
 */
export class NoSandbox extends Error {}

/** A browser that would let a page reach the network, whatever it was told: one whose settings an organisation manages can. It is given no page. */
export class WallsDown extends Error {}

/** A browser that did not come up, or whose walls could not be tried, in the time there is, as on a computer that is busy. It is given no page either. */
export class OutOfTime extends Error {
  /** How much of that time was given only because the browser was slow: so much sooner the next is started. */
  constructor(
    why: string,
    readonly more = 0,
  ) {
    super(why)
  }
}

/** Ports of this machine's own, opened to see whether what is started for pictures can reach them: whether anything has come since last asked, and what closes them. */
export async function listening(): Promise<{ tcp: number; udp: number; came(): boolean; close(): void }> {
  let came = false
  const server = net.createServer((socket) => {
    came = true
    socket.destroy()
  })
  const socket = dgram.createSocket('udp4').on('message', () => {
    came = true
  })
  const close = () => {
    server.close()
    socket.close()
  }
  try {
    await Promise.all([
      new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve, reject) => socket.once('error', reject).bind(0, '127.0.0.1', resolve)),
    ])
  } catch (err) {
    close()
    throw err
  }
  const since = () => {
    const had = came
    came = false
    return had
  }
  return { tcp: (server.address() as AddressInfo).port, udp: socket.address().port, came: since, close }
}

/** How long a browser has to start, and its walls to show that they stand: long, as a slow or busy machine takes long. */
export const START_MS = 90_000
/**
 * How long a browser's walls have to stand once one was seen not to; and how long they may be
 * tried where none was, and the browser has only not come to the end of it, as on a slow machine.
 */
const PROVE_MS = { seen: 15_000, most: 60_000 } as const
/** How long a wall has at the least to come to stand after it was first seen not to, where that was seen late. */
const STANDS_MS = 3000
/** How long WebRTC is given to say what it offers, the first time it is asked, and twice as long each time it has said nothing. */
const SAYS_MS = 3000

/**
 * Whether this computer is on a network: whether it has an address that is neither its own name
 * for itself nor good for one link alone. A browser that finds no such address may say nothing of
 * WebRTC.
 */
const onNetwork = (): boolean =>
  Object.values(os.networkInterfaces())
    .flat()
    .some((a) => a && !a.internal && !/^fe[89ab]/i.test(a.address))

/**
 * Tries the browser's walls in a blank page of It's own, and throws where one does not stand or
 * could not be tried. A request to a port of this machine's has to end at the proxy that is nowhere.
 * And WebRTC, given a server on another such port to ask for its address, has to offer no address
 * and send that server nothing. It is asked until it says so, as Edge on Windows and macOS takes up
 * what it was told of WebRTC a moment after a page is opened. Silence says only that the browser is
 * slow, so it is asked again, for as long as there is, and is not used where it has still not said.
 * With no network to send on it may never say, and there two silences are no reason to refuse it: no
 * page is given WebRTC. Nor is it asked in bubblewrap, where there is no network ever. `slow` is
 * told once it has taken as long as a wall that does not stand is given, with nothing seen.
 */
async function prove(browser: Browser, slow: () => void, within: { seen: number; most: number }): Promise<void> {
  const ports = await listening()
  let late: NodeJS.Timeout | undefined
  const began = performance.now()
  /** Where it has come to, as the log names it. */
  let step: 'page' | 'webrtc' | 'proxy' = 'page'
  /** What was seen of a wall that does not stand, last. */
  let why = ''
  let since = 0
  const saw = (what: string) => {
    why = what
    since ||= performance.now()
  }
  /** Whether anything has come to the ports since this was last asked, told by whichever of the two below hears it first. */
  let heard = false
  const reached = () => {
    const had = ports.came() || heard
    heard = false
    return had
  }
  let over = false
  const tried = async (): Promise<void> => {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = (await browser.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string }
    const expression = (ms: number) => `new Promise((done) => {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${ports.udp}' }] })
      const say = (offered) => setTimeout(() => (pc.close(), done(offered)), 100)
      pc.onicecandidate = (e) => e.candidate && say(true)
      pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && say(false)
      pc.createDataChannel('')
      pc.setLocalDescription()
      setTimeout(say, ${ms}, null)
    })`
    let patience = SAYS_MS
    if (browser.numbered) step = 'webrtc'
    while (browser.numbered && !over) {
      const said = (await browser.send('Runtime.evaluate', { expression: expression(patience), awaitPromise: true, returnByValue: true }, sessionId)) as {
        result?: { value?: unknown }
      }
      // What had come to the port by now is heard first, where this program was busy too
      await new Promise((resolve) => setImmediate(resolve))
      const sent = reached()
      const offered = said.result?.value
      if (!sent && (offered === false || (offered === null && !why && patience > SAYS_MS && !onNetwork()))) break
      if (offered === true) saw('WebRTC offered an address')
      else if (sent) saw('WebRTC sent something past the proxy that is nowhere')
      else if (offered === undefined && !why) saw('WebRTC could not be asked what it offers')
      if (offered === null) patience *= 2
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    step = 'proxy'
    const { errorText } = await browser.send('Page.navigate', { url: `http://127.0.0.1:${ports.tcp}/` }, sessionId)
    await browser.send('Target.closeTarget', { targetId })
    if (errorText !== 'net::ERR_PROXY_CONNECTION_FAILED' || reached()) throw new Error('a request was not sent to the proxy that is nowhere')
  }
  try {
    await Promise.race([
      tried(),
      new Promise<never>((_, reject) => {
        let told = false
        const look = () => {
          heard ||= ports.came()
          if (heard && !why) saw('something reached this machine')
          const left = within.most - (performance.now() - began)
          if (why && (left <= 0 || performance.now() - since >= STANDS_MS)) return reject(new Error(why))
          if (left <= 0) return reject(new OutOfTime(`its walls could not be tried in time (${step})`, within.most - within.seen))
          if (!told) slow()
          told = true
          // What is seen from here on is looked for now and then, and not only at the end
          late = setTimeout(look, Math.min(left, 1000))
        }
        late = setTimeout(look, within.seen)
      }),
    ])
  } catch (err) {
    if (err instanceof OutOfTime) throw err
    throw new WallsDown(`refused, as it could let a page reach the network here (${err instanceof Error ? err.message : err})`)
  } finally {
    over = true
    clearTimeout(late)
    ports.close()
  }
}

/**
 * Takes WebRTC from a page before anything of it runs, in every frame it has or makes: what a
 * browser is told of WebRTC may be overruled by whoever manages it, and what is not there sends
 * nothing. Workers have none to begin with.
 */
const WITHOUT_WEBRTC = 'delete globalThis.RTCPeerConnection; delete globalThis.webkitRTCPeerConnection'

/**
 * Of what the browser wrote as it ended, the line that says why: where its own sandbox could not be
 * set up, that one. Where PowerShell was to start it (`mark`) and had not yet, that is PowerShell's
 * first error, which it writes as XML to a program that reads it, and broken at a width, within a
 * path as anywhere: all of it up to the line that says where in the script it was. What is written
 * down of any of this goes through `withoutFolders`.
 */
export function whyNotStarted(told: string, mark?: string): { line: string; sandbox: boolean } {
  if (mark && stepOf(told, mark).browser === null) {
    const errors = [...told.matchAll(/<S S="Error">([^<]*)<\/S>/g)].map(([, said]) => said!.replace(/_x000D__x000A_/g, '').replace(/&amp;/g, '&'))
    const where = errors.findIndex((l) => /:\s*\d+\D+\d+\s*$/.test(l))
    return {
      line: errors
        .slice(0, where > 0 ? where : undefined)
        .join('')
        .trim(),
      sandbox: false,
    }
  }
  const lines = told
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !(mark && l.includes(mark)))
  const sandbox = lines.find((l) => /FATAL:(sandbox\/|[^\]]*zygote_host)/.test(l) || l.includes('No usable sandbox'))
  const line = sandbox ?? lines.findLast((l) => l.includes('FATAL') || l.startsWith('bwrap:')) ?? lines.at(-1) ?? ''
  return { line, sandbox: sandbox !== undefined }
}

/** Where in Chrome's own source a line of Chrome's was written, as such a line begins: `[1:1:1225/175734.163020:FATAL:sandbox/linux/a.cc:172]`. No folder of this computer's. */
const CHROMES_OWN = String.raw`\[[\d:./]+[A-Z]+\d*:\w[\w./\\-]*[:(]\d+\)?\]`
/** From the first folder that is named to the last, with whatever is between: a folder's name can have spaces in it, so nothing says where a path ends. */
const FOLDERS = new RegExp(String.raw`(${CHROMES_OWN})|(?<![^\s'"=(\]])[^\s'"=(\]]*[\\/](?:.*[\\/])?`, 'gs')
/**
 * What a browser or the system said, as it may be written down, 300 characters of it at most: a file
 * by its last name alone, and the name of the person's home folder nowhere. It is only read by people:
 * what is decided by such words is decided by them as they came.
 */
export function withoutFolders(said: string): string {
  const cut = said.normalize().replace(FOLDERS, (_, own?: string) => own ?? '')
  const name = os.homedir().normalize().split(/[\\/]/).findLast(Boolean)
  // The system's own word, which Chrome says for another reason, and no person's name
  if (!name || name === 'root') return cut.slice(0, 300)
  // As it is, and as it is in an address
  const names = [name, encodeURI(name.replace(/\p{Cs}/gu, ''))].map((one) => one.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/\s+/g, '\\s+'))
  return cut.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join('|')})(?![\\p{L}\\p{N}])`, 'giu'), '~').slice(0, 300)
}

/**
 * The browser is spoken to over descriptors 3 and 4, and is given them by a shell, which moves its
 * own input and output there and then becomes the browser, or its sandbox. They are not asked of
 * `spawn` as pipes of their own: Bun, which the standalone program runs under, closes such a pipe's
 * number once when the process ends and again when what is left of it is collected, by when the
 * number may be that of a file being written, whose write then fails with EBADF. Windows has no
 * such shell, and a bridge does it there (windows-pictures.ts).
 */
const OVER_3_AND_4 = 'exec "$@" 3<&0 4>&1 </dev/null >/dev/null'

/**
 * Starts the browser, in bubblewrap where it is given one, at a low priority, and tries its walls;
 * or throws where it does not come up, with why, or where a wall does not stand. Outside bubblewrap
 * its profile is a folder of its own, which is removed once it has ended. `begun` is given it at
 * once, to be ended before it has come up. `more` and `within` are for tests: more of what the
 * browser is started with, and how long it has to come up. `proving.slow` is told where its walls
 * take long to try, and how long they may is for tests too.
 */
export async function launch(
  renderer: { browser: string; bwrap?: string },
  more: string[] = [],
  begun: (browser: Browser) => void = () => {},
  within: number = START_MS,
  proving: { slow?: () => void; seen?: number; most?: number } = {},
): Promise<Browser> {
  const over = (command: string[], env?: NodeJS.ProcessEnv) =>
    spawn('/bin/sh', ['-c', OVER_3_AND_4, 'sh', ...command], { stdio: ['pipe', 'pipe', 'pipe'], env })
  let child: ChildProcess
  let profile: string | null = null
  const mark = process.platform === 'win32' ? randomBytes(16).toString('hex') : undefined
  if (renderer.bwrap) child = over([renderer.bwrap, ...sandboxArgs(renderer.browser), '--', renderer.browser, ...browserArgs('/tmp/profile'), ...more])
  else {
    const snap = renderer.browser === SNAP
    if (snap) mkdirSync(snapFolder(), { recursive: true, mode: 0o700 })
    profile = mkdtempSync(path.join(snap ? snapFolder() : os.tmpdir(), `${PROFILE}${process.pid}-`))
    inUse.add(profile)
    const args = [...browserArgs(profile), ...more]
    const env = browserEnv(profile)
    // What starts a snap finds the snap's own folder in the person's home
    if (snap) env.HOME = os.homedir()
    child = mark ? windowsPictures(renderer.browser, args, env, mark) : over([renderer.browser, ...args], env)
  }
  // Below what the person is doing, at once, before it has started anything of its own: what it starts takes this from it.
  // On Windows it is PowerShell that starts, which takes very long so on a busy computer, and lowers itself before it starts the browser
  try {
    if (child.pid !== undefined && !mark) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {}
  if (child.pid !== undefined && mark) void outOfTheWay(child.pid)
  // Emptied all along, so that it never fills; only the latest is kept, and nothing once the browser has come up and is
  // known by its number where it has one: what a page writes may come here too, and nothing is taken from that
  let told = ''
  let came = false
  const browser = new Browser(child, child.stdin, child.stdout, !renderer.bwrap)
  child.stderr?.on('data', (chunk: Buffer) => {
    if (came && (!mark || browser.itself !== null)) return
    told += chunk.toString('utf8')
    if (mark) browser.itself ??= stepOf(told, mark).browser
    told = told.slice(-TOLD_BYTES)
  })
  child.stderr?.on('error', () => {})
  begun(browser)
  // Its profile goes once it has: what it ran is ending meanwhile, and is waited for a moment
  if (profile) {
    const folder = profile
    browser.cleared = browser.ended.then(() => {
      inUse.delete(folder)
      return removeFolder(folder)
    })
  }
  let waited: NodeJS.Timeout | undefined
  let late = false
  const up = await Promise.race([
    browser.send('Browser.getVersion').then(
      () => true,
      () => false,
    ),
    new Promise<boolean>((resolve) => {
      waited = setTimeout(() => {
        late = true
        resolve(false)
      }, within)
    }),
  ])
  clearTimeout(waited)
  came = up
  if (!up) {
    // Where it was, before it is ended: what it writes as it is ended says only that it was
    const step = late && mark ? `: ${stepOf(told, mark).at}` : ''
    await browser.end()
    if (late) throw new OutOfTime(`browser did not start within ${within / 1000} s${step}`)
    // What it wrote as it ended may come after it has ended: waited for a moment at most
    await Promise.race([
      new Promise((resolve) => (child.stderr && !child.stderr.closed ? child.stderr.once('close', resolve) : resolve(null))),
      new Promise((resolve) => setTimeout(resolve, 1000).unref?.()),
    ])
    const why = whyNotStarted(told, mark)
    const said = `browser did not start: ${why.line || browser.trouble || `it ended at once (${child.signalCode ?? `exit code ${child.exitCode}`})`}`
    throw why.sandbox || (renderer.bwrap && why.line.startsWith('bwrap:')) ? new NoSandbox(said) : new Error(said)
  }
  try {
    await prove(browser, proving.slow ?? (() => {}), { ...PROVE_MS, ...proving })
  } catch (err) {
    await browser.end()
    throw err
  }
  await browser.lower()
  return browser
}

/** What draws, started: WebKit where that is what there is, and otherwise a browser of Chrome's family. */
const start = (renderer: { browser: string; bwrap?: string }, begun: (browser: Browser | WebKit) => void, slow: () => void): Promise<Browser | WebKit> =>
  renderer.browser === OSASCRIPT ? WebKit.start({}, begun) : launch(renderer, [], begun, START_MS, { slow })

/** A page to draw: its files, by path, its version, and its kept state as It's script is given it. */
export interface PageToDraw {
  read(file: string, most: number): Promise<Uint8Array | null>
  version: number
  revision: number
  state: unknown
  /** Told whether the page is still at work and, where it says so, how high it is laid out, each time it says other than it did (`WATCH`). */
  heard?(atWork: boolean, height?: number): void
  /** Told once something that came in has been put at its end, before the page is heard. */
  cameIn?(): void
}

/**
 * The policy each of the page's files is given under: a sandbox that lets its scripts run and
 * nothing else, as the site's frame does with less, and nothing loaded from or sent anywhere but
 * its own address, by any means a page has to reach out, sockets and WebTransport among them. No
 * worker of a page's is one written into an address, which WebKit gives no policy of the page's; and
 * WebKit is given no sound or film, whose playlists the system would follow by itself.
 */
const pagePolicy = (origin: string) =>
  `sandbox allow-scripts; default-src ${origin} data: blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; worker-src ${origin} blob:${origin === ORIGIN ? '' : "; media-src 'none'"}`
/** The policy of the document It frames the page in, which is It's own. */
const holderPolicy = (origin: string) => `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src ${origin}`
/** Where that document is. A page's own file of that name is never given in its place. */
export const HOLDER = '__it/page'

/** What the page asks for to say that it is still at work, and that it is no longer. */
const AT_WORK = '__it/at-work'
const DONE = '__it/done'
/** Asked for once something that comes in has been put at its end, before the page says how it is. */
const CAME_IN = '__it/came-in'
/**
 * Put first in a page being drawn, before anything of its own: says a moment after the page loaded
 * whether it is still at work, and when it no longer is, each time with the height it is laid out
 * at: a new one once it has done what it does at a change of its size. It is at work while its text or
 * elements change, and while it has set a timer that is to go off, once, within the time it could be
 * given, as one that shows "Loading…" until then has. What never ends is not waited for: a timer that
 * sets itself again counts once, or once more where a change of size has it set, and one that repeats
 * does not. What fades or slides in as the page opens is not waited
 * for either, and is put where it comes to rest, once, as a still copy puts it
 * (packages/runtime/src/still.ts): by how long it takes itself, since on a slow computer it begins
 * well after the page has loaded; what comes in after that is waited for where it is short. What is
 * paused, or goes on for longer, is left as it stands, as nobody would see it at its end so soon. A
 * page that keeps this from being said is drawn as it was a moment after it loaded.
 */
const WATCH = `(() => {
  if (parent !== top) return
  const set = window.setTimeout, clear = window.clearTimeout, ask = window.fetch, now = () => performance.now()
  const due = new Map(), ran = new WeakSet()
  let changed = 0, said, end = Infinity, height = innerHeight, sized = false
  window.setTimeout = function setTimeout(run, ms, ...rest) {
    if (typeof run !== 'function' || (ran.has(run) && !sized)) return set(run, ms, ...rest)
    const id = set(function (...given) {
      due.delete(id)
      ran.add(run)
      return run.apply(this, given)
    }, ms, ...rest)
    due.set(id, now() + (Number(ms) || 0))
    return id
  }
  window.clearTimeout = function clearTimeout(id) {
    due.delete(id)
    clear(id)
  }
  new MutationObserver(() => { changed = now() }).observe(document, { childList: true, characterData: true, subtree: true })
  const comes = (at) => at < end && at > now() - 500
  const moving = () => document.getAnimations().filter((one) => one.playState === 'running' && one.timeline === document.timeline)
  const left = (one) => (one.effect.getComputedTiming().endTime - one.currentTime) / one.playbackRate
  const whole = (one) => one.effect.getComputedTiming().endTime / one.playbackRate
  const short = (one) => whole(one) <= ${COMES_LATER_MS}
  const atWork = () => now() - changed < ${STEP_MS} || [...due.values()].some(comes) || moving().some((one) => short(one) && comes(now() + left(one)))
  const say = () => {
    const how = (now() < end && atWork() ? '/${AT_WORK}?' : '/${DONE}?') + height
    if (how !== said) ask((said = how)).catch(() => {})
  }
  const look = () => {
    say()
    if (now() < end) set(look, 100)
  }
  addEventListener('resize', () => {
    sized = true
    set(() => {
      sized = false
      height = innerHeight
      if (said) say()
    })
  })
  addEventListener('load', () => {
    end = now() + ${SETTLE_MS + MORE_MS - STEP_MS}
    const loaded = now()
    set(() => {
      const coming = moving().filter((one) => whole(one) <= ${PICTURE.comesInMs} || now() + left(one) <= loaded + ${PICTURE.comesInMs})
      for (const one of coming) one.finish()
      if (coming.length) ask('/${CAME_IN}').catch(() => {})
      look()
    }, ${SETTLE_MS / 2})
  })
})()`

/** What a page being drawn asked for: an address, how, and whether as a document to show. */
export interface Asked {
  url: string
  method: string
  document: boolean
  /** Whether it is the browser's own first document that asks, and not the page in it. */
  first: boolean
}
export interface Given {
  status: number
  headers: Record<string, string>
  body: Uint8Array | string
}
/** Every request a page makes, answered: It's frame once, its own files, and It's script; and null, which refuses it, for anything else at all. Its files are read one after another, so that how much it has been given is known before the next. */
export function answers(page: PageToDraw, origin: string, follows = false): (asked: Asked) => Promise<Given | null> {
  let given = 0
  let last: Promise<unknown> = Promise.resolve()
  const next = (file: string): Promise<Uint8Array | null> => {
    const read = last.then(async () => {
      const bytes = given < PAGE_BYTES ? await page.read(file, Math.min(FILE_BYTES, PAGE_BYTES - given)).catch(() => null) : null
      given += bytes?.byteLength ?? 0
      return bytes
    })
    last = read
    return read
  }
  let framed = false
  const give = (body: Uint8Array | string, type: string, status = 200, policy = pagePolicy(origin)): Given => ({
    status,
    // A sandboxed document is another origin even to its own files, as on the site
    headers: { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'content-security-policy': policy },
    body,
  })
  return async (asked) => {
    let file: string
    let said: string
    try {
      const at = new URL(asked.url)
      said = at.search.slice(1)
      if (`${at.protocol}//${at.host}` !== origin || (asked.method !== 'GET' && asked.method !== 'HEAD')) return null
      file = decodeURIComponent(at.pathname).replace(/^\/+/, '') || 'index.html'
    } catch {
      return null
    }
    // It's own frame, once, for the first document of all
    if (file === HOLDER && asked.first && asked.document && !framed) {
      framed = true
      return give(holder(page.state, page.revision, follows), 'text/html; charset=utf-8', 200, holderPolicy(origin))
    }
    if (file === '__it/runtime.js') return give(RUNTIME, 'text/javascript; charset=utf-8')
    if (file === '__it/keep') return give('', 'text/plain', 204)
    if (file === CAME_IN) {
      page.cameIn?.()
      return give('', 'text/plain', 204)
    }
    if (file === AT_WORK || file === DONE) {
      page.heard?.(file === AT_WORK, Number(said))
      return give('', 'text/plain', 204)
    }
    if (!isSafePath(file) || file.startsWith('__it/')) return give('', 'text/plain', 404)
    const bytes = await next(file)
    if (!bytes) return give('', 'text/plain', 404)
    const type = contentType(file)
    return give(type.startsWith('text/html') && asked.document ? await withIt(bytes, page.version, origin) : bytes, type)
  }
}

/** A page open in a browser to be drawn: loaded, or given up on after `LOAD_MS`. */
export interface Open {
  /** Gives the page more time. */
  wait(ms: number): Promise<void>
  /** Shows the page as a screen set to this scheme does. */
  show(scheme: 'light' | 'dark'): Promise<void>
  /** Has the page laid out at another height, where the browser may be behind the page. */
  layOut?(height: number): Promise<void>
  /** The top of the page as PNG, at a quarter of its size. */
  glance(): Promise<Buffer>
  /** The top of the page as WebP or JPEG, this wide. */
  shoot(width: number): Promise<Buffer>
  close(): Promise<void>
}

/**
 * Draws a page, framed as the site frames it, in a screen's scheme: the picture, or why there is
 * none. Drawn in dark, it also says whether the page looks other in light (`light`), as one whose
 * styles follow the scheme does, to be drawn so too.
 */
export async function draw(
  browser: Browser | WebKit,
  page: PageToDraw,
  most: number = PICTURE.bytes,
  scheme: 'light' | 'dark' = 'dark',
): Promise<{ picture: Buffer; light?: boolean } | { why: string }> {
  // By a clock that is never set back, as nothing else ends the wait
  const began = performance.now()
  let working = false
  /** Whether the page has said how it is at all, which it does once what comes in has been put at its end. */
  let told = false
  /** The height the page was laid out at when it last said how it is. */
  let height = 0
  let cameIn = false
  let reading = 0
  let read = 0
  const heard: PageToDraw = {
    ...page,
    heard: (atWork, at) => {
      working = atWork
      told = true
      height = at ?? height
    },
    cameIn: () => {
      cameIn = true
    },
    read: async (file, most) => {
      reading += 1
      try {
        return await page.read(file, most)
      } finally {
        reading -= 1
        read = performance.now()
      }
    },
  }
  const atWork = () => working || reading > 0 || performance.now() - read < STEP_MS
  const open = browser instanceof WebKit ? await browser.open(heard, scheme) : await openIn(browser, heard, scheme)
  try {
    await open.wait(SETTLE_MS)
    // Well within that time, but for a computer that is slow, on which what comes in would not be there yet. One that
    // cannot say so is not waited for any longer than one that is still blank
    for (const until = Math.min(performance.now() + AGAIN_MS, began + ENOUGH_MS); !told && performance.now() < until; ) await open.wait(STEP_MS)
    const rest = async () => {
      for (const until = Math.min(performance.now() + MORE_MS, began + ENOUGH_MS); atWork() && performance.now() < until; ) await open.wait(STEP_MS)
    }
    await rest()
    // On a busy computer Chrome may go on showing what was put at its end as it was before. Laid out anew, at another height
    // and then at its own, it shows the page as it is. A page may notice that and draw something again, which it is given the
    // time for: from when it has noticed, as on such a computer it may do so late, and until then what it said is of before
    if (cameIn && open.layOut) {
      for (const other of [DOWN + 1, DOWN]) {
        await open.layOut(other)
        for (const until = Math.min(performance.now() + AGAIN_MS, began + ENOUGH_MS); height !== other && performance.now() < until; )
          await new Promise((resolve) => setTimeout(resolve, 10))
      }
      await open.wait(STEP_MS)
      await rest()
    }
    /** Whether the page shows anything yet: more than a few points of it differ from the first, at a quarter of its size. */
    const shows = async () => differing(await open.glance()) >= SHOWN_POINTS
    // A page still drawing itself is given a moment more
    if (!(await shows())) {
      await open.wait(AGAIN_MS)
      if (!(await shows())) return { why: 'blank' }
    }
    // As large as a picture is drawn, and smaller only where that does not fit
    let picture = await open.shoot(PICTURE.width)
    if (picture.byteLength > most) picture = await open.shoot(PICTURE.smaller.width)
    if (picture.byteLength > most) return { why: 'picture' }
    if (scheme === 'light') return { picture }
    // Shown the other way a moment, as a screen set to light shows it: where it looks other, it is drawn so too, from the start
    const dark = await open.glance()
    await open.show('light')
    await open.wait(LIGHT_MS)
    return { picture, light: apart(dark, await open.glance()) >= SHOWN_POINTS }
  } finally {
    await open.close().catch(() => {})
  }
}

/**
 * Opens a page in Chrome or one of its family, in a context of its own. Every frame and worker the
 * page starts is held as it starts until its requests are answered here too.
 */
async function openIn(browser: Browser, page: PageToDraw, scheme: 'light' | 'dark'): Promise<Open> {
  const context = (await browser.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId as string
  const reply = answers(page, ORIGIN)
  let stop: () => void = () => {}
  const close = async () => {
    stop()
    await browser.send('Target.disposeBrowserContext', { browserContextId: context })
  }
  try {
    await browser.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId: context })
    const targetId = (await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: context })).targetId as string
    const session = (await browser.send('Target.attachToTarget', { targetId, flatten: true })).sessionId as string
    /** The page's own session, and one for each frame and worker it starts. */
    const sessions = new Set([session])
    const ask = (method: string, params: Record<string, unknown> = {}, on = session) => browser.send(method, params, on)
    let loaded: () => void = () => {}
    const load = new Promise<void>((resolve) => {
      loaded = resolve
    })
    /** Takes WebRTC from a page or a frame, and from the frames in it, before anything of them runs. */
    const strip = async (on: string) => {
      await ask('Page.enable', {}, on)
      await ask('Page.addScriptToEvaluateOnNewDocument', { source: WITHOUT_WEBRTC }, on)
    }
    /** A frame or worker the page started, held until its requests are answered here: then let go on. A window is closed. */
    const adopt = async (child: { sessionId: string; targetInfo: { type: string; targetId: string } }) => {
      sessions.add(child.sessionId)
      if (child.targetInfo.type === 'page') return void browser.send('Target.closeTarget', { targetId: child.targetInfo.targetId }).catch(() => {})
      await ask('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, child.sessionId).catch(() => {})
      await ask('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, child.sessionId).catch(() => {})
      // One that WebRTC cannot be taken from is never let go on
      if (!/work/.test(child.targetInfo.type)) await strip(child.sessionId)
      await ask('Runtime.runIfWaitingForDebugger', {}, child.sessionId).catch(() => {})
    }
    stop = browser.hear((m) => {
      if (!m.sessionId || !sessions.has(m.sessionId)) return
      if (m.method === 'Target.attachedToTarget') void adopt(m.params as { sessionId: string; targetInfo: { type: string; targetId: string } }).catch(() => {})
      else if (m.method === 'Page.loadEventFired' && m.sessionId === session) loaded()
      else if (m.method === 'Page.javascriptDialogOpening') void ask('Page.handleJavaScriptDialog', { accept: false }, m.sessionId).catch(() => {})
      else if (m.method === 'Fetch.requestPaused')
        void answer(m.sessionId, m.params as { requestId: string; request: { url: string; method: string }; resourceType: string })
    })
    const answer = async (
      on: string,
      { requestId, request, resourceType }: { requestId: string; request: { url: string; method: string }; resourceType: string },
    ) => {
      const given = await reply({ ...request, document: resourceType === 'Document', first: on === session })
      if (!given) return ask('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, on).catch(() => {})
      const responseHeaders = Object.entries(given.headers).map(([name, value]) => ({ name, value }))
      const body = Buffer.from(given.body).toString('base64')
      return ask('Fetch.fulfillRequest', { requestId, responseCode: given.status, responseHeaders, body }, on).catch(() => {})
    }
    await ask('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
    await ask('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
    await strip(session)
    const size = (height: number) => ask('Emulation.setDeviceMetricsOverride', { width: ACROSS, height, deviceScaleFactor: 1, mobile: false })
    await size(DOWN)
    const show = async (scheme: 'light' | 'dark') => {
      await ask('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
    }
    await show(scheme)
    await ask('Page.navigate', { url: `${ORIGIN}/${HOLDER}` })
    await Promise.race([load, new Promise((resolve) => setTimeout(resolve, LOAD_MS))])
    /** The top of the page, the given part of its own size. */
    const shoot = async (scale: number, as: { format: string; quality?: number }) =>
      Buffer.from((await ask('Page.captureScreenshot', { ...as, clip: { x: 0, y: 0, width: ACROSS, height: DOWN, scale } })).data as string, 'base64')
    return {
      wait: async (ms) => {
        await new Promise((resolve) => setTimeout(resolve, ms))
        // What the page started meanwhile is put below what the person is doing too
        await browser.lower()
      },
      show,
      layOut: async (height) => void (await size(height)),
      glance: () => shoot(0.25, { format: 'png' }),
      shoot: (width) => shoot(width / ACROSS, { format: 'webp', quality: 82 }),
      close,
    }
  } catch (err) {
    await close().catch(() => {})
    throw err
  }
}

/**
 * How many points of a PNG differ from its first by more than a little, in any colour: none for a
 * page of one colour. Only what a browser makes is read: eight bits to a colour, RGB or RGBA, and
 * not interlaced. Anything else counts as nothing shown.
 */
export function differing(png: Buffer): number {
  const read = pointsOf(png)
  if (!read) return 0
  const { rows, each } = read
  let count = 0
  for (let at = 0; at < rows.length; at += each) if (unlike(rows, at, rows, 0)) count++
  return count
}

/** How many points of two PNGs of one size differ by more than a little, in any colour: all of them where either cannot be read or they are not of one size. */
export function apart(a: Buffer, b: Buffer): number {
  const one = pointsOf(a)
  const other = pointsOf(b)
  if (!one || !other || one.rows.length !== other.rows.length || one.each !== other.each) return Number.POSITIVE_INFINITY
  let count = 0
  for (let at = 0; at < one.rows.length; at += one.each) if (unlike(one.rows, at, other.rows, at)) count++
  return count
}

const unlike = (a: Buffer, at: number, b: Buffer, from: number) =>
  Math.abs(a[at]! - b[from]!) + Math.abs(a[at + 1]! - b[from + 1]!) + Math.abs(a[at + 2]! - b[from + 2]!) > 24

/** The points of a PNG as a browser makes one, row after row, and how many bytes each takes; or null for any other. */
function pointsOf(png: Buffer): { rows: Buffer; each: number } | null {
  if (png.length < 33 || png.toString('ascii', 12, 16) !== 'IHDR') return null
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const [depth, kind, , , interlace] = [png[24], png[25], png[26], png[27], png[28]]
  const each = kind === 6 ? 4 : kind === 2 ? 3 : 0
  if (depth !== 8 || !each || interlace !== 0 || width * height > 4_000_000) return null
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
    return null
  }
  const stride = width * each
  if (raw.length < height * (stride + 1)) return null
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
  return { rows, each }
}

/** It's script, put first in the page as the content service puts It in a page; and no scroll bars, which Chrome is told as it starts and a Mac with a mouse draws in WebKit. */
async function withIt(bytes: Uint8Array, version: number, origin: string): Promise<Uint8Array> {
  const config = JSON.stringify({ app: origin, id: 'page', version, keep: '/__it/keep' }).replace(/</g, '\\u003c')
  const bars = origin === ORIGIN ? '' : '<style>::-webkit-scrollbar{display:none}</style>'
  const tags = new TextEncoder().encode(`${bars}<script>${WATCH}</script><script>window.__IT__=${config}</script><script src="/__it/runtime.js"></script>`)
  const stream = withTags(new Blob([new Uint8Array(bytes)]).stream(), tags)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/**
 * The document It frames the page in, as the site does: the page fills it, sandboxed, and is
 * answered when It's script in it says hello with its channel and the page's kept state, once,
 * and takes nothing back.
 *
 * `follows` has the frame be light or dark with the screen. From macOS 27 WebKit tells a page that
 * the screen is as its frame is, and one that is neither counts as light. Chrome goes by the screen
 * whatever the frame is, and there a frame that follows it makes a page that names no colours look
 * other in dark than in light, so that two pictures of it would be kept where one is enough.
 */
function holder(state: unknown, revision: number, follows: boolean): string {
  const said = JSON.stringify({ type: 'it:state', state: state ?? {}, revision: Number(revision) || 0 }).replace(/</g, '\\u003c')
  return `<!doctype html><html><head><meta charset="utf-8"><style>html{color-scheme:${follows ? 'light dark' : 'normal'}}html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%;color-scheme:${follows ? 'inherit' : 'normal'}}</style></head><body><iframe sandbox="allow-scripts" src="/index.html"></iframe><script>(() => {
  const frame = document.querySelector('iframe')
  let given = false
  addEventListener('message', (e) => {
    if (given || e.source !== frame.contentWindow || e.data?.type !== 'it:hello') return
    given = true
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {}
    frame.contentWindow.postMessage({ type: 'it:port', v: 2 }, '*', [channel.port2])
    channel.port1.postMessage(${said})
  })
})()</script></body></html>`
}

/** A page the backend says has no picture of it as it is now. */
interface Wanted {
  artifactId: string
  version: number
  revision: number
  prefix: string
  state: string
  /** Whether its card shows a still copy's picture of it meanwhile. */
  copied?: boolean
}

/** A page the backend says has changed: by when that was noted, and the version published since it was last asked for, or 0. */
interface Noted {
  artifactId: string
  at: number
  version: number
}

/**
 * Looks for pages with no picture of them as they are now and draws them on this machine, one at
 * a time: every page there is, in turn, from the newest to the oldest, and again from the newest
 * once every page has been come to, with those changed last looked at each time. While there are
 * more it goes on at once; once there are none it looks again every little while. Where the backend
 * tells it of each page that changes (`hear`), it asks for those by name instead, and looks through
 * every page again only once in ten such whiles, as long as nothing waits. A page it is told was
 * published has it look at once, where it drew none such the last time it looked, so that many
 * published in a row share a browser. The functions of an earlier It tell it of none. The browser is
 * started when there is something to draw, started afresh every so many pages, and ended when
 * there is nothing to draw. Each page is tried once for each version and state of it, and drawn
 * again no sooner than a while after it was drawn last. Ends with `stop`.
 */
export function startOffline({
  read,
  ask,
  hear,
  say,
  renderer = findRenderer(),
  every = EVERY_MS,
}: {
  read: (prefix: string, file: string, most: number) => Promise<Uint8Array | null>
  ask: (name: string, args: Record<string, unknown>) => Promise<unknown>
  /** Hears what a function that only reads answers, now and each time that changes, or that it cannot be run. Returns how to stop. */
  hear?: (name: string, told: (answer: unknown) => void, refused: () => void) => () => void
  say: (line: string) => void
  renderer?: Renderer
  every?: number
}): { stop(): Promise<void>; idle(): Promise<void> } {
  const nothing = 'why' in renderer
  /** What a service that was killed left behind, and what a browser of this one did, taken away as the service starts and before each browser does. */
  const sweep = async () => {
    await sweepProfiles()
    await sweepProfiles(snapFolder())
  }
  // Turned off where it is run is said by whoever turned it off, and nothing more is said of it
  if (!nothing) {
    say(`pictures: drawn on this machine where a page needs it, in ${browserName(renderer.browser)}`)
    void sweep()
  } else if (renderer.why !== 'turned_off') say(`pictures: not drawn on this machine (${renderer.why})`)
  /** Whether there is something to draw with, as the backend was last told: where there is not, a grid may draw what it can. */
  let told: boolean | null = null
  const tell = async (draws: boolean) => {
    if (
      told !== draws &&
      (await ask('pictures:_offlineDraws', { draws }).then(
        () => true,
        () => false,
      ))
    )
      told = draws
  }
  /** The browser started last, from before it has come up, so that stopping never waits for one that hangs. */
  let starting: Browser | WebKit | null = null
  const begin = (begun: Browser | WebKit) => {
    starting = begun
    if (stopped) void begun.end()
  }
  /** What holds the browser started last, as the log was last told. */
  let held = ''
  /** Starts the browser: in bubblewrap where there is one, tried again each time, and without it that once where it cannot hold the browser. */
  const startUp = async (made: { browser: string; bwrap?: string }): Promise<Browser | WebKit> => {
    let without = ''
    void sweep()
    // The last that is waited for before it is taken for one that cannot draw: that is said now, and not only once it has had all its time
    const slow = () => void (notStarted + 1 >= SLOW_AT_MOST && !stopped && tell(false))
    const up = await start(made, begin, slow).catch((err) => {
      if (!(err instanceof NoSandbox) || !made.bwrap || stopped) throw err
      without = `, as bubblewrap could not hold it: ${withoutFolders(err.message)}`
      return start({ browser: made.browser }, begin, slow)
    })
    const by = made.bwrap && !without ? 'bubblewrap, which gives it no network, and by its own walls' : `its own walls alone${without}`
    if (by !== held) say(`pictures: ${browserName(made.browser)} is held by ${by}`)
    held = by
    return up
  }
  /** What has come to an end for a version and state of a page: kept, drawn too late, blank, or no picture It keeps. */
  const tried = new Set<string>()
  /** What could not be drawn for a reason of the moment, by when it may be tried again and how often it has failed. */
  const failed = new Map<string, { at: number; times: number }>()
  /** When each page drawn lately may be drawn again, and how often in a row what was drawn came too late. */
  const paced = new Map<string, { at: number; late: number }>()
  let browser: Browser | WebKit | null = null
  let drawnBy = 0
  let cursor: string | null = null
  let stopped = false
  let running: Promise<void> = Promise.resolve()
  let timer: NodeJS.Timeout | null = null
  /** Whether the backend tells of the pages that change, and those it told of that are still to be asked for. */
  let hearing = false
  let noted = new Map<string, Noted>()
  /** Until when no look is made through every page, by a clock that is never set back; whether the one going on has come by nothing that still waits; and whether it goes on at once. */
  let restUntil = 0
  let clean = true
  let sweeping = false
  let lastByName = false
  /** Which pages were tried since it last waited, and which of those may be drawn once more soon. */
  const turn = new Set<string>()
  const again = new Set<string>()
  /** Whether no answer came since then, whether one was drawn that had been published, when it began to wait, whether it goes on without a wait, and whether it has looked at all, as it does not before the service has started. */
  let unheard = false
  let drewNew = false
  let waits = 0
  let going = false
  let begun = false
  /** How often in a row the browser has not started, whether that was as it cannot, and until when none is started again: a browser that does not start is no page's fault. */
  let notStarted = 0
  let cannot = nothing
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
  /** A page just drawn is not drawn again for a while, and for longer each time it had changed again before its picture was kept. */
  const pace = (id: string, late: boolean, published: boolean) => {
    const last = paced.get(id)
    const times = late ? (last?.late ?? 0) + 1 : 0
    // One just published may be drawn once more soon, as an agent sets something in what it has made, but for one drawn within the last minutes
    const soon = published && !(last && Date.now() - last.at < 10 * every)
    if (soon) again.add(id)
    else again.delete(id)
    paced.delete(id)
    paced.set(id, { at: Date.now() + (soon ? every / 3 : PACE_MS[Math.min(times, PACE_MS.length - 1)]!), late: times })
    if (paced.size > REMEMBERED) paced.delete(paced.keys().next().value as string)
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
  /**
   * The pages told of that may be drawn now: those published first, and of either the one that waits
   * longest. Each is drawn once before it waits again, so that several that keep changing do not
   * keep it drawing without an end.
   */
  const named = () => {
    const published = (id: string) => noted.get(id)!.version > 0
    const may = [...noted.keys()].filter((id) => (paced.get(id)?.at ?? 0) <= Date.now() && (sweeping || !turn.has(id))).reverse()
    return [...may.filter(published), ...may.filter((id) => !published(id))]
  }
  /** Draws what one asking gives. Whether there may be more to draw at once. */
  const once = async (): Promise<boolean> => {
    await tell(!cannot)
    if (nothing) return false
    // While the browser is waited on to be started again, nothing is asked for: there is nothing to draw with
    if (!browser && Date.now() < startAt) return false
    const resting = performance.now() < restUntil
    // By turns with a look that is to be made, so that neither keeps the other waiting
    const byName = resting || !lastByName ? named().slice(0, AT_ONCE) : []
    lastByName = byName.length > 0
    if (byName.length === 0 && resting) return false
    // Until all that is given now is done with, every page is looked through as often as ever
    const rested = restUntil
    restUntil = 0
    const asked = byName.map((id) => noted.get(id)!)
    const from = performance.now()
    // And until this has come to its end: a browser that does not start leaves the rest of it undrawn
    const cleanSoFar = clean || (byName.length === 0 && cursor === null)
    clean = false
    const said = (await (byName.length > 0
      ? ask('pictures:_offlineTake', { artifactIds: byName })
      : ask('pictures:_offlineWanted', { most: AT_ONCE, skip: passedOver(), cursor })
    ).catch(() => null)) as { wanted: Wanted[]; cursor?: string | null } | null
    if (!said) {
      // Asked again when it looks next, and not at once
      unheard = true
      return false
    }
    if (byName.length > 0) {
      for (const one of asked) if (noted.get(one.artifactId)?.at === one.at) noted.delete(one.artifactId)
      // Each has changed since it was tried, also one taken back to a version drawn before, whose picture went with that
      for (const w of said.wanted) tried.delete(`${w.artifactId}:${w.version}:${w.revision}`)
    } else cursor = said.cursor ?? null
    /** Whether one was given that is not done with, and that no note tells of again. */
    let left = false
    let attempted = false
    /** Whether a page came that has no picture at all of it as it is now. */
    let bare = false
    for (const w of said.wanted) {
      if (stopped) return false
      const key = `${w.artifactId}:${w.version}:${w.revision}`
      // The skip list sent to the backend is shorter than the list kept here.
      if (tried.has(key)) continue
      // A page drawn a moment ago waits its turn, however it has changed since
      if ((failed.get(key)?.at ?? 0) > Date.now() || (paced.get(w.artifactId)?.at ?? 0) > Date.now()) {
        left ||= !noted.has(w.artifactId)
        continue
      }
      attempted = true
      turn.add(w.artifactId)
      const published = [...asked, noted.get(w.artifactId)].some((one) => one?.artifactId === w.artifactId && one.version > 0)
      drewNew ||= published
      bare ||= !w.copied
      // A page too large to read quickly is drawn by neither kind of copy, and one not read now is tried again later
      const html = await read(w.prefix, 'index.html', 2 * 1024 * 1024).catch(() => null)
      if (!html) {
        later(key)
        left = true
        continue
      }
      const began = Date.now()
      if (browser && drawnBy >= PER_BROWSER) await endBrowser()
      if (!browser) {
        // Stopped while the page was read: none is begun
        if (stopped) return false
        try {
          browser = await startUp(renderer)
          // Stopped, and so ended, while it was starting: nothing is drawn
          if (stopped) return false
          notStarted = 0
          cannot = false
          await tell(true)
        } catch (err) {
          if (stopped) return false
          // The page is left as it is, and no browser is started for a while, longer each time
          notStarted += 1
          const slow = err instanceof OutOfTime
          cannot = !slow || notStarted >= SLOW_AT_MOST
          const waits = slow ? SLOW_MS : RETRY_MS
          const wait = waits[Math.min(notStarted, waits.length) - 1]! - (slow ? err.more : 0)
          startAt = Date.now() + wait
          const why = withoutFolders(err instanceof Error ? err.message : String(err))
          say(`pictures: ${err instanceof WallsDown ? `${browserName(renderer.browser)} was ${why}` : why} (tried again in ${Math.ceil(wait / 60_000)} min)`)
          await tell(!cannot)
          return false
        }
      }
      /** The page drawn in a scheme, in the time a page has, the browser ended where it failed or took too long. */
      const drawIn = async (scheme: 'light' | 'dark'): Promise<{ picture: Buffer; light?: boolean } | { why: string }> => {
        if (!browser) return { why: 'browser' }
        try {
          drawnBy += 1
          const came = await Promise.race([
            draw(
              browser,
              { read: (file, most) => read(w.prefix, file, most), version: w.version, revision: w.revision, state: JSON.parse(w.state) },
              undefined,
              scheme,
            ),
            new Promise<{ why: string }>((resolve) => setTimeout(() => resolve({ why: 'slow' }), PAGE_MS)),
          ])
          // A page that did not finish in time ends the browser it was drawn in
          if ('why' in came && came.why === 'slow') await endBrowser()
          return came
        } catch (err) {
          if (err instanceof WallsDown) say(`pictures: ${browserName(renderer.browser)} was ${withoutFolders(err.message)}`)
          await endBrowser()
          return { why: 'browser' }
        }
      }
      /** Whether what was drawn came after the page had changed again: kept or not, it is drawn again later. */
      let late = false
      /**
       * Handed to the backend: kept, or not kept as no longer the page as it is; or null, not
       * handed over at all. A picture of the page's state as it was a moment ago is kept where
       * nothing newer is, and the page is drawn again later all the same.
       */
      const keep = async (picture: Buffer, scheme: 'light' | 'dark', both?: boolean): Promise<boolean | null> => {
        const bytes = picture.buffer.slice(picture.byteOffset, picture.byteOffset + picture.byteLength)
        const answer = (await ask('pictures:_keepOffline', { artifactId: w.artifactId, version: w.version, revision: w.revision, scheme, both, bytes }).catch(
          () => null,
        )) as { kept: boolean; late?: boolean } | null
        if (answer && (!answer.kept || answer.late)) late = true
        return answer ? answer.kept : null
      }
      const came = await drawIn('dark')
      const kept = 'picture' in came && !stopped ? await keep(came.picture, 'dark', !came.light) : false
      // A page that looks other in light is drawn so too, for a screen set to light, while it is still as it was drawn
      let light = ''
      if ('picture' in came && came.light && kept && !stopped) {
        const lit = await drawIn('light')
        light = `, in light ${'picture' in lit ? ((await keep(lit.picture, 'light')) ? 'kept' : 'not kept') : lit.why}`
      }
      // A browser that failed or took too long, and a picture not handed over, are of the moment; anything else is the page's own
      // A page that runs out of time however often it is tried is let rest, until it changes
      const rests = 'why' in came && came.why === 'slow' && failed.get(key)?.times === RETRY_MS.length
      if (!rests && (('why' in came && (came.why === 'browser' || came.why === 'slow')) || kept === null || stopped)) {
        later(key)
        left = true
      } else remember(key)
      // Tried and not drawn: a grid may draw this version and state of it, and the machine still does where it can later
      if ('why' in came && !stopped)
        await ask('pictures:_offlineCouldNot', { artifactId: w.artifactId, version: w.version, revision: w.revision }).catch(() => null)
      if ('picture' in came) pace(w.artifactId, late, published)
      const said = 'picture' in came ? (kept ? (late ? 'kept, of a state since changed' : 'kept') : kept === null ? 'not handed over' : 'not kept') : came.why
      say(`pictures: drew a page here in ${Date.now() - began} ms (${said}${light})`)
    }
    clean = cleanSoFar && !left
    if (byName.length > 0) {
      // Not where it was refused meanwhile, and is told of nothing from now on
      if (!left && hearing) restUntil = rested
      return named().length > 0 || sweeping
    }
    // Pages that all had a picture already are drawn a few at a time, with the wait between looks after them, so that a
    // library of them, as there may be once It is updated, does not keep the computer busy until it is through.
    // More where some were given, or where every page has not been come to yet
    sweeping = !(attempted && !bare) && (attempted || cursor !== null)
    if (hearing && clean && cursor === null && !attempted) {
      // Nothing waits but what is told of, and what is tried again at its time, which is looked for no later than ever
      const soonest = Math.min(...[...failed.values()].map((f) => f.at - Date.now()).filter((ms) => ms > -every))
      restUntil = from + Math.max(0, Math.min(10 * every, soonest))
    }
    return sweeping || named().length > 0
  }
  /** How long it waits: until its next look, or until what it is told of may bring that forward. */
  const wait = () => {
    if (!drewNew && !unheard && Date.now() >= startAt && named().some((id) => noted.get(id)!.version > 0)) return 0
    const soonest = waits + ([...noted.keys()].some((id) => again.has(id)) ? every / 3 + AGAIN_SOON_MS : every)
    return Math.max(0, soonest - performance.now())
  }
  const tick = () => {
    if (stopped) return
    timer = null
    if (!going) {
      unheard = false
      drewNew = false
      turn.clear()
      again.clear()
    }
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
      // With nothing to draw with, it is over once the backend knows
      if (stopped || (nothing && told === false)) return
      going = more
      begun = true
      waits = performance.now()
      timer = setTimeout(tick, more ? AGAIN_SOON_MS : wait())
      timer.unref?.()
    })
  }
  timer = setTimeout(tick, Math.min(every, 10_000))
  timer.unref?.()
  const sooner = () => {
    if (!timer || !begun || going || stopped) return
    clearTimeout(timer)
    timer = setTimeout(tick, wait())
    timer.unref?.()
  }
  const unhear =
    nothing || !hear
      ? undefined
      : hear(
          'pictures:_offlineChanged',
          (answer) => {
            hearing = true
            noted = new Map((answer as Noted[]).map((n) => [n.artifactId, n]))
            sooner()
          },
          () => {
            hearing = false
            noted.clear()
            restUntil = 0
          },
        )
  return {
    idle: () => running,
    async stop() {
      stopped = true
      unhear?.()
      if (timer) clearTimeout(timer)
      await starting?.end()
      await endBrowser()
      await running
    },
  }
}
