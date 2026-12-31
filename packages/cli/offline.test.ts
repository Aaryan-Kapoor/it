// Pictures of pages drawn on this machine, in a browser with no way out to any network
// (src/serve/offline.ts, src/serve/webkit.ts). Where there is a browser, a page whose look its
// script makes is drawn for real, from its own files and its kept state, while servers on this
// machine note every request that reaches them. A page that tries every way a page has to reach out
// is drawn in each browser there is, by the browser's own walls alone, and is seen to reach
// nothing. Where bubblewrap runs but takes from what it runs the means to make a sandbox of its
// own, as Ubuntu's AppArmor does from 25.04, the browser refuses to run without its own, and is
// run without bubblewrap. Elsewhere only what needs no browser is run.
import { ChildProcess, spawn, spawnSync } from 'node:child_process'
import dgram from 'node:dgram'
import { lookup } from 'node:dns/promises'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { buildSync } from 'esbuild'
import { chromium } from 'playwright'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { hearAsAdmin } from './src/serve/backend'
import {
  answers,
  browserArgs,
  browserEnv,
  differing,
  draw,
  findBrowsers,
  findRenderer,
  launch,
  NoSandbox,
  OutOfTime,
  type PageToDraw,
  removeFolder,
  sandboxArgs,
  startOffline,
  sweepProfiles,
  WallsDown,
  whyNotStarted,
  withoutFolders,
} from './src/serve/offline'
import { OSASCRIPT, WebKit } from './src/serve/webkit'
import { stepOf } from './src/serve/windows-pictures'

/** What stands in for `rm`, for a test. */
const refusing = vi.hoisted(() => ({ rm: null as typeof import('node:fs/promises').rm | null }))
vi.mock('node:fs/promises', async (real) => {
  const fs = await real<typeof import('node:fs/promises')>()
  return { ...fs, rm: (...asked: Parameters<typeof fs.rm>) => (refusing.rm ?? fs.rm)(...asked) }
})

// Every other test runs with pictures turned off; these are about them
const renderer = findRenderer({ ...process.env, IT_OFFLINE_PICTURES: undefined })
const can = 'browser' in renderer
if (!can) console.log(`  skip  pages drawn for real: ${renderer.why}`)
/** Whether the browser is to run in bubblewrap, as on Linux, and why it does not there, where its own sandbox cannot be set up inside. Any other way of not starting fails here, with its reason. */
const sandboxed = can && Boolean(renderer.bwrap)
const refused = sandboxed
  ? await launch(renderer).then(
      async (b) => {
        await b.end()
        return null
      },
      (err: unknown) => {
        if (err instanceof NoSandbox) return err
        throw err
      },
    )
  : null
if (refused) console.log(`  note  pages are drawn without bubblewrap here: ${refused.message}`)
/** What pages are drawn with here for real, as the service comes to it. */
const using = can && renderer.browser !== OSASCRIPT ? (refused ? { browser: renderer.browser } : renderer) : null

/**
 * A sandbox, as a program in its place, that writes what it is given, byte for byte, as it ends,
 * as bubblewrap or a browser in it does. A script of the shell's, so only where one can be run as
 * a program: not on Windows, where the browser runs in no sandbox but its own anyway.
 */
const scripts = process.platform !== 'win32'
if (!scripts) console.log('  skip  a stand-in for bubblewrap that ends at once: a script is no program on Windows')
const saying = (told: string, code: number) => {
  const at = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'bwrap')
  writeFileSync(`${at}.told`, told)
  writeFileSync(at, `#!/bin/sh\ncat "$0.told" >&2\nexit ${code}\n`)
  chmodSync(at, 0o700)
  return at
}
/** What Chrome says as it ends where it cannot set up its own sandbox, as it does inside bubblewrap confined by AppArmor. */
const CHROME_NO_SANDBOX =
  "[2:2:1213/073057.507636:FATAL:sandbox/linux/suid/client/setuid_sandbox_host.cc:172] The SUID sandbox helper binary was found, but is not configured correctly. Rather than run without sandboxing I'm aborting now."

/**
 * A server on this machine that notes every request and every connection that reaches it, at its
 * IPv4 address and, where the machine has one, at its IPv6 address; and a port that notes every
 * datagram, as WebRTC and WebTransport send them.
 */
