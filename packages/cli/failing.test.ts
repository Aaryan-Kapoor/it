// What It says of a failure of its own: the kind of error, the system's code, the step the
// service was at and where in It's own source the error was thrown, and never anything of the
// person's. Every test has a folder of its own and a fresh copy of the modules.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

type Usage = typeof import('./src/usage')
type Failing = typeof import('./src/failing')
let home: string
let usage: Usage
let failing: Failing
let Problem: typeof import('./src/lib').Problem
const spool = () => path.join(home, 'usage.jsonl')
const note = () => path.join(home, 'running.json')
const lines = (): { name: string; properties: Record<string, unknown> }[] =>
  existsSync(spool())
    ? readFileSync(spool(), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
/** An error with the stack a runtime would have given it. */
const thrown = (stack: string[], make: () => Error = () => new TypeError('the words of the error, which name /home/ana/My Project')): Error => {
  const err = make()
  err.stack = [`${err.name}: ${err.message}`, ...stack.map((l) => `    at ${l}`)].join('\n')
  return err
}

beforeEach(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), 'it-failing-test-'))
  process.env.IT_HOME = home
  for (const name of ['IT_TELEMETRY_ENABLED', 'DO_NOT_TRACK', 'CI']) delete process.env[name]
  process.env.IT_TELEMETRY_URL = 'http://127.0.0.1:9/usage'
  // Deciding whether to send is given up on after a quarter of a second, and a disk that is slow
  // to write takes that long by itself. This clock stands still but where a test moves it.
  vi.useFakeTimers({ toFake: ['performance'] })
  vi.resetModules()
  usage = await import('./src/usage')
  failing = await import('./src/failing')
  ;({ Problem } = await import('./src/lib'))
})
afterEach(() => {
  failing.endRun()
  vi.useRealTimers()
  rmSync(home, { recursive: true, force: true })
})

describe('where an error was thrown', () => {
  test('a file of It’s own source is named with its line and column, as the standalone program gives it', () => {
    const err = thrown([
      'up (packages/cli/src/serve/backend.ts:2182:9)',
      'async startBackend (packages/cli/src/serve/backend.ts:2426:13)',
      'packages/cli/src/serve/index.ts:228',
      'moduleEvaluation (native:1:11)',
    ])
    expect(failing.framesOf(err)).toBe('packages/cli/src/serve/backend.ts:2182:9,packages/cli/src/serve/backend.ts:2426:13,packages/cli/src/serve/index.ts:228')
  })
  test('a path on the machine is never a place, whatever it looks like', () => {
    const err = thrown([
      'run (/home/ana/My Project/packages/cli/src/main.ts:10:2)',
      'C:\\Users\\Ana Maria\\it\\packages\\cli\\src\\main.ts:4:1',
      'load (file:///home/ana/.it/bin/it.mjs:1:2)',
      'x (../../packages/cli/src/main.ts:1:1)',
      'y (packages/cli/src/../../../../etc/passwd.ts:1:1)',
      'readFileSync (unknown)',
    ])
    // Several in a row that are not It's own are said once
    expect(failing.framesOf(err)).toBe('ext')
    expect(failing.framesOf(err)).not.toMatch(/ana|Users|home/i)
  })
  test('at most six places, a library between two of It’s own is said once, and none after the last of It’s own', () => {
    const own = (n: number) => `f (packages/cli/src/a.ts:${n}:1)`
    const lib = 'g (node_modules/convex/dist/esm/browser/http_client.js:10:3)'
    expect(failing.framesOf(thrown([own(1), lib, lib, own(2), lib]))).toBe('packages/cli/src/a.ts:1:1,ext,packages/cli/src/a.ts:2:1')
    expect(failing.framesOf(thrown([1, 2, 3, 4, 5, 6, 7, 8].map(own))).split(',')).toHaveLength(6)
  })
  test('what is no error, and an error with no stack, name no place', () => {
    expect(failing.framesOf('a string that was thrown')).toBe('none')
    expect(failing.framesOf(thrown([]))).toBe('none')
    expect(failing.framesOf(null)).toBe('none')
  })
  test('whatever a stack holds, what is made of it is something that may be sent', () => {
    const odd = [
      'packages/cli/src/a.ts:1:1, and more words (x:1:1)',
      '(((',
      'a (b) (c:1:2)',
      'own:1:2',
      `${'p/'.repeat(200)}x.ts:1:1`,
      'packages/cli/src/a.ts:99999999:1',
      'packages/cli/src/Ana’s notes.ts:1:1',
      'f (packages/cli/src/a.ts:1:1)\u0000',
      '',
    ]
    for (const line of odd) expect(failing.framesOf(thrown([line])), line).toMatch(usage.FRAMES_SHAPE)
    expect(failing.framesOf(thrown(odd))).toMatch(usage.FRAMES_SHAPE)
  })
  test('an error made outside It’s own source names no path of this machine', () => {
    const place = failing.framesOf(new Error('made in this test'))
    expect(place).toMatch(usage.FRAMES_SHAPE)
    expect(place).not.toContain(path.basename(__dirname))
  })
})

