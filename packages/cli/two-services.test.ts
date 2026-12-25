// Two real services on one folder, as two computers that share it would have it: each has
// process numbers and a network of its own, by which neither can see that the other lives but
// by the lock. However long one of them stands still, both of their backend programs may have
// the database only for the moment in which the one that lost the folder stops.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build, type Plugin } from 'esbuild'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import './src/serve/backend'
import { RELEASE } from './src/serve/config'

const program = [process.env.IT_BACKEND_BIN, path.join(os.homedir(), '.cache/convex/binaries', RELEASE, 'convex-local-backend')].find(
  (file): file is string => Boolean(file) && existsSync(file!),
)
const BWRAP = '/usr/bin/bwrap'
const apart = (folder: string) => [
  ...['--ro-bind', '/', '/', '--tmpfs', '/tmp', '--bind', folder, folder, '--dev', '/dev', '--proc', '/proc'],
  ...['--unshare-pid', '--unshare-net', '--die-with-parent', '--chdir', folder],
]
/** Whether this machine lets a program be given process numbers and a network of its own. */
const can =
  Boolean(program) &&
  process.platform === 'linux' &&
  existsSync(BWRAP) &&
  spawnSync(BWRAP, [...apart(__dirname), '/bin/true'], { timeout: 20_000 }).status === 0
