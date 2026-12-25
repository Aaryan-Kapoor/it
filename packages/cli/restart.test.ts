// How It comes back as the program an upgrade asked for on the site has put in place: by the new
// program's setup on Linux and macOS, by ending with the restart code under the Windows launcher,
// and not by itself where a person started It by hand.
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { afterUpgrade } from './src/connector'
import { Problem } from './src/lib'
import { alone } from './src/serve/backend'
import { endedWithin, launcherAsWritten, launcherStartsAgain, RESTART_CODE, restartWay, windowsLauncher } from './src/service'

const stand = vi.hoisted(() => ({ connectorEnds: 0, refused: undefined as Error | undefined, ran: 0, notOurs: false }))
// The connector the service runs, as a stand-in that stops at once with the code a test gives
// it, and says as the real one does whether its machine is not one of It's machines any more
vi.mock('./src/connector', async (original) => ({
  ...(await original<typeof import('./src/connector')>()),
  runConnector: async () => {
    if (stand.refused) throw stand.refused
    stand.ran++
    process.exitCode = stand.connectorEnds
    return stand.notOurs
  },
}))

const done = { from: '0.1.0', to: '0.1.1', program: path.join(os.tmpdir(), 'it-new', 'it.exe') }
/** What the connector told the site and how it stopped, for each way. */
const watch = (tell: (said: object) => Promise<unknown> = async () => {}) => {
  const said: object[] = []
  const lines: string[] = []
  const stops: number[] = []
  return {
    said,
    lines,
    stops,
    with: {
      say: (line: string) => void lines.push(line),
      tell: (s: object) => {
        said.push(s)
        return tell(s)
      },
      stop: (code: number) => void stops.push(code),
    },
  }
}