describe('the kind of an error and the system’s code for it', () => {
  test('the kind is the name of the class where that is one word, and never the error’s words', () => {
    expect(failing.kindOf(new TypeError('x'))).toBe('TypeError')
    expect(failing.kindOf(new DOMException('timed out', 'TimeoutError'))).toBe('TimeoutError')
    expect(failing.kindOf('thrown text')).toBe('Thrown')
    expect(failing.kindOf(Object.assign(new Error('x'), { name: 'Ana’s error in /home/ana' }))).toBe('Other')
    expect(failing.kindOf(Object.assign(new Error('x'), { name: 42 }))).toBe('Other')
  })
  test('the code is the system’s own word, and anything else is none', () => {
    expect(failing.systemCodeOf(Object.assign(new Error('x'), { code: 'ENOSPC' }))).toBe('ENOSPC')
    expect(failing.systemCodeOf(Object.assign(new Error('x'), { code: 'ERR_INVALID_ARG_TYPE' }))).toBe('ERR_INVALID_ARG_TYPE')
    for (const code of ['enoent', 'E NO', '/home/ana', 13, undefined, 'X'.repeat(10)])
      expect(failing.systemCodeOf(Object.assign(new Error('x'), { code }))).toBe('none')
    expect(failing.systemCodeOf(null)).toBe('none')
  })
  test('how a program ended is one of a few words', () => {
    expect(usage.exitOf({ code: null, signal: 'SIGKILL' })).toBe('SIGKILL')
    expect(usage.exitOf({ code: null, signal: 'SIGUSR2' })).toBe('signal other')
    expect(usage.exitOf({ code: 101, signal: null })).toBe('code 101')
    expect(usage.exitOf({ code: 77, signal: null })).toBe('code other')
    expect(usage.exitOf({ code: null, signal: null })).toBe('code other')
    expect(usage.exitOf(undefined)).toBe('none')
  })
  test('a start that fails again and again is counted when its tries first fall in each band', () => {
    const counted = Array.from({ length: 300 }, (_, i) => i + 1).filter(usage.firstOfBand)
    expect(counted).toEqual([1, 2, 6, 21, 101])
    expect(counted.map(usage.triesBand)).toEqual(['1', '2 to 5', '6 to 20', '21 to 100', 'over 100'])
  })
})