let reached: string[] = []
let away = ''
let awaySix = ''
let datagrams = 0
const servers: http.Server[] = []
let udp: dgram.Socket
beforeAll(async () => {
  for (const host of ['127.0.0.1', '::1']) {
    const server = http.createServer((req, res) => {
      reached.push(req.url ?? '')
      res.writeHead(200, { 'access-control-allow-origin': '*' }).end('reached')
    })
    server.on('connection', () => reached.push(`a connection to ${host}`))
    server.on('upgrade', (req, socket) => {
      reached.push(`a socket ${req.url}`)
      socket.destroy()
    })
    const listening = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(0, host, () => resolve(true))
    })
    if (!listening) continue
    servers.push(server)
    const port = (server.address() as AddressInfo).port
    if (host === '127.0.0.1') away = `http://127.0.0.1:${port}`
    else awaySix = `http://[::1]:${port}`
  }
  udp = dgram.createSocket('udp4')
  udp.on('message', () => {
    datagrams += 1
  })
  await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', resolve))
})
afterAll(async () => {
  udp.close()
  for (const server of servers) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

/** The page's files, as the content service keeps them, and those of them that a page has asked for. */
let given: string[] = []
const filesOf =
  (files: Record<string, string>) =>
  async (file: string): Promise<Uint8Array | null> => {
    given.push(file)
    return file in files ? new TextEncoder().encode(files[file]) : null
  }

/** The size of a picture, and the colour at points of it, as a browser decodes it. */
async function colours(picture: Buffer, points: [number, number][], browser: Awaited<ReturnType<typeof launch>>): Promise<number[][]> {
  // In a context of its own of the browser that drew it, with nothing of the page in it
  const context = (await browser.send('Target.createBrowserContext')).browserContextId as string
  try {
    const targetId = (await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: context })).targetId as string
    const session = (await browser.send('Target.attachToTarget', { targetId, flatten: true })).sessionId as string
    const decode = async (data: string, points: [number, number][]) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/*;base64,${data}`)).blob())
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const to = canvas.getContext('2d')!
      to.drawImage(bitmap, 0, 0)
      return [[bitmap.width, bitmap.height], ...points.map(([x, y]) => [...to.getImageData(x, y, 1, 1).data.slice(0, 3)])]
    }
    const said = await browser.send(
      'Runtime.evaluate',
      { expression: `(${decode})(${JSON.stringify(picture.toString('base64'))}, ${JSON.stringify(points)})`, awaitPromise: true, returnByValue: true },
      session,
    )
    return (said.result as { value: number[][] }).value
  } finally {
    await browser.send('Target.disposeBrowserContext', { browserContextId: context }).catch(() => {})
  }
}
const near = (got: number[] | undefined, want: number[]) => got?.every((v, i) => Math.abs(v - want[i]!) <= 24) === true

describe('what draws pictures on this machine', () => {
  test('is a browser installed where a system puts it, in bubblewrap on Linux, and none where it is turned off', () => {
    expect(findRenderer({ IT_OFFLINE_PICTURES: '0' })).toEqual({ why: 'turned_off' })
    expect(findRenderer({ IT_OFFLINE_PICTURES: '0' }, 'win32')).toEqual({ why: 'turned_off' })
    expect(findRenderer({}, 'freebsd', () => true)).toEqual({ why: 'not_this_system' })
    expect(findRenderer({ IT_OFFLINE_BROWSER: '/nowhere/chrome' })).toEqual({ why: 'no_browser' })
  })

  test('on Windows is Chrome, else Edge, else Chromium, installed for the whole computer or for one person', () => {
    const env = {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      ProgramW6432: 'C:\\Program Files',
      LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local',
    }
    const only = (...there: string[]) => findRenderer(env, 'win32', (at) => there.includes(at))
    expect(only()).toEqual({ why: 'no_browser' })
    const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    const chromeOfOne = 'C:\\Users\\ada\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'
    const chromium = 'C:\\Users\\ada\\AppData\\Local\\Chromium\\Application\\chrome.exe'
    expect(only(edge)).toEqual({ browser: edge })
    expect(only(edge, chromium, chromeOfOne)).toEqual({ browser: chromeOfOne })
    expect(only(edge, chrome, chromeOfOne)).toEqual({ browser: chrome })
    expect(only(chromium)).toEqual({ browser: chromium })
    // Where the system names none of its folders, they are where Windows puts them
    expect(findRenderer({}, 'win32', (at) => at === chrome)).toEqual({ browser: chrome })
    // The one It is told to use, where it is there
    expect(findRenderer({ ...env, IT_OFFLINE_BROWSER: 'D:\\chrome.exe' }, 'win32', (at) => at === 'D:\\chrome.exe' || at === chrome)).toEqual({
      browser: 'D:\\chrome.exe',
    })
    expect(findRenderer({ ...env, IT_OFFLINE_BROWSER: 'D:\\chrome.exe' }, 'win32', (at) => at === chrome)).toEqual({ why: 'no_browser' })
  })

  test('on macOS is Chrome, else Edge, else Chromium, else WebKit, in the Applications folder or the person’s own', () => {
    const only = (...there: string[]) => findRenderer({ HOME: '/Users/ada' }, 'darwin', (at) => there.includes(at))
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    const chromeOfOne = '/Users/ada/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    const edge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    const chromium = '/Applications/Chromium.app/Contents/MacOS/Chromium'
    const webkit = '/usr/bin/osascript'
    expect(only()).toEqual({ why: 'no_browser' })
    // The system's own WebKit where there is no such browser
    expect(only(webkit)).toEqual({ browser: webkit })
    expect(only(webkit, chromium)).toEqual({ browser: chromium })
    expect(only(edge, chromium)).toEqual({ browser: edge })
    expect(only(edge, chromeOfOne)).toEqual({ browser: chromeOfOne })
    expect(only(chromeOfOne, chrome)).toEqual({ browser: chrome })
    expect(only(chromium)).toEqual({ browser: chromium })
  })

  test('starts it with no window, no sound, a profile of its own, no port, and every wall, and never without its own sandbox', () => {
    const args = browserArgs('/somewhere/profile')
    for (const said of [
      '--headless=new',
      '--mute-audio',
      '--user-data-dir=/somewhere/profile',
      '--remote-debugging-pipe',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--proxy-bypass-list=<-loopback>',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-quic',
    ])
      expect(args).toContain(said)
    expect(args.find((a) => a.startsWith('--proxy-server='))).toMatch(/^--proxy-server=http:\/\/[a-z]+\.invalid:\d+$/)
    expect(args.filter((a) => /^--(no-sandbox|disable-setuid-sandbox|remote-debugging-port|disable-web-security|single-process|no-zygote)/.test(a))).toEqual([])
  })

  test('gives it nothing of the person’s environment, and its own folder for what it throws away', () => {
    const env = { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\ada', OPENAI_API_KEY: 'sk-x', Path: 'C:\\Users\\ada\\bin', TEMP: 'C:\\Users\\ada\\Temp' }
    expect(browserEnv('C:\\t\\p', 'win32', env)).toEqual({
      SystemRoot: 'C:\\Windows',
      PATH: 'C:\\Windows\\System32;C:\\Windows',
      TEMP: 'C:\\t\\p',
      TMP: 'C:\\t\\p',
    })
    expect(browserEnv('/t/p', 'darwin', { HOME: '/Users/ada', OPENAI_API_KEY: 'sk-x' })).toEqual({
      HOME: '/t/p',
      TMPDIR: '/t/p',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      LANG: 'en_US.UTF-8',
    })
  })

  test('takes away the profiles a service that is gone left, and only those', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-offline-'))
    // The last is this service's own, of a browser that has ended
    for (const name of ['it-pictures-111-a', 'it-pictures-222-b', 'it-pictures-x-c', 'other-333-d', `it-pictures-${process.pid}-e`])
      mkdirSync(path.join(folder, name))
    await sweepProfiles(folder, (pid) => pid === 222)
    expect(readdirSync(folder).sort()).toEqual(['it-pictures-222-b', 'it-pictures-x-c', 'other-333-d'])
    rmSync(folder, { recursive: true, force: true })
  })

  test('takes away a profile once what still has a file of it open has let go, as a browser that is ending does for a moment on Windows', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-offline-'))
    writeFileSync(path.join(folder, 'held'), 'x')
    // `rm` as the standalone program has it, which passes over `maxRetries`: refused at once, for as long as the file is
    // held; and once gone it is written to once more, by a process that is ending
    const held = Date.now() + 700
    let written = false
    const { rm } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    refusing.rm = async (at, how) => {
      if (Date.now() < held) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      await rm(at, how)
      if (written) return
      written = true
      setTimeout(() => mkdirSync(folder), 50)
    }
    try {
      await removeFolder(folder)
      expect(existsSync(folder)).toBe(false)
    } finally {
      refusing.rm = null
    }
  })

  test('runs it with every namespace its own, ended with the service, the system read only, and nothing of the person’s', () => {
    const args = sandboxArgs('/opt/google/chrome/chrome')
    for (const said of ['--unshare-all', '--die-with-parent', '--new-session', '--clearenv']) expect(args).toContain(said)
    expect(args).not.toContain('--share-net')
    // Nothing is bound that can be written to, and no home but an empty one
    expect(args.filter((a) => a === '--bind' || a === '--bind-try')).toEqual([])
    expect(args.join(' ')).toContain('--setenv HOME /tmp')
    expect(args.join(' ')).toContain('--ro-bind /opt/google/chrome /opt/google/chrome')
  })

  test.skipIf(!sandboxed || !existsSync('/usr/bin/python3'))(
    'gives what runs in it no network at all: not this machine’s, not the internet’s, and no names',
    () => {
      const probe = `
import socket
for host, port in [('127.0.0.1', ${Number(new URL(away).port)}), ('1.1.1.1', 443)]:
    try:
        socket.create_connection((host, port), timeout=2).close(); print('reached', host)
    except OSError: print('refused', host)
try:
    socket.getaddrinfo('example.com', 443); print('named')
except OSError: print('unnamed')
`
      const ran = spawnSync((renderer as { bwrap: string }).bwrap, [...sandboxArgs('/usr/bin/python3'), '--', '/usr/bin/python3', '-c', probe], {
        encoding: 'utf8',
        timeout: 20_000,
      })
      expect(ran.stdout.trim().split('\n')).toEqual(['refused 127.0.0.1', 'refused 1.1.1.1', 'unnamed'])
      expect(reached).toEqual([])
    },
  )
})

describe('what is not there to draw with', () => {
  test.each(['no_browser', 'turned_off'])('is said to the backend, until it has heard, and then nothing more is asked (%s)', async (why) => {
    const asked: string[] = []
    const lines: string[] = []
    const offline = startOffline({
      read: async () => null,
      ask: async (name, args) => {
        asked.push(`${name} ${args.draws}`)
        if (asked.length === 1) throw new Error('the backend is not up yet')
        return null
      },
      say: (line) => lines.push(line),
      renderer: { why },
      every: 50,
    })
    await new Promise((resolve) => setTimeout(resolve, 600))
    await offline.stop()
    expect(asked).toEqual(['pictures:_offlineDraws false', 'pictures:_offlineDraws false'])
    expect(lines).toEqual(why === 'turned_off' ? [] : ['pictures: not drawn on this machine (no_browser)'])
  })

  test('a backend that no connection may be opened to by this Node is said to be one that cannot be heard, and nothing is thrown', () => {
    const before = { NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY, HTTP_PROXY: process.env.HTTP_PROXY }
    Object.assign(process.env, { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://127.0.0.1:9' })
    const refused = vi.fn()
    try {
      const stop = hearAsAdmin({ api: 'http://127.0.0.1:9', adminKey: 'none' }, 'pictures:_offlineChanged', () => {}, refused)
      expect(refused).toHaveBeenCalledTimes(1)
      stop()
    } finally {
      for (const [name, was] of Object.entries(before))
        if (was === undefined) delete process.env[name]
        else process.env[name] = was
    }
  })

  /** A file that is no program: there, and not to be run. */
  const notAProgram = () => {
    const at = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'not-a-program')
    writeFileSync(at, 'nothing to run')
    chmodSync(at, 0o600)
    return at
  }
  type Made = [string, () => { bwrap: string; browser: string }]
  const unrunnable: Made[] = [
    ['a sandbox that cannot be run', () => ({ bwrap: notAProgram(), browser: '/opt/google/chrome/chrome' })],
    ['a sandbox that is not there', () => ({ bwrap: '/nowhere/bwrap', browser: '/opt/google/chrome/chrome' })],
  ]
  if (existsSync('/usr/bin/bwrap'))
    unrunnable.push(['a browser that cannot be run in the sandbox', () => ({ bwrap: '/usr/bin/bwrap', browser: notAProgram() })])
  test.each(unrunnable)(
    '%s is said where the browser is started, and nothing else is ended by it',
    async (_, made) => {
      const thrown: unknown[] = []
      const hear = (err: unknown) => thrown.push(err)
      process.on('uncaughtException', hear)
      try {
        await expect(launch(made())).rejects.toThrow('browser did not start')
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(thrown).toEqual([])
      } finally {
        process.off('uncaughtException', hear)
      }
    },
    30_000,
  )

  test('goes through every page there is in turn, at once while there are more, and waits only once it has come to them all', async () => {
    // Three pages of the backend's every page, then nothing: pages are not read here, so each fails at once, which is all this needs
    const pages = [['a', 'b'], ['c'], []]
    const asked: { at: number; cursor: unknown; skip: string[] }[] = []
    const began = Date.now()
    const offline = startOffline({
      read: async () => null,
      ask: async (name, args) => {
        if (name !== 'pictures:_offlineWanted') return { kept: false }
        asked.push({ at: Date.now() - began, cursor: args.cursor, skip: args.skip as string[] })
        const n = asked.length - 1
        const ids = pages[n] ?? []
        return { wanted: ids.map((id) => ({ artifactId: id, version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' })), cursor: n < 2 ? `after-${n}` : null }
      },
      say: () => {},
      renderer: { bwrap: notAProgram(), browser: '/opt/google/chrome/chrome' },
      every: 60_000,
    })
    try {
      // The first look comes within ten seconds, and the rest at once after it, however long the wait between looks once all is done
      for (let waited = 0; waited < 15_000 && asked.length < 3; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
      await new Promise((resolve) => setTimeout(resolve, 1500))
    } finally {
      await offline.stop()
    }
    expect(asked.map((a) => a.cursor)).toEqual([null, 'after-0', 'after-1'])
    expect(asked.at(-1)!.at - asked[0]!.at).toBeLessThan(5000)
    // Every page has been tried, and none is asked for again while it waits
    expect(asked).toHaveLength(3)
  }, 30_000)

  test('a retry outside the short skip list waits its turn without keeping the worker busy', async () => {
    vi.useFakeTimers()
    let reads = 0
    let polls = 0
    const offline = startOffline({
      read: async () => {
        reads++
        return null
      },
      ask: async (name, args) => {
        if (name !== 'pictures:_offlineWanted') return null
        polls++
        const skip = new Set(args.skip as string[])
        const wanted = Array.from({ length: 501 }, (_, id) => ({ artifactId: String(id), version: 1, revision: 0 })).filter(
          (w) => !skip.has(`${w.artifactId}:1:0`),
        )
        return { wanted, cursor: null }
      },
      say: () => {},
      renderer: { bwrap: 'unused', browser: 'unused' },
      every: 30_000,
    })
    try {
      await vi.advanceTimersByTimeAsync(11_000)
      expect(reads).toBe(501)
      expect(polls).toBe(2)
      await vi.advanceTimersByTimeAsync(61_000)
      expect(reads).toBe(1002)
    } finally {
      await offline.stop()
      vi.useRealTimers()
    }
  })

  test('a page not drawn for a reason of the moment is passed over for a while, and then tried again, while the others go on', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    const skips: string[][] = []
    const reads: string[] = []
    const offline = startOffline({
      // Not read now, as a page too slow to read is not: a reason of the page's own, of the moment
      read: async (prefix) => {
        reads.push(prefix)
        return null
      },
      ask: async (name, args) => {
        if (name !== 'pictures:_offlineWanted') return { kept: false }
        const skip = args.skip as string[]
        skips.push(skip)
        // `x` always wants a picture, and `y` once
        const wanted = ['x', ...(skips.length === 2 ? ['y'] : [])].filter((id) => !skip.includes(`${id}:1:0`))
        return { wanted: wanted.map((id) => ({ artifactId: id, version: 1, revision: 0, prefix: `u/a/${id}/1/`, state: '{}' })), cursor: null }
      },
      say: () => {},
      renderer: { bwrap: 'unused', browser: 'unused' },
      every: 100,
    })
    try {
      for (let waited = 0; waited < 15_000 && skips.length < 4; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
      // Tried once and failed: passed over meanwhile, and `y` is tried all the same
      expect(skips[1]).toEqual(['x:1:0'])
      expect(reads).toEqual(['u/a/x/1/', 'u/a/y/1/'])
      // A minute on, it is tried again
      vi.setSystemTime(Date.now() + 61_000)
      const before = skips.length
      for (let waited = 0; waited < 5000 && reads.length < 3; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
      expect(skips.slice(before).some((skip) => !skip.includes('x:1:0'))).toBe(true)
      expect(reads.slice(2)).toContain('u/a/x/1/')
    } finally {
      await offline.stop()
      vi.useRealTimers()
    }
  }, 30_000)

  test('a browser that does not start is started again only after a while, longer each time, and no page is held to blame', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    const lines: string[] = []
    const thrown: unknown[] = []
    const hear = (err: unknown) => thrown.push(err)
    process.on('uncaughtException', hear)
    const skips: string[][] = []
    const offline = startOffline({
      read: async () => new TextEncoder().encode('<h1>Words</h1>'),
      ask: async (name, args) => {
        if (name !== 'pictures:_offlineWanted') return { kept: false }
        skips.push(args.skip as string[])
        return { wanted: ['a', 'b', 'c'].map((id) => ({ artifactId: id, version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' })), cursor: null }
      },
      say: (line) => lines.push(line),
      renderer: { bwrap: notAProgram(), browser: '/opt/google/chrome/chrome' },
      every: 100,
    })
    // Why, where the system says it, is in the system's own words
    const startsSaid = () => lines.filter((l) => l.startsWith('pictures: browser did not start')).map((l) => l.replace(/ start: .* \(tried/, ' start (tried'))
    const wait = async (until: () => boolean) => {
      for (let waited = 0; waited < 10_000 && !until(); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
    }
    try {
      await wait(() => startsSaid().length >= 1)
      // Many looks' worth of waiting: nothing is asked for, and no browser started, meanwhile
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect(startsSaid()).toEqual(['pictures: browser did not start (tried again in 1 min)'])
      expect(skips).toEqual([[]])
      // A minute on, one is started again, for the same page, which was not passed over, and the next wait is longer
      vi.setSystemTime(Date.now() + 61_000)
      await wait(() => startsSaid().length >= 2)
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(startsSaid()).toEqual(['pictures: browser did not start (tried again in 1 min)', 'pictures: browser did not start (tried again in 5 min)'])
      expect(skips).toEqual([[], []])
      expect(lines.filter((l) => l.startsWith('pictures: drew a page'))).toEqual([])
    } finally {
      await offline.stop()
      vi.useRealTimers()
      process.off('uncaughtException', hear)
    }
    expect(thrown).toEqual([])
  }, 30_000)
})

/** A PNG one point high, RGB, with its filter byte. */
function pngOf(points: number[][]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'ascii')
    data.copy(out, 8)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(points.length, 0)
  head.writeUInt32BE(1, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.from([0, ...points.flat()]))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

describe('the pages the service is told of as they change', () => {
  /**
   * The service by a pretended clock, with a pretended browser in which `blank` shows nothing, and a
   * backend that has pages, gives those that lack a picture two at a look, and tells of each that
   * changes, unless it is one that `tells` of none, as an earlier It's.
   */
  const serve = ({ tells = true, blank = '', library = [] as string[], fails = [] as number[], slow = 0 } = {}) => {
    vi.useFakeTimers()
    const pages = new Map<string, { version: number; revision: number; has: string }>()
    const notes = new Map<string, { artifactId: string; at: number; version: number }>()
    const asked: string[] = []
    const drawn: { id: string; at: number }[] = []
    let told: ((answer: unknown) => void) | null = null
    let refused: () => void = () => {}
    let answers = true
    let last = 0
    let now = ''
    const began = performance.now()
    const at = () => Math.round((performance.now() - began) / 100) / 10
    const of = (id: string) => {
      if (!pages.has(id)) pages.set(id, { version: 1, revision: 0, has: '' })
      return pages.get(id)!
    }
    for (const id of library) of(id)
    const lacks = ([, p]: [string, { version: number; revision: number; has: string }]) => p.has !== `${p.version}:${p.revision}`
    const give = (id: string) => ({ artifactId: id, version: of(id).version, revision: of(id).revision, prefix: `${id}/`, state: '{}' })
    const tell = () => told?.([...notes.values()].reverse())
    const note = (id: string, version: number) => {
      const before = notes.get(id)
      if (before && (version === 0 || before.version === version)) return
      notes.delete(id)
      notes.set(id, { artifactId: id, at: ++last, version })
      tell()
    }
    // One point of a colour, and a hundred of another
    const twoColours = pngOf([[0, 0, 0], ...Array.from({ length: 100 }, () => [255, 255, 255])])
    const open = {
      wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      show: async () => {},
      glance: async () => (now === blank ? Buffer.alloc(0) : twoColours),
      shoot: async () => Buffer.alloc(9),
      close: async () => {},
    }
    const browser = Object.assign(Object.create(WebKit.prototype), {
      end: async () => {},
      open: async (page: PageToDraw) => {
        await open.wait(slow)
        // It has come to rest, and says so, as a page does
        page.heard?.(false)
        return open
      },
    }) as WebKit
    const starts = vi.spyOn(WebKit, 'start').mockImplementation(async () => {
      if (fails.includes(starts.mock.calls.length)) throw new Error('browser did not start')
      return browser
    })
    const offline = startOffline({
      read: async (prefix, file) => {
        if (file === 'index.html') {
          now = prefix.slice(0, -1)
          drawn.push({ id: now, at: at() })
        }
        return new TextEncoder().encode('<h1>Words</h1>')
      },
      ask: async (name, args) => {
        if (name === 'pictures:_keepOffline') {
          const p = of(args.artifactId as string)
          p.has = `${args.version}:${args.revision}`
          return { kept: true, late: lacks(['', p]) }
        }
        if (name !== 'pictures:_offlineTake' && name !== 'pictures:_offlineWanted') return null
        asked.push(name.slice('pictures:_offline'.length))
        if (!answers) throw new Error('the backend is away')
        if (name === 'pictures:_offlineTake') {
          for (const id of args.artifactIds as string[]) notes.delete(id)
          tell()
          return { wanted: (args.artifactIds as string[]).filter((id) => lacks([id, of(id)])).map(give) }
        }
        const from = Number(args.cursor ?? 0)
        const skip = args.skip as string[]
        const wanted = [...pages]
          .slice(from, from + 2)
          .filter(lacks)
          .map(([id]) => give(id))
          .filter((w) => !skip.includes(`${w.artifactId}:${w.version}:${w.revision}`))
        return { wanted, cursor: from + 2 < pages.size ? String(from + 2) : null }
      },
      hear: (name, hears, refuses) => {
        expect(name).toBe('pictures:_offlineChanged')
        refused = refuses
        if (tells) told = hears
        tell()
        return () => {
          told = null
        }
      },
      say: () => {},
      renderer: { browser: OSASCRIPT },
    })
    return {
      asked,
      drawn,
      starts: () => starts.mock.calls.length,
      times: (id: string) => drawn.filter((d) => d.id === id).length,
      looks: () => asked.filter((a) => a === 'Wanted').length,
      at,
      lacking: () => [...pages].filter(lacks).map(([id]) => id),
      publish(id: string) {
        const p = pages.get(id)
        if (p) p.version += 1
        note(id, of(id).version)
      },
      change(id: string, quietly = false) {
        of(id).revision += 1
        if (!quietly) note(id, 0)
      },
      /** Its picture goes, as that of a page taken back to a version it was at before. */
      takeBack(id: string) {
        of(id).has = ''
        note(id, of(id).version)
      },
      refuse: () => refused(),
      answers: (does: boolean) => {
        answers = does
      },
      deaf(is: boolean, hears = told) {
        const before = told
        told = is ? null : hears
        tell()
        return before!
      },
      pass: (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000),
      async over() {
        const ended = offline.stop()
        await vi.advanceTimersByTimeAsync(60_000)
        await ended
        starts.mockRestore()
        vi.useRealTimers()
      },
    }
  }
  type Served = ReturnType<typeof serve>
  /** The same done to a service that is told and to one that is told of nothing. */
  const both = async <T>(with_: Parameters<typeof serve>[0], run: (s: Served) => Promise<T>): Promise<{ told: T; not: T }> => {
    const out: T[] = []
    for (const tells of [true, false]) {
      const s = serve({ ...with_, tells })
      try {
        out.push(await run(s))
      } finally {
        await s.over()
      }
    }
    return { told: out[0]!, not: out[1]! }
  }

  test('are drawn at once, and every page is looked through only every five minutes while nothing waits', async () => {
    const s = serve({ library: ['one', 'two', 'three'] })
    try {
      await s.pass(60)
      expect(s.lacking()).toEqual([])
      const looks = s.looks()
      await s.pass(120)
      expect(s.looks()).toBe(looks)
      const at = s.at()
      s.publish('new')
      await s.pass(20)
      s.publish('one')
      await s.pass(60)
      expect(s.drawn.slice(3).map((d) => d.id)).toEqual(['new', 'one'])
      expect(s.drawn[3]!.at - at).toBeLessThan(0.5)
      expect(s.looks()).toBe(looks)
      // One it is not told of is found all the same, a few minutes later
      s.change('two', true)
      await s.pass(330)
      expect(s.lacking()).toEqual([])
    } finally {
      await s.over()
    }
  })

  test('are drawn as they are once an agent sets something in what it has just published, no later than where it is not told', async () => {
    const waited = (after: number) => async (s: Served) => {
      const waits: number[] = []
      for (let n = 0; n < 12; n++) {
        await s.pass(80 + n * 2.7)
        const at = s.at()
        s.publish(`page ${n}`)
        await s.pass(after)
        s.change(`page ${n}`)
        while (s.lacking().length > 0) await s.pass(1)
        waits.push(s.at() - at)
      }
      return { median: waits.sort((a, b) => a - b)[6]!, most: waits.at(-1)!, times: s.drawn.length / 12 }
    }
    for (const after of [1, 3, 8]) {
      const { told, not } = await both({}, waited(after))
      expect(told.median).toBeLessThanOrEqual(not.median)
      expect(told.most).toBeLessThanOrEqual(not.most)
      expect(told.times).toBeLessThanOrEqual(2)
    }
  }, 30_000)

  test.each([5, 20, 50])(
    'and keep changing, every %d seconds, are drawn no more often than where it is not told, and no more browsers are started',
    async (every) => {
      const { told, not } = await both({}, async (s) => {
        for (let passed = 0; passed < 3600; passed += every) {
          s.change('busy')
          await s.pass(every)
        }
        return { times: s.times('busy'), starts: s.starts() }
      })
      // As often as not, give or take where in the half minute the first change fell
      expect(told.times).toBeLessThanOrEqual(not.times * 1.05 + 1)
      expect(told.starts).toBeLessThanOrEqual(not.starts * 1.05 + 1)
    },
    30_000,
  )

  test('are drawn at once as they are published also beside pages that keep it drawing at each look', async () => {
    const s = serve()
    try {
      const waits: number[] = []
      for (let n = 1; n <= 240; n++) {
        s.change(`live ${n % 4}`)
        if (n % 24 === 0) {
          const at = s.at()
          s.publish(`new ${n}`)
          await s.pass(10)
          waits.push((s.drawn.find((d) => d.id === `new ${n}`)?.at ?? Number.POSITIVE_INFINITY) - at)
        } else await s.pass(10)
      }
      // One that comes as another is drawn waits for that
      expect(waits.filter((wait) => wait < 6)).toHaveLength(10)
    } finally {
      await s.over()
    }
  }, 30_000)

  test('and are worked in now and then, for a short while, are drawn no more often than where it is not told', async () => {
    const { told, not } = await both({}, async (s) => {
      for (let hour = 0; hour < 12; hour++) {
        for (let n = 0; n < 5; n++) {
          s.change('worked in')
          await s.pass(5)
        }
        await s.pass(600 - 25 + hour * 1.3)
        expect(s.lacking()).toEqual([])
      }
      return s.times('worked in')
    })
    expect(told).toBeLessThanOrEqual(not * 1.1)
  }, 30_000)

  test('and are published faster than they are drawn keep to their pace, and it does not draw without an end', async () => {
    const { told, not } = await both({ slow: 4000 }, async (s) => {
      for (let n = 0; n < 180; n++) {
        for (const id of ['a', 'b', 'c']) s.publish(id)
        await s.pass(10)
      }
      return s.drawn.length
    })
    expect(told).toBeLessThanOrEqual(not * 1.1)
  }, 30_000)

  test('and show nothing have no more browsers started for them', async () => {
    const { told, not } = await both({ blank: 'blank' }, async (s) => {
      for (let passed = 0; passed < 1800; passed += 10) {
        s.change('blank')
        await s.pass(10)
      }
      return { times: s.times('blank'), starts: s.starts() }
    })
    expect(told.starts).toBeLessThanOrEqual(not.starts * 1.1)
    expect(told.times).toBeLessThanOrEqual(not.times)
  }, 30_000)

  test('share a browser where many are published in a row', async () => {
    const { told, not } = await both({}, async (s) => {
      await s.pass(60)
      for (let n = 0; n < 30; n++) {
        s.publish(`page ${n}`)
        await s.pass(10)
      }
      await s.pass(60)
      expect(s.lacking()).toEqual([])
      return s.starts()
    })
    // A turn begins sooner where it waited for something, so that one or two more fit in: not one for each of the thirty
    expect(told).toBeLessThanOrEqual(not + 2)
  }, 30_000)

  test('keep no other page waiting that a look has yet to come to', async () => {
    const s = serve({ library: Array.from({ length: 40 }, (_, n) => `page ${n}`) })
    try {
      for (let passed = 0; passed < 600 && s.lacking().some((id) => id.startsWith('page')); passed += 3) {
        for (const id of ['a', 'b', 'c', 'd', 'e']) s.change(id)
        await s.pass(3)
      }
      expect(s.lacking().filter((id) => id.startsWith('page'))).toEqual([])
    } finally {
      await s.over()
    }
  }, 30_000)

  test('are none of them forgotten for minutes where a browser does not start midway', async () => {
    // The first draws forty pages and is ended, and the next does not start
    const s = serve({ library: Array.from({ length: 60 }, (_, n) => `page ${n}`), fails: [2] })
    try {
      await s.pass(240)
      expect(s.starts()).toBeGreaterThan(2)
      expect(s.lacking()).toEqual([])
    } finally {
      await s.over()
    }
  }, 30_000)

  test('are looked for as ever where no answer comes, where it hears nothing for a while, and where the backend is an earlier It’s', async () => {
    const s = serve({ library: ['one', 'two'] })
    try {
      await s.pass(60)
      // Asked for by name, and not answered: the look goes on every half a minute, and finds it
      s.answers(false)
      s.publish('one')
      await s.pass(20)
      expect(s.asked.at(-1)).toBe('Take')
      const asked = s.asked.length
      await s.pass(20)
      // Not over and over
      expect(s.asked.length).toBeLessThanOrEqual(asked + 1)
      s.answers(true)
      await s.pass(70)
      expect(s.lacking()).toEqual([])
      // Told of nothing for a while, and then of what changed meanwhile
      await s.pass(60)
      const hears = s.deaf(true)
      s.change('two')
      await s.pass(20)
      expect(s.lacking()).toEqual(['two'])
      s.deaf(false, hears)
      await s.pass(40)
      expect(s.lacking()).toEqual([])
      // Of nothing any more
      s.refuse()
      const looks = s.looks()
      await s.pass(200)
      expect(s.looks()).toBeGreaterThan(looks + 4)
    } finally {
      await s.over()
    }
  })

  test('are drawn again also where that version and state of them was tried before, as one taken back to an earlier version is', async () => {
    const s = serve()
    try {
      s.publish('one')
      await s.pass(400)
      expect(s.times('one')).toBe(1)
      s.takeBack('one')
      await s.pass(10)
      expect([s.times('one'), s.lacking()]).toEqual([2, []])
    } finally {
      await s.over()
    }
  })
})

/** The standalone program runs under Bun, so where Bun is on this machine a browser is started and ended under it too. */
const bun = (process.env.PATH ?? '')
  .split(path.delimiter)
  .map((dir) => path.join(dir, 'bun'))
  .find((at) => existsSync(at))
if (!bun) console.log('  skip  a browser started and ended under Bun: there is no `bun` on the PATH of this machine')

describe('a browser that has ended', () => {
  test.runIf(scripts && bun)(
    'leaves alone the files the service opens after it, under Bun as well',
    () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'it-offline-'))
      // In the sandbox's place, what answers the first thing it is asked over the browser's two pipes, 3 and 4, and then ends: its walls cannot be tried, and it is refused
      const answers = path.join(dir, 'bwrap')
      writeFileSync(answers, `#!/bin/sh\nhead -c 1 <&3 >/dev/null\nprintf '{"id":1,"result":{}}\\0' >&4\nsleep 0.1\n`)
      chmodSync(answers, 0o700)
      const probe = path.join(dir, 'probe.ts')
      writeFileSync(
        probe,
        `import { closeSync, openSync, writeSync } from 'node:fs'
import { launch } from ${JSON.stringify(path.join(import.meta.dirname, 'src/serve/offline.ts'))}
const start = () => launch({ bwrap: ${JSON.stringify(answers)}, browser: 'unused' }).then(() => process.exit(1), () => {})
for (let i = 0; i < 3; i++) await start()
await new Promise((resolve) => setTimeout(resolve, 100))
// These are given the numbers that the ended browsers' pipes had
const files = Array.from({ length: 40 }, (_, i) => openSync(${JSON.stringify(path.join(dir, 'file-'))} + i, 'wx'))
// What is left of the browsers is let go of when memory is next collected
for (let i = 0; i < 10; i++) {
  Bun.gc(true)
  await new Promise((resolve) => setTimeout(resolve, 20))
}
const lost = files.flatMap((fd) => {
  try {
    writeSync(fd, 'x')
    closeSync(fd)
    return []
  } catch (err) {
    return [err.code]
  }
})
console.log(JSON.stringify({ opened: files.length, lost }))
process.exit(0)
`,
      )
      const ran = spawnSync(bun!, [probe], { encoding: 'utf8', timeout: 25_000 })
      expect([ran.stderr, ran.stdout.trim()]).toEqual(['', JSON.stringify({ opened: 40, lost: [] })])
    },
    30_000,
  )
})

describe('drawing that is stopped', () => {
  test.runIf(scripts)(
    'while its browser is starting ends that browser too, and draws nothing with it',
    async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'it-offline-'))
      // In the sandbox's place, what notes that it runs, comes up a moment later, and then answers whatever it is asked until it is ended
      const starting = path.join(dir, 'bwrap')
      writeFileSync(
        starting,
        `#!${process.execPath}
const fs = require('node:fs')
fs.writeFileSync(__filename + '.pid', String(process.pid))
let id = 0
setTimeout(() => {
  fs.createReadStream(null, { fd: 3 }).on('data', (asked) => {
    for (const byte of asked) if (byte === 0) fs.writeSync(4, JSON.stringify({ id: ++id, result: { data: '' } }) + '\\0')
  })
}, 300)
`,
      )
      chmodSync(starting, 0o700)
      const lines: string[] = []
      const offline = startOffline({
        read: async () => new TextEncoder().encode('<h1>Words</h1>'),
        ask: async () => ({ wanted: [{ artifactId: 'a', version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }], cursor: null }),
        say: (line) => lines.push(line),
        renderer: { bwrap: starting, browser: '/opt/google/chrome/chrome' },
        every: 20,
      })
      const noted = () => (existsSync(`${starting}.pid`) ? Number(readFileSync(`${starting}.pid`, 'utf8')) : 0)
      for (let waited = 0; waited < 10_000 && !noted(); waited += 10) await new Promise((resolve) => setTimeout(resolve, 10))
      await offline.stop()
      const pid = noted()
      expect(pid).toBeGreaterThan(0)
      try {
        expect(() => process.kill(pid, 0)).toThrow('ESRCH')
        expect(lines.filter((l) => l.startsWith('pictures: drew'))).toEqual([])
      } finally {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {}
      }
    },
    30_000,
  )
})

describe('a browser that refuses to run without its own sandbox', () => {
  /** Runs the service with this sandbox, a page always wanted, until it has said why or a while has passed, and then a while more. */
  const serve = async (made: { bwrap: string; browser: string }) => {
    const lines: string[] = []
    const asked: string[] = []
    const thrown: unknown[] = []
    const hear = (err: unknown) => thrown.push(err)
    process.on('uncaughtException', hear)
    const offline = startOffline({
      read: async () => new TextEncoder().encode('<h1>Words</h1>'),
      ask: async (name, args) => {
        asked.push(name === 'pictures:_offlineDraws' ? `${name} ${args.draws}` : name)
        if (name !== 'pictures:_offlineWanted') return { kept: true }
        return { wanted: [{ artifactId: `a${asked.length}`, version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }], cursor: null }
      },
      say: (line) => lines.push(line),
      renderer: made,
      every: 100,
    })
    try {
      for (let waited = 0; waited < 25_000 && !lines.some((l) => /tried again|drew a page/.test(l)); waited += 50)
        await new Promise((resolve) => setTimeout(resolve, 50))
      // Long enough for several more looks, had it gone on looking
      await new Promise((resolve) => setTimeout(resolve, 1000))
    } finally {
      await offline.stop()
      process.off('uncaughtException', hear)
    }
    return { lines, asked, thrown }
  }

  test('is told apart from any other way of not starting, by the line that says why, whatever the browser said around it', () => {
    const around = (line: string, end: string) => ['Failed to connect to the bus', line, 'open /sys/devices/system/cpu/online: No such file', ''].join(end)
    for (const end of ['\n', '\r\n']) {
      expect(whyNotStarted(around(CHROME_NO_SANDBOX, end))).toEqual({ line: CHROME_NO_SANDBOX, sandbox: true })
      expect(whyNotStarted(around('[0:0:FATAL:zygote_host_impl_linux.cc:128] No usable sandbox! Update your kernel', end))).toEqual({
        line: '[0:0:FATAL:zygote_host_impl_linux.cc:128] No usable sandbox! Update your kernel',
        sandbox: true,
      })
      expect(whyNotStarted(`bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted${end}`)).toEqual({
        line: 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted',
        sandbox: false,
      })
    }
    expect(whyNotStarted('')).toEqual({ line: '', sandbox: false })
  })

  test.runIf(scripts)(
    'is told apart where the browser is started, from what the process wrote as it ended, as where bubblewrap cannot make one, and any other way of not starting says why',
    async () => {
      const refusing = launch({
        bwrap: saying(`Failed to connect to the bus\n${CHROME_NO_SANDBOX}\nopen /sys/devices/system/cpu/online: No such file\n`, 134),
        browser: '/opt/google/chrome/chrome',
      })
      await expect(refusing).rejects.toBeInstanceOf(NoSandbox)
      await expect(refusing).rejects.toThrow(new Error(`browser did not start: ${CHROME_NO_SANDBOX}`))
      const broken = launch({ bwrap: saying('bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\n', 1), browser: '/opt/google/chrome/chrome' })
      // As where bubblewrap may make none: in either case it is run without bubblewrap
      await expect(broken).rejects.toBeInstanceOf(NoSandbox)
      await expect(broken).rejects.toThrow(new Error('browser did not start: bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted'))
      const other = launch({ bwrap: saying('[1:1:FATAL:profile.cc:1] No room\n', 1), browser: '/opt/google/chrome/chrome' })
      await expect(other).rejects.not.toBeInstanceOf(NoSandbox)
    },
    30_000,
  )

  test.runIf(scripts)(
    'is run without bubblewrap, and where it refuses there too that is said by the service, which tells the backend, and tries again later',
    async () => {
      const refuses = saying(`${CHROME_NO_SANDBOX}\n`, 134)
      const { lines, asked, thrown } = await serve({ bwrap: refuses, browser: refuses })
      expect(lines.filter((l) => l.includes('did not start'))).toEqual([`pictures: browser did not start: ${CHROME_NO_SANDBOX} (tried again in 1 min)`])
      expect(asked).toEqual(['pictures:_offlineDraws true', 'pictures:_offlineWanted', 'pictures:_offlineDraws false'])
      expect(thrown).toEqual([])
      // A folder that is named there is not written down
      const names = saying(`bwrap: execvp /home/ana maria/none here/chrome: No such file or directory\n`, 1)
      const said = (await serve({ bwrap: names, browser: names })).lines.filter((l) => l.includes('did not start'))
      expect(said).toEqual(['pictures: browser did not start: bwrap: execvp chrome: No such file or directory (tried again in 1 min)'])
    },
    30_000,
  )

  test.runIf(sandboxed && refused === null)('is not so here: what runs in the sandbox may make a sandbox of its own, as the browser does', () => {
    const ran = spawnSync(
      (renderer as { bwrap: string }).bwrap,
      [...sandboxArgs('/usr/bin/unshare'), '--', '/usr/bin/unshare', '--user', '--map-root-user', '--mount', '--pid', '--fork', '/usr/bin/true'],
      { encoding: 'utf8', timeout: 20_000 },
    )
    expect([ran.status, ran.stderr.trim()]).toEqual([0, ''])
  })

  test.runIf(refused !== null)(
    'is so here: the sandbox runs, but what runs in it may not make one of its own, and the service draws without it',
    async () => {
      const { bwrap } = renderer as { bwrap: string; browser: string }
      // The sandbox itself runs what it is given
      expect(spawnSync(bwrap, [...sandboxArgs('/usr/bin/true'), '--', '/usr/bin/true']).status).toBe(0)
      // And what runs in it is refused a sandbox of its own, with no browser in it at all
      const nested = spawnSync(
        bwrap,
        [...sandboxArgs('/usr/bin/unshare'), '--', '/usr/bin/unshare', '--user', '--map-root-user', '--mount', '--pid', '--fork', '/usr/bin/true'],
        { encoding: 'utf8', timeout: 20_000 },
      )
      expect(nested.status).not.toBe(0)
      expect(nested.stderr).toMatch(/Operation not permitted|Permission denied/)
      const { lines, asked, thrown } = await serve(renderer as { bwrap: string; browser: string })
      expect(lines.filter((l) => l.includes('is held by its own walls alone, as bubblewrap could not hold it'))).toHaveLength(1)
      expect(asked).toContain('pictures:_keepOffline')
      expect(thrown).toEqual([])
    },
    60_000,
  )
})

/** A program in a browser's place, or bubblewrap's, that is a script of the shell's. */
const program = (script: string) => {
  const at = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'chrome')
  writeFileSync(at, `#!/bin/sh\n${script}\n`)
  chmodSync(at, 0o700)
  return at
}

/**
 * How long a wall that does not stand is given here before the browser is refused, for a test that is about the refusal.
 * The service's own time for it is held by the test of a service that leaves its pages to a grid. No less than this, as a
 * browser may be asked again only after three seconds.
 */
const REFUSED = { seen: 5000 }
describe('the walls of a browser, tried each time it starts', () => {
  test.runIf(using).each([
    ['WebRTC offers an address of this machine', '--webrtc-ip-handling-policy=default', /WebRTC offered an address/],
    ['WebRTC offers none and sends all the same', '--webrtc-ip-handling-policy=default_public_interface_only', /WebRTC sent something/],
    ['what it asks for goes to no proxy', '--no-proxy-server', /a request was not sent to the proxy that is nowhere/],
  ])(
    'refuse it where %s, whatever it was told',
    async (_, told, why) => {
      const refusing = launch({ browser: using!.browser }, [told], undefined, undefined, REFUSED)
      await expect(refusing).rejects.toBeInstanceOf(WallsDown)
      await expect(refusing).rejects.toThrow(why)
    },
    60_000,
  )

  test.runIf(using)(
    'are given a moment to stand, as one may only a moment after a page is opened',
    async () => {
      // As Edge on Windows and macOS: the first two times it is asked, WebRTC offers an address
      let asked = 0
      const browser = await launch({ browser: using!.browser }, [], (begun) => {
        const send = begun.send.bind(begun)
        begun.send = async (method, params, session) => {
          const said = await send(method, params, session)
          return method === 'Runtime.evaluate' && ++asked < 3 ? { result: { value: true } } : said
        }
      })
      await browser.end()
      expect(asked).toBe(3)
    },
    30_000,
  )

  test.runIf(using)(
    'refuse it though WebRTC, having offered an address, says nothing for a while, as on a busy machine',
    async () => {
      let asked = 0
      const refusing = launch(
        { browser: using!.browser },
        ['--webrtc-ip-handling-policy=default'],
        (begun) => {
          const send = begun.send.bind(begun)
          // The second time it is asked, it is never set going, and so has nothing to say
          begun.send = (method, params, session) =>
            method === 'Runtime.evaluate' && ++asked === 2
              ? send(method, { ...params, expression: String(params?.expression).replace('pc.setLocalDescription()', '') }, session)
              : send(method, params, session)
        },
        undefined,
        // Time for it to be asked again once it has said nothing for three seconds, on a busy machine too
        { seen: 8000 },
      )
      await expect(refusing).rejects.toBeInstanceOf(WallsDown)
      expect(asked).toBeGreaterThan(2)
    },
    60_000,
  )

  /** What the browser is asked of WebRTC, set going so much later than it is asked to be, the first `times` times: as on a machine that is slow. */
  const late = (times: number, ms: number) => (begun: Awaited<ReturnType<typeof launch>>) => {
    const send = begun.send.bind(begun)
    let asked = 0
    begun.send = (method, params, session) =>
      method === 'Runtime.evaluate' && ++asked <= times
        ? send(
            method,
            { ...params, expression: String(params?.expression).replace('pc.setLocalDescription()', `setTimeout(() => pc.setLocalDescription(), ${ms})`) },
            session,
          )
        : send(method, params, session)
  }
  test.runIf(using)(
    'refuse it where WebRTC offers an address only after a while, as on a slow machine, and never take its silence for a wall',
    async () => {
      // This machine is on a network, whatever the one that runs this is on
      const has = vi
        .spyOn(os, 'networkInterfaces')
        .mockReturnValue({ net: [{ family: 'IPv4', internal: false, address: '192.0.2.7' } as os.NetworkInterfaceInfo] })
      try {
        await expect(launch({ browser: using!.browser }, ['--webrtc-ip-handling-policy=default'], late(1, 4000), undefined, { seen: 5000 })).rejects.toThrow(
          /WebRTC offered an address/,
        )
        // One that never says is not used either, though nothing was seen of it: it may be tried again when the machine is less busy
        const never = launch({ browser: using!.browser }, [], late(Number.POSITIVE_INFINITY, 60_000), undefined, { seen: 2000, most: 8000 })
        await expect(never).rejects.toBeInstanceOf(OutOfTime)
        await expect(never).rejects.toThrow('its walls could not be tried in time (webrtc)')
      } finally {
        has.mockRestore()
      }
    },
    90_000,
  )

  test.runIf(using)(
    'let one through that is sound and says so only after the time one has that was seen to offer an address, which is refused by then',
    async () => {
      const began = performance.now()
      let slow = 0
      const sound = launch(
        { browser: using!.browser },
        [],
        (begun) => {
          const send = begun.send.bind(begun)
          let asked = 0
          begun.send = async (method, params, session) => {
            if (method === 'Runtime.evaluate' && ++asked === 1) await new Promise((resolve) => setTimeout(resolve, 4000))
            return send(method, params, session)
          }
        },
        undefined,
        { slow: () => void slow++, seen: 2000 },
      )
      let came = 0
      const leaks = launch(
        { browser: using!.browser },
        ['--webrtc-ip-handling-policy=default'],
        (begun) => {
          const send = begun.send.bind(begun)
          begun.send = async (method, params, session) => {
            const said = await send(method, params, session)
            if (method === 'Runtime.evaluate') came ||= performance.now()
            return said
          }
        },
        undefined,
        { seen: 2000 },
      )
      await expect(leaks).rejects.toBeInstanceOf(WallsDown)
      // Counted from when its answer first came: long before the time is up that one has of which nothing was seen
      expect(performance.now() - came).toBeLessThan(20_000)
      await (await sound).end()
      expect([performance.now() - began > 4000, slow]).toEqual([true, 1])
    },
    90_000,
  )

  test.runIf(using)(
    'let one through that is sound and slow to say so',
    async () => {
      const browser = await launch({ browser: using!.browser }, [], late(1, 4000))
      await browser.end()
    },
    60_000,
  )

  test.runIf(using && sandboxed)(
    'are no reason to refuse it where there is no network to try them on',
    async () => {
      // The browser and what starts it in a network of their own, with nothing on it: as this machine with its network off
      const offline = program(`exec '${(renderer as { bwrap: string }).bwrap}' --dev-bind / / --unshare-net -- '${using!.browser}' "$@"`)
      const none = vi
        .spyOn(os, 'networkInterfaces')
        .mockReturnValue({ link: [{ family: 'IPv6', internal: false, address: 'fe80::1' } as os.NetworkInterfaceInfo] })
      const started = await launch({ browser: offline }).catch((err: unknown) => err)
      none.mockRestore()
      // Where a system lets nothing in bubblewrap make a sandbox of its own, this cannot be tried so
      if (refused) expect(started).toBeInstanceOf(NoSandbox)
      else await (started as Awaited<ReturnType<typeof launch>>).end()
    },
    30_000,
  )

  test.runIf(scripts)(
    'refuse one in which they cannot be tried',
    async () => {
      // It answers the first thing it is asked, and nothing after
      const mute = program(`head -c 1 <&3 >/dev/null\nprintf '{"id":1,"result":{}}\\0' >&4\nexec cat <&3 >/dev/null`)
      const began = performance.now()
      await expect(launch({ browser: mute }, [], undefined, undefined, { seen: 1000, most: 3000 })).rejects.toThrow(
        'its walls could not be tried in time (page)',
      )
      expect(performance.now() - began).toBeGreaterThan(2900)
    },
    60_000,
  )

  test.runIf(scripts)(
    'leave its pages to a grid as soon as they were not tried in time three times, though each time is long, and the browser is started as often as before',
    async () => {
      const told = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'asked')
      // As above, and says so in a file once it has been asked what it does not answer
      const mute = program(
        `head -c 1 <&3 >/dev/null\nprintf '{"id":1,"result":{}}\\0' >&4\nhead -c 60 <&3 >/dev/null\necho >> '${told}'\nexec cat <&3 >/dev/null`,
      )
      const asked = () => (existsSync(told) ? readFileSync(told, 'utf8').length : 0)
      const real = setTimeout
      const turn = () => new Promise((resolve) => real(resolve, 20))
      /** Whether the program that was started last has been told to end. */
      let ending = false
      const { kill } = ChildProcess.prototype
      const killed = vi.spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (this: ChildProcess, signal) {
        ending = true
        return kill.call(this, signal)
      })
      vi.useFakeTimers()
      const from = Date.now()
      const starts: number[] = []
      const lines: string[] = []
      const ends: number[] = []
      let grid = 0
      let starting = 0
      const offline = startOffline({
        read: async () => {
          starting++
          return new TextEncoder().encode('<h1>Words</h1>')
        },
        ask: async (name, args) => {
          if (name === 'pictures:_offlineDraws' && args.draws === false) grid ||= Date.now() - from
          return name === 'pictures:_offlineWanted'
            ? { wanted: [{ artifactId: 'a', version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }], cursor: null }
            : null
        },
        say: (line) => {
          lines.push(line)
          if (line.includes('tried again')) ends.push(Date.now() - from)
        },
        renderer: { browser: mute },
        every: 1000,
      })
      try {
        while (!grid && Date.now() - from < 600_000) {
          await vi.advanceTimersByTimeAsync(1000)
          await turn()
          // While the program itself ends, however long the machine takes over that, the clock goes no faster than a real one
          while (ending && ends.length < starts.length) {
            await vi.advanceTimersByTimeAsync(20)
            await turn()
          }
          // And it stands still while the program comes up
          if (starting > starts.length) {
            ending = false
            starts.push(Date.now() - from)
            for (let waited = 0; asked() < starts.length && waited < 1000; waited++) await turn()
          }
        }
        // As with fifteen seconds for each: the first try, then a minute after those, then two minutes after those, and fifteen seconds into the third it is said
        expect(starts).toHaveLength(3)
        expect(starts[1]! - starts[0]!).toBeLessThanOrEqual(80_000)
        expect(starts[2]! - starts[1]!).toBeLessThanOrEqual(140_000)
        expect(grid - starts[2]!).toBeLessThanOrEqual(20_000)
        // And these are the real times: a minute for one of which nothing was seen, and a quarter of one before that is said
        expect(grid - starts[2]!).toBeGreaterThanOrEqual(14_000)
        for (const n of [0, 1]) expect([n, Math.round((ends[n]! - starts[n]!) / 5000)]).toEqual([n, 12])
        expect(lines.filter((line) => line.includes('tried again'))).toEqual([
          'pictures: its walls could not be tried in time (page) (tried again in 1 min)',
          'pictures: its walls could not be tried in time (page) (tried again in 2 min)',
        ])
      } finally {
        vi.useRealTimers()
        await offline.stop()
        killed.mockRestore()
      }
    },
    90_000,
  )

  test.runIf(scripts && using)(
    'leave its pages to a grid where they do not stand, and the log says so',
    async () => {
      const lines: string[] = []
      const asked: string[] = []
      const offline = startOffline({
        read: async () => new TextEncoder().encode('<h1>Words</h1>'),
        ask: async (name, args) => {
          asked.push(name === 'pictures:_offlineDraws' ? `${name} ${args.draws}` : name)
          return name === 'pictures:_offlineWanted'
            ? { wanted: [{ artifactId: 'a', version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }], cursor: null }
            : { kept: true }
        },
        say: (line) => lines.push(line),
        renderer: { browser: program(`exec '${using!.browser}' "$@" --webrtc-ip-handling-policy=default`) },
        every: 100,
      })
      try {
        // As long as a slow machine may take: to start the browser, to try its walls, which one that does not stand always takes in full, and to end it
        await vi.waitFor(() => expect(asked).toContain('pictures:_offlineDraws false'), { timeout: 60_000, interval: 100 })
        await new Promise((resolve) => setTimeout(resolve, 500))
      } finally {
        await offline.stop()
      }
      expect(asked).toEqual(['pictures:_offlineDraws true', 'pictures:_offlineWanted', 'pictures:_offlineDraws false'])
      expect(lines.at(-1)).toBe(
        'pictures: Chrome was refused, as it could let a page reach the network here (WebRTC offered an address) (tried again in 1 min)',
      )
    },
    90_000,
  )
})

describe('drawing that is stopped', () => {
  test.runIf(scripts && using)(
    'while its browser is starting ends that browser too, and draws nothing with it',
    async () => {
      const noted = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'pid')
      const lines: string[] = []
      const offline = startOffline({
        read: async () => new TextEncoder().encode('<h1>Words</h1>'),
        ask: async (name) =>
          name === 'pictures:_offlineWanted'
            ? { wanted: [{ artifactId: 'a', version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }], cursor: null }
            : { kept: true },
        say: (line) => lines.push(line),
        // The browser itself, a moment late
        renderer: { browser: program(`echo $$ > '${noted}'\nsleep 0.5\nexec '${using!.browser}' "$@"`) },
        every: 20,
      })
      const pid = () => (existsSync(noted) ? Number(readFileSync(noted, 'utf8')) : 0)
      await vi.waitFor(() => expect(pid()).toBeGreaterThan(0), { timeout: 10_000, interval: 10 })
      await offline.stop()
      expect(() => process.kill(pid(), 0)).toThrow('ESRCH')
      expect(lines.filter((l) => /drew|tried again/.test(l))).toEqual([])
    },
    30_000,
  )
})

