// Files that another program has open for a moment. Windows then refuses to rename or to read
// one, and any system may refuse a read while it is out of files to open. The refusals are made
// up here, on whichever system runs the tests; the files and the backend program are real.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Problem } from './src/lib'
import { aloneAt, fetchProgram, type Running, startBackend } from './src/serve/backend'
import { makeConfig, RELEASE } from './src/serve/config'
import { bases } from './test-ports'

vi.mock('node:fs', async (original) => ({ ...(await original<typeof import('node:fs')>()) }))

/** The backend program on this machine: the one IT_BACKEND_BIN names, or the one the `convex` package keeps. */
const program = [process.env.IT_BACKEND_BIN, path.join(os.homedir(), '.cache/convex/binaries', RELEASE, 'convex-local-backend')].find(
  (file): file is string => Boolean(file) && existsSync(file!),
)
const real = { readFileSync: fs.readFileSync, renameSync: fs.renameSync, rmSync: fs.rmSync }
const refusal = (code: string) => Object.assign(new Error(`${code}: refused by the test`), { code })
const KEPT = ['IT_HOME', 'IT_PORT', 'IT_BACKEND_BIN'] as const
const ports = bases(30_000, 8)
let before: Record<string, string | undefined>
let folder: string
beforeEach(() => {
  before = Object.fromEntries(KEPT.map((name) => [name, process.env[name]]))
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
  process.env.IT_HOME = folder
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const name of KEPT) {
    if (before[name] === undefined) delete process.env[name]
    else process.env[name] = before[name]
  }
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** Refuses to read this file, `times` times from now on, and says how many of those are left. */
const unreadable = (file: string, times: number, code: string) => {
  const left = { times }
  vi.spyOn(fs, 'readFileSync').mockImplementation(((of: fs.PathOrFileDescriptor, how: 'utf8') => {
    if (of === file && left.times > 0) {
      left.times--
      throw refusal(code)
    }
    return real.readFileSync(of, how)
  }) as typeof fs.readFileSync)
  return left
}

describe('the backend program that was just unpacked', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const name = 'convex-local-backend.exe'
  const made = Buffer.from('what stands for the program')
  let release: http.Server
  let file: string
  /** Fetches an archive that holds these files, as Windows would have it. */
  const fetched = async (holds: string) => {
    const archive = Buffer.from(zipSync({ [holds]: new Uint8Array(made) }))
    release = http.createServer((_, res) => res.writeHead(200).end(archive))
    await new Promise<void>((resolve) => release.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(release.address() as net.AddressInfo).port}/archive.zip`
    Object.defineProperty(process, 'platform', { value: 'win32' })
    return fetchProgram({ url, sha256: createHash('sha256').update(archive).digest('hex'), plain: true }, file)
  }
  beforeEach(() => {
    file = path.join(folder, 'backend', 'bin', 'a-release', name)
  })
  afterEach(async () => {
    Object.defineProperty(process, 'platform', platform)
    await new Promise<void>((resolve) => release.close(() => resolve()))
  })

  test.each(['EPERM', 'EACCES', 'EBUSY'])('is given its name once Windows allows it, where that was refused at first (%s)', async (code) => {
    let tries = 0
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === file && ++tries <= 2) throw refusal(code)
      real.renameSync(from, to)
    })
    await fetched(name)
    expect(tries).toBe(3)
    expect(readFileSync(file).equals(made)).toBe(true)
    expect(readdirSync(path.dirname(file))).toEqual([name])
  })

  test('is still said not to be in its archive where what was unpacked cannot be removed either', async () => {
    vi.spyOn(fs, 'rmSync').mockImplementation((of, how) => {
      if (String(of).endsWith('.part')) throw refusal('EBUSY')
      real.rmSync(of, how)
    })
    expect(((await fetched('something-else').catch((err) => err)) as Problem).code).toBe('backend_program')
  })
})

describe('a lock that its holder cannot read for a moment', () => {
  const lock = () => path.join(folder, 'a.lock')
  const theirs = JSON.stringify({ pid: process.pid, started: '', where: 'elsewhere', holder: '0123456789abcdef' })
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'Date'] })
  })

  test.each(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE', 'EIO'])('is kept, looked after again, and removed when it is let go (%s)', async (code) => {
    await aloneAt(lock(), async () => {
      const mine = readFileSync(lock(), 'utf8')
      const left = unreadable(lock(), 1, code)
      vi.advanceTimersByTime(5_000)
      expect(left.times).toBe(0)
      expect(readFileSync(lock(), 'utf8')).toBe(mine)
      // Touched again, by which a program on another machine sees that its holder lives
      utimesSync(lock(), 1, 1)
      vi.advanceTimersByTime(5_000)
      expect(statSync(lock()).mtimeMs).toBeGreaterThan(1_000)
    })
    expect(existsSync(lock())).toBe(false)
  })

  test('is removed a moment later where it could not be read as it was let go, or not be removed then either', async () => {
    let left!: { times: number }
    await aloneAt(lock(), async () => {
      left = unreadable(lock(), 2, 'EMFILE')
    })
    vi.advanceTimersByTime(1_000)
    expect(left.times).toBe(0)
    expect(existsSync(lock())).toBe(true)
    const remove = vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
      throw refusal('EBUSY')
    })
    vi.advanceTimersByTime(1_000)
    expect(remove).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1_000)
    expect(existsSync(lock())).toBe(false)
    expect(await aloneAt(lock(), async () => 'taken', 0)).toBe('taken')
  })

  test('does not fail what was done under it where it cannot be removed at first', async () => {
    let refused = 0
    vi.spyOn(fs, 'rmSync').mockImplementation((of, how) => {
      if (of === lock() && ++refused === 1) throw refusal('EBUSY')
      real.rmSync(of, how)
    })
    expect(await aloneAt(lock(), async () => 'done')).toBe('done')
    expect([refused, existsSync(lock())]).toEqual([1, true])
    vi.advanceTimersByTime(1_000)
    expect(existsSync(lock())).toBe(false)
  })

  /** Whether the lock is touched within the next six seconds. */
  const touched = () => {
    utimesSync(lock(), 1, 1)
    vi.advanceTimersByTime(6_000)
    return statSync(lock()).mtimeMs > 1_000
  }

  test('is touched for as long as it is held, also where it cannot be read for long, so that no other takes it, and not once it is let go', async () => {
    let left!: { times: number }
    await aloneAt(lock(), async () => {
      left = unreadable(lock(), Number.POSITIVE_INFINITY, 'EIO')
      for (let seconds = 0; seconds < 60; seconds += 6) expect(touched(), `after ${seconds} seconds`).toBe(true)
    })
    expect(touched()).toBe(false)
    left.times = 0
    vi.advanceTimersByTime(1_000)
    expect(existsSync(lock())).toBe(false)
  })

  test('is never written over or removed where it turns out to be another’s, and not touched from when that is seen', async () => {
    await aloneAt(lock(), async () => {
      writeFileSync(lock(), theirs)
      const left = unreadable(lock(), Number.POSITIVE_INFINITY, 'EBUSY')
      // Until this program has stopped, a third is not to have the folder either
      expect(touched()).toBe(true)
      left.times = 0
      vi.advanceTimersByTime(1_000)
      expect(touched()).toBe(false)
    })
    vi.advanceTimersByTime(60_000)
    expect(readFileSync(lock(), 'utf8')).toBe(theirs)
    // The same where it could not be read only as it was let go
    rmSync(lock())
    await aloneAt(lock(), async () => {
      writeFileSync(lock(), theirs)
      unreadable(lock(), 1, 'EBUSY')
    })
    expect(touched()).toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(readFileSync(lock(), 'utf8')).toBe(theirs)
  })
})

describe.skipIf(!program)('a service that cannot read its lock on the folder', () => {
  const LONG = process.platform === 'win32' ? 300_000 : 60_000
  const lock = () => path.join(folder, 'backend', 'lock')
  let running: Running | undefined
  let said: string[]
  const start = async () => {
    running = await startBackend(makeConfig(), (line) => void said.push(line))
    return running
  }
  const stops = () => said.filter((line) => line.endsWith('; stopping'))
  const comes = async (what: () => boolean) => {
    for (const end = Date.now() + 30_000; !what(); ) {
      if (Date.now() > end) throw new Error('What the test waits for did not come.')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  beforeEach(async () => {
    process.env.IT_PORT = String(await ports.next())
    process.env.IT_BACKEND_BIN = program
    said = []
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await running?.stop()
    running = undefined
    await ports.release()
  }, 120_000)

  test(
    'starts where one read of it failed as the backend program was started',
    async () => {
      const left = unreadable(lock(), 1, 'EBUSY')
      const backend = await start()
      expect(left.times).toBe(0)
      expect((await fetch(`${backend.site}/health`)).ok).toBe(true)
    },
    LONG,
  )

  test(
    'goes on where one read of it failed',
    async () => {
      const backend = await start()
      const later = unreadable(lock(), 1, 'EMFILE')
      await comes(() => later.times === 0)
      const touched = statSync(lock()).mtimeMs
      await comes(() => stops().length > 0 || statSync(lock()).mtimeMs > touched)
      expect(stops()).toEqual([])
      expect((await fetch(`${backend.site}/health`)).ok).toBe(true)
    },
    LONG,
  )

  test(
    'stops as soon as it reads that another has the folder',
    async () => {
      const backend = await start()
      const theirs = JSON.stringify({ pid: process.pid, holder: 'another-service' })
      writeFileSync(lock(), theirs)
      const left = unreadable(lock(), 1, 'EBUSY')
      await comes(() => left.times === 0)
      const began = performance.now()
      await comes(() => stops().length > 0)
      expect(performance.now() - began).toBeLessThan(3_000)
      expect(stops()).toEqual(['backend: another service has taken this folder; stopping'])
      await backend.ended
      await backend.stop()
      expect(readFileSync(lock(), 'utf8')).toBe(theirs)
    },
    LONG,
  )

  test(
    'does not start where it cannot be read as the backend program is started, and does not say that another It runs',
    async () => {
      const left = unreadable(lock(), Number.POSITIVE_INFINITY, 'EBUSY')
      const refused = (await start().catch((err) => err)) as Problem
      left.times = 0
      expect([refused.code, refused.message]).toEqual([
        'lock_unread',
        'It could not read its lock on this folder, so it does not know whether another It has the folder by now.',
      ])
    },
    LONG,
  )

  // What stands in for the program here never answers, so that nothing ends the start but the
  // lock, and goes a while after it is asked to. The real one is not made to stand still for
  // that: it listens for being asked only shortly before it answers, and until then macOS ends
  // it as soon as it is asked, though it stands still. Windows has no such asking.
  test.skipIf(process.platform === 'win32')(
    'gives up a start as soon as it reads that another has the folder, asks its backend program to stop, and waits until that has gone',
    async () => {
      const [silent, hears, asked, go] = ['silent', 'hears', 'asked', 'go'].map((name) => path.join(folder, name)) as [string, string, string, string]
      // Asked for the settings' key it is the real one
      writeFileSync(
        silent,
        `#!/bin/sh
        case "$*" in *--local-storage*) ;; *) exec '${program}' "$@" ;; esac
        trap "touch '${asked}'; while [ ! -e '${go}' ]; do sleep 0.1; done; exit 0" INT
        touch '${hears}'
        while :; do sleep 0.1; done
        `,
        { mode: 0o755 },
      )
      process.env.IT_BACKEND_BIN = silent
      let over = false
      const starting = start()
        .catch((err) => (err as Problem).code)
        .finally(() => (over = true))
      const noted = () => JSON.parse(readFileSync(lock(), 'utf8')).program as number | undefined
      await comes(() => existsSync(hears) && noted() !== undefined)
      const pid = noted()!
      try {
        const theirs = JSON.stringify({ pid: process.pid, holder: 'another-service' })
        writeFileSync(lock(), theirs)
        await comes(() => existsSync(asked))
        // The start is not over before the program is
        await new Promise((resolve) => setTimeout(resolve, 500))
        expect(over).toBe(false)
        writeFileSync(go, '')
        expect([await starting, stops()]).toEqual(['already_running', ['backend: another service has taken this folder; stopping']])
        expect(() => process.kill(pid, 0)).toThrow()
        expect(readFileSync(lock(), 'utf8')).toBe(theirs)
      } finally {
        try {
          if (!over) process.kill(pid, 'SIGKILL')
        } catch {}
        await starting
      }
    },
    LONG,
  )

  test.each(['the time it has run', 'the calendar'])(
    'stops at the first look that cannot read it where it last touched it long before, which %s alone may say',
    async (says) => {
      const backend = await start()
      const [now, today] = [performance.now.bind(performance), Date.now]
      const left = unreadable(lock(), 1, 'EIO')
      // As after a sleep: a minute has passed at once
      if (says === 'the calendar') vi.spyOn(Date, 'now').mockImplementation(() => today() + 60_000)
      else vi.spyOn(performance, 'now').mockImplementation(() => now() + 60_000)
      await comes(() => left.times === 0)
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(stops()).toEqual(['backend: the lock on the folder cannot be read, so another service may have taken the folder; stopping'])
      vi.restoreAllMocks()
      await backend.ended
    },
    LONG,
  )

  test(
    'stops where it cannot be read for longer than a moment, and says that and nothing of another service',
    async () => {
      const backend = await start()
      const mine = readFileSync(lock(), 'utf8')
      const known = statSync(lock()).mtimeMs
      const left = unreadable(lock(), Number.POSITIVE_INFINITY, 'EACCES')
      await comes(() => stops().length > 0)
      // Eight seconds after it last touched a lock it knew for its own, on a machine that may be slow
      expect(Date.now() - known).toBeGreaterThan(7_000)
      expect(Date.now() - known).toBeLessThan(15_000)
      await backend.ended
      await backend.stop()
      left.times = 0
      expect(stops()).toEqual(['backend: the lock on the folder cannot be read, so another service may have taken the folder; stopping'])
      // It is not known to be this service's as long as it cannot be read, and is removed once it can
      expect([mine, undefined]).toContain(existsSync(lock()) ? readFileSync(lock(), 'utf8') : undefined)
      await comes(() => !existsSync(lock()))
    },
    LONG,
  )
})