describe('what is counted of a failure', () => {
  test('a command ended by an error that is none of It’s problems leaves its kind and place, and none of its words', () => {
    usage.begin()
    failing.commandCrashed(
      'create',
      thrown(['publish (packages/cli/src/publish.ts:40:11)'], () => Object.assign(new Error('ENOENT: /home/ana/secret.html'), { code: 'ENOENT' })),
    )
    const [line] = lines()
    expect(line).toMatchObject({
      name: 'command.crashed',
      properties: { command: 'create', kind: 'Error', code: 'ENOENT', frames: 'packages/cli/src/publish.ts:40:11' },
    })
    expect(readFileSync(spool(), 'utf8')).not.toMatch(/ana|secret/)
  })
  test('a problem of It’s own that has no word is counted as a problem, and a command nobody named as other', () => {
    usage.begin()
    failing.commandCrashed('rm -rf /home/ana', new Problem('It could not do that with /home/ana/thing.'))
    expect(lines()[0]).toMatchObject({ name: 'command.crashed', properties: { command: 'other', kind: 'Problem', code: 'none' } })
    expect(readFileSync(spool(), 'utf8')).not.toContain('ana')
  })
  test('an event whose place is not a place of It’s own is not recorded at all', () => {
    usage.begin()
    const program = usage.thisProgram()
    const crash = {
      command: 'create',
      kind: 'Error',
      code: 'none',
      version: program.version,
      build: program.installed,
      os: program.os,
      arch: program.arch,
    } as const
    for (const frames of ['/home/ana/x.ts:1:1', 'packages/cli/src/a.ts:1:1 and words', 'ext,ext,ext,ext,ext,ext,ext', 'packages/Ana/src/a.ts:1:1', ''])
      usage.record('command.crashed', { ...crash, frames })
    for (const kind of ['two words', 'a/b', '']) usage.record('command.crashed', { ...crash, frames: 'none', kind })
    for (const code of ['enoent', 'EACCES /home/ana', '']) usage.record('command.crashed', { ...crash, frames: 'none', code })
    expect(lines()).toEqual([])
    usage.record('command.crashed', { ...crash, frames: 'packages/cli/src/a.ts:1:1,ext,own:2:1375' })
    expect(lines()).toHaveLength(1)
  })
  test('a failure of the service is sent at once by the service that failed', async () => {
    usage.begin()
    const bodies: string[] = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        bodies.push(body)
        res.writeHead(204).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The test server has no port.')
    process.env.IT_TELEMETRY_URL = `http://127.0.0.1:${address.port}/usage`
    try {
      failing.step('functions')
      await failing.serviceCrashed(thrown(['load (packages/cli/src/serve/backend.ts:1900:3)']))
      expect(bodies).toHaveLength(1)
      const [event] = JSON.parse(bodies[0]!).events
      expect(event).toMatchObject({
        name: 'service.crashed',
        properties: { kind: 'TypeError', code: 'none', frames: 'packages/cli/src/serve/backend.ts:1900:3', phase: 'functions' },
      })
      expect(bodies[0]).not.toMatch(/ana|My Project/)
      // Sent, so nothing is left to be sent a second time
      expect(lines()).toEqual([])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
  test('where it cannot be sent it is left for the next service, with what this one still held in memory', async () => {
    usage.begin()
    const sender = usage.startSender({ post: async () => false, everyMs: 0 })
    usage.record('service.started', usage.thisProgram())
    expect(lines()).toEqual([])
    await failing.serviceCrashed(thrown(['f (packages/cli/src/connector.ts:5:5)']))
    expect(lines().map((l) => l.name)).toEqual(['service.started', 'service.crashed'])
    // What was left is held no longer, so stopping the sender does not leave it twice
    sender.stop()
    expect(lines().map((l) => l.name)).toEqual(['service.started', 'service.crashed'])
  })
  test('nothing is sent or left where reporting is off, or has not begun', async () => {
    await failing.serviceCrashed(new Error('before counting began'))
    expect(existsSync(spool())).toBe(false)
    usage.begin()
    usage.set(false)
    await failing.serviceCrashed(new Error('while it is off'))
    failing.commandCrashed('create', new Error('while it is off'))
    expect(existsSync(spool())).toBe(false)
  })
})

describe('a failure across turning reporting off and on', () => {
  test('a failure that could not be sent is not left under the id made when reporting was turned on again', async () => {
    usage.begin()
    let held: (() => void) | undefined
    const asked = new Promise<void>((resolve) => {
      held = resolve
    })
    let answer: ((code: number) => void) | undefined
    const server = http.createServer((req, res) => {
      req.resume()
      answer = (code) => res.writeHead(code).end()
      held!()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The test server has no port.')
    process.env.IT_TELEMETRY_URL = `http://127.0.0.1:${address.port}/usage`
    try {
      const sent = failing.serviceCrashed(thrown(['f (packages/cli/src/connector.ts:5:5)']))
      await asked
      // Reporting is turned off and on again while the failure is being sent, and the receiver then fails
      const before = usage.generation()
      usage.set(false)
      usage.set(true)
      expect(usage.generation()).not.toBe(before)
      answer!(500)
      await sent
      expect(lines()).toEqual([])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
  test('a failure is not sent under an id made after it happened', async () => {
    usage.begin()
    const bodies: string[] = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        bodies.push(body)
        res.writeHead(204).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The test server has no port.')
    process.env.IT_TELEMETRY_URL = `http://127.0.0.1:${address.port}/usage`
    try {
      const before = usage.generation()!
      usage.set(false)
      usage.set(true)
      await expect(
        usage.sendNow('service.lost', { phase: 'running', uptime: 'under 1 second', version: '0.1.45', os: 'linux', arch: 'x64' }, 2500, before),
      ).resolves.toBe(false)
      expect(bodies).toEqual([])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('a connector that cannot start', () => {
  /** A stand-in for the receiver, which keeps the events it is sent. */
  const receiver = async (beforeAnswering: (received: number) => void = () => {}) => {
    const events: { name: string; properties: Record<string, unknown>; installation: string }[] = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        const { installation, events: sent } = JSON.parse(body)
        events.push(...sent.map((e: object) => ({ ...e, installation })))
        beforeAnswering(events.length)
        res.writeHead(204).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The test server has no port.')
    process.env.IT_TELEMETRY_URL = `http://127.0.0.1:${address.port}/usage`
    return { events, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
  }
  /** Runs the service's connector loop with a connector that fails to start every time, for as many tries as are asked. */
  const failing = async (tries: number, error: () => unknown = () => new Problem('It’s folder has a name too long for this system.', 'home_unfit')) => {
    let started = 0
    vi.doMock('./src/connector', async (original) => ({
      ...(await original<typeof import('./src/connector')>()),
      runConnector: async () => {
        started++
        throw error()
      },
    }))
    writeFileSync(path.join(home, 'machine.json'), JSON.stringify({ id: 'machine-1' }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { connector } = await import('./src/serve/index')
    const asked = new AbortController()
    const ran = connector(
      () => {},
      asked.signal,
      () => 'SIGTERM',
    )
    // Each try is followed by a pause of half a minute before the next, and its report goes over
    // the network, which is given its turn between the pauses
    const turn = () => new Promise<void>((resolve) => setImmediate(resolve))
    while (started < tries) {
      await vi.advanceTimersByTimeAsync(30_000)
      await turn()
    }
    expect(started).toBe(tries)
    asked.abort()
    await ran
    vi.useRealTimers()
    vi.doUnmock('./src/connector')
  }

  test('reports its failure itself, at once, in the first try of each band and no other', async () => {
    usage.begin()
    const { events, close } = await receiver()
    try {
      await failing(6)
      await vi.waitFor(() => expect(events.map((e) => e.properties.tries)).toEqual(['1', '2 to 5', '6 to 20']), { timeout: 5000 })
      expect(events.map((e) => e.name)).toEqual(['service.failed', 'service.failed', 'service.failed'])
      expect(events[0]!.properties).toMatchObject({ what: 'home_unfit', code: 'none' })
      // Sent, so nothing is left to be sent a second time
      expect(lines()).toEqual([])
    } finally {
      await close()
    }
  })
  test('an error that is none of It’s problems is sent as a failure and as a crash, both under one id', async () => {
    usage.begin()
    const { events, close } = await receiver()
    try {
      await failing(1, () => thrown(['run (packages/cli/src/connector.ts:5:5)']))
      await vi.waitFor(() => expect(events.map((e) => e.name)).toEqual(['service.failed', 'service.crashed']), { timeout: 5000 })
      expect(events[1]!.properties).toMatchObject({ kind: 'TypeError', frames: 'packages/cli/src/connector.ts:5:5' })
      expect(events[1]!.installation).toBe(events[0]!.installation)
      expect(lines()).toEqual([])
    } finally {
      await close()
    }
  })
  test('where reporting is turned off and on again while the failure is sent, its crash is not sent under the new id', async () => {
    usage.begin()
    const { events, close } = await receiver((received) => {
      if (received !== 1) return
      usage.set(false)
      usage.set(true)
    })
    try {
      await failing(1, () => thrown(['run (packages/cli/src/connector.ts:5:5)']))
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(events.map((e) => e.name)).toEqual(['service.failed'])
      expect(lines()).toEqual([])
    } finally {
      await close()
    }
  })
  test('one that Windows refused its lock is noted for as long as that is why it does not run', async () => {
    process.env.DO_NOT_TRACK = '1'
    const { connectorRefused, refusedLock } = await import('./src/refused')
    // As a service before this one left it, under a number that a program has again
    writeFileSync(path.join(home, 'connector-refused.json'), JSON.stringify({ pid: process.pid }))
    expect(connectorRefused()).toBe(true)
    const windows = () => {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
      Object.defineProperty(process, 'platform', { value: 'win32' })
      try {
        return refusedLock(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }), path.join(home, 'connector.lock'))
      } finally {
        Object.defineProperty(process, 'platform', platform)
      }
    }
    // Refused once, it finds the claim it made itself at its next tries, and is told that another has the lock
    const held = new Problem('A connector is already running for this folder.', 'already_running')
    const errors = [windows(), held, held, new Problem('It’s folder has a name too long for this system.', 'home_unfit'), held]
    const noted: boolean[] = []
    await failing(errors.length, () => {
      noted.push(connectorRefused())
      return errors[noted.length - 1]
    })
    expect(noted).toEqual([false, true, true, true, false])
    expect(connectorRefused()).toBe(false)
  })
  test('sends nothing and leaves nothing where reporting is turned off', async () => {
    usage.begin()
    process.env.DO_NOT_TRACK = '1'
    const { events, close } = await receiver()
    try {
      await failing(2)
      expect(events).toEqual([])
      expect(lines()).toEqual([])
    } finally {
      await close()
    }
  })
})

describe('the note of a run', () => {
  const run = (over: Record<string, unknown> = {}) => ({
    pid: 2 ** 22 + 12345,
    version: '0.1.45',
    phase: 'backend',
    started: Date.now() - 600_000,
    under: usage.generation(),
    ...over,
  })
  beforeEach(() => usage.begin())
  test('a service notes its run with the step it is at, and takes the note away as it ends', () => {
    expect(failing.beginRun()).toBeNull()
    failing.step('door')
    expect(JSON.parse(readFileSync(note(), 'utf8'))).toMatchObject({ pid: process.pid, phase: 'door' })
    failing.endRun()
    expect(existsSync(note())).toBe(false)
  })
  test('a note left by a program that is gone says the run before was lost, at which step and after how long', () => {
    writeFileSync(note(), JSON.stringify(run()))
    // Last written five minutes into the run
    const last = new Date(Date.now() - 300_000)
    utimesSync(note(), last, last)
    expect(failing.beginRun()).toEqual({ phase: 'backend', uptime: '1 to 10 minutes', version: '0.1.45' })
    expect(JSON.parse(readFileSync(note(), 'utf8')).pid).toBe(process.pid)
  })
  test('a note of a program that is running and wrote it lately is another service’s, and is left alone', () => {
    writeFileSync(note(), JSON.stringify(run({ pid: process.ppid })))
    const before = readFileSync(note(), 'utf8')
    expect(failing.beginRun()).toBeNull()
    failing.step('door')
    failing.endRun()
    expect(readFileSync(note(), 'utf8')).toBe(before)
  })
  test('a run is said to be lost under the id it began under, and never under one made after it', () => {
    writeFileSync(note(), JSON.stringify(run()))
    const last = new Date(Date.now() - 300_000)
    utimesSync(note(), last, last)
    usage.set(false)
    usage.set(true)
    expect(failing.beginRun()).toBeNull()
    // This run is noted under the new id
    expect(JSON.parse(readFileSync(note(), 'utf8'))).toMatchObject({ pid: process.pid, under: usage.generation() })
  })
  test('while reporting is off no note is kept, and one left from before is taken away', () => {
    writeFileSync(note(), JSON.stringify(run()))
    const last = new Date(Date.now() - 300_000)
    utimesSync(note(), last, last)
    usage.set(false)
    expect(failing.beginRun()).toBeNull()
    failing.step('door')
    expect(existsSync(note())).toBe(false)
    // A run begun while it was off, and lost, is not said to be lost once it is on again
    usage.set(true)
    expect(failing.beginRun()).toBeNull()
  })
  test('turning reporting off and on takes the note of a running service away, and neither a step nor the beat writes it again', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    expect(failing.beginRun()).toBeNull()
    expect(existsSync(note())).toBe(true)
    usage.set(false)
    expect(existsSync(note())).toBe(false)
    usage.set(true)
    failing.step('running')
    vi.advanceTimersByTime(60_000)
    expect(existsSync(note())).toBe(false)
  })
  test('a note being written while another program turns reporting off is taken away once it is written', async () => {
    // Reporting is turned off after the run has looked and before its note has its name, as a
    // program of its own could do it while the note is written
    vi.resetModules()
    const lib = await import('./src/lib')
    const racing = { usage: await import('./src/usage'), failing: await import('./src/failing') }
    const write = lib.writePrivate
    let elsewhere: (() => void) | undefined
    const spy = vi.spyOn(lib, 'writePrivate').mockImplementation((file, data) => {
      if (String(file).endsWith('running.json') && elsewhere) {
        const off = elsewhere
        elsewhere = undefined
        off()
      }
      write(file, data)
    })
    try {
      racing.usage.begin()
      expect(racing.failing.beginRun()).toBeNull()
      expect(existsSync(note())).toBe(true)
      elsewhere = () => racing.usage.set(false)
      racing.failing.step('door')
      expect(elsewhere).toBeUndefined()
      expect(existsSync(note())).toBe(false)
    } finally {
      racing.failing.endRun()
      spy.mockRestore()
    }
  })
  test('a run takes away only a note of its own, and leaves one a later run wrote', () => {
    expect(failing.beginRun()).toBeNull()
    const later = JSON.stringify(run({ pid: process.ppid, under: usage.generation() }))
    writeFileSync(note(), later)
    failing.endRun()
    expect(readFileSync(note(), 'utf8')).toBe(later)
  })
  test('a note that is not as It wrote it says nothing, and the run is noted anew', () => {
    for (const text of [
      'not json',
      '[]',
      JSON.stringify(run({ phase: '/home/ana' })),
      JSON.stringify(run({ version: 'the newest' })),
      JSON.stringify(run({ started: 'then' })),
    ]) {
      writeFileSync(note(), text)
      expect(failing.beginRun(), text).toBeNull()
      expect(JSON.parse(readFileSync(note(), 'utf8')).pid).toBe(process.pid)
      failing.endRun()
    }
  })
})

describe('reporting turned off by another program while the service runs', () => {
  let scratch: string
  let off: string
  beforeAll(async () => {
    scratch = mkdtempSync(path.join(os.tmpdir(), 'it-failing-off-'))
    off = path.join(scratch, 'off.mjs')
    writeFileSync(path.join(scratch, 'entry.ts'), `import { set } from ${JSON.stringify(path.join(__dirname, 'src/usage'))}\nset(false)\n`)
    await build({
      entryPoints: [path.join(scratch, 'entry.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: off,
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
      loader: { '.md': 'text', '.txt': 'text' },
      logLevel: 'silent',
    })
  })
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))
  test('the note goes, and the service that runs on writes it no more and keeps it fresh no more', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    usage.begin()
    expect(failing.beginRun()).toBeNull()
    expect(existsSync(note())).toBe(true)
    // As \`it telemetry off\` does it, in a program of its own
    execFileSync(process.execPath, [off], { env: { ...process.env, IT_HOME: home }, stdio: 'ignore' })
    expect(existsSync(path.join(home, 'telemetry-off'))).toBe(true)
    expect(existsSync(note())).toBe(false)
    failing.step('door')
    vi.advanceTimersByTime(60_000)
    expect(existsSync(note())).toBe(false)
  })
})