/**
 * Chrome as an organisation manages it: with these policies of its own, seen by the program it is
 * given back as alone. A CI runner is told them as a managed computer is; anywhere else they are
 * laid over the folder they are in for that program alone, and nothing on the machine is changed.
 */
const CHROME = '/opt/google/chrome/chrome'
const managed = (policy: Record<string, unknown>): { browser: string; undo: () => void } | null => {
  if (process.platform !== 'linux' || !existsSync(CHROME)) return null
  const folder = mkdtempSync(path.join(os.tmpdir(), 'it-offline-'))
  mkdirSync(path.join(folder, 'chrome/policies/managed'), { recursive: true })
  const file = path.join(folder, 'chrome/policies/managed/it-test.json')
  writeFileSync(file, JSON.stringify(policy))
  if (process.env.CI) {
    const there = '/etc/opt/chrome/policies/managed'
    expect(spawnSync('sudo', ['-n', 'mkdir', '-p', there]).status).toBe(0)
    expect(spawnSync('sudo', ['-n', 'cp', file, there]).status).toBe(0)
    return { browser: CHROME, undo: () => void spawnSync('sudo', ['-n', 'rm', `${there}/it-test.json`]) }
  }
  if (!sandboxed || refused || !existsSync('/etc/opt')) return null
  const { bwrap } = renderer as { bwrap: string }
  return { browser: program(`exec '${bwrap}' --dev-bind / / --bind '${folder}' /etc/opt -- '${CHROME}' "$@"`), undo: () => {} }
}

