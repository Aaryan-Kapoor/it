// Pictures of pages drawn on this machine, in a browser with no network (src/serve/offline.ts).
// Where the machine has what that takes (Linux, bubblewrap, Chrome or Chromium where a system puts
// it), a page whose look its script makes is drawn for real, from its own files and its kept
// state, while a server on this machine notes every request that reaches it. Where bubblewrap runs
// but takes from what it runs the means to make a sandbox of its own, as Ubuntu's AppArmor does
// from 25.04, the browser refuses to run without its own: that it is so is shown, and that the
// service then draws nothing and goes on. Elsewhere only what needs no browser is run.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { differing, draw, findRenderer, launch, NoSandboxInside, sandboxArgs, startOffline, whyNotStarted } from './src/serve/offline'

const renderer = findRenderer({})
const can = !('why' in renderer)
if (!can) console.log(`  skip  pages drawn in a browser with no network: ${renderer.why}`)
/**
 * Where the browser was found, whether it starts in its sandbox. Only a browser refusing to run
 * because its own sandbox cannot be set up there passes over the pages drawn for real, and that
 * refusal is itself tested below; any other way of not starting fails them, with its reason.
 */
const refused = can
  ? await launch(renderer).then(
      async (b) => {
        await b.end()
        return null
      },
      (err: unknown) => (err instanceof NoSandboxInside ? err : null),
    )
  : null
const drawsHere = can && refused === null
if (refused) console.log(`  skip  pages drawn for real: ${refused.message}`)