describe('what follows an upgrade asked for on the site, once the new program is in place', () => {
  afterEach(() => void vi.useRealTimers())

  test('under the Windows launcher, the site is told the machine is starting again, and the service stops with the restart code', async () => {
    const w = watch()
    const run = vi.fn()
    await afterUpgrade(done, 'launcher', { ...w.with, run: run as never })
    expect(w.said).toEqual([{ state: 'restarting', version: '0.1.1' }])
    expect(w.stops).toEqual([RESTART_CODE])
    // Nothing is started outside the task: the launcher starts the new program itself
    expect(run).not.toHaveBeenCalled()
    expect(w.lines).toEqual(['upgrade: starting again as 0.1.1'])
  })

  test('an It from before the restarting state refuses it, and is told that the machine is still at work instead', async () => {
    const w = watch(async (s) => {
      if ((s as { state: string }).state === 'restarting') throw Object.assign(new Error('ArgumentValidationError'), { code: 'invalid' })
    })
    await afterUpgrade(done, 'launcher', w.with)
    expect(w.said).toEqual([
      { state: 'restarting', version: '0.1.1' },
      { state: 'working', version: '0.1.1' },
    ])
    expect(w.stops).toEqual([RESTART_CODE])
  })

  test('a site that does not answer is waited for only a few seconds, and the service starts again as the new program all the same', async () => {
    vi.useFakeTimers()
    const w = watch(() => new Promise(() => {}))
    const after = afterUpgrade(done, 'launcher', w.with)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(w.stops).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    await after
    expect(w.stops).toEqual([RESTART_CODE])
  })

  test('started by hand, the program is in place and the site says so, and nothing is stopped or started', async () => {
    const w = watch()
    const run = vi.fn()
    await afterUpgrade(done, 'by hand', { ...w.with, run: run as never })
    expect(w.said).toEqual([{ state: 'installed', version: '0.1.1' }])
    expect(w.stops).toEqual([])
    expect(run).not.toHaveBeenCalled()
  })

  test('on Linux and macOS, the new program’s setup is started as before, and a setup that fails is said on the site', async () => {
    const w = watch()
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
    const run = vi.fn(() => child)
    await afterUpgrade(done, 'setup', { ...w.with, run: run as never })
    expect(run).toHaveBeenCalledWith(done.program, ['setup'], expect.objectContaining({ detached: true, stdio: 'ignore' }))
    expect(w.stops).toEqual([])
    expect(w.said).toEqual([])
    child.emit('exit', 1, null)
    expect(w.said).toEqual([{ state: 'failed', why: 'It 0.1.1 is in place on that machine, and It could not be started again as it. Run `it setup` there.' }])
  })

  test('the Windows launcher is left as it was: cmd.exe reads it as it runs it', async () => {
    const before = process.env.IT_HOME
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-restart-'))
    try {
      process.env.IT_HOME = folder
      const file = path.join(folder, 'bin', 'it-service.cmd')
      mkdirSync(path.dirname(file), { recursive: true })
      const launcher = windowsLauncher(['C:\\it\\bin\\it.exe', 'serve', '--supervised'], { IT_HOME: folder })
      writeFileSync(file, launcher)
      await afterUpgrade(done, 'launcher', watch().with)
      expect(readFileSync(file, 'utf8')).toBe(launcher)
    } finally {
      if (before === undefined) delete process.env.IT_HOME
      else process.env.IT_HOME = before
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

describe('which way It comes back after an upgrade', () => {
  test('a service nobody started with --supervised was started by hand, on every system', () => {
    const argv = process.argv
    try {
      process.argv = [process.execPath, 'it.mjs', 'serve']
      expect(restartWay()).toBe('by hand')
    } finally {
      process.argv = argv
    }
  })

  test('a Windows launcher starts the program again after it ends with a failure, and one without the loop is not counted on to', () => {
    const launcher = windowsLauncher(['C:\\it\\bin\\it.exe', 'serve', '--supervised'], { IT_HOME: 'C:\\it' })
    expect(launcherStartsAgain(launcher)).toBe(true)
    expect(launcherStartsAgain(launcher.replace(' & goto again)', ')'))).toBe(false)
    // As every It up to 0.1.51 wrote it, with what follows the program on lines of their own
    const earlier = upTo0151(launcher)
    expect(launcherStartsAgain(earlier)).toBe(true)
    expect(launcherAsWritten(earlier, ['C:\\it\\bin\\it.exe', 'serve', '--supervised'])).toBe(false)
    expect(launcherStartsAgain(earlier.replace('goto again\r\n', ''))).toBe(false)
    expect(launcherStartsAgain(earlier.replace('if %errorlevel% equ 0 exit /b 0\r\n', ''))).toBe(false)
    expect(launcherStartsAgain('@echo off\r\n"C:\\it\\bin\\it.exe" serve\r\n')).toBe(false)
    expect(launcherStartsAgain('')).toBe(false)
  })

  test('a launcher this version wrote is known as its own whatever settings it was given, and one an earlier version wrote another way is not', () => {
    const cmd = ['C:\\it\\bin\\it.exe', 'serve', '--supervised', '--log', 'C:\\it\\logs\\it.log']
    const launcher = windowsLauncher(cmd, { IT_HOME: 'C:\\it', PATH: 'C:\\a;C:\\b' })
    expect(launcherAsWritten(launcher, cmd)).toBe(true)
    expect(launcherAsWritten(launcher.replace('ping -n 6', 'ping -n 11'), cmd)).toBe(false)
    expect(launcherAsWritten(launcher, [...cmd.slice(0, -1), 'D:\\elsewhere.log'])).toBe(false)
  })
})

describe('the service, stopped to be started again as a newer It', () => {
  const before = { home: process.env.IT_HOME, url: process.env.IT_URL }
  let folder = ''
  afterEach(() => {
    process.exitCode = undefined
    for (const [name, was] of [
      ['IT_HOME', before.home],
      ['IT_URL', before.url],
    ] as const)
      if (was === undefined) delete process.env[name]
      else process.env[name] = was
    if (folder) rmSync(folder, { recursive: true, force: true })
  })
  /** Runs the service on a machine whose backend is elsewhere, with a connector that stops with `code`. */
  const served = async (code: number) => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-restart-serve-'))
    process.env.IT_HOME = folder
    process.env.IT_URL = 'http://127.0.0.1:9'
    writeFileSync(path.join(folder, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the laptop', token: 'x' }))
    stand.connectorEnds = code
    const { serve } = await import('./src/serve')
    const lines: string[] = []
    await serve((line) => void lines.push(line))
    return { code: process.exitCode, lines }
  }

  test('ends with the restart code, which is what has its launcher start it again at once', async () => {
    const { code, lines } = await served(RESTART_CODE)
    expect(code).toBe(RESTART_CODE)
    expect(lines.at(-1)).toBe('service stopped, to be started again by its launcher as the program installed now')
  })

  test('and one that stops to make way for a newer It installed by another command still ends as a failure, as it did', async () => {
    const { code, lines } = await served(1)
    expect(code).toBe(1)
    expect(lines.at(-1)).toBe('service stopped')
  })
})

// The launcher as setup writes it, run by cmd.exe as the task runs it, with a stand-in for the
// program: it ends with the restart code the first time and well the second. The launcher starts
// it again after the first, and stops after the second.
/** A launcher as every It up to 0.1.51 wrote it: what follows the program was on three lines of its own. */
const upTo0151 = (launcher: string) =>
  launcher.replace(
    ' && exit /b 0 || (ping -n 6 127.0.0.1 >nul 2>&1 & goto again)',
    '\r\nif %errorlevel% equ 0 exit /b 0\r\nping -n 6 127.0.0.1 >nul 2>&1\r\ngoto again',
  )

describe.skipIf(process.platform !== 'win32')('the Windows launcher, run by cmd.exe', () => {
  /**
   * How often a launcher starts its program where another, with a PATH so many letters longer, is
   * written over it as setup does: while the program runs, or, where `waited` says so, once its
   * shell has ended. The program ends with each of `codes` in turn.
   */
  const startsWhereWrittenOver = async (form: (launcher: string) => string, longer: number, { codes = [0], waited = false } = {}) => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-launcher-over-'))
    try {
      const count = path.join(folder, 'count.txt')
      const program = path.join(folder, 'serve.cjs')
      const file = path.join(folder, 'it-service.cmd')
      const next = path.join(folder, 'next.txt')
      const launcher = (more: number) =>
        windowsLauncher([process.execPath, program, 'serve', '--supervised'], { PATH: `${process.env.SystemRoot}\\System32;C:\\${'n'.repeat(1000 + more)}` })
      writeFileSync(file, form(launcher(0)))
      writeFileSync(next, launcher(longer))
      writeFileSync(
        program,
        `const fs = require('node:fs')
const n = (fs.existsSync(${JSON.stringify(count)}) ? Number(fs.readFileSync(${JSON.stringify(count)}, 'utf8')) : 0) + 1
fs.writeFileSync(${JSON.stringify(count)}, String(n))
if (n === 1 && !${waited}) fs.renameSync(${JSON.stringify(next)}, ${JSON.stringify(file)})
process.exit(n > 4 ? 0 : (${JSON.stringify(codes)}[n - 1] ?? 0))
`,
      )
      const shell = spawn('cmd.exe', ['/d', '/c', file], { cwd: folder, stdio: 'ignore', windowsHide: true })
      const over = new Promise((resolve) => shell.once('exit', resolve))
      if (waited) {
        while (!existsSync(count)) await new Promise((resolve) => setTimeout(resolve, 20))
        expect(endedWithin(shell.pid!, 30_000)).toBe(true)
        renameSync(next, file)
      }
      await over
      return Number(readFileSync(count, 'utf8'))
    } finally {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }
  const now = (launcher: string) => launcher

  test('starts the program as often as it should, whatever launcher setup writes over it while the program runs', { timeout: 120_000 }, async () => {
    const lengths = [0, 40, 300, 900, -20, -60, -300]
    expect(await Promise.all(lengths.map((longer) => startsWhereWrittenOver(now, longer)))).toEqual(lengths.map(() => 1))
    // Ended as a failure it is started again, and once
    expect(await Promise.all([300, 0, -300].map((longer) => startsWhereWrittenOver(now, longer, { codes: [1, 0] })))).toEqual([2, 2, 2])
  })

  test('up to 0.1.51 went on in the middle of what was written over it, and does not once its shell is waited for', { timeout: 120_000 }, async () => {
    const lengths = [0, 40, 300, -20, -300]
    // What this is for: the program was started a second time
    expect(await startsWhereWrittenOver(upTo0151, 300)).toBe(2)
    expect(await Promise.all(lengths.map((longer) => startsWhereWrittenOver(upTo0151, longer, { waited: true })))).toEqual(lengths.map(() => 1))
  })

  test('a shell that does not end is waited for no longer than is said', async () => {
    const shell = spawn('ping.exe', ['-n', '60', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
    try {
      const began = Date.now()
      expect(endedWithin(shell.pid!, 500)).toBe(false)
      expect(Date.now() - began).toBeLessThan(5000)
    } finally {
      shell.kill()
    }
  })

  test('starts the program again once it ends with the restart code, and stops once it ends well', () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-launcher-'))
    try {
      const count = path.join(folder, 'count.txt')
      const program = path.join(folder, 'serve.cjs')
      writeFileSync(
        program,
        `const fs = require('node:fs')
const file = process.env.IT_TEST_COUNT
const n = (fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0) + 1
fs.writeFileSync(file, String(n))
process.exit(n === 1 ? ${RESTART_CODE} : 0)
`,
      )
      const launcher = path.join(folder, 'it-service.cmd')
      writeFileSync(launcher, windowsLauncher([process.execPath, program, 'serve', '--supervised'], { IT_TEST_COUNT: count }))
      const r = spawnSync('cmd.exe', ['/d', '/c', launcher], { cwd: folder, encoding: 'utf8', windowsHide: true, timeout: 60_000 })
      expect(r.error).toBeUndefined()
      expect(readFileSync(count, 'utf8')).toBe('2')
      expect(r.status).toBe(0)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }, 90_000)
})

// #353: a second service for the same folder, started by a launcher of its own, finds the
// connector held by another, such as one a person started or a launcher a replaced task left
// running. It cannot tell which, so it never ends its own launcher: it waits, and once the other
// has gone it is started again by its launcher as the program installed now. Whether the other
// has gone is told by the connector's lock and the process it names, never by the note a
// connector writes beside it, which is missing while one starts and stops.
describe('a service that is the connector alone and finds another connector holding the folder', () => {
  const before = process.env.IT_HOME
  let folder = ''
  /** The other connector's hold on the folder's lock, which this process takes as a connector does. */
  let letGo: (() => void) | undefined
  let holding: Promise<unknown> | undefined
  const hold = async () => {
    let taken!: () => void
    const took = new Promise<void>((r) => {
      taken = r
    })
    const kept = new Promise<void>((r) => {
      letGo = r
    })
    holding = alone('connector', async () => {
      taken()
      await kept
    })
    await took
  }
  /** And the other goes, letting its lock go. */
  const gone = async () => {
    letGo?.()
    await holding
    letGo = undefined
    stand.refused = undefined
  }
  afterEach(async () => {
    await gone()
    vi.useRealTimers()
    stand.ran = 0
    stand.connectorEnds = 0
    process.exitCode = undefined
    if (before === undefined) delete process.env.IT_HOME
    else process.env.IT_HOME = before
    if (folder) rmSync(folder, { recursive: true, force: true })
  })
  const held = async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-restart-held-'))
    process.env.IT_HOME = folder
    writeFileSync(path.join(folder, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the laptop', token: 'x' }))
    await hold()
    stand.ran = 0
    stand.refused = new Problem('A connector is already running for this folder.', 'already_running')
    return (await import('./src/serve')).connector
  }
  /** Runs a service the launcher started, and says whether and how it has ended. */
  const waiting = (connector: Awaited<ReturnType<typeof held>>, lines: string[] = []) => {
    const state: { over?: boolean } = {}
    const ending = connector(
      (line) => void lines.push(line),
      new AbortController().signal,
      () => 'SIGTERM',
      true,
    ).then((failed) => {
      state.over = failed
      return failed
    })
    return { ending, state }
  }
  const dead = (): number => spawnSync(process.execPath, ['-e', '']).pid

  test('under the Windows launcher, waits for the other to go, saying so seldom, then ends to be started again, and the next start takes over', async () => {
    const connector = await held()
    vi.useFakeTimers()
    const lines: string[] = []
    const { ending, state } = waiting(connector, lines)
    // Twenty minutes of the other holding it, with no note of where it listens: waited out at longer and longer intervals, and said once
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(state.over).toBeUndefined()
    expect(lines).toEqual([
      'connector: could not start: already_running',
      'another It already runs the connector for this folder; this service waits for it to stop, and then starts again',
    ])
    // Half an hour on, that it is still waiting is said once more
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(state.over).toBeUndefined()
    expect(lines.at(-1)).toBe('another It still runs the connector for this folder; this service goes on waiting for it to stop')
    expect(lines).toHaveLength(3)
    // The other goes: within the longest wait, this one ends with the restart code, which its launcher answers, and has not run a connector itself
    await gone()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(await ending).toBe(true)
    expect(process.exitCode).toBe(RESTART_CODE)
    expect(lines.at(-1)).toBe('the connector that held this folder has stopped; this service ends to be started again as the program installed now')
    expect(stand.ran).toBe(0)
    // Started again by its launcher, as the program installed now, it takes the connector
    process.exitCode = undefined
    stand.connectorEnds = RESTART_CODE
    expect(
      await connector(
        () => {},
        new AbortController().signal,
        () => 'SIGTERM',
        true,
      ),
    ).toBe(true)
    expect(stand.ran).toBe(1)
  })

  test('a note of where the other listens that names a process long gone does not end the wait while the other holds the lock', async () => {
    const connector = await held()
    writeFileSync(path.join(folder, 'connector.json'), JSON.stringify({ pid: dead() }))
    vi.useFakeTimers()
    const { state } = waiting(connector)
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(state.over).toBeUndefined()
    expect(process.exitCode).toBeUndefined()
  })

  test('a lock the other let go and took again between two looks ends nothing, nor does one taken again just before the program started anew', async () => {
    const connector = await held()
    vi.useFakeTimers()
    const first = waiting(connector)
    await vi.advanceTimersByTimeAsync(10_000)
    // Let go and taken again before the service looks: at its look, the lock is held
    await gone()
    await hold()
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(first.state.over).toBeUndefined()
    // Let go for long enough that the service looks, it ends to be started again
    await gone()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(await first.ending).toBe(true)
    expect(process.exitCode).toBe(RESTART_CODE)
    // And before its launcher starts the program anew, another takes the lock: that one waits too, and does not end while it is held
    process.exitCode = undefined
    await hold()
    stand.refused = new Problem('A connector is already running for this folder.', 'already_running')
    const second = waiting(connector)
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(second.state.over).toBeUndefined()
    expect(process.exitCode).toBeUndefined()
    expect(stand.ran).toBe(0)
  })

  test('a lock whose holder is gone is no hold, though a process now has its number', async () => {
    const connector = await held()
    // The lock names this process's number and another start: the holder it names has ended, and the number is another's now
    const file = path.join(folder, 'connector.lock')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), started: '1' }))
    vi.useFakeTimers()
    const { ending } = waiting(connector)
    await vi.advanceTimersByTimeAsync(31_000)
    expect(await ending).toBe(true)
    expect(process.exitCode).toBe(RESTART_CODE)
  })

  test('anywhere else, waits for it as before, until it is asked to stop', async () => {
    const connector = await held()
    const lines: string[] = []
    const asked = new AbortController()
    const ending = connector(
      (line) => void lines.push(line),
      asked.signal,
      () => 'SIGTERM',
      false,
    )
    await new Promise((r) => setTimeout(r, 200))
    expect(lines).toEqual(['connector: could not start: already_running'])
    asked.abort()
    expect(await ending).toBe(false)
  })

  test('under the launcher, a service asked to stop while it waits stops, and ends well', async () => {
    const connector = await held()
    const asked = new AbortController()
    const ending = connector(
      () => {},
      asked.signal,
      () => 'SIGTERM',
      true,
    )
    await new Promise((r) => setTimeout(r, 200))
    asked.abort()
    expect(await ending).toBe(false)
    expect(process.exitCode).toBeUndefined()
  })

  test('another failure to start is waited out under the launcher as before, and does not end the service', async () => {
    const connector = await held()
    stand.refused = new Problem('It could not be reached.', 'offline')
    const asked = new AbortController()
    const ending = connector(
      () => {},
      asked.signal,
      () => 'SIGTERM',
      true,
    )
    let over = false
    void ending.then(() => {
      over = true
    })
    await new Promise((r) => setTimeout(r, 200))
    expect(over).toBe(false)
    asked.abort()
    expect(await ending).toBe(false)
  })
})

describe('a connector that stops because its machine is not one of It’s machines any more', () => {
  const before = process.env.IT_HOME
  let folder = ''
  const asked = new Set<AbortController>()
  /** A service whose connector has just stopped by itself, for that reason unless a test says otherwise, in a folder of its own: whether it has ended, and how. */
  const revoked = async (alone: boolean, notOurs = true) => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-restart-revoked-'))
    process.env.IT_HOME = folder
    writeFileSync(path.join(folder, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the laptop', token: 'x' }))
    stand.ran = 0
    stand.notOurs = notOurs
    const { connector } = await import('./src/serve')
    const stop = new AbortController()
    asked.add(stop)
    const state: { over?: boolean } = {}
    const ending = connector(
      () => {},
      stop.signal,
      () => 'SIGTERM',
      false,
      alone,
    ).then((failed) => {
      state.over = failed
      return failed
    })
    return { ending, state, stop }
  }
  afterEach(async () => {
    for (const stop of asked) stop.abort()
    asked.clear()
    vi.useRealTimers()
    stand.ran = 0
    stand.notOurs = false
    stand.connectorEnds = 0
    process.exitCode = undefined
    if (before === undefined) delete process.env.IT_HOME
    else process.env.IT_HOME = before
    if (folder) rmSync(folder, { recursive: true, force: true })
  })

  test('ends a service that is the connector alone, and ends it well, so that nothing starts it again (#426)', async () => {
    vi.useFakeTimers()
    const { ending, state } = await revoked(true)
    // Long after the connector said it had stopped, the service is not still there with nothing to run
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.over).toBe(false)
    expect(await ending).toBe(false)
    // It ends with the code the connector stopped with, which is no failure: systemd, launchd and the Windows launcher each leave such a service stopped
    expect(process.exitCode).toBe(0)
    expect(stand.ran).toBe(1)
  })

  test('ends it as a failure all the same where the connector stopped to be started again as a newer It', async () => {
    stand.connectorEnds = RESTART_CODE
    const { ending } = await revoked(true)
    expect(await ending).toBe(true)
    expect(process.exitCode).toBe(RESTART_CODE)
  })

  test('leaves the service running on the machine It runs on, where the site goes on being served, and a connector starts once the machine is enrolled anew', async () => {
    vi.useFakeTimers()
    const { ending, state, stop } = await revoked(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.over).toBeUndefined()
    expect(stand.ran).toBe(1)
    // `it setup` enrols the machine anew, and the connector starts as that machine
    writeFileSync(path.join(folder, 'machine.json'), JSON.stringify({ id: 'machine-2', name: 'the laptop', token: 'x' }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(stand.ran).toBe(2)
    expect(state.over).toBeUndefined()
    stop.abort()
    expect(await ending).toBe(false)
  })

  test('and one that is the connector alone goes on waiting where its connector stopped for another reason', async () => {
    vi.useFakeTimers()
    // Another connector took the folder's lock, say: the machine is still one of It's machines
    const { ending, state, stop } = await revoked(true, false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.over).toBeUndefined()
    expect(stand.ran).toBe(1)
    stop.abort()
    expect(await ending).toBe(false)
  })
})