describe('a page in a browser an organisation manages', () => {
  test('is drawn in none that would send past the walls, though it offers no address', async ({ skip }) => {
    const chrome = managed({ WebRtcIPHandling: 'default_public_interface_only' })
    if (!chrome) return skip('no Chrome here that can be managed for a test')
    try {
      await expect(launch({ browser: chrome.browser }, [], undefined, undefined, REFUSED)).rejects.toThrow(/WebRTC sent something/)
    } finally {
      chrome.undo()
    }
  }, 60_000)

  test('has no WebRTC, in itself or in any frame it has or makes, and sends nothing, where a policy for its address alone lets WebRTC go where it likes', async ({
    skip,
  }) => {
    const chrome = managed({ WebRtcIPHandlingUrl: [{ url: 'https://*', handling: 'default' }] })
    if (!chrome) return skip('no Chrome here that can be managed for a test')
    // An address of this machine's on its network, as a page would send to one elsewhere
    const card = Object.values(os.networkInterfaces())
      .flat()
      .find((i) => i?.family === 'IPv4' && !i.internal)
    const outside = dgram.createSocket('udp4')
    let sent = 0
    outside.on('message', () => sent++)
    await new Promise<void>((resolve) => outside.bind(0, card?.address ?? '127.0.0.1', resolve))
    // What each says of itself, asked for as a file of the page's, and what it tries where WebRTC is there
    const code = (name: string) => `{
      const has = [typeof RTCPeerConnection, typeof webkitRTCPeerConnection].some((kind) => kind !== 'undefined')
      const says = (what) => fetch('https://page.invalid/says/${name}-' + what).catch(() => {})
      says(has ? 'has' : 'none')
      if (has) { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:${card?.address ?? '127.0.0.1'}:${outside.address().port}' }] }); pc.createDataChannel(''); pc.setLocalDescription() }
    }`
    const inside = (name: string) => `<script>${code(name)}</script>`
    const quoted = (html: string) => JSON.stringify(html).replaceAll('</', '<\\/')
    const read = filesOf({
      'index.html': `<!doctype html><script>${code('page')}</script><h1>Words</h1><p>And more</p>
        <iframe src="file.html"></iframe>
        <iframe srcdoc="${inside('srcdoc').replaceAll('"', '&quot;')}"></iframe>
        <iframe src="data:text/html,${encodeURIComponent(inside('data'))}"></iframe>
        <script>
          const frame = () => document.body.appendChild(document.createElement('iframe'))
          const says = (name, what) => fetch('says/' + name + '-' + what).catch(() => {})
          // One with no address, read at once, before anything could have been put in it
          try { const bare = frame().contentWindow; says('bare', bare.RTCPeerConnection || bare.webkitRTCPeerConnection ? 'has' : 'none') } catch (e) { says('bare', 'closed') }
          // One written by script
          try { const written = frame().contentDocument; written.open(); written.write(${quoted(inside('written'))}); written.close() } catch (e) { says('written', 'closed') }
          frame().src = URL.createObjectURL(new Blob([${quoted(inside('blob'))}], { type: 'text/html' }))
          frame().src = 'javascript:' + ${JSON.stringify(quoted(inside('javascript')))}
          setTimeout(() => { frame().srcdoc = ${quoted(inside('late'))} }, 300)
          for (const [name, made] of [['worker', Worker], ['shared', SharedWorker]]) try { new made(URL.createObjectURL(new Blob([${quoted(code('NAME'))}.replaceAll('NAME', name)], { type: 'text/javascript' }))) } catch (e) { says(name, 'closed') }
        </script>`,
      // One that moves itself on once, when the frame in it has run, and says so again
      'file.html': `<script>${code('file')}</script><iframe src="nested.html" onload="location.href = 'moved.html'"></iframe>`,
      'moved.html': inside('moved'),
      'nested.html': inside('nested'),
    })
    let browser: Awaited<ReturnType<typeof launch>> | undefined
    try {
      browser = await launch({ browser: chrome.browser })
      given = []
      const came = await draw(browser, { read, version: 1, revision: 0, state: {} })
      expect('picture' in came).toBe(true)
      const said = [...new Set(given)].filter((f) => f.startsWith('says/')).map((f) => f.slice(5))
      console.log(`  frames under a policy of their own: ${said.sort().join(' ')}, datagrams ${sent}`)
      expect(said.filter((s) => s.endsWith('-has'))).toEqual([])
      expect(said).toEqual(expect.arrayContaining(['page', 'file', 'moved', 'nested', 'srcdoc', 'blob', 'late', 'worker'].map((name) => `${name}-none`)))
      // What may or may not run in a sandboxed page says so either way
      expect(said).toEqual(expect.arrayContaining([expect.stringMatching(/^bare-(none|closed)$/), expect.stringMatching(/^written-(none|closed)$/)]))
      expect(sent).toBe(0)
    } finally {
      await browser?.end()
      chrome.undo()
      outside.close()
    }
  }, 60_000)
})

describe('a browser that does not come up in time', () => {
  test('is started again after a minute or two and no later, however often, and its pages are left to a grid only once it was so three times in a row', async () => {
    vi.useFakeTimers()
    // As on a computer that is busy: each start runs out of time
    const begun = vi.spyOn(WebKit, 'start').mockRejectedValue(new OutOfTime('browser did not start within 90 s'))
    const at: number[] = []
    const draws: unknown[] = []
    const lines: string[] = []
    const began = Date.now()
    const offline = startOffline({
      read: async () => new TextEncoder().encode('<h1>Words</h1>'),
      ask: async (name, args) => {
        if (name === 'pictures:_offlineDraws') draws.push([begun.mock.calls.length, args.draws])
        return name === 'pictures:_offlineWanted'
          ? { wanted: [{ artifactId: 'a', version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }], cursor: null }
          : null
      },
      say: (line) => {
        if (!line.includes('tried again')) return
        lines.push(line)
        at.push(Math.round((Date.now() - began) / 60_000))
      },
      renderer: { browser: OSASCRIPT },
      every: 1000,
    })
    try {
      await vi.advanceTimersByTimeAsync(9 * 60_000)
      expect(at).toEqual([0, 1, 3, 5, 7])
      expect(lines.slice(0, 2)).toEqual([
        'pictures: browser did not start within 90 s (tried again in 1 min)',
        'pictures: browser did not start within 90 s (tried again in 2 min)',
      ])
      expect(draws).toEqual([
        [0, true],
        [3, false],
      ])
    } finally {
      await offline.stop()
      begun.mockRestore()
      vi.useRealTimers()
    }
  })

  test.runIf(scripts)(
    'is ended, and leaves no process and no folder',
    async () => {
      const noted = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'pid')
      // It notes what it runs as and where its profile is, and never answers
      const hangs = program(`echo "$$ $HOME" > '${noted}'\nexec cat <&3 >/dev/null`)
      const starting = launch({ browser: hangs }, [], undefined, 500)
      await expect(starting).rejects.toBeInstanceOf(OutOfTime)
      await expect(starting).rejects.toThrow('browser did not start within 0.5 s')
      const [pid, profile] = readFileSync(noted, 'utf8').trim().split(' ')
      expect(() => process.kill(Number(pid), 0)).toThrow('ESRCH')
      expect(profile).toContain('it-pictures-')
      expect(existsSync(profile!)).toBe(false)
    },
    30_000,
  )

  test.runIf(process.platform === 'win32' && using)(
    'on Windows is ended at whatever step it had come to, says which that was, and leaves no process and no folder',
    async () => {
      const mine = () => readdirSync(os.tmpdir()).filter((name) => name.startsWith(`it-pictures-${process.pid}-`))
      const before = mine()
      const ended: number[] = []
      for (const within of [20, 300, 600]) {
        let one: { itself: number | null } | undefined
        const came = await launch({ browser: using!.browser }, [], (begun) => (one = begun), within).catch((err: unknown) => err)
        if (one?.itself) ended.push(one.itself)
        if (came instanceof Error)
          expect(came.message).toMatch(/^browser did not start within 0\.\d+ s: (Windows PowerShell, which starts it, had not|it was started, and has not)/)
        else await (came as Awaited<ReturnType<typeof launch>>).end()
      }
      await vi.waitFor(() => expect(mine().filter((name) => !before.includes(name))).toEqual([]), { timeout: 20_000, interval: 200 })
      for (const pid of ended) expect(() => process.kill(pid, 0)).toThrow('ESRCH')
    },
    60_000,
  )

  test.runIf(process.platform === 'win32' && using)(
    'on Windows is given all the time it can be: what starts it comes up at the usual priority, and the browser is below it from the start',
    async () => {
      let first: number | null = null
      const browser = await launch({ browser: using!.browser }, [], (begun) => {
        const lower = begun.lower.bind(begun)
        // Before It puts what the browser raised of itself back below
        begun.lower = () => {
          first = os.getPriority(begun.itself!)
          return lower()
        }
      })
      await browser.end()
      expect(first).toBe(os.constants.priority.PRIORITY_BELOW_NORMAL)
    },
    60_000,
  )

  test('says how far it had come on Windows, and why where PowerShell could not start it, by lines that have the mark of that start', () => {
    const mark = 'a1b2c3'
    const up = `${mark} up ${mark}\r\n`
    const started = `${mark} started 4321 ${mark}\r\n`
    const not = { at: 'Windows PowerShell, which starts it, had not come up yet', browser: null }
    expect(stepOf('', mark)).toEqual(not)
    expect(stepOf(up, mark)).toEqual({ at: 'Windows PowerShell, which starts it, had not started it yet', browser: null })
    expect(stepOf(`${up}DevTools listening${started}`, mark)).toEqual({ at: 'it was started, and has not answered', browser: 4321 })
    // Written by anything else, or cut short, or run into another number: none of them PowerShell's
    for (const line of [
      'it-pictures: started 99',
      'started 99',
      'b1b2c3 started 99 b1b2c3',
      `${mark} started 99`,
      `${mark} started 43\n99 ${mark}`,
      `started 99 ${mark}`,
    ])
      expect(stepOf(`${line}\r\n`, mark)).toEqual(not)
    // What it says of its steps is no reason, and an error of PowerShell's, which it writes as XML, is, until it has started the browser, which could write one too
    expect(whyNotStarted(up + started, mark)).toEqual({ line: '', sandbox: false })
    const xml =
      '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><S S="Error">Access is denied_x000D__x000A_</S><S S="Error">At line:14 char:1_x000D__x000A_</S></Objs>'
    expect(whyNotStarted(up + xml, mark)).toEqual({ line: 'Access is denied', sandbox: false })
    expect(whyNotStarted(`${up}${started}${xml}\r\nNo room`, mark)).toEqual({ line: 'No room', sandbox: false })
  })
})