/**
 * A sandbox, as a program in its place, that writes what it is given, byte for byte, as it ends,
 * as bubblewrap or a browser in it does. A script of the shell's, so only where one can be run as
 * a program: not on Windows, where nothing is drawn on the machine anyway.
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

/** A server on this machine that notes every request that reaches it. */
let reached: string[] = []
let away = ''
let server: http.Server
beforeAll(async () => {
  server = http.createServer((req, res) => {
    reached.push(req.url ?? '')
    res.writeHead(200, { 'access-control-allow-origin': '*' }).end('reached')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  away = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

/** The page's files, as the content service keeps them. */
const filesOf =
  (files: Record<string, string>) =>
  async (file: string): Promise<Uint8Array | null> =>
    file in files ? new TextEncoder().encode(files[file]) : null

/** The colour at points of a picture, as a browser decodes it. */
async function colours(picture: Buffer, points: [number, number][]): Promise<number[][]> {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    return await page.evaluate(
      async ({ data, points }) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/webp;base64,${data}`)).blob())
        const canvas = document.createElement('canvas')
        canvas.width = bitmap.width
        canvas.height = bitmap.height
        const to = canvas.getContext('2d')!
        to.drawImage(bitmap, 0, 0)
        return [[bitmap.width, bitmap.height], ...points.map(([x, y]) => [...to.getImageData(x, y, 1, 1).data.slice(0, 3)])]
      },
      { data: picture.toString('base64'), points },
    )
  } finally {
    await browser.close()
  }
}
const near = (got: number[] | undefined, want: number[]) => got?.every((v, i) => Math.abs(v - want[i]!) <= 24) === true

describe('what draws pictures on this machine', () => {
  test('is a browser installed where a system puts it, in bubblewrap, on Linux alone, and none where it is turned off', () => {
    expect(findRenderer({ IT_OFFLINE_PICTURES: '0' })).toEqual({ why: 'turned_off' })
    expect(findRenderer({}, 'darwin')).toEqual({ why: 'not_linux' })
    expect(findRenderer({}, 'win32')).toEqual({ why: 'not_linux' })
    if (existsSync('/usr/bin/bwrap')) expect(findRenderer({ IT_OFFLINE_BROWSER: '/nowhere/chrome' })).toEqual({ why: 'no_browser' })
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

  test.skipIf(!can || !existsSync('/usr/bin/python3'))('gives what runs in it no network at all: not this machine’s, not the internet’s, and no names', () => {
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
  })
})

describe('what is not there to draw with', () => {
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
      ask: async (_, args) => {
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
      // In the sandbox's place, what answers the first thing it is asked over the browser's two pipes, 3 and 4, and then waits to be ended
      const answers = path.join(dir, 'bwrap')
      writeFileSync(answers, `#!/bin/sh\nhead -c 1 <&3 >/dev/null\nprintf '{"id":1,"result":{}}\\0' >&4\nexec cat <&3 >/dev/null\n`)
      chmodSync(answers, 0o700)
      const probe = path.join(dir, 'probe.ts')
      writeFileSync(
        probe,
        `import { closeSync, openSync, writeSync } from 'node:fs'
import { launch } from ${JSON.stringify(path.join(import.meta.dirname, 'src/serve/offline.ts'))}
const start = async () => (await launch({ bwrap: ${JSON.stringify(answers)}, browser: 'unused' })).end()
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
      ask: async (name) => {
        asked.push(name)
        if (name !== 'pictures:_offlineWanted') return { kept: true }
        return { wanted: [{ artifactId: `a${asked.length}`, version: 1, revision: 0, prefix: 'u/a/b/1/', state: '{}' }], cursor: null }
      },
      say: (line) => lines.push(line),
      renderer: made,
      every: 100,
    })
    try {
      for (let waited = 0; waited < 25_000 && !lines.some((l) => l.includes('no_sandbox_inside')); waited += 50)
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
    'is told apart where the browser is started, from what the process wrote as it ended, and any other way of not starting says why',
    async () => {
      const refusing = launch({
        bwrap: saying(`Failed to connect to the bus\n${CHROME_NO_SANDBOX}\nopen /sys/devices/system/cpu/online: No such file\n`, 134),
        browser: '/opt/google/chrome/chrome',
      })
      await expect(refusing).rejects.toBeInstanceOf(NoSandboxInside)
      await expect(refusing).rejects.toThrow(new Error(`browser did not start: ${CHROME_NO_SANDBOX}`))
      const broken = launch({ bwrap: saying('bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\n', 1), browser: '/opt/google/chrome/chrome' })
      await expect(broken).rejects.not.toBeInstanceOf(NoSandboxInside)
      await expect(broken).rejects.toThrow(new Error('browser did not start: bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted'))
    },
    30_000,
  )

  test.runIf(scripts)(
    'is said once by the service, which then draws nothing, asks for nothing more, and goes on',
    async () => {
      const { lines, asked, thrown } = await serve({ bwrap: saying(`${CHROME_NO_SANDBOX}\n`, 134), browser: '/opt/google/chrome/chrome' })
      expect(lines.filter((l) => l.includes('no_sandbox_inside'))).toEqual([
        `pictures: not drawn on this machine (no_sandbox_inside: browser did not start: ${CHROME_NO_SANDBOX})`,
      ])
      expect(asked).toEqual(['pictures:_offlineWanted'])
      expect(thrown).toEqual([])
    },
    30_000,
  )

  test.runIf(drawsHere)('is not so here: what runs in the sandbox may make a sandbox of its own, as the browser does', () => {
    const ran = spawnSync(
      (renderer as { bwrap: string }).bwrap,
      [...sandboxArgs('/usr/bin/unshare'), '--', '/usr/bin/unshare', '--user', '--map-root-user', '--mount', '--pid', '--fork', '/usr/bin/true'],
      { encoding: 'utf8', timeout: 20_000 },
    )
    expect([ran.status, ran.stderr.trim()]).toEqual([0, ''])
  })

  test.runIf(refused !== null)(
    'is so here: the sandbox runs, but what runs in it may not make one of its own, and the service draws nothing here and goes on',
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
      expect(lines.filter((l) => l.includes('no_sandbox_inside'))).toHaveLength(1)
      expect(asked).toEqual(['pictures:_offlineWanted'])
      expect(thrown).toEqual([])
    },
    60_000,
  )
})

describe.skipIf(!drawsHere)('a page drawn on this machine', () => {
  let browser: Awaited<ReturnType<typeof launch>>
  beforeAll(async () => {
    browser = await launch(renderer as { bwrap: string; browser: string })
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
    const [size, top, below] = await colours(picture, [
      [320, 100],
      [320, 300],
    ])
    // As large as a picture is drawn, sharp on a dense screen's largest card
    expect(size).toEqual([800, 500])
    // The top half is the colour its saved state named; below it, its own stylesheet's background
    expect([near(top, [0, 200, 255]), near(below, [0, 0, 0])]).toEqual([true, true])
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(reached).toEqual([])
  }, 60_000)

  test('a page of one colour shows nothing, and one with anything on it shows it', () => {
    // A PNG of 2 by 1 points, RGB, with its filter bytes: one of one colour and one of two
    const png = (a: number[], b: number[]) => {
      const raw = Buffer.from([0, ...a, ...b])
      const chunk = (type: string, data: Buffer) => {
        const out = Buffer.alloc(12 + data.length)
        out.writeUInt32BE(data.length, 0)
        out.write(type, 4, 'ascii')
        data.copy(out, 8)
        return out
      }
      const head = Buffer.alloc(13)
      head.writeUInt32BE(2, 0)
      head.writeUInt32BE(1, 4)
      head.set([8, 2, 0, 0, 0], 8)
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', head),
        chunk('IDAT', deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
      ])
    }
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
    const [size] = await colours(picture, [])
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

describe.skipIf(!drawsHere)('the service drawing pictures on this machine', () => {
  test('draws every page with no picture of it, its look its script’s or its markup’s, once for each version and state, and keeps them as the backend says', async () => {
    const pages: Record<string, Record<string, string>> = {
      // Its look is its script's
      'u/a/p7q/1/': {
        'index.html':
          '<body style="margin:0"><canvas width="1280" height="800"></canvas><script>const c=document.querySelector("canvas").getContext("2d");c.fillStyle="#f80";c.fillRect(0,0,1280,800);c.fillStyle="#036";c.fillRect(100,100,500,300)</script></body>',
      },
      // A still copy draws this one, where it is opened
      'u/a/k3z/1/': { 'index.html': '<h1>Plain words</h1>' },
    }
    const asked: { name: string; args: Record<string, unknown> }[] = []
    const lines: string[] = []
    const wanted = [
      { artifactId: 'p7q', version: 1, revision: 2, prefix: 'u/a/p7q/1/', state: '{}' },
      { artifactId: 'k3z', version: 1, revision: 0, prefix: 'u/a/k3z/1/', state: '{}' },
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
    ])
    expect((kept[0]!.args.bytes as ArrayBuffer).byteLength).toBeGreaterThan(1000)
    // Each was tried once: asked again, the backend is told to pass over both
    expect([...((asked.filter((a) => a.name === 'pictures:_offlineWanted').at(-1)?.args.skip as string[]) ?? [])].sort()).toEqual(['k3z:1:0', 'p7q:1:2'])
    // What it says carries no page's name, words or address
    expect(lines.join('\n')).not.toMatch(/p7q|k3z|Plain words/)
  }, 60_000)
})