if (!can) console.log('  skip  two services on one folder: needs Linux, the backend program, and bubblewrap that may be used')

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
/** Waits until something is so. Where a service is over before that, what it said tells why. */
const comes = async (what: string, is: () => boolean, one?: { said: string; over: () => boolean }) => {
  for (const end = performance.now() + 90_000; !is(); await pause(25))
    if (performance.now() > end || (one?.over() && !is())) throw new Error(`did not come: ${what}. It said: ${one?.said}`)
}
const words = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8')
  } catch {
    return ''
  }
}
const under = (pid: number): number[] => {
  try {
    const children = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean).map(Number)
    return children.flatMap((child) => [child, ...under(child)])
  } catch {
    return []
  }
}
/** Whether a process has the database open. */
const hasDatabase = (pid: number | undefined) => {
  if (!pid) return false
  try {
    return readdirSync(`/proc/${pid}/fd`).some((fd) => {
      try {
        return readlinkSync(`/proc/${pid}/fd/${fd}`).endsWith('db.sqlite3')
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

/** Has a backend program stand still, but not while it has the database locked, which the other would wait for: two computers do not see each other's locks. */
const still = async (home: string, backend: number) => {
  const { ino } = statSync(path.join(home, 'backend', 'db.sqlite3'))
  for (;;) {
    process.kill(backend, 'SIGSTOP')
    await pause(20)
    if (!readFileSync('/proc/locks', 'utf8').includes(`:${ino} `)) return
    process.kill(backend, 'SIGCONT')
    await pause(15)
  }
}

/** The system's files as they are, but that a service cannot read its lock while there is a file of the name `UNREAD` gives. */
const unreadable: Plugin = {
  name: 'unreadable',
  setup(b) {
    b.onResolve({ filter: /^node:fs$/ }, (asked) => (asked.namespace === 'unreadable' ? undefined : { path: asked.path, namespace: 'unreadable' }))
    b.onLoad({ filter: /.*/, namespace: 'unreadable' }, () => ({
      loader: 'js',
      contents: `
        import * as real from 'node:fs'
        export * from 'node:fs'
        export { default } from 'node:fs'
        export const readFileSync = (file, ...rest) => {
          if (String(file).endsWith('/backend/lock') && real.existsSync(process.env.UNREAD)) throw Object.assign(new Error('EIO: refused by the test'), { code: 'EIO' })
          return real.readFileSync(file, ...rest)
        }
      `,
    }))
  },
}

describe.skipIf(!can).concurrent('two services on one folder, neither of which can see the other', () => {
  let scratch: string
  beforeAll(async () => {
    scratch = mkdtempSync(path.join(os.tmpdir(), 'it-two-'))
    await build({
      stdin: {
        // A service in little
        contents: `
          import { startBackend } from './src/serve/backend'
          import { makeConfig, readConfig } from './src/serve/config'
          try {
            const backend = await startBackend(readConfig() ?? makeConfig(), (line) => console.log(line))
            console.log('READY')
            if (process.env.ONCE) await backend.stop()
            await backend.ended
            await backend.stop()
          } catch (err) {
            console.log('ERROR ' + err.code)
          }
          process.exit(1)
        `,
        resolveDir: __dirname,
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: path.join(scratch, 'little.mjs'),
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
      loader: { '.md': 'text', '.txt': 'text' },
      logLevel: 'silent',
      plugins: [unreadable],
    })
  }, 60_000)
  afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

  /** A folder of its own for two services, what each says, and an end to both. */
  const pair = (name: string) => {
    const home = path.join(scratch, name)
    mkdirSync(home)
    const unread = path.join(home, 'unread')
    const started: ChildProcess[] = []
    const start = (reads: boolean, once = false) => {
      const child = spawn(BWRAP, [...apart(scratch), process.execPath, path.join(scratch, 'little.mjs')], {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          IT_HOME: home,
          IT_PORT: '4900',
          IT_BACKEND_BIN: program,
          DO_NOT_TRACK: '1',
          ONCE: once ? '1' : '',
          UNREAD: reads ? path.join(home, 'never') : unread,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      started.push(child)
      let over = false
      child.once('close', () => (over = true))
      const one = {
        said: '',
        all: () => under(child.pid!),
        backend: () => one.all().find((pid) => words(pid).startsWith(program!) && words(pid).includes('--local-storage')),
        over: () => over,
      }
      for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (bytes) => (one.said += bytes))
      return one
    }
    const end = async () => {
      for (const child of started) {
        for (const pid of under(child.pid!))
          try {
            process.kill(pid, 'SIGCONT')
          } catch {}
        if (child.exitCode === null && child.signalCode === null) {
          const gone = new Promise((resolve) => child.once('exit', resolve))
          child.kill('SIGKILL')
          await gone
        }
      }
    }
    return { home, unread, lock: path.join(home, 'backend', 'lock'), start, end }
  }
  /** For how long both programs have the database, from now until the first service's has gone. */
  const together = async (a: number, b: () => number | undefined) => {
    let both = 0
    const began = performance.now()
    for (let last = began; hasDatabase(a) && last - began < 30_000; ) {
      await pause(20)
      const now = performance.now()
      if (hasDatabase(a) && hasDatabase(b())) both += now - last
      last = now
    }
    return both
  }

  test('one that stood still until the other had the folder stops at once, also where it cannot read its lock then', async () => {
    const at = pair('asleep')
    try {
      const a = at.start(false)
      await comes('the first service', () => a.said.includes('READY'), a)
      const mine = readFileSync(at.lock, 'utf8')
      const [node, backend] = [a.all().find((pid) => words(pid).startsWith(process.execPath))!, a.backend()!]
      const b = at.start(true)
      process.kill(node, 'SIGSTOP')
      await still(at.home, backend)
      await comes('the second service', () => b.said.includes('READY'), b)
      expect(readFileSync(at.lock, 'utf8')).not.toBe(mine)
      writeFileSync(at.unread, '')
      process.kill(backend, 'SIGCONT')
      process.kill(node, 'SIGCONT')
      expect(await together(backend, b.backend)).toBeLessThan(3_000)
      await comes('the end of the first service', a.over)
      expect(b.over()).toBe(false)
    } finally {
      await at.end()
    }
  }, 150_000)

  test('one that cannot read its lock keeps the other from the folder until its backend program has stopped, however slow that is', async () => {
    const at = pair('slow')
    try {
      const a = at.start(false)
      await comes('the first service', () => a.said.includes('READY'), a)
      const backend = a.backend()!
      await still(at.home, backend)
      writeFileSync(at.unread, '')
      await comes('its giving up', () => a.said.includes('; stopping'), a)
      const b = at.start(true)
      await comes('an answer from the second service', () => b.over() || b.said.includes('READY'), b)
      // Asked with the first program still there: it stands still, and has the database open
      expect([hasDatabase(backend), hasDatabase(b.backend()), b.said.match(/READY|ERROR .*/)?.[0]]).toEqual([true, false, 'ERROR already_running'])
      rmSync(at.unread)
      process.kill(backend, 'SIGCONT')
      await comes('the end of the first service', a.over)
      // It has let the lock go, so the next has it without waiting
      expect(existsSync(at.lock)).toBe(false)
      const next = at.start(true)
      await comes('the next service', () => next.said.includes('READY'), next)
    } finally {
      await at.end()
    }
  }, 150_000)

  test('one that could not read its lock for long while it was starting does not go on to run beside the other', async () => {
    const at = pair('starting')
    try {
      // The database is there first, since one whose first making is cut short cannot be opened
      const maker = at.start(true, true)
      await comes('the database', maker.over)
      expect(maker.said).toContain('backend: stopped')
      const a = at.start(false)
      await comes('the first backend program', () => a.backend() !== undefined && readFileSync(at.lock, 'utf8').includes('"program"'), a)
      const backend = a.backend()!
      process.kill(backend, 'SIGSTOP')
      writeFileSync(at.unread, '')
      // Longer than any service goes on without reading its lock
      await pause(17_000)
      rmSync(at.unread)
      process.kill(backend, 'SIGCONT')
      const b = at.start(true)
      await comes('the second service', () => b.said.includes('READY'), b)
      expect(hasDatabase(backend) && hasDatabase(b.backend())).toBe(false)
      expect([a.said.match(/ERROR .*/)?.[0], a.over(), b.over()]).toEqual(['ERROR lock_unread', true, false])
    } finally {
      await at.end()
    }
  }, 150_000)
})