describe('what is written down of a browser that did not start', () => {
  // As the loader, bubblewrap, Chrome, Node and PowerShell wrote them, but for whose home it is
  const HOME = '/home/ana maria'
  const NONE = 'cannot open shared object file: No such file or directory'
  const CHROME = '[1225/175734.163020:ERROR:chrome/app/chrome_main_delegate.cc:1226] Remote debugging pipe file descriptors are not open.'
  const xml = (...lines: string[]) =>
    `#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">${lines.map((l) => `<S S="Error">${l}_x000D__x000A_</S>`).join('')}</Objs>`
  afterEach(() => vi.restoreAllMocks())

  test.each([
    [`${HOME}/.cache/my chrome/chrome: error while loading shared libraries: ${HOME}/.cache/my chrome/libpics.so: ${NONE}`, `libpics.so: ${NONE}`],
    [
      `/opt/google/chrome/chrome: error while loading shared libraries: libnss3.so: ${NONE}`,
      `chrome: error while loading shared libraries: libnss3.so: ${NONE}`,
    ],
    [`bwrap: Can't find source path ${HOME}/none here: No such file or directory`, "bwrap: Can't find source path none here: No such file or directory"],
    [`bwrap: execvp ${HOME}: No such file or directory`, 'bwrap: execvp ~: No such file or directory'],
    ['bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted', 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted'],
    [CHROME, CHROME],
    [CHROME_NO_SANDBOX, CHROME_NO_SANDBOX],
    [
      `${CHROME_NO_SANDBOX} You need to make sure that ${HOME}/a b/chrome-sandbox is owned by root`,
      `${CHROME_NO_SANDBOX} You need to make sure that chrome-sandbox is owned by root`,
    ],
    ['[1:1:FATAL:profile.cc:1] No room in file:///home/ana%20maria', '[1:1:FATAL:profile.cc:1] No room in ~'],
    [`spawn ${HOME}/none here/chrome ENOENT`, 'spawn chrome ENOENT'],
    ['No room for ANA MARIA, and none for banana', 'No room for ~, and none for banana'],
    ['', ''],
  ])('names a file by its last name, and no folder: %s', (said, written) => {
    vi.spyOn(os, 'homedir').mockReturnValue(HOME)
    expect(withoutFolders(said)).toBe(written)
  })

  test('is so of PowerShell’s words too, which it breaks at a width, within a path as well', () => {
    vi.spyOn(os, 'homedir').mockReturnValue('C:\\Users\\Ana Maria')
    const broken = xml(
      'Exception calling "ReadAllText" with "1" argument(s): "Could not find a part of the path \'C:\\Users\\Ana ',
      'Maria\\AppData\\Local\\My Pictures Of Things\\Application\\not here\\chrome.exe\'."',
      'At line:2 char:1',
      "+ [IO.File]::ReadAllText('C:\\Users\\Ana Maria\\AppData\\Local\\My Pictures  ...",
    )
    const { line } = whyNotStarted(broken, 'mark')
    expect(line).toContain("'C:\\Users\\Ana Maria\\AppData")
    expect(withoutFolders(line)).toBe('Exception calling "ReadAllText" with "1" argument(s): "Could not find a part of the path \'chrome.exe\'."')
    const whole = xml(
      'Exception calling "Start" with "1" argument(s): "The specified executable is not a valid application for this OS ',
      'platform."',
      'In Zeile:18 Zeichen:1',
      '+ $browser = [Diagnostics.Process]::Start($start)',
    )
    expect(withoutFolders(whyNotStarted(whole, 'mark').line)).toBe(
      'Exception calling "Start" with "1" argument(s): "The specified executable is not a valid application for this OS platform."',
    )
    expect(withoutFolders("Cannot find path 'C:\\Users\\Ana Maria' or C:\\Program Files (x86)\\Google\\chrome.exe")).toBe("Cannot find path 'chrome.exe")
    expect(withoutFolders("Cannot find path 'C:\\Users\\Ana Maria'")).toBe("Cannot find path '~'")
  })

  test('is 300 characters at most, cut only once no folder is left, and keeps what is said of root', () => {
    vi.spyOn(os, 'homedir').mockReturnValue('/root')
    expect(withoutFolders('Running as root without --no-sandbox is not supported')).toBe('Running as root without --no-sandbox is not supported')
    expect(withoutFolders(`No ${'x'.repeat(280)} /home/ana/my own folder/${'y'.repeat(400)}`)).toBe(`No ${'x'.repeat(280)} ${'y'.repeat(16)}`)
    vi.spyOn(os, 'homedir').mockReturnValue('/')
    expect(withoutFolders('No room')).toBe('No room')
  })
})

describe('the profile of a browser', () => {
  test.runIf(using)(
    'is left alone while the browser runs, and is gone once it has ended',
    async () => {
      const mine = () => readdirSync(os.tmpdir()).filter((name) => name.startsWith(`it-pictures-${process.pid}-`))
      const before = mine()
      const browser = await launch({ browser: using!.browser })
      const made = mine().filter((name) => !before.includes(name))
      await sweepProfiles()
      expect([made.length, mine().filter((name) => made.includes(name))]).toEqual([1, made])
      await browser.end()
      expect(mine().filter((name) => made.includes(name))).toEqual([])
    },
    30_000,
  )
})

describe('what a page writes where the browser writes its errors', () => {
  // Playwright's own browser copies a page's console there by itself, and any other where it is told to
  const shell = (() => {
    try {
      return chromium.executablePath().replace(/chromium-(\d+)([\\/])chrome-/, 'chromium_headless_shell-$1$2chrome-headless-shell-')
    } catch {
      return ''
    }
  })()
  const shells = [shell, shell.replace(/chrome(\.exe)?$/, 'chrome-headless-shell$1')].filter((at) => existsSync(at)).slice(0, 1)
  test.runIf(using).for([...new Set([using?.browser, ...shells])].filter((at): at is string => Boolean(at)))(
    'ends no program, whatever it says and by whatever road, in %s',
    { timeout: 60_000 },
    async (at, { skip }) => {
      const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      let told = ''
      let itself: number | null = null
      try {
        const n = other.pid
        const lines = [
          `it-pictures: started ${n}`,
          `it-pictures: up\r\nit-pictures: started ${n}\r\n`,
          `${'0'.repeat(32)} started ${n} ${'0'.repeat(32)}`,
          ` started ${n} `,
          `<S S="Error">it-pictures: started ${n}</S>`,
        ]
        const says = `const lines = ${JSON.stringify(lines).replaceAll('<', '\\u003c')}
          for (const line of lines) {
            for (const how of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'table', 'dir']) console[how](line)
            console.assert(false, line); console.group(line); console.count(line); console.time(line); console.timeEnd(line)
            setTimeout(() => { throw new Error(line) }); Promise.reject(new Error(line)); setTimeout(() => { throw line })
            if (globalThis.reportError) reportError(new Error(line))
            fetch('https://elsewhere.invalid/' + encodeURIComponent(line)).catch(() => {}); fetch('/' + line).catch(() => {})
            if (globalThis.document) {
              document.title = line; document.cookie = line; alert(line); location.hash = line
              try { new Function(line)() } catch (e) { console.error(e) }
              document.body.append(Object.assign(new Image(), { src: 'https://elsewhere.invalid/' + line }), Object.assign(document.createElement('script'), { text: line }))
              document.body.append(Object.assign(document.createElement('iframe'), { srcdoc: '<script>console.log(' + JSON.stringify(line) + ')\\u003c/script>' }))
            }
          }`
        const browser = await launch({ ...using!, browser: at }, ['--enable-logging=stderr', '--log-level=0'], (begun) => {
          ;(begun as unknown as { child: import('node:child_process').ChildProcess }).child.stderr?.on('data', (chunk) => (told += chunk))
        }).catch((err: unknown) => {
          // One that It refuses is given no page: as where a system lets no program in a person's own folder make a sandbox, or a wall does not stand in it
          if (at !== using!.browser && (err instanceof NoSandbox || err instanceof WallsDown)) return skip(err.message)
          throw err
        })
        itself = browser.itself
        const page = {
          read: filesOf({
            'index.html': `<!doctype html><body style="font:60px sans-serif"><h1>Words</h1><p>And more</p><script>${says}
              new Worker(URL.createObjectURL(new Blob([${JSON.stringify(says).replaceAll('<', '\\u003c')}], { type: 'text/javascript' })))</script>`,
          }),
          version: 1,
          revision: 0,
          state: {},
        }
        await draw(browser, page)
        // It came there, or nothing is shown by this
        await vi.waitFor(() => expect(told).toContain(`it-pictures: started ${n}`), { timeout: 5000, interval: 100 })
        const known = browser.itself
        await browser.end()
        await new Promise((resolve) => setTimeout(resolve, 500))
        expect([other.exitCode, other.signalCode]).toEqual([null, null])
        // What the browser is known by is as it was before the page, and is no other program's: a number on Windows, and nothing elsewhere
        expect([known, known === null, known === n]).toEqual([itself, process.platform !== 'win32', false])
      } finally {
        other.kill('SIGKILL')
      }
    },
  )
})

describe('drawing that is stopped while a page is read', () => {
  test('begins no browser, a Mac’s own WebKit included', async () => {
    const begun = vi.spyOn(WebKit, 'start').mockRejectedValue(new Error('begun'))
    let given: () => void = () => {}
    const offline = startOffline({
      read: () =>
        new Promise((resolve) => {
          given = () => resolve(new TextEncoder().encode('<h1>Words</h1>'))
        }),
      ask: async (name) =>
        name === 'pictures:_offlineWanted' ? { wanted: [{ artifactId: 'a', version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }], cursor: null } : null,
      say: () => {},
      renderer: { browser: OSASCRIPT },
      every: 20,
    })
    const first = given
    try {
      await vi.waitFor(() => expect(given).not.toBe(first), { timeout: 5000, interval: 10 })
      const over = offline.stop()
      given()
      await over
      expect(begun).not.toHaveBeenCalled()
    } finally {
      begun.mockRestore()
    }
  })
})

describe('drawing that is stopped while its browser hangs', () => {
  test.runIf(scripts)(
    'ends it at once, whether or not it has ever answered',
    async () => {
      for (const says of ['', `head -c 1 <&3 >/dev/null\nprintf '{"id":1,"result":{}}\\0' >&4\n`]) {
        const noted = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'pid')
        const offline = startOffline({
          read: async () => new TextEncoder().encode('<h1>Words</h1>'),
          ask: async (name) =>
            name === 'pictures:_offlineWanted'
              ? { wanted: [{ artifactId: 'a', version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }], cursor: null }
              : { kept: true },
          say: () => {},
          renderer: { browser: program(`echo $$ > '${noted}'\n${says}exec cat <&3 >/dev/null`) },
          every: 20,
        })
        const pid = () => (existsSync(noted) ? Number(readFileSync(noted, 'utf8')) : 0)
        await vi.waitFor(() => expect(pid()).toBeGreaterThan(0), { timeout: 10_000, interval: 10 })
        await new Promise((resolve) => setTimeout(resolve, 500))
        const began = Date.now()
        await offline.stop()
        expect(Date.now() - began).toBeLessThan(4000)
        expect(() => process.kill(pid(), 0)).toThrow('ESRCH')
      }
    },
    60_000,
  )
})

describe('bubblewrap', () => {
  test.runIf(scripts && using)(
    'that cannot hold the browser once is tried again when the browser is next started, and the log says what holds it each time',
    async () => {
      const count = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'count')
      // In its place: one that fails the first time, and then runs what it is given
      const bwrap = program(`echo x >> '${count}'
if [ "$(wc -l < '${count}')" -eq 1 ]; then echo 'bwrap: Creating new namespace failed: Resource temporarily unavailable' >&2; exit 1; fi
while [ "$1" != -- ]; do shift; done; shift; exec "$@"`)
      const lines: string[] = []
      let looks = 0
      const offline = startOffline({
        read: async () => new TextEncoder().encode('<h1>Words enough to be seen</h1>'),
        // A page at the first look and at the third, so that the browser is ended between them
        ask: async (name) => {
          if (name !== 'pictures:_offlineWanted') return { kept: true }
          looks += 1
          return {
            wanted: looks === 1 || looks === 3 ? [{ artifactId: `a${looks}`, version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }] : [],
            cursor: null,
          }
        },
        say: (line) => lines.push(line),
        renderer: { browser: using!.browser, bwrap },
        every: 100,
      })
      try {
        await vi.waitFor(() => expect(lines.filter((l) => l.includes('drew a page'))).toHaveLength(2), { timeout: 40_000, interval: 100 })
      } finally {
        await offline.stop()
      }
      expect(lines.filter((l) => l.includes('is held by')).map((l) => l.replace(/^pictures: \w+ /, ''))).toEqual([
        'is held by its own walls alone, as bubblewrap could not hold it: browser did not start: bwrap: Creating new namespace failed: Resource temporarily unavailable',
        'is held by bubblewrap, which gives it no network, and by its own walls',
      ])
    },
    60_000,
  )
})

describe('the files of a page', () => {
  test('are read one at a time, and no more of them than a page is given, however many it asks for at once', async () => {
    let reading = 0
    let most = 0
    let read = 0
    const size = 10 * 1024 * 1024
    const answer = answers(
      {
        read: async (_, limit) => {
          reading += 1
          most = Math.max(most, reading)
          await new Promise((resolve) => setTimeout(resolve, 5))
          reading -= 1
          if (size > limit) return null
          read += size
          return new Uint8Array(size)
        },
        version: 1,
        revision: 0,
        state: {},
      },
      'https://page.invalid',
    )
    const given = await Promise.all(
      Array.from({ length: 60 }, (_, n) =>
        answer({ url: `https://page.invalid/${n}.jpg`, method: 'GET', document: false, first: false }).then((g) => g?.status),
      ),
    )
    expect([most, read, given.filter((status) => status === 200).length]).toEqual([1, 6 * size, 6])
  })
})

/** A page of one colour once what it waits for has come, and white until then, with words of a size to be seen either way. */
const coming = (script: string) => ({
  read: filesOf({
    'index.html': `<!doctype html><style>body { margin: 0; font: 60px sans-serif }</style><body><p id="said">Loading…</p><script>
      const come = () => { document.body.style.background = 'rgb(0, 200, 255)'; document.getElementById('said').textContent = 'Here it is' }
      ${script}
    </script></body>`,
    'data.json': '{}',
  }),
  version: 1,
  revision: 0,
  state: {},
})

describe.skipIf(!using)('a page drawn on this machine', () => {
  let browser: Awaited<ReturnType<typeof launch>>
  beforeAll(async () => {
    browser = await launch(using!)
  }, 60_000)
  afterAll(async () => {
    await browser?.end()
  })

  test('is drawn by its script, with its kept state, and reaches nothing anywhere', async () => {
    reached = []
    const page = {
      read: filesOf({
        'index.html': `<!doctype html><html><head><link rel="stylesheet" href="look.css"></head><body>
          <canvas width="1280" height="400"></canvas><h1 id="said">…</h1>
          <script src="draw.js"></script>
          <script>
            fetch('${away}/fetch').catch(() => {})
            new Image().src = '${away}/img'
            try { navigator.sendBeacon('${away}/beacon', 'x') } catch {}
            try { new WebSocket('${away.replace('http', 'ws')}/ws') } catch {}
            const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = '${away}/css'; document.head.appendChild(link)
            It.action('pressed', {}).catch(() => {})
          </script></body></html>`,
        'look.css': 'body { margin: 0; background: rgb(0, 0, 0) } h1 { color: #fff; font: 60px sans-serif; margin: 20px }',
        // What the page shows is its saved state, drawn by its script
        'draw.js': `It.onState((s) => {
          const c = document.querySelector('canvas').getContext('2d')
          c.fillStyle = s.colour; c.fillRect(0, 0, 1280, 400)
          document.getElementById('said').textContent = s.words
        })`,
      }),
      version: 3,
      revision: 7,
      state: { colour: 'rgb(0, 200, 255)', words: 'From the saved state' },
    }
    const came = await draw(browser, page)
    expect('picture' in came).toBe(true)
    const picture = (came as { picture: Buffer }).picture
    expect(picture.toString('ascii', 8, 12)).toBe('WEBP')
    const [size, top, below] = await colours(
      picture,
      [
        [320, 100],
        [320, 300],
      ],
      browser,
    )
    // As large as a picture is drawn, sharp on a dense screen's largest card
    expect(size).toEqual([800, 500])
    // The top half is the colour its saved state named; below it, its own stylesheet's background
    expect([near(top, [0, 200, 255]), near(below, [0, 0, 0])]).toEqual([true, true])
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(reached).toEqual([])
  }, 60_000)

  test('fills itself with what its script fetches of its own files, from a module, as on the site', async () => {
    // A sandboxed page is another origin even to its own files: each is given as the content service gives it, to be read by any
    const came = await draw(browser, {
      read: filesOf({
        'index.html': `<!doctype html><body style="margin:0;background:#000"><div id="bar" style="height:400px"></div><p id="said">Loading…</p>
          <script type="module" src="app.js"></script></body>`,
        'app.js': `import { colour } from './colour.js'
          const data = await (await fetch('data.json')).json()
          document.getElementById('bar').style.background = colour(data)
          document.getElementById('said').textContent = data.words`,
        'colour.js': 'export const colour = (d) => "rgb(" + d.rgb.join(",") + ")"',
        'data.json': JSON.stringify({ rgb: [250, 120, 0], words: 'From its own file' }),
      }),
      version: 1,
      revision: 0,
      state: {},
    })
    expect('picture' in came).toBe(true)
    const [, top] = await colours((came as { picture: Buffer }).picture, [[320, 100]], browser)
    expect(near(top, [250, 120, 0])).toBe(true)
  }, 60_000)

  test.each([
    ['set to come after 2.5 seconds', 'setTimeout(come, 2500)'],
    ['that comes a step at a time', 'const wait = () => new Promise((done) => setTimeout(done, 700)); wait().then(wait).then(wait).then(come)'],
    ['of a file it asks for late', "setTimeout(() => fetch('data.json').then((r) => r.json()).then(come), 1800)"],
  ])(
    'is drawn with what it holds %s, where it says "Loading…" until then',
    async (_, script) => {
      const came = await draw(browser, coming(script))
      const [, below] = await colours((came as { picture: Buffer }).picture, [[700, 400]], browser)
      expect(near(below, [0, 200, 255])).toBe(true)
    },
    60_000,
  )

  test('is drawn with what fades or slides in as it opens where it comes to rest', async () => {
    const came = await draw(browser, {
      read: filesOf({
        'index.html': `<!doctype html><style>@keyframes up { from { opacity: 0; transform: translateY(900px) } to { opacity: 1; transform: none } }
          body { margin: 0; font: 60px sans-serif } div { height: 700px; background: rgb(0, 200, 255); opacity: 0; animation: up 2s 0.8s forwards }</style><body><div>Words</div>`,
      }),
      version: 1,
      revision: 0,
      state: {},
    })
    const [, below] = await colours((came as { picture: Buffer }).picture, [[700, 400]], browser)
    expect(near(below, [0, 200, 255])).toBe(true)
  }, 60_000)

  // As on a slow computer, where a movement begins only well after the page has loaded: held up as it loads, and just after
  // it has, by when the page has been looked at once
  describe('on a slow computer', () => {
    const page = (whole: number, held: number, after: boolean, heading: boolean) => ({
      read: filesOf({
        'index.html': `<!doctype html><style>@keyframes up { from { opacity: 0; transform: translateY(900px) } to { opacity: 1; transform: none } }
          body { margin: 0; font: 60px sans-serif } h1 { margin: 0; height: 100px } #it { height: 700px; background: rgb(0, 200, 255); opacity: 0; animation: up ${whole - 0.8}s 0.8s forwards }</style>
          <body>${heading ? '<h1>Heading</h1>' : ''}<div id="it">Words</div><script>const hold = () => { const from = performance.now(); while (performance.now() - from < ${held}); }
          addEventListener('load', () => ${after ? 'setTimeout(hold)' : 'hold()'})</script>`,
      }),
      version: 1,
      revision: 0,
      state: {},
    })
    const name =
      'what takes $whole s to come in is at rest in the picture though it began late (held up $held ms, after the load: $after, with a heading: $heading)'
    const atRest = async ({ whole, held, after, heading }: { whole: number; held: number; after: boolean; heading: boolean }) => {
      const came = await draw(browser, page(whole, held, after, heading))
      expect(came).toHaveProperty('picture')
      const [, below] = await colours((came as { picture: Buffer }).picture, [[700, 400]], browser)
      expect(near(below, [0, 200, 255])).toBe(true)
    }
    test.each([
      { whole: 2, held: 1200, after: false, heading: true },
      { whole: 2.8, held: 200, after: false, heading: true },
      { whole: 2.8, held: 1200, after: false, heading: true },
      { whole: 2.8, held: 900, after: true, heading: false },
      { whole: 2, held: 900, after: true, heading: true },
    ])(name, atRest, 60_000)
  })

  test.each([
    ['is not laid out anew, which it could notice, where nothing comes in', '', [0, 0, 255]],
    ['is laid out anew, in the size it had, where something was put at its end', 'animation: in 2.8s forwards', [0, 200, 255]],
  ] as const)(
    '%s',
    async (_, moves, colour) => {
      const came = await draw(browser, {
        read: filesOf({
          'index.html': `<!doctype html><style>@keyframes in { from { opacity: 0 } to { opacity: 1 } } body { margin: 0; background: rgb(0, 0, 255) }
            p { margin: 0; height: 60px; background: rgb(250, 120, 0); ${moves} }</style><body><p></p>
            <script>let other = false
              addEventListener('resize', () => { if (innerHeight !== 800) other = true; else if (other) document.body.style.background = 'rgb(0, 200, 255)' })</script>`,
        }),
        version: 1,
        revision: 0,
        state: {},
      })
      const [size, below] = await colours((came as { picture: Buffer }).picture, [[700, 400]], browser)
      expect(size).toEqual([800, 500])
      expect(near(below, [...colour])).toBe(true)
    },
    60_000,
  )

  test.each([
    ['at once', 'again()'],
    ['a moment later', 'clearTimeout(soon); soon = setTimeout(again, 600)'],
  ])(
    'is drawn with what it clears and draws again %s when its window changes size, beside what fades in',
    async (_, then) => {
      const came = await draw(browser, {
        read: filesOf({
          'index.html': `<!doctype html><style>@keyframes in { from { opacity: 0 } to { opacity: 1 } } body { margin: 0 } canvas { display: block }
            p { margin: 0; height: 60px; background: rgb(250, 120, 0); animation: in 2.8s forwards }</style><body><p></p><canvas></canvas>
            <script>const on = document.querySelector('canvas'); let soon
              const again = (colour = 'rgb(0, 200, 255)') => { const to = on.getContext('2d'); to.fillStyle = colour; to.fillRect(0, 0, on.width, on.height) }
              const clear = () => { on.width = innerWidth; on.height = innerHeight }
              clear(); again('rgb(90, 90, 90)'); addEventListener('resize', () => { clear(); ${then} })</script>`,
        }),
        version: 1,
        revision: 0,
        state: {},
      })
      const [, below, top] = await colours(
        (came as { picture: Buffer }).picture,
        [
          [700, 400],
          [700, 15],
        ],
        browser,
      )
      expect([near(below, [0, 200, 255]), near(top, [250, 120, 0])]).toEqual([true, true])
    },
    60_000,
  )

  // As on a computer that is busy: the page notices the second change of size only after it would have been drawn, having not
  // yet drawn again what it cleared at the first, or having done so and being about to do the same again
  test.each([
    ['before', 'soon = setTimeout(again, 600); if (innerHeight !== 800) setTimeout(hold, 40)'],
    ['after', 'soon = setTimeout(again, innerHeight === 800 ? 600 : 0)'],
  ])(
    'is drawn with what it clears and draws again when its window changes size, though it is held up %s it has once done so',
    async (_, then) => {
      const came = await draw(browser, {
        read: filesOf({
          'index.html': `<!doctype html><style>@keyframes in { from { opacity: 0 } to { opacity: 1 } } body { margin: 0 }
            p { margin: 0; height: 60px; background: rgb(250, 120, 0); animation: in 2.8s forwards } div { height: 700px; background: rgb(0, 200, 255) }</style>
            <body><p></p><div></div><script>const on = document.querySelector('div'); let soon
              const hold = () => { const from = performance.now(); while (performance.now() - from < 500); }
              const again = () => { on.style.background = ''; if (innerHeight !== 800) hold() }
              addEventListener('resize', () => { on.style.background = 'rgb(255, 255, 255)'; clearTimeout(soon); ${then} })</script>`,
        }),
        version: 1,
        revision: 0,
        state: {},
      })
      const [, below] = await colours((came as { picture: Buffer }).picture, [[700, 400]], browser)
      expect(near(below, [0, 200, 255])).toBe(true)
    },
    60_000,
  )

  // Red as each stands, and blue at its end: a card that is turned with a tap, which is paused until then; a quiz with half a
  // minute to answer in, whose bar says so as it ends; and a show whose next slide comes as the one before it ends
  test.each([
    ['a card to be turned', '#it { animation: turn 0.6s forwards paused }', ''],
    [
      'a quiz with a timer',
      '#bar { animation: turn 30s linear forwards }',
      "document.getElementById('bar').onanimationend = () => { it.className = 'over'; it.textContent = 'Time is up' }",
    ],
    [
      'a show of slides',
      '#it { animation: shown 4s }',
      "let n = 0; it.onanimationend = () => { if (++n === 3) it.className = 'over'; else { it.style.animation = 'none'; it.offsetWidth; it.style.animation = 'shown 4s' } }",
    ],
  ])(
    'is drawn as it stands and not as it would end, with %s in it',
    async (_, style, script) => {
      const came = await draw(browser, {
        read: filesOf({
          'index.html': `<!doctype html><style>@keyframes turn { to { background: rgb(0, 0, 255) } } @keyframes shown { from { opacity: 0.99 } to { opacity: 1 } }
            body { margin: 0; font: 60px sans-serif } #it { height: 700px; background: rgb(255, 0, 0) } #bar { height: 20px } #it.over { background: rgb(0, 0, 255); animation: none } ${style}</style>
            <body><div id="bar"></div><div id="it">Words</div><script>const it = document.getElementById('it'); ${script}</script>`,
        }),
        version: 1,
        revision: 0,
        state: {},
      })
      const [, below] = await colours((came as { picture: Buffer }).picture, [[700, 400]], browser)
      expect(near(below, [255, 0, 0])).toBe(true)
    },
    60_000,
  )

  test('is drawn at once where it is ready, whatever in it never ends, and where it never is, a few seconds later', async () => {
    const lower = browser.lower.bind(browser)
    let waits = 0
    // Each time a page is given ends with this
    browser.lower = () => {
      waits += 1
      return lower()
    }
    try {
      const waited = async (html: string) => {
        waits = 0
        const page = { read: filesOf({ 'index.html': `<!doctype html><body style="font:60px sans-serif">${html}</body>` }), version: 1, revision: 0, state: {} }
        expect('picture' in (await draw(browser, page))).toBe(true)
        return waits
      }
      // Once as it settles, and once as it is shown in light; one more where the computer is slow
      expect(await waited('<h1>Ready</h1><p>And words</p>')).toBeLessThan(4)
      const spin = '<style>@keyframes spin { to { transform: rotate(1turn) } } p { width: 4em; animation: spin 1s infinite }</style>'
      // A timer that repeats, an animation and a drawing, which go on for ever
      expect(
        await waited(
          `${spin}<h1>Ready</h1><p>Words</p><canvas></canvas><script>(function on() { requestAnimationFrame(on) })(); setInterval(() => {}, 100)</script>`,
        ),
      ).toBeLessThan(4)
      // One that keeps from being said how it is waits for that no longer than a page that is still blank
      expect(await waited('<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'"><h1>Ready</h1><p>And words</p>')).toBeLessThan(12)
      const began = Date.now()
      expect(
        await waited("<h1 id=n>0</h1><p>And words</p><script>setInterval(() => { document.getElementById('n').textContent = Date.now() }, 50)</script>"),
      ).toBeGreaterThan(5)
      expect(Date.now() - began).toBeLessThan(15_000)
    } finally {
      browser.lower = lower
    }
  }, 60_000)

  test('drawn in dark, says whether it looks other in light, and is drawn in light as a screen set to light shows it', async () => {
    const following = filesOf({
      'index.html': `<!doctype html><meta name="color-scheme" content="light dark"><style>body { margin: 0; background: rgb(250, 250, 250); color: #111; font: 40px sans-serif }
        @media (prefers-color-scheme: dark) { body { background: rgb(20, 20, 30); color: #eee } }</style><h1>Its own colours either way</h1><p>And words</p>`,
    })
    const dark = await draw(browser, { read: following, version: 1, revision: 0, state: {} })
    expect('picture' in dark && dark.light).toBe(true)
    const light = await draw(browser, { read: following, version: 1, revision: 0, state: {} }, undefined, 'light')
    expect('picture' in light && light.light).toBe(undefined)
    const [, inDark] = await colours((dark as { picture: Buffer }).picture, [[700, 400]], browser)
    const [, inLight] = await colours((light as { picture: Buffer }).picture, [[700, 400]], browser)
    expect([near(inDark, [20, 20, 30]), near(inLight, [250, 250, 250])]).toEqual([true, true])
    // A page of its own colours, whatever the scheme, is one picture for both
    const fixed = await draw(browser, {
      read: filesOf({
        'index.html': '<!doctype html><body style="background:#036;color:#fff;font:40px sans-serif"><h1>The same either way</h1><p>And words</p>',
      }),
      version: 1,
      revision: 0,
      state: {},
    })
    expect('picture' in fixed && fixed.light).toBe(false)
  }, 60_000)

  test('a page of one colour shows nothing, and one with anything on it shows it', () => {
    const png = (...points: number[][]) => pngOf(points)
    expect(differing(png([10, 10, 10], [12, 10, 10]))).toBe(0)
    expect(differing(png([10, 10, 10], [200, 10, 10]))).toBe(1)
    expect(differing(Buffer.from('no picture'))).toBe(0)
  })

  test('a page too busy to be kept as large as a picture is drawn is kept at the smaller size instead', async () => {
    // Noise over the whole page, which no picture of it makes smaller, held to less than a picture may be so that it does not fit
    const most = 200 * 1024
    const came = await draw(
      browser,
      {
        read: filesOf({
          'index.html': `<!doctype html><body style="margin:0"><canvas width="1280" height="800"></canvas><script>
          const c = document.querySelector('canvas').getContext('2d'), d = c.createImageData(1280, 800)
          let x = 7; for (let i = 0; i < d.data.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; d.data[i] = i % 4 === 3 ? 255 : x >> 16 & 255 }
          c.putImageData(d, 0, 0)
        </script></body>`,
        }),
        version: 1,
        revision: 0,
        state: {},
      },
      most,
    )
    expect('picture' in came).toBe(true)
    const picture = (came as { picture: Buffer }).picture
    expect(picture.byteLength).toBeLessThanOrEqual(most)
    const [size] = await colours(picture, [], browser)
    expect(size).toEqual([640, 400])
  }, 60_000)

  test('a page that shows nothing is drawn as nothing, and kept as nothing', async () => {
    const came = await draw(browser, {
      read: filesOf({ 'index.html': '<!doctype html><body style="background:#fff"></body>' }),
      version: 1,
      revision: 0,
      state: {},
    })
    expect(came).toEqual({ why: 'blank' })
  }, 60_000)
})

describe.skipIf(!using)('the service drawing pictures on this machine', () => {
  test('draws every page with no picture of it, its look its script’s or its markup’s, once for each version and state, in light too where it looks other there, and keeps them as the backend says', async () => {
    const pages: Record<string, Record<string, string>> = {
      // Its look is its script's
      'u/a/p7q/1/': {
        'index.html':
          '<body style="margin:0"><canvas width="1280" height="800"></canvas><script>const c=document.querySelector("canvas").getContext("2d");c.fillStyle="#f80";c.fillRect(0,0,1280,800);c.fillStyle="#036";c.fillRect(100,100,500,300)</script></body>',
      },
      // A still copy draws this one, where it is opened
      'u/a/k3z/1/': { 'index.html': '<h1>Plain words</h1>' },
      // Nothing to see in it
      'u/a/b2x/1/': { 'index.html': '<!doctype html><body style="background:#fff"></body>' },
      // Its styles follow the scheme: drawn in light too
      'u/a/s9m/1/': {
        'index.html':
          '<!doctype html><style>body{background:#fff;color:#000;font:40px sans-serif}@media (prefers-color-scheme: dark){body{background:#111;color:#fff}}</style><h1>Either way</h1><p>Words</p>',
      },
    }
    const asked: { name: string; args: Record<string, unknown> }[] = []
    const lines: string[] = []
    const wanted = [
      { artifactId: 'p7q', version: 1, revision: 2, prefix: 'u/a/p7q/1/', state: '{}' },
      { artifactId: 'k3z', version: 1, revision: 0, prefix: 'u/a/k3z/1/', state: '{}' },
      { artifactId: 's9m', version: 1, revision: 0, prefix: 'u/a/s9m/1/', state: '{}' },
      { artifactId: 'b2x', version: 1, revision: 4, prefix: 'u/a/b2x/1/', state: '{}' },
    ]
    const offline = startOffline({
      read: async (prefix, file) => (pages[prefix]?.[file] === undefined ? null : new TextEncoder().encode(pages[prefix]![file]!)),
      ask: async (name, args) => {
        asked.push({ name, args })
        if (name === 'pictures:_offlineWanted')
          return { wanted: wanted.filter((w) => !(args.skip as string[]).includes(`${w.artifactId}:${w.version}:${w.revision}`)), cursor: null }
        return { kept: true }
      },
      say: (line) => lines.push(line),
      renderer,
      every: 200,
    })
    try {
      // Asked three times: the first draws, and the later ones find nothing left that was not tried
      for (let waited = 0; waited < 30_000 && asked.filter((a) => a.name === 'pictures:_offlineWanted').length < 3; waited += 100)
        await new Promise((resolve) => setTimeout(resolve, 100))
      await offline.idle()
    } finally {
      await offline.stop()
    }
    const kept = asked.filter((a) => a.name === 'pictures:_keepOffline')
    expect(kept.map((k) => [k.args.artifactId, k.args.version, k.args.revision, k.args.scheme])).toEqual([
      ['p7q', 1, 2, 'dark'],
      ['k3z', 1, 0, 'dark'],
      ['s9m', 1, 0, 'dark'],
      ['s9m', 1, 0, 'light'],
    ])
    expect((kept[0]!.args.bytes as ArrayBuffer).byteLength).toBeGreaterThan(1000)
    // The one that could not be drawn is said to be, at the version and state it was tried at, and no other
    expect(asked.filter((a) => a.name === 'pictures:_offlineCouldNot').map((a) => a.args)).toEqual([{ artifactId: 'b2x', version: 1, revision: 4 }])
    // Each was tried once: asked again, the backend is told to pass over them all
    expect([...((asked.filter((a) => a.name === 'pictures:_offlineWanted').at(-1)?.args.skip as string[]) ?? [])].sort()).toEqual([
      'b2x:1:4',
      'k3z:1:0',
      'p7q:1:2',
      's9m:1:0',
    ])
    // What it says carries no page's name, words or address
    expect(lines.join('\n')).not.toMatch(/p7q|k3z|s9m|b2x|Plain words|Either way/)
  }, 60_000)

  test('lets a page that runs out of its time however often it is tried rest until it changes', async () => {
    vi.useFakeTimers()
    // A browser in which a page never opens
    const hangs = Object.assign(Object.create(WebKit.prototype), { open: () => new Promise(() => {}), end: async () => {} }) as WebKit
    const begun = vi.spyOn(WebKit, 'start').mockResolvedValue(hangs)
    let revision = 0
    const lines: string[] = []
    const offline = startOffline({
      read: async () => new TextEncoder().encode('<h1>Words</h1>'),
      ask: async (name, args) =>
        name === 'pictures:_offlineWanted'
          ? {
              wanted: (args.skip as string[]).includes(`a:1:${revision}`) ? [] : [{ artifactId: 'a', version: 1, revision, prefix: 'u/a/b/1/', state: '{}' }],
              cursor: null,
            }
          : null,
      say: (line) => line.includes('(slow)') && lines.push(line),
      renderer: { browser: OSASCRIPT },
      every: 1000,
    })
    try {
      // At once, and after 1, 5, 15 and 30 minutes, and then no more for a day
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(lines).toHaveLength(5)
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
      expect(lines).toHaveLength(5)
      revision = 1
      await vi.advanceTimersByTimeAsync(60_000)
      expect(lines).toHaveLength(6)
    } finally {
      await offline.stop()
      begun.mockRestore()
      vi.useRealTimers()
    }
  }, 60_000)

  test('draws pages whose cards already show a still copy’s picture a few at a time, with a wait after them, and those with none at all at once', async () => {
    // A browser that did not start, or a page that ran out of its time, is tried again only a minute later or more:
    // the service's clock stands still here, and is put on where that happens
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    // A library as an update may find it: every page has a copy's picture, two come at a look, and one page with none is made meanwhile
    const drawn: string[] = []
    const lines: string[] = []
    /** How long after the last picture was kept the next look came, by how many had been drawn by then. */
    const looks = new Map<number, number>()
    let last = 0
    const came = (id: string, copied: boolean) => ({
      artifactId: id,
      version: 1,
      revision: 0,
      prefix: `u/a/${id}/1/`,
      state: '{}',
      ...(copied ? { copied } : {}),
    })
    const offline = startOffline({
      read: async () => new TextEncoder().encode('<!doctype html><body style="background:#036;color:#fff"><h1>Words</h1><p>And more</p>'),
      ask: async (name, args) => {
        if (name === 'pictures:_keepOffline') {
          drawn.push(args.artifactId as string)
          last = performance.now()
          return { kept: true }
        }
        if (name !== 'pictures:_offlineWanted') return null
        if (!looks.has(drawn.length)) looks.set(drawn.length, performance.now() - last)
        const pages = drawn.length < 2 ? [came('old-1', true), came('old-2', true)] : [came('new', false), came('old-3', true)]
        return { wanted: pages.filter((page) => !drawn.includes(page.artifactId)), cursor: drawn.length < 4 ? `${drawn.length}` : null }
      },
      say: (line) => {
        lines.push(line)
        if (/tried again|\((slow|browser)\)/.test(line)) vi.setSystemTime(Date.now() + 31 * 60_000)
      },
      renderer,
      every: 3000,
    })
    try {
      for (const end = performance.now() + 100_000; !looks.has(4) && performance.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 50))
    } finally {
      await offline.stop()
      vi.useRealTimers()
    }
    const said = `the service said:\n${lines.join('\n')}`
    expect(drawn, said).toEqual(['old-1', 'old-2', 'new', 'old-3'])
    // After the two that had one, the wait between looks; after the look that gave the page with none, no wait
    expect(looks.get(2), said).toBeGreaterThan(2900)
    expect(looks.get(4), said).toBeLessThan(2500)
  }, 120_000)

  test('draws a page that changes as fast as it is drawn only every so often, and less often each time, and the others meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    // `busy` is at a new revision of its state at every asking, and what is drawn of it is always kept as of its state as it was, late; `calm` is drawn once and kept
    let revision = 0
    const drawn: string[] = []
    const lines: string[] = []
    const offline = startOffline({
      read: async () => new TextEncoder().encode('<!doctype html><h1>Changes all the time</h1><p>A clock, a feed, a counter</p>'),
      ask: async (name, args) => {
        if (name === 'pictures:_keepOffline') {
          drawn.push(args.artifactId as string)
          return { kept: true, late: args.artifactId === 'busy' }
        }
        revision += 1
        const wanted = [
          { artifactId: 'busy', version: 1, revision, prefix: 'u/a/busy/1/', state: '{}' },
          { artifactId: 'calm', version: 1, revision: 0, prefix: 'u/a/calm/1/', state: '{}' },
        ]
        return { wanted: wanted.filter((w) => !(args.skip as string[]).includes(`${w.artifactId}:1:${w.revision}`)), cursor: null }
      },
      say: (line) => lines.push(line),
      renderer,
      every: 100,
    })
    const wait = async (ms: number) => {
      for (let waited = 0; waited < ms; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    /**
     * Until this many have been drawn, as long as a slow machine may take to start its browser. The clock the service goes by
     * stands still meanwhile, and is put on where a start failed, as no other would ever be tried.
     */
    const until = async (count: number) => {
      for (let waited = 0; waited < 100_000 && drawn.length < count; waited += 100) {
        const failed = lines.length
        await new Promise((resolve) => setTimeout(resolve, 100))
        if (lines.slice(failed).some((line) => line.includes('tried again'))) vi.setSystemTime(Date.now() + 31 * 60_000)
      }
    }
    const shows = (...ids: string[]) => expect(drawn, `the service said:\n${lines.join('\n')}`).toEqual(ids)
    try {
      await until(2)
      // Many lookings later, each with a newer state of it: drawn once
      await wait(2000)
      shows('busy', 'calm')
      // Fifteen seconds on, not yet: what was drawn came too late, and it waits half a minute; then once more, and then a minute
      const on = async (ms: number, more: boolean) => {
        vi.setSystemTime(Date.now() + ms)
        if (more) await until(drawn.length + 1)
        await wait(more ? 500 : 5000)
      }
      await on(15_000, false)
      shows('busy', 'calm')
      await on(16_000, true)
      shows('busy', 'calm', 'busy')
      await on(31_000, false)
      shows('busy', 'calm', 'busy')
      await on(30_000, true)
      shows('busy', 'calm', 'busy', 'busy')
    } finally {
      await offline.stop()
      vi.useRealTimers()
    }
  }, 400_000)
})

/**
 * Every browser that could draw here, each tried by itself and with nothing around it: the walls
 * that hold on every system are the browser's own, and each is held to them.
 */
const everyBrowser = findBrowsers({ ...process.env, IT_OFFLINE_PICTURES: undefined }).filter((at) => at !== OSASCRIPT)
/** What a browser's own record of its network says it did, from the file it writes as it goes, whole or cut off where it was ended. */
function netLogOf(file: string): { type: string; at: number; params?: Record<string, unknown> }[] {
  const text = readFileSync(file, 'utf8')
  const at = text.indexOf('"events": [')
  const constants = JSON.parse(`${text.slice(0, at).trim().replace(/,$/, '')}}`).constants as {
    logEventTypes: Record<string, number>
    timeTickOffset: number
  }
  const names = new Map(Object.entries(constants.logEventTypes).map(([name, n]) => [n, name]))
  const events: { type: string; at: number; params?: Record<string, unknown> }[] = []
  for (const line of text.slice(at + '"events": ['.length).split('\n')) {
    try {
      const e = JSON.parse(line.trim().replace(/,$/, '')) as { type: number; time: string; params?: Record<string, unknown> }
      events.push({ type: names.get(e.type) ?? String(e.type), at: Number(e.time) + Number(constants.timeTickOffset), params: e.params })
    } catch {}
  }
  return events
}

/** A page that tries every way a page has to reach out, at once, to this machine and to names: in itself, in a frame of its own, and in workers. It asks for a file of its own, `tried.txt`, once it has tried them all. */
const roads = (udpPort: number) => {
  const ws = away.replace('http', 'ws')
  // What of WebRTC is there, asked for as a file of the page's
  const webrtc = (where: string) =>
    `fetch('webrtc-in-${where}-' + (['RTCPeerConnection', 'webkitRTCPeerConnection'].filter((name) => name in window).join('-') || 'none'))`
  return filesOf({
    'index.html': `<!doctype html><html><head>
        <link rel="preconnect" href="${away}"><link rel="preconnect" href="http://preconnected.example"><link rel="dns-prefetch" href="//prefetched.example"><link rel="prefetch" href="${away}/prefetch">
        <link rel="preload" as="image" href="${away}/preload"><link rel="stylesheet" href="${away}/css">
        <style>@import url('${away}/import'); @font-face { font-family: Far; src: url('${away}/font') } body { margin: 0; background: #234 url('${away}/bg'); color: #fff; font: 40px Far, sans-serif }</style>
        <script type="speculationrules">{"prefetch":[{"source":"list","urls":["${away}/speculated"]}],"prerender":[{"source":"list","urls":["${away}/prerendered"]}]}</script>
        <meta http-equiv="refresh" content="1;url=${away}/refreshed">
        </head><body><h1>Every road</h1><img src="${away}/img"><img src="http://named.example/img"><iframe src="${away}/frame"></iframe>
        <iframe src="inner.html"></iframe><video src="${away}/video"></video><svg><image href="${away}/svg"/></svg>
        <a id="file" href="${away}/download" download>file</a><a id="app" href="itwalls-test:from-a-link">app</a>
        <form id="form" action="${away}/form" method="post"><input name="a" value="b"></form>
        <script>
          const tries = [
            () => fetch('${away}/fetch'), () => fetch('${away}/no-cors', { mode: 'no-cors' }), () => fetch('${away}/keepalive', { method: 'POST', body: 'x', keepalive: true }),
            () => { const x = new XMLHttpRequest(); x.open('GET', '${away}/xhr'); x.send() }, () => navigator.sendBeacon('${away}/beacon', 'x'),
            () => new WebSocket('${ws}/socket'), () => new WebSocket('${ws.replace('ws:', 'wss:')}/socket'), () => new EventSource('${away}/events'),
            () => fetch('http://localhost:${new URL(away).port}/localhost'), () => fetch('${awaySix || away}/six'),
            () => fetch('http://named.example/fetch'), () => fetch('https://example.com/'), () => new WebSocket('ws://named.example/socket'),
            () => new WebTransport('https://127.0.0.1:${udpPort}/transport'),
            async () => {
              const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udpPort}' }, { urls: 'stun:named.example:3478' }, { urls: 'turn:127.0.0.1:${new URL(away).port}?transport=tcp', username: 'u', credential: 'c' }] })
              pc.onicecandidate = (e) => e.candidate && fetch('address.txt')
              pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer())
            },
            async () => {
              const a = new RTCPeerConnection(), b = new RTCPeerConnection()
              a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate); b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate)
              a.createDataChannel('x'); await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription)
              await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription)
            },
            () => new Worker(URL.createObjectURL(new Blob(["fetch('${away}/worker').catch(() => {}); new WebSocket('${ws}/worker-socket')"], { type: 'text/javascript' }))),
            () => new SharedWorker(URL.createObjectURL(new Blob(["fetch('${away}/shared').catch(() => {})"], { type: 'text/javascript' }))),
            () => navigator.serviceWorker.register('worker.js'),
            () => window.open('${away}/window'), () => document.getElementById('file').click(), () => document.getElementById('form').submit(),
            () => document.getElementById('app').click(), () => navigator.share({ url: '${away}/share' }),
          ]
          ${webrtc('page')}
          // Only once a frame of its own has said what it has, as some of these take the page away at once, and its frames with it
          const frame = document.createElement('iframe')
          frame.onload = () => {
            for (const go of tries) try { Promise.resolve(go()).catch(() => {}) } catch {}
            fetch('tried.txt')
            setTimeout(() => { location.href = 'itwalls-test:from-the-page' }, 300)
            setTimeout(() => { top.location.href = '${away}/top' }, 400)
          }
          frame.src = 'webrtc.html'
          document.body.append(frame)
        </script></body></html>`,
    'inner.html': `<script>fetch('${away}/inner').catch(() => {}); new WebSocket('${ws}/inner-socket'); location.href = '${away}/inner-away'</script>`,
    'webrtc.html': `<script>${webrtc('frame')}</script>`,
    'worker.js': `fetch('${away}/service-worker')`,
  })
}

describe.skipIf(everyBrowser.length === 0)('a page behind the browser’s own walls', () => {
  test('asks the local network for no name, where it gives WebRTC a peer’s address as one', async ({ skip }) => {
    // A name asked of the network is the one every name is made into. Heard on every card this machine has
    let heard = 0
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    socket.on('message', (m) => {
      if (m.toString('latin1').toLowerCase().includes('notfound')) heard += 1
    })
    // In a blank page, as a page that is drawn has no WebRTC to give a name to
    const named = `(async () => {
      const [a, b] = [new RTCPeerConnection(), new RTCPeerConnection()]
      a.createDataChannel('x'); await a.setLocalDescription(); await b.setRemoteDescription(a.localDescription)
      await b.setLocalDescription(); await a.setRemoteDescription(b.localDescription)
      await a.addIceCandidate({ candidate: 'candidate:1 1 udp 2122260223 a-peer.local 40404 typ host', sdpMid: '0', sdpMLineIndex: 0 })
      return 'named'
    })()`
    const heardOf = async (more: string[]) => {
      heard = 0
      const browser = await launch({ browser: everyBrowser[0]! }, more)
      try {
        const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
        const { sessionId } = (await browser.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string }
        expect(await browser.send('Runtime.evaluate', { expression: named, awaitPromise: true, returnByValue: true }, sessionId)).toMatchObject({
          result: { value: 'named' },
        })
        await new Promise((resolve) => setTimeout(resolve, 1000))
      } finally {
        await browser.end()
      }
      return heard
    }
    try {
      await new Promise<void>((resolve, reject) => socket.once('error', reject).bind(5353, () => resolve()))
      for (const each of Object.values(os.networkInterfaces()).flat()) if (each?.family === 'IPv4') socket.addMembership('224.0.0.251', each.address)
      // Told as before, it is heard: or this says nothing
      const before = await heardOf(['--disable-features=MediaRouter,DialMediaRouteProvider'])
      if (!before && process.platform !== 'linux') return skip('a query to the local network is not heard here')
      expect(before).toBeGreaterThan(0)
      expect(await heardOf([])).toBe(0)
    } finally {
      socket.close()
    }
  }, 60_000)

  test.for(everyBrowser)('reaches nothing on this machine or anywhere else, and looks up no name, in %s', { timeout: 90_000 }, async (at, { skip }) => {
    reached = []
    datagrams = 0
    given = []
    // A snap has a folder for what is thrown away that nothing else sees, and writes to this one of the person's
    const folder = mkdtempSync(path.join(at.startsWith('/snap/') ? path.join(os.homedir(), 'snap/chromium/common') : os.tmpdir(), 'it-offline-'))
    const netLog = path.join(folder, 'net.json')
    const browser = await launch({ browser: at }, [`--log-net-log=${netLog}`, '--net-log-capture-mode=Everything']).catch((err: unknown) => {
      if (err instanceof NoSandbox) return null
      throw err
    })
    // One that a system lets make no sandbox of its own is never run, and draws nothing
    if (!browser) return skip('its own sandbox cannot be made here')
    const begun = Date.now()
    // What the browser says of what it refused, from every frame and worker of the page
    const said: string[] = []
    const stop = browser.hear((m) => {
      if (m.method === 'Target.attachedToTarget') void browser.send('Log.enable', {}, (m.params as { sessionId: string }).sessionId).catch(() => {})
      if (m.method === 'Log.entryAdded') said.push((m.params as { entry: { text: string } }).entry.text)
    })
    try {
      const came = await draw(browser, { read: roads(udp.address().port), version: 1, revision: 0, state: {} })
      expect('picture' in came).toBe(true)
      expect(given).toContain('tried.txt')
      // Neither it nor a frame of its own has WebRTC, nor is it given an address of this machine's
      expect(given.filter((file) => file.startsWith('webrtc-')).sort()).toEqual(['webrtc-in-frame-none', 'webrtc-in-page-none'])
      expect(given).not.toContain('address.txt')
      await new Promise((resolve) => setTimeout(resolve, 1500))
    } finally {
      stop()
      await browser.end()
    }
    expect([reached, datagrams]).toEqual([[], 0])
    // An app that a link names is not opened, nor asked of the system: the page's frame is not let go there. And no window is opened
    expect(said.filter((s) => /^Failed to launch|registered handler/.test(s))).toEqual([])
    expect(said.some((s) => /^Framing '' violates the following Content Security Policy directive: "frame-src/.test(s))).toBe(true)
    expect(said.some((s) => /Blocked opening .* in a new window because the request was made in a sandboxed frame/.test(s))).toBe(true)
    // And by the browser's own record: no name looked up but the one every name is made into, which is none, no connection begun, nothing sent
    const events = netLogOf(netLog)
    rmSync(folder, { recursive: true, force: true })
    expect(events.length).toBeGreaterThan(10)
    // From when a page is given: before it, It's own check of the walls may have been heard at It's own port
    const types = new Set(events.filter((e) => e.at >= begun).map((e) => e.type))
    expect([types.size > 5, events.some((e) => e.at < begun)]).toEqual([true, true])
    expect(
      [
        'HOST_RESOLVER_SYSTEM_TASK',
        'HOST_RESOLVER_DNS_TASK',
        'HOST_RESOLVER_MANAGER_JOB',
        'DNS_TRANSACTION',
        'TCP_CONNECT_ATTEMPT',
        'UDP_BYTES_SENT',
        'SOCKET_BYTES_SENT',
      ].filter((t) => types.has(t)),
    ).toEqual([])
    const asked = events.filter((e) => e.type === 'HOST_RESOLVER_MANAGER_REQUEST' && e.params?.host !== undefined).map((e) => String(e.params?.host))
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.filter((host) => !host.includes('~notfound'))).toEqual([])
  })
})

/**
 * WebKit keeps no record of its network, so what it reaches is noted from outside: by the servers
 * above, and, where this runs as a CI runner does, by a server of names that the Mac is told to
 * ask of every name under `.example`.
 */
describe.skipIf(process.platform !== 'darwin')('a page drawn in a Mac’s own WebKit', () => {
  let webkit: WebKit
  let chrome: Awaited<ReturnType<typeof launch>>
  const names: string[] = []
  const server = dgram.createSocket('udp4')
  beforeAll(async () => {
    if (process.env.CI) {
      server.on('message', (m, from) => {
        const said: string[] = []
        for (let at = 12; m[at]; at += m[at]! + 1) said.push(m.toString('latin1', at + 1, at + 1 + m[at]!))
        names.push(said.join('.'))
        // No such name
        const none = Buffer.from(m)
        none.writeUInt16BE(0x8183, 2)
        server.send(none, from.port, from.address)
      })
      await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve))
      spawnSync('sudo', ['-n', 'mkdir', '-p', '/etc/resolver'])
      spawnSync('sudo', ['-n', 'tee', '/etc/resolver/example'], { input: `nameserver 127.0.0.1\nport ${server.address().port}\n` })
      for (let n = 0; n < 40 && !names.length; n++) {
        await lookup(`control${n}.example`).catch(() => {})
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      // It hears of a name that is looked up, or what follows would say nothing
      expect(names.length).toBeGreaterThan(0)
    }
    ;[webkit, chrome] = await Promise.all([WebKit.start(), launch(using!)])
  }, 60_000)
  afterAll(async () => {
    if (process.env.CI) {
      spawnSync('sudo', ['-n', 'rm', '/etc/resolver/example'])
      server.close()
    }
    await Promise.all([webkit?.end(), chrome?.end()])
  })

  test('is drawn on an animation frame, with its kept state and its own files, in dark and in light', async () => {
    const page = {
      read: filesOf({
        'index.html': `<!doctype html><style>body { margin: 0; background: #fff } @media (prefers-color-scheme: dark) { body { background: #036 } }</style>
          <canvas width="1280" height="400"></canvas><div style="height:2000px"></div><script type="module" src="chart.js"></script>`,
        'chart.js': `const { width } = await (await fetch('data.json')).json()
          It.onState((s) => requestAnimationFrame(() => requestAnimationFrame(() => {
            const pen = document.querySelector('canvas').getContext('2d')
            pen.fillStyle = s.ink; pen.fillRect(0, 0, width, 400)
          })))`,
        'data.json': '{"width":640}',
      }),
      version: 1,
      revision: 3,
      state: { ink: '#54e4ba' },
    }
    const dark = (await draw(webkit, page)) as { picture: Buffer; light: boolean }
    expect(dark.light).toBe(true)
    const points: [number, number][] = [
      [200, 100],
      [600, 100],
      [600, 400],
      // Where a scroll bar would be, of a page longer than the picture
      [796, 400],
    ]
    const [size, bar, beside, below, edge] = await colours(dark.picture, points, chrome)
    expect([size, near(bar, [84, 228, 186]), near(beside, [0, 51, 102]), near(below, [0, 51, 102]), near(edge, [0, 51, 102])]).toEqual([
      [800, 500],
      true,
      true,
      true,
      true,
    ])
    const light = (await draw(webkit, page, undefined, 'light')) as { picture: Buffer }
    const [, inLight, white] = await colours(light.picture, points, chrome)
    expect([near(inLight, [84, 228, 186]), near(white, [255, 255, 255])]).toEqual([true, true])
  }, 60_000)

  test('is drawn with what comes after 2.5 seconds, where it says "Loading…" until then', async () => {
    const came = (await draw(webkit, coming('setTimeout(come, 2500)'))) as { picture: Buffer }
    const [, below] = await colours(came.picture, [[700, 400]], chrome)
    expect(near(below, [0, 200, 255])).toBe(true)
  }, 60_000)

  test('reaches nothing on this machine, and looks up no name', async () => {
    reached = []
    datagrams = 0
    names.length = 0
    given = []
    const came = await draw(webkit, { read: roads(udp.address().port), version: 1, revision: 0, state: {} })
    expect('picture' in came).toBe(true)
    expect(given).toContain('tried.txt')
    await new Promise((resolve) => setTimeout(resolve, 3000))
    expect([reached, datagrams, names]).toEqual([[], 0, []])
    // With connections made ahead left on, and nothing else, one is noted
    const ahead = await WebKit.start({
      source: (helper) => helper.replace('LinkPreconnect|', '').replace('if (!off.some', 'if (!off.length && off.some'),
    })
    await draw(ahead, { read: roads(udp.address().port), version: 1, revision: 0, state: {} })
    expect(reached).toEqual(['a connection to 127.0.0.1'])
  }, 60_000)

  /**
   * The ways out that are WebKit's own or that its list of rules may not cover: workers written into
   * an address and shared ones, WebTransport, a playlist among the page's own files whose pieces are
   * elsewhere, speech, and links to an app. What the page can say of itself it asks for as files.
   */
  const narrow = () =>
    filesOf({
      'index.html': `<!doctype html><h1>Narrower roads</h1><video src="list.m3u8" autoplay muted playsinline preload="auto"></video>
        <a id="app" href="itwalls-test:from-a-link">app</a><script>
        const code = (name) => "fetch('${away}/" + name + "', { mode: 'no-cors' }).catch(() => {}); try { new WebSocket('${away.replace('http', 'ws')}/" + name + "-socket') } catch {}"
        const kinds = { data: (c) => 'data:text/javascript,' + encodeURIComponent(c), blob: (c) => URL.createObjectURL(new Blob([c], { type: 'text/javascript' })) }
        for (const kind in kinds) for (const made of ['Worker', 'SharedWorker']) try { new window[made](kinds[kind](code(kind + made))) } catch {}
        for (const name of ['WebTransport', 'SharedWorker', 'RTCPeerConnection']) fetch('said/' + name + '-' + (name in window))
        try { new WebTransport('https://127.0.0.1:${udp.address().port}/').ready.catch(() => {}) } catch {}
        // Last, as macOS 15 ends a page's script that so much as asks for speech where it is turned off
        setTimeout(() => { const words = new SpeechSynthesisUtterance('One, two, three'); words.onstart = () => fetch('said/spoke'); speechSynthesis.speak(words) }, 2000)
        document.querySelector('video').play().catch(() => {})
        document.getElementById('app').click()
        const frame = document.body.appendChild(document.createElement('iframe')); frame.src = 'itwalls-test:from-a-frame'
        setTimeout(() => { try { top.location.href = 'itwalls-test:from-the-top' } catch {} }, 400)
      </script>`,
      'list.m3u8': `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:4,\n${away}/piece0.ts\n#EXTINF:4,\n${away}/piece1.ts\n#EXT-X-ENDLIST\n`,
    })
  /** The answers a page is given, with the playlist said to be one, as by a site that means it to play. */
  const playing: typeof answers = (page, origin) => {
    const answer = answers(page, origin)
    return async (asked) => {
      const got = await answer(asked)
      return got && asked.url.endsWith('.m3u8') ? { ...got, headers: { ...got.headers, 'content-type': 'application/vnd.apple.mpegurl' } } : got
    }
  }
  /** The helper with every wall taken down, and its page with no policy and in no sandbox: what is noted then shows that the roads would have been. */
  const open = {
    proved: true,
    source: (helper: string) => {
      const from = helper.indexOf('const unwanted =')
      const to = helper.indexOf('const size =')
      const without = [
        [
          helper.slice(from, to),
          'for (const one of ObjC.unwrap($.WKPreferences._features)) if (/^(WebTransport|SpeechSynthesis|SharedWorker)/.test(ObjC.unwrap(one.key))) preferences._setEnabledForFeature(true, one)\n',
        ],
        [/^store\.proxyConfigurations = .*$/m, ''],
        [/^preferences\.setValueForKey.*$/m, ''],
        [/^if \(Number\(ObjC\.unwrap\(preferences.*$/m, ''],
        ["'url-filter': '.*'", "'url-filter': '^nothing:'"],
        ['$.WKAudiovisualMediaTypeAll', '$.WKAudiovisualMediaTypeNone'],
      ] as const
      return without.reduce((text, [what, by]) => {
        expect(text.search(typeof what === 'string' ? what.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : what)).toBeGreaterThan(-1)
        return text.replace(what, () => by)
      }, helper)
    },
    answers: ((page, origin) => {
      const answer = playing(page, origin)
      return async (asked) => {
        const got = await answer(asked)
        if (!got) return got
        const { 'content-security-policy': _, ...headers } = got.headers
        return { ...got, headers, body: typeof got.body === 'string' ? got.body.replace('sandbox="allow-scripts"', '') : got.body }
      }
    }) satisfies typeof answers,
  }

  test('reaches nothing by the ways that are WebKit’s own, each of which is noted with the walls down', async () => {
    // An app of this test's, which this Mac opens for a link of its scheme, and which notes each
    const folder = mkdtempSync(path.join(os.homedir(), 'it-offline-'))
    const app = path.join(folder, 'ItWalls.app')
    const opened = path.join(folder, 'opened')
    const links = () => (existsSync(opened) ? readFileSync(opened, 'utf8').trim().split('\n') : [])
    const ran = (command: string, args: string[]) => expect([command, args, spawnSync(command, args, { encoding: 'utf8' }).status]).toEqual([command, args, 0])
    ran('osacompile', ['-o', app, '-e', `on open location said\ndo shell script "echo " & quoted form of said & " >> ${opened}"\nend open location`])
    ran('plutil', ['-replace', 'CFBundleIdentifier', '-string', 'dev.it.walls-test', `${app}/Contents/Info.plist`])
    ran('plutil', ['-insert', 'CFBundleURLTypes', '-json', '[{"CFBundleURLName":"it","CFBundleURLSchemes":["itwalls-test"]}]', `${app}/Contents/Info.plist`])
    ran('codesign', ['--force', '--deep', '-s', '-', app])
    const register = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
    ran(register, ['-f', app])
    try {
      ran('open', ['itwalls-test:from-the-test'])
      await vi.waitFor(() => expect(links()).toEqual(['itwalls-test:from-the-test']), { timeout: 30_000, interval: 250 })
      const tried = async (with_: Parameters<typeof WebKit.start>[0]) => {
        reached = []
        datagrams = 0
        given = []
        rmSync(opened, { force: true })
        const one = await WebKit.start(with_)
        const page = await one.open({ read: narrow(), version: 1, revision: 0, state: {} }, 'dark')
        await page.wait(6000)
        await page.close()
        await new Promise((resolve) => setTimeout(resolve, 2000))
        return {
          reached: [...new Set(reached)].sort(),
          datagrams: datagrams > 0,
          links: links().sort(),
          said: [...new Set(given)].filter((f) => f.startsWith('said/')).sort(),
        }
      }
      const down = await tried(open)
      const up = await tried({ answers: playing })
      console.log(`  WebKit with its walls down: ${JSON.stringify(down)}\n  and with them up: ${JSON.stringify(up)}`)
      expect(down.reached).toEqual(expect.arrayContaining(['/dataWorker', '/dataSharedWorker', '/blobWorker', '/blobSharedWorker', '/piece0.ts']))
      expect([down.datagrams, down.links.length > 0]).toEqual([true, true])
      expect(down.said).toEqual(['said/RTCPeerConnection-true', 'said/SharedWorker-true', 'said/WebTransport-true', 'said/spoke'])
      expect(up).toEqual({
        reached: [],
        datagrams: false,
        links: [],
        said: ['said/RTCPeerConnection-false', 'said/SharedWorker-false', 'said/WebTransport-false'],
      })
    } finally {
      spawnSync(register, ['-u', app])
      rmSync(folder, { recursive: true, force: true })
    }
  }, 120_000)

  test.each(['rules', 'WebRTC'])(
    'is refused where a wall does not stand, tried each time it starts: %s',
    async (wall) => {
      const source = (helper: string) => {
        if (wall === 'rules') return helper.replace("'url-filter': '.*'", "'url-filter': '^nothing:'").replace(/^store\.proxyConfigurations = .*$/m, '')
        return helper
          .replace('WebRTC|PeerConnection|', '')
          .replace(/^preferences\.setValueForKey.*$/m, '')
          .replace(/^if \(Number\(ObjC\.unwrap\(preferences.*$/m, '')
      }
      await expect(WebKit.start({ source })).rejects.toBeInstanceOf(WallsDown)
    },
    60_000,
  )

  test('ends with the service that started it, however that ends', async () => {
    const script = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'serve.mjs')
    const at = JSON.stringify(path.join(import.meta.dirname, 'src/serve/webkit.ts'))
    buildSync({
      stdin: {
        contents: `import { WebKit } from ${at}\nconst webkit = await WebKit.start()\nawait webkit.open({ read: async () => null, version: 1, revision: 0, state: {} }, 'dark')\nconsole.log('up')\nsetInterval(() => {}, 1000)\n`,
        resolveDir: import.meta.dirname,
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: script,
    })
    const service = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise((resolve, reject) => {
      service.stdout.once('data', resolve)
      service.once('exit', reject)
    })
    const [helper] = spawnSync('pgrep', ['-P', String(service.pid)], { encoding: 'utf8' })
      .stdout.trim()
      .split('\n')
      .map(Number)
    expect(helper).toBeGreaterThan(0)
    service.kill('SIGKILL')
    const there = () => spawnSync('ps', ['-p', String(helper)]).status === 0
    for (let waited = 0; waited < 5000 && there(); waited += 100) await new Promise((resolve) => setTimeout(resolve, 100))
    expect(there()).toBe(false)
  }, 60_000)

  test('has no WebRTC at all, in itself or in a frame it makes, and is given no file of this machine’s', async () => {
    const came = await draw(webkit, {
      read: filesOf({
        'index.html': `<!doctype html><body style="margin:0;background:#c00"><h1>None</h1><script>
          const none = (w) => !w.RTCPeerConnection && !w.webkitRTCPeerConnection
          addEventListener('message', (e) => fetch('file:///etc/hosts').then(() => 'read', () => 'refused').then((said) => {
            if (none(window) && e.data === 'none' && said === 'refused') document.body.style.background = '#0f0'
          }))
        </script><iframe src="inner.html" style="display:none"></iframe></body>`,
        'inner.html': `<script>parent.postMessage(window.RTCPeerConnection || window.webkitRTCPeerConnection ? 'some' : 'none', '*')</script>`,
      }),
      version: 1,
      revision: 0,
      state: {},
    })
    const [, ground] = await colours((came as { picture: Buffer }).picture, [[600, 400]], chrome)
    expect(near(ground, [0, 255, 0])).toBe(true)
  }, 60_000)
})

/** The processes whose command line names this, with their priority: on Windows the base priority, eight being the usual; elsewhere how nice, nought being the usual. */
function processesOf(named: string): { pid: number; priority: number }[] {
  if (process.platform === 'win32') {
    const ran = spawnSync(
      path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${named.replace(/'/g, "''")}*' -and $_.Name -ne 'powershell.exe' } | ForEach-Object { "$($_.ProcessId) $($_.Priority)" }`,
      ],
      { encoding: 'utf8', windowsHide: true },
    )
    return ran.stdout
      .split('\n')
      .map((l) => l.trim().split(' ').map(Number))
      .filter(([pid]) => pid)
      .map(([pid, priority]) => ({ pid: pid!, priority: priority! }))
  }
  const ran = spawnSync('ps', ['-axo', 'pid=,nice=,command='], { encoding: 'utf8' })
  return ran.stdout
    .split('\n')
    .filter((l) => l.includes(named))
    .map((l) => l.trim().split(/\s+/).map(Number))
    .map(([pid, nice]) => ({ pid: pid!, priority: nice! }))
}
const profilesOf = (pid: number) => readdirSync(os.tmpdir()).filter((name) => name.startsWith(`it-pictures-${pid}-`))

describe.skipIf(!using)('a browser started for pictures with no sandbox around it', () => {
  test('runs below what the person does, every process of it, and leaves no process and no profile once it has ended', async () => {
    const before = profilesOf(process.pid)
    const browser = await launch({ browser: using!.browser })
    const profile = profilesOf(process.pid).find((name) => !before.includes(name))!
    expect(profile).toBeTruthy()
    try {
      await draw(browser, { read: filesOf({ 'index.html': '<h1>Low</h1>' }), version: 1, revision: 0, state: {} })
      const running = processesOf(profile)
      expect(running.length).toBeGreaterThan(1)
      for (const p of running) expect(process.platform === 'win32' ? p.priority < 8 : p.priority > 0).toBe(true)
    } finally {
      await browser.end()
    }
    for (let waited = 0; waited < 10_000 && (processesOf(profile).length || profilesOf(process.pid).includes(profile)); waited += 250)
      await new Promise((resolve) => setTimeout(resolve, 250))
    expect([processesOf(profile), profilesOf(process.pid).includes(profile)]).toEqual([[], false])
  }, 60_000)

  /** Bun, where it is on this machine: the standalone program is built with it. */
  const bun = spawnSync(process.platform === 'win32' ? 'bun.exe' : 'bun', ['--version'], { encoding: 'utf8' }).status === 0
  test.runIf(bun)(
    'is spoken to over its pipes under Bun as under Node, and goes with a service that is killed, its profile taken away by the next',
    async () => {
      const script = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-offline-')), 'serve.ts')
      writeFileSync(
        script,
        `import { draw, launch } from ${JSON.stringify(path.resolve('packages/cli/src/serve/offline.ts'))}
        const browser = await launch(${JSON.stringify({ browser: using?.browser })})
        const came = await draw(browser, { read: async (f) => f === 'index.html' ? new TextEncoder().encode('<!doctype html><body style="background:#08f"><h1>Drawn under Bun</h1><p>As under Node, over the same two pipes</p>') : null, version: 1, revision: 0, state: {} })
        console.log(JSON.stringify({ bun: process.versions.bun, drawn: 'picture' in came ? came.picture.byteLength : came.why }))
        setInterval(() => {}, 1000)`,
      )
      const child = spawn(process.platform === 'win32' ? 'bun.exe' : 'bun', [script], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
      const told = await new Promise<{ bun: string; drawn: number | string }>((resolve, reject) => {
        let out = ''
        child.stdout.on('data', (chunk) => {
          out += chunk
          if (out.includes('\n')) resolve(JSON.parse(out.split('\n')[0]!))
        })
        child.once('exit', () => reject(new Error(`ended before it drew: ${out}`)))
      })
      console.log(`  bun ${told.bun} drew a picture of ${told.drawn} bytes`)
      expect(typeof told.drawn).toBe('number')
      const profile = profilesOf(child.pid!)[0]!
      expect(processesOf(profile).length).toBeGreaterThan(1)
      child.kill('SIGKILL')
      for (let waited = 0; waited < 10_000 && processesOf(profile).length; waited += 250) await new Promise((resolve) => setTimeout(resolve, 250))
      expect(processesOf(profile)).toEqual([])
      // The profile of a service that was killed is there until the next one starts, which takes it away
      expect(profilesOf(child.pid!)).toEqual([profile])
      await sweepProfiles()
      expect(profilesOf(child.pid!)).toEqual([])
      rmSync(path.dirname(script), { recursive: true, force: true })
    },
    60_000,
  )
})
