// The service that runs the backend: its settings file, the backend program it fetches, and
// what it does with the program once it has it. Where a test starts the backend, that is the
// real program, in a folder of its own, on ports the system gave. Nothing here reaches a
// remote: a small server on this machine stands in for the release the program is fetched from.
import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PORTS, PROTOCOL_VERSION, TAKES } from '@it/protocol'
import { ConvexHttpClient } from 'convex/browser'
import { makeFunctionReference } from 'convex/server'
import { build } from 'esbuild'
import { zipSync } from 'fflate'
import { exportJWK, generateKeyPair } from 'jose'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { refusedForAgent, tellWordForWord } from './src/arrives'
import { FUNCTIONS_HASH, functions } from './src/functions.generated'
import { ask, backendAt, Problem, VERSION } from './src/lib'
import { asAdmin, endOf, fetchProgram, type Running, startBackend } from './src/serve/backend'
import { cannotRunHere, doorKey, instanceName, makeConfig, noteLoaded, programFile, RELEASE, readConfig, type ServiceConfig } from './src/serve/config'
import { startDoor } from './src/serve/door'
import { afterSleep, erasing, opensAnew, reopening, standsAs, taker, teller, unless } from './src/serve/index'
import { networkCards } from './src/serve/network'
import { environment, launchdPlist, logFile, systemdUnit } from './src/service'
import * as usage from './src/usage'
import { bases } from './test-ports'

// Where this machine keeps its settings is nothing to these tests, which make a person's folder
// of their own and look for the service's definition there. The tests are started without it
// (see vitest.config.ts), and it is taken away here as well, since this file is also run by
// Bun's own runner, which does not read that.
delete process.env.XDG_CONFIG_HOME

/** The backend program on this machine: the one IT_BACKEND_BIN names, or the one the `convex` package keeps. */
const program = [process.env.IT_BACKEND_BIN, path.join(os.homedir(), '.cache/convex/binaries', RELEASE, 'convex-local-backend')].find(
  (file): file is string => Boolean(file) && existsSync(file!),
)

/** Something that has a port and says nothing on it. Null when the port is not free. */
const listening = (port: number, address = '127.0.0.1') =>
  new Promise<net.Server | null>((resolve) => {
    const server = net.createServer((socket) => socket.destroy())
    server.once('error', () => resolve(null)).listen(port, address, () => resolve(server))
  })
const closed = (server: net.Server | http.Server) => new Promise<void>((resolve) => server.close(() => resolve()))
/**
 * The base ports this file's tests take: each from a block of the file's own, below the ports
 * the system hands out by itself to whatever asks for one, and each held from when a test takes
 * it until the test is over, so that no other run of the tests on this machine has the same one.
 */
const ports = bases(24_000, 40)

const KEPT = ['IT_HOME', 'IT_PORT', 'IT_BACKEND_BIN', 'IT_URL', 'IT_SITE_URL', 'IT_TELEMETRY_URL'] as const
let before: Record<string, string | undefined>
let folder: string
/** Each test has an It folder of its own and a base port of its own, and nothing of whoever runs the tests. */
beforeEach(async () => {
  before = Object.fromEntries(KEPT.map((name) => [name, process.env[name]]))
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-serve-'))
  process.env.IT_HOME = folder
  process.env.IT_PORT = String(await ports.next())
  // Bun does not read vitest's reporting address. These tests use the same local destination,
  // which also lets the reporting-reset cases run when CI disables ordinary usage reporting.
  process.env.IT_TELEMETRY_URL = 'http://127.0.0.1:9/usage'
  if (program) process.env.IT_BACKEND_BIN = program
  delete process.env.IT_URL
  delete process.env.IT_SITE_URL
})
afterEach(async () => {
  for (const name of KEPT) {
    if (before[name] === undefined) delete process.env[name]
    else process.env[name] = before[name]
  }
  rmSync(folder, { recursive: true, force: true })
  // Given back last, when everything the test started on them has stopped
  await ports.release()
})
const refusal = (run: Promise<unknown>) =>
  run.then(
    () => undefined,
    (err) => (err instanceof Problem ? err.code : `not a refusal: ${String(err)}`),
  )
/**
 * A refusal's code, and with it what the refusal says of itself: for a backend program that
 * ended, that is what the program said. Where a start is refused for another reason than the
 * one a test looks for, what the test prints then says which.
 */
const refused = (run: Promise<unknown>) =>
  run.then(
    () => undefined,
    (err) => (err instanceof Problem ? { code: err.code, hint: err.hint } : { code: `not a refusal: ${String(err)}` }),
  )
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (what: () => boolean | Promise<boolean>, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await what()) return true
  return false
}

/** How long a service that a test started is given to stop after it: Bun gives a hook five seconds, and a slow machine needs more. */
const STOPPING = 30_000

/** A line that says only how long a step of a start took, past `SLOW_MS` (lib.ts): `timing: <step> <n>ms`. */
const TIMING = /^timing: [a-z][a-z_]* \d+ms$/
/**
 * A service's log as its lines, each without the moment it was written: what the service did, in
 * the order it did it. A line that says only how long a step took is left out: a slow or busy
 * machine writes one wherever a step happened to be slow, and it says nothing of what the
 * service did. Every other line stays, an unexpected one among them.
 */
const logLines = (text: string): string[] =>
  text
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(/^\S+ /, ''))
    .filter((line) => !TIMING.test(line))

/**
 * What a command says to do where It is not running and this folder registered no service. The
 * program is run here with a PATH that has no `systemctl`, so on Linux no systemd for the
 * person can be reached, as in a container, and the command says to keep `it serve` running
 * rather than send the person back to setup. Elsewhere the system can always keep It running.
 */
const NOT_RUNNING_HERE =
  process.platform === 'linux'
    ? 'Nothing can keep It running in the background on this machine, which has no systemd for your account that can be reached from here, as in a container. Run `it serve` in a terminal of your own and leave that terminal open, or under a supervisor of your own. `it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.'
    : 'Run `it setup`, which starts It and keeps it running in the background. `it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.'

describe.skipIf(process.platform === 'win32')('the look at whether a port is free, before the service starts', () => {
  /** Where each runtime the program runs under is on this machine. The standalone program runs under Bun, which hands a listener its connections at another moment than Node does. */
  const bun = (process.env.PATH ?? '')
    .split(path.delimiter)
    .map((dir) => path.join(dir, 'bun'))
    .find((file) => existsSync(file))
  let scratch = ''
  let probe = ''
  beforeAll(async () => {
    scratch = mkdtempSync(path.join(os.tmpdir(), 'it-look-'))
    probe = path.join(scratch, 'probe.mjs')
    // Looks at one port over and over for a while, as the service looks once when it starts, and says how long the slowest look took
    const contents = `
      import { portFree } from ${JSON.stringify(path.join(__dirname, 'src/serve/index'))}
      const [port, forMs] = process.argv.slice(2).map(Number)
      let looks = 0
      let slowest = 0
      let said = true
      process.stdout.write('looking\\n')
      for (const until = Date.now() + forMs; said === true && Date.now() < until; looks++) {
        const began = Date.now()
        said = await Promise.race([portFree(port), new Promise((held) => setTimeout(() => held('held up'), 3000))])
        slowest = Math.max(slowest, Date.now() - began)
      }
      process.stdout.write(JSON.stringify({ looks, slowest, said }), () => process.exit(0))
    `
    await build({
      stdin: { contents, resolveDir: __dirname, loader: 'ts' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: probe,
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
      loader: { '.md': 'text', '.txt': 'text' },
      logLevel: 'silent',
    })
  })
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))

  for (const [name, runtime] of [
    ['Node', process.execPath],
    ['Bun', bun],
  ] as const)
    test.skipIf(!runtime)(
      `under ${name}, something that connects while the port is being looked at, and waits there for an answer, never holds the look up`,
      async () => {
        const port = Number(process.env.IT_PORT)
        const child = spawn(runtime!, [probe, String(port), '1500'], { stdio: ['ignore', 'pipe', 'inherit'] })
        let out = ''
        child.stdout.on('data', (piece) => (out += piece))
        const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()))
        // Something that asks the port over and over, as a check of whether It is up does, and never lets go of a connection it was given
        const sockets: net.Socket[] = []
        let given = 0
        const knock = setInterval(() => {
          if (!out.startsWith('looking')) return
          const socket = net.connect(port, '127.0.0.1')
          sockets.push(socket)
          socket.on('error', () => {}).once('connect', () => given++)
        }, 1)
        try {
          await ended
          const { looks, slowest, said } = JSON.parse(out.slice(out.indexOf('\n') + 1)) as { looks: number; slowest: number; said: unknown }
          expect([said, slowest < 3000, looks > 0]).toEqual([true, true, true])
          // Bun hands a listener its connections while the look is still under way, so some were given to it in that time
          if (name === 'Bun') expect(given).toBeGreaterThan(0)
        } finally {
          clearInterval(knock)
          for (const socket of sockets) socket.destroy()
          child.kill('SIGKILL')
        }
      },
      30_000,
    )
})

describe('what the service tells the backend of how it stands', () => {
  const stands = { on: false, wanted: false, addresses: [] as string[], background: true, usage: true, tailnet: false, canTailnet: false }
  /** Something that is told, which notes what it was told and refuses what the test says it refuses. */
  const backendThat = (refuses: (said: Record<string, unknown>) => boolean = () => false) => {
    const told: Record<string, unknown>[] = []
    const failed: Record<string, unknown>[] = []
    return {
      told,
      failed,
      tell: async (said: Record<string, unknown>) => {
        if (refuses(said)) {
          failed.push(said)
          throw Object.assign(new Error('refused'), { code: 'refused' })
        }
        told.push(said)
      },
    }
  }

  test('it says how its door stands, whether It starts by itself from this folder, and whether usage counts are being sent', () => {
    // A folder that was only just made: nothing is registered for it, and nobody has been told of usage reporting
    // And with that, what the site needs to offer the network as a switch: whether the door is kept to
    // the tailnet, whether this machine is on one, and why "on" would mean the internet here, where it would
    const { canTailnet, exposed, funnel, ...shut } = standsAs({ network: false }, true, 21000)
    expect(shut).toEqual({ on: false, wanted: true, addresses: [], background: false, usage: false, tailnet: false })
    expect(typeof canTailnet).toBe('boolean')
    expect(exposed === undefined || /^(has|is) /.test(exposed)).toBe(true)
    const open = standsAs({ network: true }, true, 21000)
    expect([open.on, open.tailnet, open.addresses.every((address) => address.endsWith(':21000'))]).toEqual([true, false, true])
    // A door kept to the tailnet says so, and one that is shut is never said to be kept to it
    expect(standsAs({ network: true, tailnet: true }, true, 21000).tailnet).toBe(true)
    // Answering the internet too is said only of a door that is open and not kept to the tailnet
    expect(standsAs({ network: true, internet: true }, true, 21000).internet).toBe(true)
    expect(standsAs({ network: true }, true, 21000)).not.toHaveProperty('internet')
    expect(standsAs({ network: false, internet: true }, true, 21000)).not.toHaveProperty('internet')
    expect(standsAs({ network: true, tailnet: true, internet: true }, true, 21000)).not.toHaveProperty('internet')
    expect(standsAs({ network: false, tailnet: true }, false, 21000).tailnet).toBe(false)
  })

  test('it lists this machine’s interfaces once in five seconds and not at every look, and says within that time what has changed', () => {
    let clock = 1_000_000
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const card = (address: string) => ({ address, family: 'IPv4' as const, internal: false, netmask: '255.255.255.0', mac: '00:00:00:00:00:01', cidr: null })
    const home = { eth0: [card('192.168.1.20')] }
    const away = { eth0: [card('203.0.113.9')], tailscale0: [card('100.101.42.17')] }
    const listed = vi.spyOn(os, 'networkInterfaces').mockReturnValue(home)
    /** What is said of this machine's networks at a look, as the service makes one each second. */
    const look = (network = false) => {
      clock += 1000
      const { canTailnet, exposed, addresses } = standsAs({ network, internet: true }, network, 21000, () => undefined)
      return [canTailnet, exposed?.startsWith('has a public address') === true, addresses]
    }
    try {
      networkCards(0)
      listed.mockClear()
      for (let n = 0; n < 40; n++) expect(look()).toEqual([false, false, []])
      expect(listed).toHaveBeenCalledTimes(8)
      // Tailscale comes on and the internet reaches the machine, a moment after a reading: the fifth look says so
      listed.mockReturnValue(away)
      expect(Array.from({ length: 5 }, () => look().slice(0, 2))).toEqual([...Array(4).fill([false, false]), [true, true]])
      // And with the network on, where another device reaches it, as soon as anything has read the list anew
      expect(look(true)[2]).toEqual(['http://203.0.113.9:21000', 'http://100.101.42.17:21000'])
      listed.mockReturnValue(home)
      networkCards(0)
      expect(look(true)).toEqual([false, false, ['http://192.168.1.20:21000']])
    } finally {
      listed.mockRestore()
      now.mockRestore()
      networkCards(0)
    }
  })

  test('it says the machine’s name on the tailnet only where the door answers to it, and asks Tailscale for it nowhere else', () => {
    const named = vi.fn(() => 'studio.tail1234.ts.net')
    // Shut, the door answers to no name of the tailnet's, and Tailscale is not asked
    expect(standsAs({ network: false, tailnet: true }, true, 21000, named)).not.toHaveProperty('tailnetName')
    expect(named).not.toHaveBeenCalled()
    // Kept to the tailnet, it answers to the name
    expect(standsAs({ network: true, tailnet: true }, true, 21000, named).tailnetName).toBe('studio.tail1234.ts.net')
    // Open to every network, it answers to the name where this machine is on a tailnet, and has none to answer to where it is on none
    const open = standsAs({ network: true }, true, 21000, named)
    expect('tailnetName' in open).toBe(open.canTailnet)
    // Where Tailscale does not say the name, nothing is said of one
    expect(standsAs({ network: true, tailnet: true }, true, 21000, () => undefined)).not.toHaveProperty('tailnetName')
  })

  test.skipIf(process.platform === 'win32')(
    'whether It starts by itself and whether usage counts are sent are each said as they are at that moment, and differently as soon as they are different',
    () => {
      const user = mkdtempSync(path.join(os.tmpdir(), 'it-stands-'))
      const kept = { PATH: process.env.PATH, off: process.env.IT_TELEMETRY_ENABLED, track: process.env.DO_NOT_TRACK, ci: process.env.CI }
      const homedir = vi.spyOn(os, 'homedir').mockReturnValue(user)
      const said = () => {
        const { background, usage } = standsAs({ network: false }, false, 21000)
        return { background, usage }
      }
      try {
        // Nothing where this runs turns usage reporting off, and systemd, asked, says that the service is enabled. CI is
        // among what would, where nothing names an address to report to, as under Bun, which does not read vitest's settings
        delete process.env.IT_TELEMETRY_ENABLED
        delete process.env.DO_NOT_TRACK
        delete process.env.CI
        mkdirSync(path.join(user, 'commands'))
        writeFileSync(path.join(user, 'commands', 'systemctl'), '#!/bin/sh\ncase " $* " in *" is-enabled "*) echo enabled ;; esac\nexit 0\n', { mode: 0o755 })
        process.env.PATH = path.join(user, 'commands')
        expect(said()).toEqual({ background: false, usage: false })
        // Counting begins with a first command, which makes the id counts are sent under
        usage.begin()
        expect(said()).toEqual({ background: false, usage: true })
        // They turn it off, and on again
        usage.set(false)
        expect(said()).toEqual({ background: false, usage: false })
        usage.set(true)
        expect(said()).toEqual({ background: false, usage: true })
        // The service is registered for this folder, and taken away again
        const registered =
          process.platform === 'linux' ? path.join(user, '.config/systemd/user/it.service') : path.join(user, 'Library/LaunchAgents/dev.it.plist')
        const command = ['/bin/it', 'serve', '--log', logFile()]
        mkdirSync(path.dirname(registered), { recursive: true })
        writeFileSync(registered, process.platform === 'linux' ? systemdUnit(command, environment()) : launchdPlist(command, environment()))
        expect(said()).toEqual({ background: true, usage: true })
        rmSync(registered)
        expect(said()).toEqual({ background: false, usage: true })
      } finally {
        homedir.mockRestore()
        process.env.PATH = kept.PATH
        if (kept.off !== undefined) process.env.IT_TELEMETRY_ENABLED = kept.off
        if (kept.track !== undefined) process.env.DO_NOT_TRACK = kept.track
        if (kept.ci !== undefined) process.env.CI = kept.ci
        rmSync(user, { recursive: true, force: true })
      }
    },
  )

  test('the door is opened anew when the settings change, and for an asking on the site though the settings say what they said', () => {
    const off = { network: false, tailnet: false }
    const on = { network: true, tailnet: false }
    const tailnet = { network: true, tailnet: true }
    // Nothing changed and nothing asked: a door that could not listen when the service started is not tried again every second
    expect(opensAnew(on, on, false)).toBe(false)
    expect(opensAnew(off, off, false)).toBe(false)
    // The settings say something else, as after `it network on`, or after turning to or from the tailnet alone
    expect(opensAnew(on, off, false)).toBe(true)
    expect(opensAnew(tailnet, on, false)).toBe(true)
    expect(opensAnew(off, tailnet, false)).toBe(true)
    // And to or from answering the internet too, which `it network internet` turns on and `it network on` off again
    const internet = { network: true, tailnet: false, internet: true }
    expect(opensAnew(internet, on, false)).toBe(true)
    expect(opensAnew(on, internet, false)).toBe(true)
    expect(opensAnew(internet, internet, false)).toBe(false)
    // Asked for on the site: tried, though "on" is what the settings said already and what was last tried
    expect(opensAnew(on, on, true)).toBe(true)
    expect(opensAnew(off, off, true)).toBe(true)
  })

  test('a door opened anew is tried again for a moment where one of its ports is still taken, and any other failure is given at once', async () => {
    const taken = () => Object.assign(new Error('Port 4700 is already in use on this machine, so It cannot listen on it.'), { code: 'port_taken' })
    // The ports are let go of after two tries, as the door closed a moment before lets go of them
    let tries = 0
    const door = await reopening(
      async () => {
        if (++tries < 3) throw taken()
        return 'door'
      },
      2_000,
      () => false,
      10,
    )
    expect([door, tries]).toEqual(['door', 3])
    // Another failure is not waited out
    tries = 0
    const other = Object.assign(new Error('It could not listen on port 4700.'), { code: 'cannot_listen' })
    await expect(
      reopening(
        async () => {
          tries++
          throw other
        },
        2_000,
        () => false,
        10,
      ),
    ).rejects.toBe(other)
    expect(tries).toBe(1)
    // A port that stays taken is the answer once the time is up
    tries = 0
    const began = Date.now()
    await expect(
      reopening(
        async () => {
          tries++
          throw taken()
        },
        200,
        () => false,
        20,
      ),
    ).rejects.toMatchObject({ code: 'port_taken' })
    expect(tries).toBeGreaterThan(3)
    expect(Date.now() - began).toBeLessThan(1_000)
    // And nothing is tried again once the service is stopping
    tries = 0
    await expect(
      reopening(
        async () => {
          tries++
          throw taken()
        },
        2_000,
        () => true,
        10,
      ),
    ).rejects.toMatchObject({ code: 'port_taken' })
    expect(tries).toBe(1)
  })

  test('what a look asks of the backend is waited for only until the door is stopped, so that a backend slow to answer does not hold the stopping up', async () => {
    let stop: () => void = () => {}
    const stopped = new Promise<void>((resolve) => {
      stop = resolve
    })
    // A backend that never answers: once the door is stopped, the asking is let go of, with nothing
    const never = unless(new Promise<string>(() => {}), stopped)
    let came: string | undefined = 'not yet'
    void never.then((got) => {
      came = got
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(came).toBe('not yet')
    stop()
    await never
    expect(came).toBeUndefined()
    // One that answers in time is heard, and one that cannot be asked is nothing, and neither fails the look
    expect(await unless(Promise.resolve('waiting'), new Promise(() => {}))).toBe('waiting')
    expect(await unless(Promise.reject(new Error('refused')), new Promise(() => {}))).toBeUndefined()
  })

  describe('after the computer slept', () => {
    /** Looks a second apart by a clock of the test's own, and how often the backend was asked. */
    const looking = (answer: () => Promise<unknown> = async () => null) => {
      let clock = 1_000_000
      const asked = { times: 0 }
      const look = afterSleep(
        () => {
          asked.times++
          return answer()
        },
        () => clock,
      )
      return {
        asked,
        look: (after = 1000) => {
          clock += after
          return look()
        },
      }
    }

    test('the backend is asked once to go on, and never while looks come as they should', async () => {
      const { asked, look } = looking()
      for (let n = 0; n < 5; n++) await look()
      // A look that comes a little late, and a clock that was set back, are no sleep
      await look(4000)
      await look(-60_000)
      expect(asked.times).toBe(0)
      for (const slept of [8 * 3_600_000, 10_000]) {
        await look(slept)
        for (let n = 0; n < 5; n++) await look()
      }
      expect(asked.times).toBe(2)
    })

    test('a backend that cannot be asked yet is asked again at the next looks, and is let be after half a minute', async () => {
      let away = true
      const { asked, look } = looking(async () => {
        if (away) throw new Error('not yet')
      })
      await look(3_600_000)
      await look()
      away = false
      for (let n = 0; n < 5; n++) await look()
      expect(asked.times).toBe(3)
      away = true
      await look(3_600_000)
      for (let n = 0; n < 60; n++) await look()
      expect(asked.times).toBe(33)
      // And once more after the next sleep
      away = false
      await look(3_600_000)
      await look()
      expect(asked.times).toBe(34)
    })

    test('while the backend has not answered, no look asks it a second time, and it is asked once more where the computer slept meanwhile', async () => {
      const answers: (() => void)[] = []
      const { asked, look } = looking(() => new Promise<void>((resolve) => answers.push(resolve)))
      const first = look(3_600_000)
      void look()
      void look(3_600_000)
      expect(asked.times).toBe(1)
      answers[0]!()
      await first
      const second = look()
      expect(asked.times).toBe(2)
      answers[1]!()
      await second
      await look()
      expect(asked.times).toBe(2)
    })
  })

  test('it is said once, and again only when something of it has changed', async () => {
    const backend = backendThat()
    const report = teller(backend.tell, false)
    await report(stands)
    await report({ ...stands })
    expect(backend.told).toEqual([stands])
    // Usage reporting is turned off, and then the service is registered no more
    await report({ ...stands, usage: false })
    await report({ ...stands, usage: false, background: false })
    expect(backend.told.slice(1)).toEqual([
      { ...stands, usage: false },
      { ...stands, usage: false, background: false },
    ])
  })

  test('a backend that serves the functions of an earlier version is told how the door stands and nothing more, so that the network still follows its setting', async () => {
    const backend = backendThat((said) => 'background' in said || 'usage' in said)
    const report = teller(backend.tell, true)
    await report(stands)
    await report({ ...stands, on: true, wanted: true, addresses: ['http://192.168.1.20:21000'] })
    // What it does not take is never said to it, and what it does take is said as it changes
    expect(backend.failed).toEqual([])
    expect(backend.told).toEqual([
      { on: false, wanted: false, addresses: [] },
      { on: true, wanted: true, addresses: ['http://192.168.1.20:21000'] },
    ])
    await report({ ...stands, on: true, wanted: true, addresses: ['http://192.168.1.20:21000'], usage: false })
    expect(backend.told).toHaveLength(2)
  })

  test('a backend that refuses everything said and takes how the door stands is told that much, and everything again a while later', async () => {
    let takesAll = false
    const backend = backendThat((said) => !takesAll && 'background' in said)
    let now = 1_000_000
    const report = teller(backend.tell, false, () => now)
    await report(stands)
    expect([backend.failed, backend.told]).toEqual([[stands], [{ on: false, wanted: false, addresses: [] }]])
    // It is told everything at the next two looks as well, a second apart, in case it was only busy
    for (let look = 0; look < 2; look++) {
      now += 1000
      await report(stands)
    }
    expect(backend.failed).toEqual([stands, stands, stands])
    // Then for a while it is told only what it takes, and nothing while that has not changed
    const { length } = backend.told
    now += 60_000
    await report(stands)
    await report({ ...stands, usage: false })
    expect([backend.failed.length, backend.told.length]).toEqual([3, length])
    // After that it is told everything once more, and takes it this time
    takesAll = true
    now += 600_000
    await report(stands)
    expect(backend.told.at(-1)).toEqual(stands)
  })

  test('a backend that failed once, as a busy one may, is told everything again at the next look, and not ten minutes later', async () => {
    let busy = true
    const backend = backendThat((said) => busy && 'background' in said)
    let now = 1_000_000
    const report = teller(backend.tell, false, () => now)
    await report(stands)
    expect(backend.told).toEqual([{ on: false, wanted: false, addresses: [] }])
    busy = false
    now += 1000
    await report(stands)
    expect(backend.told.at(-1)).toEqual(stands)
  })

  test('a telling that ran out of time and was followed by the shorter one is written down with its code and a count, and never with the words of what failed', async () => {
    const said: string[] = []
    let slow = true
    const tell = async (told: Record<string, unknown>) => {
      if (slow && 'background' in told) throw Object.assign(new DOMException('The operation was aborted due to timeout at C:\\Users\\a person', 'TimeoutError'))
    }
    let now = 1_000_000
    const report = teller(
      tell,
      false,
      () => now,
      undefined,
      (line) => said.push(line),
    )
    await report(stands)
    expect(said).toEqual([
      'door: the backend did not take all of how the service stands (TimeoutError), and is told only how the door stands (1 time since the service started)',
    ])
    // Told everything again a while later, it runs out of time once more, and the count goes on
    now += 600_001
    await report({ ...stands, usage: false })
    expect(said.at(-1)).toBe(
      'door: the backend did not take all of how the service stands (TimeoutError), and is told only how the door stands (2 times since the service started)',
    )
    // And a telling that is taken writes nothing down
    slow = false
    now += 600_001
    await report(stands)
    expect(said).toHaveLength(2)
    expect(said.join('\n')).not.toMatch(/aborted|Users|person/)
  })

  test('a backend that cannot be told at all fails the telling with what it failed with, and is told again the next time', async () => {
    let reachable = false
    const backend = backendThat(() => !reachable)
    const report = teller(backend.tell, false)
    await expect(report(stands)).rejects.toMatchObject({ code: 'refused' })
    expect(backend.failed).toEqual([stands, { on: false, wanted: false, addresses: [] }])
    reachable = true
    await report(stands)
    expect(backend.told).toEqual([stands])
  })
})

describe.skipIf(!program)('It’s settings file', () => {
  test('is made on a first run with secrets of its own, for this person alone, and is never made a second time', () => {
    expect(readConfig()).toBeNull()
    const made = makeConfig()
    expect(made).toEqual({
      port: Number(process.env.IT_PORT),
      network: false,
      instanceSecret: expect.stringMatching(/^[0-9a-f]{64}$/),
      adminKey: expect.stringMatching(/^it-[0-9a-f]{12}\|[0-9a-f]{40,}$/),
      sessionSecret: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    })
    // The key is the one the backend program makes for this folder's own name
    expect(made.adminKey.startsWith(`${instanceName(made.instanceSecret)}|`)).toBe(true)
    const file = path.join(folder, 'service.json')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(made)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    // Nothing is left beside it of how it was written
    expect(readdirSync(folder).sort()).toEqual(['backend', 'service.json'])
    expect(readConfig()).toEqual(made)
    expect(makeConfig()).toEqual(made)
    // Another folder has other secrets
    const other = mkdtempSync(path.join(os.tmpdir(), 'it-serve-'))
    try {
      process.env.IT_HOME = other
      const theirs = makeConfig()
      for (const secret of ['instanceSecret', 'adminKey', 'sessionSecret'] as const) expect(theirs[secret]).not.toBe(made[secret])
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })

  test('counts from the usual port unless IT_PORT names another, and IT_PORT is believed over the file from then on', () => {
    delete process.env.IT_PORT
    expect(makeConfig().port).toBe(PORTS.base)
    process.env.IT_PORT = '25000'
    expect(readConfig()!.port).toBe(25000)
    // What was loaded is noted beside settings that stay as the file has them
    noteLoaded({ functions: 'a-hash', backend: 'a-release' })
    expect(JSON.parse(readFileSync(path.join(folder, 'service.json'), 'utf8'))).toMatchObject({ port: PORTS.base, functions: 'a-hash', backend: 'a-release' })
    expect(readConfig()).toMatchObject({ port: 25000, functions: 'a-hash', backend: 'a-release' })
    // A port with no room above it for the backend's two is no port to count from
    for (const bad of ['65530', '0', '-1', '21000.5', 'port']) {
      process.env.IT_PORT = bad
      expect(() => readConfig(), bad).toThrow(/IT_PORT/)
    }
    // Nor is one that no browser opens a page on, for the site or for the pages one port up: It would run there and could never be opened
    process.env.IT_PORT = '6000'
    expect(() => readConfig()).toThrow('IT_PORT=6000 would put It’s site on port 6000, which browsers refuse to open.')
    process.env.IT_PORT = '5999'
    expect(() => readConfig()).toThrow('IT_PORT=5999 would put the pages agents make on port 6000, which browsers refuse to open.')
    for (const fine of ['5998', '6001', '6100', '8080']) {
      process.env.IT_PORT = fine
      expect(readConfig()!.port, fine).toBe(Number(fine))
    }
  })

  test('that is not as It wrote it is refused, and its secrets are not replaced with new ones', () => {
    const file = path.join(folder, 'service.json')
    const good = makeConfig()
    for (const damaged of ['{"port":', JSON.stringify({ ...good, instanceSecret: 'short' }), JSON.stringify({ ...good, adminKey: undefined }), '[]']) {
      writeFileSync(file, damaged)
      expect(() => readConfig()).toThrow(/are not as It wrote them/)
      expect(() => makeConfig()).toThrow(/are not as It wrote them/)
      expect(readFileSync(file, 'utf8')).toBe(damaged)
    }
  })

  test('cannot be made before the backend program is on the machine, since the program makes the key', () => {
    process.env.IT_BACKEND_BIN = path.join(folder, 'no-such-program')
    expect(() => makeConfig()).toThrow(/could not be started to make its key/)
    expect(existsSync(path.join(folder, 'service.json'))).toBe(false)
    expect(programFile()).toBe(path.join(folder, 'no-such-program'))
  })
})

describe('what the service does when it is told that a person has erased everything', () => {
  test('where the copies of the database cannot be removed it says so by the fixed code, and fails, so that it is told of the erasing again', () => {
    const lines: string[] = []
    const erased = erasing((line) => lines.push(line))
    // With no copy to remove there is nothing to say
    erased('the person who erased everything')
    expect(lines).toEqual([])
    // What It keeps of the erasings is there, and is not as It wrote it: nothing is removed without knowing which copies are whose
    mkdirSync(path.join(folder, 'backend'), { recursive: true })
    writeFileSync(path.join(folder, 'backend', 'erased.json'), 'something else than It wrote')
    expect(() => erased('the person who erased everything')).toThrow(expect.objectContaining({ code: 'record_unread' }))
    expect(lines).toEqual([
      'backend: everything was erased, and the copies of the database from before an update could not be removed (record_unread); it will be tried when the backend asks again',
    ])
    // Neither the file's name nor a word of what went wrong is in the line
    expect(lines.join('\n')).not.toContain(folder)
    expect(lines.join('\n')).not.toContain('erased.json')
  })
})

describe('what the service takes of the notes the backend made for the counts of how It is used', () => {
  const note = (name: string) => ({ name, properties: '{}' })
  /** A backend that holds notes and gives the oldest two at an asking, removing them, as the real one gives two hundred. One that does not know `keep` gives them whatever it is asked. */
  const backendWith = (held: string[], knowsKeep = true) => {
    const asked: boolean[] = []
    return {
      asked,
      held,
      take: async (keep: boolean) => {
        asked.push(keep)
        const given = held.splice(0, 2)
        return { notes: keep || !knowsKeep ? given.map(note) : [], more: given.length === 2 }
      },
    }
  }

  test('a reply delayed past a reporting reset is discarded before the sender can count it under the new identity', async () => {
    // The sender does not send on a decision that took it longer than a quarter of a second by
    // the clock `performance` keeps, which a busy machine's disk can take. This test is about
    // which notes are sent, so that clock is its own. Nothing here waits on a timer.
    vi.useFakeTimers({ toFake: ['performance'] })
    usage.begin()
    const id = () => (usage.counting() ? JSON.parse(readFileSync(path.join(folder, 'telemetry.json'), 'utf8')).installation : undefined)
    const first = id()
    const posts: string[] = []
    let now = 0
    const sender = usage.startSender({
      everyMs: 0,
      now: () => now,
      post: async (_url, body) => {
        posts.push(body)
        return true
      },
    })
    const page = { name: 'page.shown', properties: JSON.stringify({ screen: 'computer', by: 'person' }) }
    const asked: boolean[] = []
    const empty = { notes: [] as (typeof page)[], more: false }
    let reply: () => Promise<typeof empty> = async () => empty
    const take = taker(
      async (keep) => {
        asked.push(keep)
        return reply()
      },
      id,
      (note) => usage.recordNoted(note.name, note.properties),
    )
    try {
      await take(true)
      let release: (answer: typeof empty) => void = () => {}
      const delayed = new Promise<typeof empty>((resolve) => {
        release = resolve
      })
      reply = () => delayed
      const taking = take(true)
      usage.set(false)
      usage.set(true)
      expect(id()).not.toBe(first)
      await sender.tick()
      // More notes may arrive after the backend made its delayed reply, even though that reply said it was empty.
      reply = async () => ({ notes: [page], more: false })
      release({ notes: [page], more: false })
      await taking
      await sender.tick()
      now = 31_000
      await sender.tick()
      expect(posts).toEqual([])
      expect(asked).toEqual([false, true, false])
      // Once a stable drain is complete, only newly collected notes are sent.
      await take(true)
      await sender.tick()
      now += 31_000
      await sender.tick()
      expect(posts).toHaveLength(1)
      expect(JSON.parse(posts[0]!).events).toHaveLength(1)
    } finally {
      sender.stop()
      vi.useRealTimers()
    }
  })

  test('reporting turned off during a reply discards it and drains the remaining old notes across later collections', async () => {
    const backend = backendWith([] as string[], false)
    let id: string | undefined = 'first'
    const counted: string[] = []
    let delayed = false
    const take = taker(
      async (keep) => {
        const answer = await backend.take(keep)
        if (delayed) {
          id = undefined
          delayed = false
        }
        return answer
      },
      () => id,
      (note) => counted.push(note.name),
    )
    await take(true)
    backend.held.push(...Array.from({ length: 15 }, (_, i) => `old-${i}`))
    delayed = true
    await take(true)
    expect(counted).toEqual([])
    id = 'second'
    await take(true)
    expect(counted).toEqual([])
    expect(backend.held).toEqual([])
    expect(backend.asked.slice(2).every((keep) => !keep)).toBe(true)
  })

  test('nothing that was noted before this service started is counted, since reporting may have been turned off and on again while it was stopped', async () => {
    for (const knowsKeep of [true, false]) {
      const backend = backendWith(['a', 'b', 'c', 'd', 'e'], knowsKeep)
      const counted: string[] = []
      const take = taker(
        backend.take,
        () => 'one-id',
        (noted) => counted.push(noted.name),
      )
      // The first taking throws away everything there is, however many askings that is, and counts none of it
      await take(true)
      expect([backend.asked, backend.held, counted]).toEqual([[false, false, false], [], []])
      // What is noted from then on is counted
      backend.held.push('f', 'g', 'h')
      await take(true)
      expect([backend.asked.slice(3), counted]).toEqual([
        [true, true],
        ['f', 'g', 'h'],
      ])
    }
  })

  test('nor is what was noted under another id, as it was where reporting was turned off and on again between two takings, nor anything while it is off', async () => {
    const backend = backendWith([])
    const counted: string[] = []
    let id: string | undefined = 'one-id'
    const take = taker(
      backend.take,
      () => id,
      (noted) => counted.push(noted.name),
    )
    await take(true)
    // Off and on again before the service looked: the id is another, and what waits was noted under the one before
    backend.held.push('before-off')
    id = 'another-id'
    await take(true)
    expect([backend.asked.at(-1), counted]).toEqual([false, []])
    backend.held.push('after-on')
    await take(true)
    expect([backend.asked.at(-1), counted]).toEqual([true, ['after-on']])
    // Off: thrown away, as it always was. And on again: what waits then is from before, whatever the id
    backend.held.push('while-off')
    await take(false)
    backend.held.push('noted-as-it-was-turned-on')
    await take(true)
    expect([backend.asked.slice(-2), counted]).toEqual([[false, false], ['after-on']])
    // A taking that fails changes nothing of this: the next one goes on from where it was
    const failing = taker(
      async () => {
        throw new Error('busy')
      },
      () => 'one-id',
      () => {},
    )
    await expect(failing(true)).rejects.toThrow('busy')
  })
})

describe('what It had noted on this machine of a person’s conversations, when that person erases everything', () => {
  test('goes with it: the folder each conversation was held in, which conversations had been heard from and which carried on as which, the clicks handed over, and who was owed a word', () => {
    const notes = {
      'conversations.json': JSON.stringify({ 'pi:a-conversation': { cwd: '/home/a person/clients/a client of theirs', at: 1 } }),
      'heard.json': JSON.stringify({ 'pi:a-conversation': 1 }),
      'aliases.json': JSON.stringify({ 'pi:a-conversation': 'pi:the-one-it-carried-on-as' }),
      'cut-off.json': JSON.stringify(['pi:a-conversation']),
      'stopped.json': JSON.stringify(['pi:a-conversation']),
      'journal.jsonl': `${JSON.stringify({ t: 1, event: 'queued', id: 'a-click' })}\n`,
    }
    // What stays: the turns It reopened that may still be running, which is what keeps a second from being started beside one, and the settings
    const stays = { 'runs.json': JSON.stringify({ 'pi:a-conversation': { pid: 4242 } }), 'service.json': '{}' }
    for (const [name, holds] of Object.entries({ ...notes, ...stays })) writeFileSync(path.join(folder, name), holds)
    const pending = path.join(folder, 'publication-pending')
    mkdirSync(pending)
    writeFileSync(path.join(pending, 'request.json'), JSON.stringify({ operation: 'an-operation', at: 1 }))
    const lines: string[] = []
    erasing((line) => lines.push(line))('the person who erased everything')
    expect(existsSync(pending)).toBe(false)
    expect(Object.keys(notes).filter((name) => existsSync(path.join(folder, name)))).toEqual([])
    expect(Object.keys(stays).filter((name) => existsSync(path.join(folder, name)))).toEqual(Object.keys(stays))
    expect(lines).toEqual(['backend: everything was erased, and what It had noted here of conversations went with it'])
    // With none of it there, there is nothing to remove and nothing to say
    erasing((line) => lines.push(line))('the person who erased everything')
    expect(lines.length).toBe(1)
  })
})

describe('fetching the backend program', () => {
  const name = `convex-local-backend${process.platform === 'win32' ? '.exe' : ''}`
  const made = Buffer.from(`#!/bin/sh\necho made up\n${'x'.repeat(100_000)}`)
  const archive = Buffer.from(zipSync({ [name]: new Uint8Array(made) }))
  const sum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
  let release: http.Server
  let at: string
  beforeAll(async () => {
    // What stands in for the release: one archive, one that holds something else, and an address that answers with nothing
    const other = Buffer.from(zipSync({ 'something-else': new Uint8Array(made) }))
    release = http.createServer((req, res) => {
      if (req.url === '/archive.zip') return res.writeHead(200, { 'content-type': 'application/zip' }).end(archive)
      if (req.url === '/other.zip') return res.writeHead(200, { 'content-type': 'application/zip' }).end(other)
      if (req.url === '/moved.zip') return res.writeHead(302, { location: '/archive.zip' }).end()
      if (req.url === '/busy.zip') return res.writeHead(503).end('busy')
      // One whose connection is broken part of the way through
      if (req.url === '/cut.zip')
        return res.writeHead(200, { 'content-length': archive.length }).write(archive.subarray(0, 100), () => setTimeout(() => res.destroy(), 50))
      res.writeHead(404).end('not here')
    })
    await new Promise<void>((resolve) => release.listen(0, '127.0.0.1', resolve))
    at = `http://127.0.0.1:${(release.address() as net.AddressInfo).port}`
  })
  afterAll(() => closed(release))

  test('an archive with the checksum written down for it is unpacked into place, as a program that can be run', async () => {
    const file = path.join(folder, 'backend', 'bin', 'a-release', name)
    // The release answers with a redirect to where the file is, which is followed
    await fetchProgram({ url: `${at}/moved.zip`, sha256: sum(archive) }, file)
    expect(readFileSync(file).equals(made)).toBe(true)
    // It is the person's alone, to run as well as to read
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o700)
    expect(readdirSync(path.dirname(file))).toEqual([name])
  })

  test('an archive that is not the one expected is refused, and nothing of it is left behind', async () => {
    const file = path.join(folder, 'backend', 'bin', 'a-release', name)
    // One byte of the checksum is another: the file fetched is not the file that was meant
    const wrong = sum(archive).replace(/^./, (c) => (c === '0' ? '1' : '0'))
    expect(await refusal(fetchProgram({ url: `${at}/archive.zip`, sha256: wrong }, file))).toBe('checksum')
    expect(existsSync(path.join(folder, 'backend'))).toBe(false)
    // An archive that checks out and does not hold the program is refused as well
    const other = Buffer.from(await (await fetch(`${at}/other.zip`)).arrayBuffer())
    expect(await refusal(fetchProgram({ url: `${at}/other.zip`, sha256: sum(other) }, file))).toBe('backend_program')
    expect(readdirSync(path.dirname(file))).toEqual([])
  })

  test('a release that cannot be reached, or answers with no file, is said to be that', async () => {
    const file = path.join(folder, 'backend', 'bin', 'a-release', name)
    expect(await refusal(fetchProgram({ url: `${at}/missing.zip`, sha256: sum(archive) }, file))).toBe('offline')
    expect(await refusal(fetchProgram({ url: 'http://127.0.0.1:9/archive.zip', sha256: sum(archive) }, file))).toBe('offline')
    expect(existsSync(path.join(folder, 'backend'))).toBe(false)
  })

  test('what kept it from being fetched is said with it: the status that was answered, or the code of what became of the connection', async () => {
    const file = path.join(folder, 'backend', 'bin', 'a-release', name)
    const said = (url: string, plain?: boolean) =>
      fetchProgram({ url, sha256: sum(archive), plain }, file).then(
        () => undefined,
        (err: Problem) => ({ code: err.code, message: err.message, online: err.hint?.includes('Check that this machine is online') }),
      )
    // A port that something listened at until now
    const gone = http.createServer()
    await new Promise<void>((resolve) => gone.listen(0, '127.0.0.1', resolve))
    const nothingThere = `http://127.0.0.1:${(gone.address() as net.AddressInfo).port}/archive.zip`
    await closed(gone)
    for (const plain of [false, true]) {
      expect(await said(`${at}/busy.zip`, plain)).toEqual({
        code: 'offline',
        message: 'The backend program could not be fetched: the answer was HTTP 503.',
        // A machine that was answered is online, and is not told to see whether it is
        online: false,
      })
      expect(await said(nothingThere, plain)).toEqual({
        code: 'offline',
        // Bun has a name of its own for it
        message: expect.stringMatching(/^The backend program could not be fetched \((ECONNREFUSED|ConnectionRefused)\)\.$/),
        online: true,
      })
      expect(await said(`${at}/cut.zip`, plain)).toEqual({
        code: 'offline',
        message: expect.stringMatching(/^The backend program could not be fetched \([A-Za-z][A-Za-z0-9_]+\)\.$/),
        online: true,
      })
    }
    expect(existsSync(path.join(folder, 'backend'))).toBe(false)
  })
})

describe.skipIf(!program)('the backend program, started by the service', () => {
  // How long a test here is given. On Windows every start asks the system which programs are
  // running, through a program of its own that takes seconds to begin, and every stop gives the
  // backend program a while to go before it is ended
  const LONG = process.platform === 'win32' ? 300_000 : 60_000
  const HOOK = 120_000
  let running: Running[]
  let said: string[]
  // How long a slow step took is written down where the machine was slow, and is no part of what these tests hold It to
  const say = (line: string) => void (line.startsWith('timing: ') || said.push(line))
  const start = async (config: ServiceConfig) => {
    const backend = await startBackend(config, say)
    running.push(backend)
    return backend
  }
  const lock = () => path.join(folder, 'backend', 'lock')
  const healthy = (site: string) =>
    fetch(`${site}/health`).then(
      (r) => r.ok,
      () => false,
    )
  beforeEach(() => {
    running = []
    said = []
  })
  // Whatever a test started is stopped before its folder is removed. On Windows a backend
  // program is given a while to go before it is ended, and each one a test started is waited for
  afterEach(async () => {
    for (const backend of running) await backend.stop()
  }, HOOK)

  test(
    'answers on this machine only, at the two ports counted from the base, with It’s functions and settings loaded',
    async () => {
      const config = makeConfig()
      const backend = await start(config)
      expect(backend).toMatchObject({ ...backendAt(config.port), adminKey: config.adminKey })
      expect(backend.api).toBe(`http://127.0.0.1:${config.port + PORTS.backendApi}`)
      expect(backend.site).toBe(`http://127.0.0.1:${config.port + PORTS.backendSite}`)
      expect(await (await fetch(`${backend.api}/instance_name`)).text()).toBe(instanceName(config.instanceSecret))
      // The functions answer, which they do only once they are loaded
      expect(await healthy(backend.site)).toBe(true)
      // The settings they read are the backend's
      const settings = (await (
        await fetch(`${backend.api}/api/list_environment_variables`, { headers: { authorization: `Convex ${config.adminKey}` } })
      ).json()) as {
        environmentVariables: Record<string, string>
      }
      // And how much of the files of pages and of what pages sent It keeps, which is what it keeps unless the service was given other amounts
      expect(settings.environmentVariables).toEqual({
        IT_PORT: String(config.port),
        IT_DOOR_KEY: doorKey(config),
        IT_PAGES_GB: '100',
        IT_ACTION_FILES_GB: '20',
      })
      // The backend signs under its own HTTP address, which is where this machine reaches it
      const signs = (await (await fetch(`${backend.site}/cli/config`)).json()) as { issuer?: string }
      if (signs.issuer !== undefined) expect(signs.issuer).toBe(backend.site)
      // What was loaded is written down, with the release that ran
      expect(readConfig()).toMatchObject({ functions: expect.stringMatching(/^[0-9a-f]{64}$/), backend: RELEASE })
      expect(said).toEqual([expect.stringMatching(/^backend: started \(pid \d+\)$/), `backend: functions loaded (${FUNCTIONS_HASH.slice(0, 12)})`])
      // No other machine can reach it: it listens on this machine's own address and no other
      for (const address of Object.values(os.networkInterfaces()).flatMap((all) => all ?? [])) {
        if (address.internal || address.family !== 'IPv4') continue
        const reached = await new Promise<boolean>((resolve) => {
          const socket = net.connect(config.port + PORTS.backendApi, address.address)
          socket.once('connect', () => resolve(true)).once('error', () => resolve(false))
          socket.setTimeout(1000, () => resolve(false))
        }).finally(() => {})
        expect([address.address, reached]).toEqual([address.address, false])
      }
    },
    LONG,
  )

  test(
    'runs a function as its administrator, the internal ones included, and refuses whoever has no key',
    async () => {
      const config = makeConfig()
      const backend = await start(config)
      const key = { kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' }
      const made = (await asAdmin(backend, 'bridge:enroll', { subject: 'owner', name: 'a machine', publicKey: key })) as { machineId: string }
      expect(made.machineId).toEqual(expect.any(String))
      // The same function named with a dot is the same function, and the same key is the same machine
      expect(await asAdmin(backend, 'bridge.enroll', { subject: 'owner', name: 'a machine', publicKey: key })).toEqual(made)
      expect(await asAdmin(backend, 'bridge:machine', { id: made.machineId })).toMatchObject({ id: made.machineId, revoked: false })
      // With no key, or a key that is not this backend's, an internal function is not run
      await expect(
        asAdmin({ api: backend.api, adminKey: `${instanceName(config.instanceSecret)}|${'00'.repeat(40)}` }, 'bridge:machine', { id: made.machineId }),
      ).rejects.toThrow()
      const open = await fetch(`${backend.api}/api/query`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: 'bridge:machine', args: { id: made.machineId }, format: 'json' }),
      })
      expect(await open.text()).not.toContain(made.machineId)
    },
    LONG,
  )

  test(
    'is one at a time for a folder: a second service says so and stops, and the first goes on',
    async () => {
      const config = makeConfig()
      const first = await start(config)
      expect(await refusal(startBackend(readConfig()!, say))).toBe('already_running')
      // Nor on other ports: it is the folder that is taken
      process.env.IT_PORT = String(await ports.next())
      expect(await refusal(startBackend(readConfig()!, say))).toBe('already_running')
      expect(await healthy(first.site)).toBe(true)
      expect(JSON.parse(readFileSync(lock(), 'utf8'))).toMatchObject({ pid: process.pid, program: expect.any(Number), api: first.api })
      await first.stop()
      // Stopped, it lets the folder go, and another may start
      expect(existsSync(lock())).toBe(false)
      process.env.IT_PORT = String(config.port)
      const again = await start(readConfig()!)
      expect(await healthy(again.site)).toBe(true)
    },
    LONG,
  )

  test(
    'stops its backend when another service has taken the folder from it, and leaves that one’s lock alone',
    async () => {
      const backend = await start(makeConfig())
      // Another service could take the folder only from one it could not tell was alive. Its lock is then the one that stands.
      const theirs = JSON.stringify({ pid: process.pid, holder: 'another-service' })
      writeFileSync(lock(), theirs)
      // Seen the next time this one looks at its lock, which is every few seconds
      await backend.ended
      await backend.stop()
      // On Windows lines may come between the two, which say that Windows is asked to end the program and that it has ended, or that the helper that asks it to stop failed
      expect(
        said
          .filter(
            (line) =>
              !/^backend: (did not stop when asked|could not be asked to stop|may not have been asked to stop|has gone, though|has ended \(pid)/.test(line),
          )
          .slice(-2),
      ).toEqual(['backend: another service has taken this folder; stopping', 'backend: stopped'])
      expect(readFileSync(lock(), 'utf8')).toBe(theirs)
      rmSync(lock())
    },
    LONG,
  )

  test(
    'a lock left by a service that is gone is taken over',
    async () => {
      const config = makeConfig()
      mkdirSync(path.join(folder, 'backend'), { recursive: true })
      // The lock of a service from before the machine was last started, which nothing has touched for a while
      writeFileSync(lock(), JSON.stringify({ pid: process.pid, started: 'then', where: 'before the machine was last started', holder: '0123456789abcdef' }))
      const then = new Date(Date.now() - 60_000)
      utimesSync(lock(), then, then)
      const backend = await start(config)
      expect(await healthy(backend.site)).toBe(true)
      expect(JSON.parse(readFileSync(lock(), 'utf8'))).toMatchObject({ pid: process.pid, holder: expect.not.stringMatching(/^0123456789abcdef$/) })
      // A lock from elsewhere is watched for half a minute before it is nobody's, and only then is the program started
    },
    LONG + 60_000,
  )

  test(
    'loads nothing when started again with the same functions, and loads again when they are not the ones last loaded',
    async () => {
      const config = makeConfig()
      await (await start(config)).stop()
      const loaded = readConfig()!.functions
      said = []
      const again = await start(readConfig()!)
      expect(said).toEqual([expect.stringMatching(/^backend: started/)])
      expect(await healthy(again.site)).toBe(true)
      await again.stop()
      // The note beside the database says the functions went in with other settings: they go in again
      const note = path.join(folder, 'backend', 'data.json')
      writeFileSync(note, JSON.stringify({ ...JSON.parse(readFileSync(note, 'utf8')), load: 'another-load' }))
      said = []
      const third = await start(readConfig()!)
      expect(said).toEqual([expect.stringMatching(/^backend: started/), expect.stringMatching(/^backend: functions loaded/)])
      expect(readConfig()!.functions).toBe(loaded)
      await third.stop()
      // And where the database is gone, they go into the new one whatever the settings file says
      rmSync(path.join(folder, 'backend'), { recursive: true, force: true })
      said = []
      const fourth = await start(readConfig()!)
      expect(said).toEqual([expect.stringMatching(/^backend: started/), expect.stringMatching(/^backend: functions loaded/)])
      expect(await healthy(fourth.site)).toBe(true)
    },
    LONG * 2,
  )

  test(
    'stops when it is asked to, and what it wrote is all there for the next one',
    async () => {
      const config = makeConfig()
      const backend = await start(config)
      const pid = JSON.parse(readFileSync(lock(), 'utf8')).program as number
      expect(alive(pid)).toBe(true)
      const key = { kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' }
      const made = (await asAdmin(backend, 'bridge:enroll', { subject: 'owner', name: 'written last', publicKey: key })) as { machineId: string }
      await backend.stop()
      // Away from Windows it ended by itself: with the code of a program that finished, or by the
      // abort it sometimes leaves with once its database is shut. No signal that ends a program
      // from outside was sent. On Windows it may have been ended, which the backend's own tests look at.
      if (process.platform !== 'win32') expect(['code 0', 'SIGABRT']).toContain(endOf(await backend.ended))
      expect(alive(pid)).toBe(false)
      expect(existsSync(lock())).toBe(false)
      expect(said.at(-1)).toBe('backend: stopped')
      expect(await healthy(backend.site)).toBe(false)
      // Asked a second time, there is nothing more to stop
      await backend.stop()
      // What it wrote in its last moment is there for the next one, which has nothing to load
      said = []
      const next = await start(readConfig()!)
      expect(said).toEqual([expect.stringMatching(/^backend: started/)])
      expect(await asAdmin(next, 'bridge:machine', { id: made.machineId })).toMatchObject({ id: made.machineId, revoked: false })
    },
    LONG,
  )

  test(
    'a database that will not open is left as it is, before anything was loaded into it and after',
    async () => {
      const config = makeConfig()
      const database = path.join(folder, 'backend', 'db.sqlite3')
      mkdirSync(path.dirname(database), { recursive: true })
      const broken = Buffer.from('this is not a database\n'.repeat(1000))
      writeFileSync(database, broken)
      // Each start here is one the test's end stops, should the program start where it is expected to be refused
      expect(await refusal(start(config))).toBe('backend_exited')
      expect(readFileSync(database).equals(broken)).toBe(true)
      // Nothing was known of it, so a copy of it was kept before the program was started on it
      expect(said).toEqual([
        'backend: a copy of the database was kept before it is changed (database_copied)',
        'backend: the program ended as soon as it was started (code 1)',
      ])
      rmSync(path.dirname(database), { recursive: true })
      await (await start(config)).stop()
      // Now functions have been loaded, and what the database holds is the person's. A program
      // that was ended in the middle of a write, as one may be on Windows when it is stopped,
      // leaves the journal of that write beside the database, and the next to open it writes the
      // database back out of the journal. That is a database that opens, and this is about one
      // that does not: so whatever the program left beside it is taken away with it
      for (const beside of readdirSync(path.dirname(database)))
        if (beside.startsWith(`${path.basename(database)}-`)) rmSync(path.join(path.dirname(database), beside))
      writeFileSync(database, broken)
      said = []
      expect(await refusal(start(readConfig()!))).toBe('backend_exited')
      expect(readFileSync(database).equals(broken)).toBe(true)
      expect(said).toEqual(['backend: the program ended as soon as it was started (code 1)'])
      // What the program said is for a person at a terminal, and is in no line that is written down
      expect(said.join('\n')).not.toContain(folder)
      expect(existsSync(lock())).toBe(false)
    },
    LONG,
  )

  test(
    'a load that was begun and not finished leaves a database that is not replaced either',
    async () => {
      const config = makeConfig()
      const database = path.join(folder, 'backend', 'db.sqlite3')
      mkdirSync(path.dirname(database), { recursive: true })
      // What the service notes beside a database it began, once it has begun to load functions into it
      writeFileSync(path.join(folder, 'backend', 'data.json'), JSON.stringify({ made: Date.now(), release: RELEASE, it: VERSION, loading: FUNCTIONS_HASH }))
      writeFileSync(database, 'this is not a database\n')
      expect(await refusal(startBackend(readConfig()!, say))).toBe('backend_exited')
      expect(readFileSync(database, 'utf8')).toBe('this is not a database\n')
      expect(config.functions).toBeUndefined()
    },
    LONG,
  )

  test(
    'says that another program has its port, and replaces no database for that',
    async () => {
      const config = makeConfig()
      const taken = (await listening(config.port + PORTS.backendApi))!
      try {
        expect(await refused(startBackend(config, say))).toMatchObject({ code: 'port_in_use' })
        expect(said).toEqual([])
        expect(existsSync(lock())).toBe(false)
      } finally {
        await closed(taken)
      }
    },
    LONG,
  )

  test(
    'of everything the backend program answers under /api/, the door passes on the three calls of a function and the live connection, and nothing else',
    async () => {
      const config = makeConfig()
      const backend = await start(config)
      const door = await startDoor(config, backend, say)
      try {
        const at = `http://127.0.0.1:${config.port}`
        const routes: [method: string, route: string][] = []
        // What the program itself lists as its routes, in the three lists it publishes
        for (const [list, under] of [
          ['public_openapi.json', ''],
          ['dashboard_openapi.json', ''],
          ['v1/openapi.json', '/v1'],
        ] as const) {
          const listed = (await (await fetch(`${backend.api}/api/${list}`)).json()) as { paths: Record<string, Record<string, unknown>> }
          for (const [route, methods] of Object.entries(listed.paths))
            for (const method of Object.keys(methods)) routes.push([method.toUpperCase(), `/api${under}${route.replace(/\{[^}]*\}/g, 'x')}`])
        }
        expect(routes.length).toBeGreaterThan(30)
        // And what it answers besides: how functions are loaded into it, how its settings are
        // changed, and how what it stores is read and written by whoever holds its key
        const POST = `query_at_ts query_ts query_batch function run/artifacts:list push_config prepare_schema deploy2/start_push deploy2/evaluate_push
        deploy2/evaluate_schema deploy2/wait_for_schema deploy2/finish_push deploy2/report_push_completed run_test_function get_config get_config_hashes
        import import/start_upload import/upload_part import/finish_upload perform_import cancel_import export/request/zip export/zip/x/token
        export/set_expiration/x export/cancel/x storage/upload actions/query actions/mutation actions/action actions/schedule_job actions/vector_search
        actions/cancel_job actions/create_function_handle actions/storage_generate_upload_url actions/storage_get_metadata actions/storage_delete
        update_environment_variables update_canonical_url cancel_all_jobs cancel_job delete_tables delete_component list_snapshot document_deltas
        streaming_import/import_airbyte_records streaming_import/apply_fivetran_operations streaming_import/replace_tables
        streaming_import/fivetran_truncate_table streaming_import/fivetran_create_table data_sync_cursor_from_deltas`
        const GET = `sync schema_state/x stream_udf_execution stream_function_logs export/zip/x storage/x list_environment_variables shapes2 get_indexes
        check_admin_key app_metrics/udf_rate app_metrics/table_rate app_metrics/latency_percentiles app_metrics/scheduled_job_lag list_snapshot
        document_deltas json_schemas get_table_column_names test_streaming_export_connection streaming_import/get_schema
        streaming_import/primary_key_indexes_ready public_openapi.json dashboard_openapi.json v1/openapi.json`
        for (const route of POST.split(/\s+/)) routes.push(['POST', `/api/${route}`])
        for (const route of GET.split(/\s+/)) routes.push(['GET', `/api/${route}`])

        const asked = (to: string, method: string, route: string, key = false) =>
          fetch(`${to}${route}`, {
            method,
            headers: { ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...(key ? { authorization: `Convex ${config.adminKey}` } : {}) },
            body: method === 'GET' ? undefined : '{}',
          })
        const calls = ['/api/query', '/api/mutation', '/api/action']
        let refused = 0
        for (const [method, route] of routes) {
          // The program has such a route: asked itself, it does not say that there is no such thing.
          // It says that with nothing else, where a route that found no import `x` says what it did not find
          const itself = await asked(backend.api, method, route)
          const nothing = itself.status === 404 && (await itself.text()) === ''
          if (!itself.bodyUsed) await itself.body?.cancel()
          expect([method, route, nothing]).toEqual([method, route, false])
          if (method === 'POST' && calls.includes(route)) continue
          // Through the door it is refused, to whoever holds the administrator's key as to anyone
          for (const key of [false, true]) {
            const through = await asked(at, method, route, key)
            const said = await through.text()
            expect([method, route, through.status, said]).toEqual(
              calls.includes(route) ? [method, route, 405, '{"error":"call_method"}'] : [method, route, 404, '{"error":"api_path"}'],
            )
          }
          refused++
        }
        expect(refused).toBe(routes.length - calls.length)

        // The three calls are answered through the door as the backend answers them itself
        const call = (to: string, route: string, body: unknown, headers: Record<string, string> = {}) =>
          fetch(`${to}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
        const nobody = { path: 'artifacts:list', args: [{}], format: 'json' }
        for (const [route, body] of [
          ['/api/query', nobody],
          ['/api/mutation', { path: 'sessions:inviteOwner', args: [{}], format: 'json' }],
          ['/api/action', { path: 'mounts:ticket', args: [{ mountId: 'x' }], format: 'json' }],
        ] as const) {
          const [itself, through] = [await call(backend.api, route, body), await call(at, route, body, { origin: at })]
          // Each answer has a number of its own in it, and is otherwise the same
          const said = async (answer: Response) => (await answer.text()).replace(/Request ID: \w+/, 'Request ID')
          expect([route, through.status, await said(through)]).toEqual([route, itself.status, await said(itself)])
          // The backend tells whichever origin asks that it may read the answer. Through the door nobody is told so
          expect([itself.headers.has('access-control-allow-credentials'), through.headers.has('access-control-allow-credentials')]).toEqual([true, false])
          expect(through.headers.get('access-control-allow-origin')).toBeNull()
        }
        // A caller that is not paired is answered by the backend's own refusal, passed on as it was
        expect(await (await call(at, '/api/query', nobody)).json()).toMatchObject({ status: 'error', errorData: { code: 'unauthenticated' } })
        // The administrator's key runs an internal function when the backend is asked itself, and is passed on by the door for nothing
        const internal = { path: 'bridge:machine', args: [{ id: 'x' }], format: 'json' }
        const admin = { authorization: `Convex ${config.adminKey}` }
        expect(await (await call(backend.api, '/api/query', internal, admin)).json()).toEqual({ status: 'success', value: null })
        const kept = await call(at, '/api/query', internal, admin)
        expect([kept.status, await kept.json()]).toEqual([403, { error: 'call_as' }])
        // And a program opens the live connection through the door
        const live = new WebSocket(`ws://127.0.0.1:${config.port}/api/1.46.0/sync`)
        const opened = await new Promise<string>((resolve) => {
          live.onopen = () => resolve('opened')
          live.onclose = () => resolve('closed')
          setTimeout(() => resolve('nothing'), 10_000)
        })
        live.close()
        expect(opened).toBe('opened')
      } finally {
        await door.stop()
      }
    },
    LONG * 2,
  )

  test('carries the functions as the backend takes them, with no key in them', () => {
    const FUNCTIONS = functions()
    const request = JSON.parse(FUNCTIONS) as { adminKey?: unknown; appDefinition: { changedModules: { path: string }[] } }
    expect(request.adminKey).toBeUndefined()
    expect(request.appDefinition.changedModules.map((m) => m.path)).toEqual(expect.arrayContaining(['bridge.js', 'http.js']))
    expect(FUNCTIONS_HASH).toBe(createHash('sha256').update(FUNCTIONS).digest('hex'))
  })
})

describe.skipIf(!program || process.platform === 'win32')('the service, run as the program itself', () => {
  let scratch: string
  let it: string
  beforeAll(async () => {
    scratch = mkdtempSync(path.join(os.tmpdir(), 'it-svc-'))
    it = path.join(scratch, 'it.mjs')
    // Bundled the way `build.mjs` bundles it, into a folder that is thrown away afterwards
    await build({
      entryPoints: [path.join(__dirname, 'src/main.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: it,
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
      loader: { '.md': 'text', '.txt': 'text' },
      logLevel: 'silent',
    })
  })
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))

  const children: ChildProcess[] = []
  /**
   * Runs the program with only what is given here in its environment. On its PATH is `node`
   * and nothing else: no agent app of whoever runs the tests is found, and the backend program
   * finds the one thing a function of It's may ask it for.
   */
  const run = (args: string[], env: Record<string, string> = {}, elsewhere?: string, runtime = process.execPath, from?: string) => {
    const commands = path.join(scratch, 'commands')
    if (!existsSync(commands)) {
      mkdirSync(commands)
      symlinkSync(process.execPath, path.join(commands, 'node'))
    }
    // `elsewhere` is another machine's folder: a command run there is told that folder and
    // nothing of where It is, which port it counts from or which backend program it runs
    const child = spawn(runtime, [it, ...args], {
      cwd: from ?? elsewhere ?? folder,
      env: {
        // These fixtures use the same folder for HOME and IT_HOME. Bun must keep its
        // compilation cache elsewhere so the first setup still receives an empty folder.
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(scratch, 'bun-cache'),
        ...(elsewhere
          ? {
              PATH: commands,
              HOME: elsewhere,
              IT_HOME: elsewhere,
              IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage',
              IT_SHELL_ENV: 'off',
              IT_OFFLINE_PICTURES: '0',
              ...env,
            }
          : {
              PATH: commands,
              HOME: folder,
              IT_HOME: folder,
              IT_PORT: process.env.IT_PORT!,
              IT_BACKEND_BIN: program!,
              IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage',
              IT_HARNESSES: 'none',
              // The shell of whoever runs these tests is not asked what it would give a program
              IT_SHELL_ENV: 'off',
              // Nor is a browser of the machine's started to draw pictures of pages
              IT_OFFLINE_PICTURES: '0',
              ...env,
            }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
    let out = ''
    let err = ''
    child.stdout!.on('data', (c: Buffer) => (out += c))
    child.stderr!.on('data', (c: Buffer) => (err += c))
    const ended = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
    return { child, ended, out: () => out, err: () => err }
  }
  /** Zero when a command ended well, and otherwise how it ended with what it said, so that a failure shows why. */
  const well = async (ran: ReturnType<typeof run>) => {
    const code = await ran.ended
    return code === 0 ? 0 : { code, said: ran.err() }
  }
  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
        await new Promise((resolve) => child.once('exit', resolve))
      }
    }
    // A service that a test had started in the background is asked to stop, and waited for
    let left: number | undefined
    try {
      const { pid } = JSON.parse(readFileSync(path.join(folder, 'backend', 'lock'), 'utf8')) as { pid: number }
      process.kill(pid, 'SIGTERM')
      left = pid
    } catch {}
    if (left !== undefined && !(await until(() => !alive(left)))) throw new Error('The service a test started in the background did not stop')
  }, STOPPING)
  const health = () =>
    fetch(`${backendAt(Number(process.env.IT_PORT)).site}/health`).then(
      (r) => r.ok,
      () => false,
    )
  const kept = (name: string) => JSON.parse(readFileSync(path.join(folder, name), 'utf8'))
  const log = () => (existsSync(path.join(folder, 'service.log')) ? readFileSync(path.join(folder, 'service.log'), 'utf8') : '')
  const lines = () => logLines(log())

  test('`it serve` on a machine where It was never set up says to run `it setup` with no terminal to say it to, and starts nothing', async () => {
    // Its output is taken as an agent takes it: not to a terminal, where it would be sent back to run `it serve` in one
    const ran = run(['serve', '--log', path.join(folder, 'service.log')])
    expect(await ran.ended).toBe(1)
    expect(lines()).toEqual(['could not start: not_set_up'])
    const said = JSON.parse(ran.err().trim().split('\n').pop()!).error
    expect(said).toEqual({ code: 'not_set_up', message: 'It has not been set up on this machine, so run `it setup` first.' })
    expect(JSON.stringify(said)).not.toContain('it serve')
    expect(existsSync(path.join(folder, 'backend'))).toBe(false)
  })

  test.skipIf(process.getuid?.() === 0)(
    '`it serve` in Codex’s sandbox, as an account kept out of It’s folder, says so with no terminal, and names none of the person’s folders',
    async () => {
      // Codex's rules file is named from CODEX_HOME in what an agent in its sandbox is told to pass on
      const codexHome = path.join(os.tmpdir(), 'PrivatePerson', 'private-codex')
      chmodSync(folder, 0o300)
      try {
        // Run from a folder it may list, as Codex runs a command from the person's project. In
        // one it may not, Bun starts a script with no environment at all, and no setting of
        // its own keeps it from that. The standalone programs are built not to (release.mjs),
        // and CI starts the Linux one in It's own folder, closed to it, to see that.
        const ran = run(['serve'], { CODEX_THREAD_ID: 'a-thread', CODEX_HOME: codexHome }, undefined, process.execPath, scratch)
        expect(await ran.ended).toBe(1)
        expect(ran.err()).not.toContain('PrivatePerson')
        expect(ran.err()).not.toContain(folder)
        expect(JSON.parse(ran.err().trim().split('\n').pop()!).error).toEqual({
          code: 'blocked',
          message:
            'It could not be asked from here: this command runs as an account that may not read It’s folder, as Codex’s sandbox on Windows runs commands. It may well be running.',
          hint: 'Run `it` outside that sandbox, as the account It runs as. Do not start It again.',
        })
      } finally {
        chmodSync(folder, 0o700)
      }
    },
  )

  test('a supervised start where It was never set up stops, and the service’s status says to run `it setup`', async () => {
    expect(await well(run(['serve', '--supervised', '--log', path.join(folder, 'service.log')]))).toBe(0)
    expect(kept('startup.json')).toMatchObject({ failures: 1, code: 'not_set_up', retryAt: null })
    const reported = run(['service', 'status', '--json'])
    expect(await well(reported)).toBe(0)
    expect(JSON.parse(reported.out()).startup).toMatchObject({
      paused: true,
      code: 'not_set_up',
      hint: 'Run `it setup`, which sets It up and starts it again in the background.',
    })
  })

  test('a supervised start stops for broken settings, then starts after they are repaired and clears its failure', async () => {
    expect(await well(run(['setup', '--none', '--no-service']))).toBe(0)
    const settings = path.join(folder, 'service.json')
    const before = readFileSync(settings)
    writeFileSync(settings, '{not settings')
    const args = ['serve', '--supervised', '--log', path.join(folder, 'service.log')]
    expect(await well(run(args))).toBe(0)
    expect(kept('startup.json')).toMatchObject({ failures: 1, code: 'settings', retryAt: null })
    expect(log()).toContain('automatic startup stopped')
    const reported = run(['service', 'status', '--json'])
    expect(await well(reported)).toBe(0)
    expect(JSON.parse(reported.out())).toMatchObject({ running: false, startup: { paused: true, code: 'settings' } })
    writeFileSync(settings, before)
    const recovered = run(args)
    expect(await until(health, 60_000)).toBe(true)
    expect(await until(() => log().includes('service started'), 30_000)).toBe(true)
    expect(existsSync(path.join(folder, 'startup.json'))).toBe(false)
    recovered.child.kill('SIGTERM')
    expect(await recovered.ended).toBe(0)
    expect(existsSync(path.join(folder, 'backend', 'lock'))).toBe(false)
  }, 120_000)

  test('the first `it setup` makes the settings and enrols this machine, and with `--no-service` runs the backend only for as long as that takes', async () => {
    const ran = run(['setup', '--yes', '--no-service', '--name', 'the desk'])
    expect(await well(ran)).toBe(0)
    const config = readConfig()!
    expect(config).toEqual({
      port: Number(process.env.IT_PORT),
      network: false,
      instanceSecret: expect.any(String),
      adminKey: expect.any(String),
      sessionSecret: expect.any(String),
      functions: expect.stringMatching(/^[0-9a-f]{64}$/),
      backend: RELEASE,
    })
    const machine = kept('machine.json')
    expect(machine).toEqual({ id: expect.any(String), name: 'the desk', key: expect.objectContaining({ kty: 'EC', d: expect.any(String) }) })
    for (const file of ['service.json', 'machine.json']) expect([file, statSync(path.join(folder, file)).mode & 0o777]).toEqual([file, 0o600])
    expect(ran.err()).toContain('This machine is enrolled as "the desk".')
    expect(ran.err()).toContain('It is not running in the background. Run `it serve`, in a terminal or under a supervisor of your own, to keep it going.')
    expect(ran.err().trimEnd().split('\n').pop()).toBe(
      `It’s site is at http://localhost:${config.port}. No browser is let in until it is paired: \`it site\` opens the site in a browser on this machine and pairs that browser, and \`it site --no-open\` prints the link that does.`,
    )
    expect(JSON.parse(ran.out())).toEqual({ harnesses: [], service: { registered: false, state: 'not installed' } })
    // Nothing is left running, and no secret was said
    expect(existsSync(path.join(folder, 'backend', 'lock'))).toBe(false)
    expect(await health()).toBe(false)
    for (const secret of [config.instanceSecret, config.adminKey, config.sessionSecret, machine.key.d]) expect(ran.err() + ran.out()).not.toContain(secret)
    // Run again, it finds all of that done, and makes nothing a second time
    const again = run(['setup', '--yes', '--no-service', '--name', 'another name'])
    expect(await well(again)).toBe(0)
    expect(readConfig()).toEqual(config)
    expect(kept('machine.json')).toEqual(machine)
    expect(again.err()).not.toContain('enrolled')
    // With no service running, a command says where it looked and what to check
    const list = run(['list'])
    expect(await list.ended).toBe(1)
    expect(JSON.parse(list.err().trim().split('\n').pop()!).error).toMatchObject({
      code: 'offline',
      message: 'It is not running on this machine.',
      hint: NOT_RUNNING_HERE,
    })
  }, 120_000)

  test('the first `it setup --none` sets It up as any first run does, and connects no agent app', async () => {
    const ran = run(['setup', '--none', '--no-service', '--name', 'the desk'])
    expect(await well(ran)).toBe(0)
    const config = readConfig()!
    expect(config).toMatchObject({ port: Number(process.env.IT_PORT), network: false, functions: expect.stringMatching(/^[0-9a-f]{64}$/), backend: RELEASE })
    const machine = kept('machine.json')
    expect(machine).toMatchObject({ id: expect.any(String), name: 'the desk' })
    expect(ran.err()).toContain('This machine is enrolled as "the desk".')
    // The person is told where the site is, as after any first run
    expect(ran.err().trimEnd().split('\n').pop()).toBe(
      `It’s site is at http://localhost:${config.port}. No browser is let in until it is paired: \`it site\` opens the site in a browser on this machine and pairs that browser, and \`it site --no-open\` prints the link that does.`,
    )
    expect(JSON.parse(ran.out())).toEqual({ harnesses: [], service: { registered: false, state: 'not installed' } })
    expect(await health()).toBe(false)
    // What it made is what the service then runs from
    const service = run(['serve', '--log', path.join(folder, 'service.log')])
    expect(await until(() => lines().some((line) => /^connector \S+ started/.test(line)))).toBe(true)
    const who = run(['whoami'])
    expect(await well(who)).toBe(0)
    expect(JSON.parse(who.out())).toMatchObject({ id: machine.id, name: 'the desk' })
    // Run again where It is set up, it makes nothing a second time and is no first run
    const again = run(['setup', '--none', '--no-service'])
    expect(await well(again)).toBe(0)
    expect([readConfig(), kept('machine.json')]).toEqual([config, machine])
    expect(again.err()).not.toMatch(/enrolled|It’s site is at/)
    service.child.kill('SIGTERM')
    expect(await well(service)).toBe(0)
  }, 120_000)

  /** Bun, where it is on this machine: the standalone program runs under it. */
  const bun = (process.env.PATH ?? '')
    .split(path.delimiter)
    .map((dir) => path.join(dir, 'bun'))
    .find((file) => existsSync(file))
  const RUNTIMES: [name: string, runtime: string | undefined][] = [
    ['Node', process.execPath],
    ['Bun', bun],
  ]
  /**
   * What a setup is run with to have it take a while: a folder of commands with a stand-in for
   * Pi in it, which waits as long as PI_DELAY says before it gives its version, and Pi as the
   * one agent app that is looked for. A setup asks for that version twice.
   */
  const slowly = (seconds: number): Record<string, string> => {
    const commands = path.join(scratch, 'slow-commands')
    if (!existsSync(commands)) {
      mkdirSync(commands)
      symlinkSync(process.execPath, path.join(commands, 'node'))
      writeFileSync(path.join(commands, 'pi'), '#!/bin/sh\ncase "$1" in --version) /bin/sleep "$PI_DELAY"; echo 0.82.0 ;; esac\nexit 0\n', { mode: 0o755 })
    }
    return { PATH: commands, IT_HARNESSES: 'pi', PI_DELAY: String(seconds) }
  }
  /** The backend program a lock names, asked to stop and waited for, should a test have left one running. */
  const stopped = async (pid: number | undefined) => {
    if (pid === undefined || !alive(pid)) return
    process.kill(pid, 'SIGINT')
    await until(() => !alive(pid), 60_000)
  }

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, of two setups run at once the second waits for the first, and neither has the backend program stopped under it`,
      async () => {
        const first = run(['setup', '--none', '--no-service'], slowly(1), undefined, runtime)
        expect(await until(() => existsSync(path.join(folder, 'machine.json')), 60_000)).toBe(true)
        // The first has enrolled this machine and is still looking at its agent apps, with the backend program it started
        const second = run(['setup', '--none', '--no-service'], slowly(2), undefined, runtime)
        expect([await well(first), await well(second)]).toEqual([0, 0])
        expect(second.err()).toContain('Another `it setup` or `it login` is at work in this folder. This one goes on when that one has finished.')
        expect(first.err()).not.toContain('Another `it setup`')
        // Each said what it found, and the second went on to the end as the first did
        for (const ran of [first, second]) expect(JSON.parse(ran.out())).toMatchObject({ harnesses: [{ id: 'pi', addon: 'not_connected' }] })
        // And nothing is left running, nor any lock of either
        expect(await health()).toBe(false)
        expect(['backend/lock', 'setup.lock'].filter((file) => existsSync(path.join(folder, file)))).toEqual([])
      },
      180_000,
    )

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, a backend program left running by a setup that was ended is not taken for a running It, and the next setup stops it`,
      async () => {
        const first = run(['setup', '--none', '--no-service'], slowly(30), undefined, runtime)
        expect(await until(() => existsSync(path.join(folder, 'machine.json')), 60_000)).toBe(true)
        const left = (kept('backend/lock') as { program: number }).program
        try {
          // Ended while it was looking at its agent apps, with no chance to stop what it had started
          first.child.kill('SIGTERM')
          await first.ended
          expect([alive(left), await health()]).toEqual([true, true])
          // The backend program answers and nothing else of It is there: It is not said to be running, and why is said
          const status = run(['status'], {}, undefined, runtime)
          expect(await well(status)).toBe(0)
          expect(JSON.parse(status.out())).toMatchObject({ running: false, enrolled: true })
          expect(JSON.parse(status.out()).hint).toMatch(/^It is not running on this machine: only its backend program is, /)
          const site = run(['site', '--no-open'], {}, undefined, runtime)
          expect([await site.ended, site.out()]).toEqual([1, ''])
          // The next setup stops it, and leaves nothing running in its turn
          const next = run(['setup', '--none', '--no-service'], slowly(0), undefined, runtime)
          expect(await well(next)).toBe(0)
          expect(next.err()).toContain('A backend program that an earlier `it setup` had left running on this machine was stopped.')
          expect([alive(left), await health()]).toEqual([false, false])
          expect(['backend/lock', 'setup.lock'].filter((file) => existsSync(path.join(folder, file)))).toEqual([])
          const after = run(['status'], {}, undefined, runtime)
          expect(await well(after)).toBe(0)
          expect(JSON.parse(after.out())).toMatchObject({
            running: false,
            hint: `It is not running on this machine. ${NOT_RUNNING_HERE}`,
          })
        } finally {
          await stopped(left)
        }
      },
      180_000,
    )

  /**
   * Something that answers as the door of an It on another computer does to a machine that asks
   * to join it. The answer to the asking is held until the test lets it go, and what was asked
   * with is kept.
   */
  const anotherIt = async () => {
    const asked: { publicKey?: { x?: string } }[] = []
    let letGo: () => void = () => {}
    const held = new Promise<void>((resolve) => (letGo = resolve))
    const server = http.createServer((req, res) => {
      const pieces: Buffer[] = []
      req
        .on('data', (piece: Buffer) => pieces.push(piece))
        .on('end', async () => {
          const json = (value: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
          if (req.url === '/cli/config') return json({ protocol: 1, issuer: 'http://127.0.0.1:1' })
          asked.push(JSON.parse(Buffer.concat(pieces).toString('utf8')))
          await held
          json({ machine: 'machine-far' })
        })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, asked, letGo, close: () => closed(server) }
  }

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, a setup that begins while this machine is joining another It waits for the joining, and then sets up no It here: the machine keeps the identity it joined with, and its key`,
      async () => {
        const far = await anotherIt()
        try {
          const login = run(['login', '--url', far.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--name', 'the laptop', '--no-setup'], {}, undefined, runtime)
          // The machine has made its key and asked, and the It it asked has not answered yet
          expect(await until(() => far.asked.length === 1)).toBe(true)
          const setup = run(['setup', '--none', '--no-service'], {}, undefined, runtime)
          expect(await until(() => setup.err().includes('This one goes on when that one has finished.'))).toBe(true)
          expect(existsSync(path.join(folder, 'service.json'))).toBe(false)
          far.letGo()
          expect(await well(login)).toBe(0)
          // The setup decides again now that the folder is its own, and finds a machine that has joined an It
          expect([await setup.ended, setup.out()]).toEqual([1, ''])
          expect(JSON.parse(setup.err().trim().split('\n').pop()!).error).toEqual({
            code: 'joined',
            message: `This machine joined the It at ${far.url} while this setup was waiting, so no It was set up here.`,
            hint: 'Run `it setup` again to connect its agent apps to that It. To have It run on this machine instead, run `it logout` first, and then `it setup`.',
          })
          const identity = kept('machine.json') as { id: string; at: string; key: { x: string; d: string } }
          expect([identity.id, identity.at, identity.key.x, typeof identity.key.d]).toEqual(['machine-far', far.url, far.asked[0]!.publicKey!.x, 'string'])
          // Nothing of an It of this machine's own was made or started
          expect(['service.json', 'backend', 'machine.pending.json', 'setup.lock'].filter((file) => existsSync(path.join(folder, file)))).toEqual([])
          expect(await health()).toBe(false)
        } finally {
          far.letGo()
          await far.close()
        }
      },
      120_000,
    )

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, a joining that begins while It is being set up on this machine waits for the setup, and then joins nothing and spends no invite`,
      async () => {
        const far = await anotherIt()
        try {
          const setup = run(['setup', '--none', '--no-service'], slowly(1), undefined, runtime)
          expect(await until(() => existsSync(path.join(folder, 'machine.json')), 60_000)).toBe(true)
          const login = run(['login', '--url', far.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--no-setup'], {}, undefined, runtime)
          expect(await well(setup)).toBe(0)
          expect([await login.ended, login.out()]).toEqual([2, ''])
          expect(JSON.parse(login.err().trim().split('\n').pop()!).error).toMatchObject({
            code: 'invalid',
            message: 'This machine runs an It of its own, so it cannot join another one.',
          })
          expect(far.asked).toEqual([])
          expect((kept('machine.json') as { at?: string }).at).toBeUndefined()
        } finally {
          far.letGo()
          await far.close()
        }
      },
      120_000,
    )

  test('`it setup` enrols a machine again when It does not know it any more, as after its data was removed', async () => {
    expect(await well(run(['setup', '--yes', '--no-service']))).toBe(0)
    const before = kept('machine.json')
    rmSync(path.join(folder, 'backend'), { recursive: true, force: true })
    const again = run(['setup', '--yes', '--no-service'])
    expect(await well(again)).toBe(0)
    expect(again.err()).toContain('It had stopped knowing this machine, so it was enrolled again.')
    const after = kept('machine.json')
    expect(after.name).toBe(before.name)
    expect(after.key.d).not.toBe(before.key.d)
  }, 120_000)

  // On a Mac the program is run as it is. On Linux it is told that it is on a Mac before anything of it runs, which Node can be told and Bun cannot
  test.skipIf(process.platform !== 'darwin' && 'Bun' in globalThis)(
    'a first `it setup` on a Mac whose launchd has the service switched off sets It up all the same, and never tells an agent that led it to run `it serve`',
    async () => {
      // What stands in for launchd holds no agent, has It's label switched off, and so refuses the definition, in the words macOS 15.7 and 26.7 use
      const commands = mkdtempSync(path.join(scratch, 'launchd-'))
      symlinkSync(process.execPath, path.join(commands, 'node'))
      const uid = process.getuid?.() ?? 501
      writeFileSync(
        path.join(commands, 'launchctl'),
        `#!/bin/sh
case "$1" in
  print) echo 'Bad request.'; echo 'Could not find service "dev.it" in domain for user gui: ${uid}'; exit 113 ;;
  print-disabled) printf '\\n\\tdisabled services = {\\n\\t\\t"dev.it" => disabled\\n\\t}\\n' ;;
  bootout) echo 'Boot-out failed: 3: No such process'; exit 3 ;;
  bootstrap) echo 'Bootstrap failed: 5: Input/output error'; echo 'Try re-running the command as root for richer errors.'; exit 5 ;;
esac
`,
        { mode: 0o755 },
      )
      const asMac: Record<string, string> = {}
      if (process.platform !== 'darwin') {
        const prelude = path.join(commands, 'as-a-mac.mjs')
        writeFileSync(prelude, "Object.defineProperty(process, 'platform', { value: 'darwin' })\n")
        asMac.NODE_OPTIONS = `--import=${pathToFileURL(prelude).href}`
      }
      const SWITCHED_OFF = `It could not be registered as a background service: macOS has It’s background service switched off for your account, so launchd would not load it. Turn it on again in System Settings, under General and then Login Items, or with \`launchctl enable gui/${uid}/dev.it\`, and run \`it setup\` again. If another tool manages what starts on this Mac, It has to be allowed there.`
      const ran = run(['setup', '--yes'], { PATH: commands, IT_HARNESS: 'pi', IT_SESSION: 'a-conversation', ...asMac })
      expect(await ran.ended).toBe(1)
      // Everything but the service is done: the machine is enrolled, and the backend was run for as long as setup took
      expect(ran.err()).toContain(`This machine is enrolled as "${os.hostname()}".`)
      expect(ran.err().split('\n')).toEqual(
        expect.arrayContaining([SWITCHED_OFF, 'Until It runs on this machine, nothing done on a page reaches an agent here.', refusedForAgent()]),
      )
      // Neither sentence that sends whoever led setup to `it serve` is said to an agent here
      expect(ran.err()).not.toMatch(/Run `it serve`/)
      expect(JSON.parse(ran.out())).toMatchObject({ service: { registered: false }, problem: SWITCHED_OFF, tell: tellWordForWord(SWITCHED_OFF) })
      expect(await health()).toBe(false)
      // The definition is kept for the person to turn on, and is no registration
      const status = run(['service', 'status'], { PATH: commands, ...asMac })
      expect(await well(status)).toBe(0)
      expect(JSON.parse(status.out())).toMatchObject({ registered: false, state: 'disabled', where: path.join(folder, 'Library/LaunchAgents/dev.it.plist') })
      expect(existsSync(path.join(folder, 'Library/LaunchAgents/dev.it.plist'))).toBe(true)
      // A setup no agent led is told, as before, that `it serve` keeps It going meanwhile
      const again = run(['setup', '--yes'], { PATH: commands, ...asMac })
      expect(await again.ended).toBe(1)
      expect(again.err().split('\n')).toEqual(
        expect.arrayContaining([
          SWITCHED_OFF,
          'Until It runs on this machine, nothing done on a page reaches an agent here. Run `it serve` yourself to keep it going.',
          'It is not running in the background. Run `it serve`, in a terminal or under a supervisor of your own, to keep it going.',
        ]),
      )
      expect(again.err()).not.toContain('For the agent that ran this: only the person')
    },
    120_000,
  )

  test('the first `it setup` registers It as a background service, waits for it, enrols this machine, and finds its connector answering', async () => {
    // What stands in for the system's own way to keep a program running: asked to start the
    // service, it starts the program with the settings `it setup` ran with
    const commands = mkdtempSync(path.join(scratch, 'manager-'))
    symlinkSync(process.execPath, path.join(commands, 'node'))
    // It notes each thing it was asked, so that what a later setup asked of the system can be read
    const manager = `#!/bin/sh\necho "$*" >> "$IT_HOME/system-was-asked"\ncase " $* " in\n*" bootout "*) printf off > "$0.state" ;;\n*" print "*) state=on; [ ! -f "$0.state" ] || read -r state < "$0.state"; [ "$state" != off ] || exit 113; echo "state = running" ;;\n*" restart "*|*" bootstrap "*) printf on > "$0.state"; "$IT_TEST_NODE" "$IT_TEST_IT" serve --supervised --log "$IT_HOME/logs/it.log" >/dev/null 2>&1 & ;;\n*" is-active "*) echo active ;;\n*" is-enabled "*) echo enabled ;;\nesac\nexit 0\n`
    for (const name of ['systemctl', 'launchctl', 'loginctl']) writeFileSync(path.join(commands, name), manager, { mode: 0o755 })
    // Where a backend program would be fetched from, were this shell's not there: an address on this machine that nothing is asked at
    const releases = `http://127.0.0.1:${Number(process.env.IT_PORT) + 30}/releases`
    const ran = run(['setup', '--yes'], { PATH: commands, IT_TEST_NODE: process.execPath, IT_TEST_IT: it, IT_BACKEND_RELEASES: releases })
    expect(await well(ran)).toBe(0)
    expect(ran.err()).toContain(`This machine is enrolled as "${os.hostname()}".`)
    expect(ran.err()).toMatch(/^It runs in the background \(\w+\)\.$/m)
    expect(ran.err()).not.toContain('It is not running in the background')
    expect(JSON.parse(ran.out())).toMatchObject({ service: { registered: true } })
    // What was registered runs the whole of It for this folder, on the port and with the program
    // this shell named, and would fetch a program from where this shell was told to
    const registered =
      process.platform === 'linux' ? path.join(folder, '.config/systemd/user/it.service') : path.join(folder, 'Library/LaunchAgents/dev.it.plist')
    const definition = readFileSync(registered, 'utf8')
    for (const word of [
      'serve',
      path.join(folder, 'logs', 'it.log'),
      `IT_PORT`,
      process.env.IT_PORT!,
      'IT_BACKEND_BIN',
      program!,
      'IT_BACKEND_RELEASES',
      releases,
    ])
      expect(definition).toContain(word)
    // It is the service that answers, and goes on answering once setup has ended
    expect(await health()).toBe(true)
    const who = run(['whoami'])
    expect(await well(who)).toBe(0)
    expect(JSON.parse(who.out())).toMatchObject({ id: kept('machine.json').id, name: os.hostname() })
    const status = run(['status'])
    expect(await well(status)).toBe(0)
    expect(JSON.parse(status.out())).toMatchObject({
      running: true,
      enrolled: true,
      site: `http://localhost:${process.env.IT_PORT}`,
      connector: { ok: true },
    })
    // `it setup --none`, run where It is set up, takes add-ons out and leaves the rest as it is:
    // the system is asked how the service is and to do nothing, and the service that runs is the same one
    const holder = () => (JSON.parse(readFileSync(path.join(folder, 'backend', 'lock'), 'utf8')) as { pid: number }).pid
    const asked = () => readFileSync(path.join(folder, 'system-was-asked'), 'utf8').trim().split('\n')
    const [running, before] = [holder(), asked().length]
    const none = run(['setup', '--none'], { PATH: commands, IT_TEST_NODE: process.execPath, IT_TEST_IT: it })
    expect(await well(none)).toBe(0)
    expect(
      asked()
        .slice(before)
        .filter((words) => !/ (is-active|is-enabled|print|print-disabled) /.test(` ${words} `)),
    ).toEqual([])
    expect([holder(), await health(), readFileSync(registered, 'utf8')]).toEqual([running, true, definition])
    expect(JSON.parse(none.out())).toMatchObject({ harnesses: [], service: { registered: true } })
    expect(none.err()).not.toMatch(/It runs in the background|enrolled|It’s site is at/)
  }, 120_000)

  test('`it serve` starts the backend and then the connector, and stops them in the opposite order when it is asked to', async () => {
    const config = makeConfig()
    const at = backendAt(config.port)
    const ran = run(['serve', '--log', path.join(folder, 'service.log')])
    expect(
      await until(() =>
        fetch(`${at.site}/health`).then(
          (r) => r.ok,
          () => false,
        ),
      ),
    ).toBe(true)
    // The connector starts once the machine is enrolled, which on a first run is a moment after the service has started
    expect(await until(() => lines().some((line) => line.startsWith('service started')))).toBe(true)
    expect(lines().some((line) => line.startsWith('connector'))).toBe(false)
    const second = run(['setup', '--yes', '--no-service'])
    expect(await well(second)).toBe(0)
    expect(await until(() => lines().some((line) => /^connector \S+ started/.test(line)))).toBe(true)
    // A second service for the same folder says that one is running, and leaves it running
    const other = run(['serve', '--log', path.join(folder, 'other.log')])
    expect(await other.ended).toBe(1)
    expect(readFileSync(path.join(folder, 'other.log'), 'utf8')).toMatch(/ could not start: already_running\n$/)
    // With no terminal, in fixed words that say what to do, and not the running one's process number
    expect(JSON.parse(other.err().trim().split('\n').pop()!).error).toEqual({
      code: 'already_running',
      message: 'It is already running for this folder.',
      hint: '`it service status` says so. Stop that one first if you meant to start this one.',
    })
    expect(await fetch(`${at.site}/health`).then((r) => r.ok)).toBe(true)
    // This machine's own commands reach the backend as this machine
    const who = run(['whoami'])
    expect(await well(who)).toBe(0)
    expect(JSON.parse(who.out())).toMatchObject({ name: os.hostname() })
    const program = (JSON.parse(readFileSync(path.join(folder, 'backend', 'lock'), 'utf8')) as { program: number }).program
    ran.child.kill('SIGTERM')
    expect(await well(ran)).toBe(0)
    const order = lines().filter((line) => /^(backend: started|service started|connector \S+ started|stopped$|backend: stopped|service stopped)/.test(line))
    expect(order.map((line) => line.replace(/ \(pid.*$/, '').replace(/^connector \S+ started.*$/, 'connector started'))).toEqual([
      'backend: started',
      'service started',
      'connector started',
      'stopped',
      'backend: stopped',
      'service stopped',
    ])
    expect(alive(program)).toBe(false)
    expect(existsSync(path.join(folder, 'backend', 'lock'))).toBe(false)
    // Nothing the service wrote down names the person's folder or holds a secret
    for (const secret of [folder, config.instanceSecret, config.adminKey, config.sessionSecret]) expect(log()).not.toContain(secret)
  }, 120_000)

  test('a machine in a folder of its own joins through the door, told nothing but that folder, and does there what the first machine does', async () => {
    expect(await well(run(['setup', '--none', '--no-service', '--name', 'the desk']))).toBe(0)
    run(['serve', '--log', path.join(folder, 'service.log')])
    expect(await until(() => lines().some((line) => /^connector \S+ started/.test(line)))).toBe(true)
    const port = Number(process.env.IT_PORT)
    const door = `http://127.0.0.1:${port}`
    const fn = (name: string) => makeFunctionReference<'mutation'>(name)
    // The first machine asks for an invite for another
    expect(await well(run(['whoami']))).toBe(0)
    const first = new ConvexHttpClient(backendAt(port).api, { logger: false })
    first.setAuth(kept('token.json').token)
    const invite = (await first.mutation(fn('sessions:inviteMachine'), {})) as { code: string }
    // And a browser is paired as the owner's, through the door as a browser is: it is what a person acts on a page with
    const site = run(['site', '--no-open'])
    expect(await well(site)).toBe(0)
    const asSite = { origin: door, 'x-it-site': '1', 'content-type': 'application/json' }
    const redeemed = await fetch(`${door}/session/redeem`, {
      method: 'POST',
      headers: asSite,
      body: JSON.stringify({ code: new URL(JSON.parse(site.out()).url).hash.slice(1) }),
    })
    expect(redeemed.status).toBe(200)
    const cookie = redeemed.headers.getSetCookie()[0]!.split(';')[0]!
    // The same asked of the backend's own port, where the door looked at nothing, is refused,
    // and so is a browser's asking whether it may send the site's header there
    const direct = backendAt(port).site
    expect((await fetch(`${direct}/session/token`, { method: 'POST', headers: { ...asSite, cookie } })).status).toBe(403)
    expect(
      (
        await fetch(`${direct}/session/token`, {
          method: 'OPTIONS',
          headers: { origin: door, 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-it-site' },
        })
      ).status,
    ).toBe(404)
    const session = (await (await fetch(`${door}/session/token`, { method: 'POST', headers: { ...asSite, cookie } })).json()) as { token: string }
    const browser = new ConvexHttpClient(door, { logger: false })
    browser.setAuth(session.token)
    const displayKey = 'a-display-key-000001'
    await browser.mutation(fn('displays:register'), { key: displayKey, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0' })
    const press = async (slug: string, id: string) => {
      const page = (await browser.query(makeFunctionReference<'query'>('artifacts:get'), { slug })) as { id: string }
      const { until } = (await browser.mutation(fn('actions:replayGrant'), {})) as { until: number }
      return browser.mutation(fn('actions:submit'), {
        replayUntil: until,
        artifactId: page.id,
        displayKey,
        envelope: { v: 1, clientActionId: id, name: 'approve', payload: '{"n":1}', contentVersion: 1 },
      })
    }

    const other = mkdtempSync(path.join(os.tmpdir(), 'it-joined-'))
    const second = (args: string[], env: Record<string, string> = {}) => run(args, env, other)
    let connector: ReturnType<typeof run> | undefined
    const said = async (args: string[], env: Record<string, string> = {}) => {
      const ran = second(args, env)
      expect([args[0], await well(ran)]).toEqual([args[0], 0])
      return JSON.parse(ran.out())
    }
    try {
      expect(await said(['login', '--url', door, '--code', invite.code, '--name', 'the laptop', '--no-setup'])).toEqual({
        machine: expect.any(String),
        name: 'the laptop',
      })
      const laptop = JSON.parse(readFileSync(path.join(other, 'machine.json'), 'utf8')) as { id: string; at: string; issuer: string }
      expect(laptop).toMatchObject({ at: door, issuer: backendAt(port).site })
      expect(await said(['whoami'])).toMatchObject({ id: laptop.id, name: 'the laptop' })

      // A page of several files, one of them large, published from the second machine
      const files: Record<string, Buffer> = {
        'index.html': Buffer.from('<!doctype html><h1>Plan</h1><script src="assets/app.js"></script>'),
        'assets/app.js': Buffer.from('console.log("plan")'),
        'assets/data.json': Buffer.from(JSON.stringify({ rows: [1, 2, 3] })),
        'assets/picture.bin': Buffer.alloc(300_000, 7),
      }
      mkdirSync(path.join(other, 'page', 'assets'), { recursive: true })
      for (const [name, bytes] of Object.entries(files)) writeFileSync(path.join(other, 'page', name), bytes)
      // Its files go to the door it joined at, and the page's address is the site's as this machine reaches it
      expect(await said(['create', 'Plan', '--id', 'plan', '--dir', path.join(other, 'page'), '--state', '{"step":1}'])).toEqual({
        id: 'plan',
        version: 1,
        url: `${door}/p/plan`,
        // And the agent is told to put that address in the chat, as for every page newly made
        tell: 'Give the user this url in the chat, in one short line that says what is on the page.',
        // No display was asked, since --open was not given
        hint: 'The page is published and not shown on any display, because --open was not given. Run `it open plan` to show it, or add --open when you publish.',
      })
      // Read back from the second machine, it is all there
      expect(await said(['read', 'plan'])).toMatchObject({
        id: 'plan',
        title: 'Plan',
        version: 1,
        machine: 'the laptop',
        state: { step: 1 },
        versions: [{ n: 1, files: 4, bytes: Object.values(files).reduce((n, bytes) => n + bytes.length, 0), status: 'live' }],
      })
      expect((await said(['list'])).map((page: { id: string }) => page.id)).toEqual(['plan'])
      expect(await said(['set', 'plan', 'step', '2'])).toMatchObject({ revision: 2 })
      expect(await said(['state', 'plan'])).toEqual({ state: { step: 2 }, revision: 2 })
      // And every file is with the service on the first machine, byte for byte
      const sum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
      const stored = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
          entry.isDirectory() ? stored(path.join(dir, entry.name)) : [sum(readFileSync(path.join(dir, entry.name)))],
        )
      expect(stored(path.join(folder, 'content'))).toEqual(expect.arrayContaining(Object.values(files).map(sum)))
      // Every address the command gives is one this machine can open
      expect(await said(['status'])).toMatchObject({ running: true, enrolled: true, machine: { name: 'the laptop' }, site: door })
      expect((await said(['site', '--no-open'])).url).toMatch(new RegExp(`^${door}/pair#[a-z2-7]{20}$`))

      // What a person does on the page reaches `it wait` there, over the live connection through the door
      const waiting = second(['wait', '--id', 'plan', '--timeout', '30'])
      await press('plan', 'click-0001')
      expect(await well(waiting)).toBe(0)
      expect(JSON.parse(waiting.out().trim().split('\n')[0]!)).toMatchObject({ page: 'plan', action: 'approve', data: { n: 1 } })

      // Its connector runs there as the whole of the service, says through the door that it is alive, and hears what it is to deliver
      connector = second(['serve', '--log', path.join(other, 'connector.log')])
      const heard = () => (existsSync(path.join(other, 'connector.log')) ? readFileSync(path.join(other, 'connector.log'), 'utf8') : '')
      expect(await until(() => /connector \S+ started/.test(heard()))).toBe(true)
      expect(
        await until(async () => {
          const machines = (await browser.query(makeFunctionReference<'query'>('machines:list'), {})) as { name: string; connectorVersion: string | null }[]
          return machines.find((m) => m.name === 'the laptop')?.connectorVersion != null
        }),
      ).toBe(true)
      // A page made by a Codex conversation there, where no agent app is connected: a click on it is nobody's to deliver, and it waits
      expect(await said(['create', 'Queued', '--id', 'queued', '--html', '<p>hi</p>'], { CODEX_THREAD_ID: 'thread-1' })).toMatchObject({ id: 'queued' })
      const waits = (await press('queued', 'click-0002')) as { actionId: string }
      // The person connects Pi for that machine on the site, and a Pi conversation there makes a page
      await browser.mutation(fn('machines:toggle'), { machineId: laptop.id, harness: 'pi', on: true })
      expect(await said(['create', 'Heard', '--id', 'heard', '--html', '<p>hi</p>'], { IT_HARNESS: 'pi', IT_SESSION: 'conversation-1' })).toMatchObject({
        id: 'heard',
      })
      const pressed = (await press('heard', 'click-0003')) as { actionId: string }
      // Pi's add-on asks the connector for its conversation's clicks, as the add-on does, and is given the one that was pressed
      const { socket, token } = JSON.parse(readFileSync(path.join(other, 'connector.json'), 'utf8')) as { socket: string; token: string }
      const given = async () => {
        const answered = await ask({ path: socket }, { path: '/clicks?harness=pi&session=conversation-1', headers: { 'x-it-token': token } })
        return (JSON.parse(answered.body.toString('utf8')) as { clicks: { id: string; artifact: string }[] }).clicks
      }
      expect(await until(async () => (await given()).some((click) => click.id === pressed.actionId && click.artifact === 'heard'))).toBe(true)
      // For the click on the Codex conversation's page nothing was run and nothing asked: it is still waiting, for whoever comes for it
      expect(heard()).not.toMatch(/Codex/)
      expect((await said(['actions', '--id', 'queued'])).map((click: { id: string }) => click.id)).toEqual([waits.actionId])
      // Nothing it wrote down names the door's refusals: it was refused nothing
      expect(heard()).not.toMatch(/foreign_origin|api_path|refused/)
    } finally {
      // Its connector is stopped, and waited for, before its folder is taken away
      connector?.child.kill('SIGTERM')
      await connector?.ended
      rmSync(other, { recursive: true, force: true })
    }
  }, 180_000)

  test('`it actions` lists for each conversation what waits on its own pages and on pages no conversation has, for a command no conversation ran everything, and with --all which are another’s', async () => {
    expect(await well(run(['setup', '--none', '--no-service']))).toBe(0)
    run(['serve', '--log', path.join(folder, 'service.log')])
    expect(await until(() => lines().some((line) => /^connector \S+ started/.test(line)))).toBe(true)
    const door = `http://127.0.0.1:${process.env.IT_PORT}`
    const fn = (name: string) => makeFunctionReference<'mutation'>(name)
    // A browser paired as the owner's, through the door, which is what a person acts on a page with
    const site = run(['site', '--no-open'])
    expect(await well(site)).toBe(0)
    const asSite = { origin: door, 'x-it-site': '1', 'content-type': 'application/json' }
    const redeemed = await fetch(`${door}/session/redeem`, {
      method: 'POST',
      headers: asSite,
      body: JSON.stringify({ code: new URL(JSON.parse(site.out()).url).hash.slice(1) }),
    })
    const cookie = redeemed.headers.getSetCookie()[0]!.split(';')[0]!
    const session = (await (await fetch(`${door}/session/token`, { method: 'POST', headers: { ...asSite, cookie } })).json()) as { token: string }
    const browser = new ConvexHttpClient(door, { logger: false })
    browser.setAuth(session.token)
    const displayKey = 'a-display-key-000001'
    await browser.mutation(fn('displays:register'), { key: displayKey, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0' })
    const press = async (slug: string) => {
      const page = (await browser.query(makeFunctionReference<'query'>('artifacts:get'), { slug })) as { id: string }
      const { until } = (await browser.mutation(fn('actions:replayGrant'), {})) as { until: number }
      return browser.mutation(fn('actions:submit'), {
        replayUntil: until,
        artifactId: page.id,
        displayKey,
        envelope: { v: 1, clientActionId: `click-on-${slug}`, name: 'approve', payload: '{"n":1}', contentVersion: 1 },
      })
    }
    const said = async (args: string[], env: Record<string, string> = {}) => {
      const ran = run(args, env)
      expect([args[0], await well(ran)]).toEqual([args[0], 0])
      return JSON.parse(ran.out())
    }
    // It says at its door that its list takes a conversation, which a machine that joined it reads where it is refused one
    expect(((await (await fetch(`${door}/cli/config`)).json()) as { takes?: string[] }).takes).toContain(TAKES.conversationsWaiting)
    // Two conversations each make a page, and a page is made from a plain terminal, which no conversation has
    const first = { IT_HARNESS: 'pi', IT_SESSION: 'conversation-1' }
    const second = { IT_HARNESS: 'opencode', IT_SESSION: 'conversation-2' }
    await said(['create', 'Workout', '--id', 'workout', '--html', '<p>hi</p>'], first)
    await said(['create', 'Creatine', '--id', 'creatine', '--html', '<p>hi</p>'], second)
    await said(['create', 'Shopping', '--id', 'shopping', '--html', '<p>hi</p>'])
    for (const slug of ['workout', 'creatine', 'shopping']) await press(slug)
    // No agent app is connected here, so all three wait
    const listed = async (env: Record<string, string>, args: string[] = []) =>
      ((await said(['actions', ...args], env)) as { page: string; forAnotherConversation?: true }[])
        .map((c) => `${c.page}${c.forAnotherConversation ? ' (another’s)' : ''}`)
        .sort()
    expect(await listed(first)).toEqual(['shopping', 'workout'])
    expect(await listed(second)).toEqual(['creatine', 'shopping'])
    expect(await listed({})).toEqual(['creatine', 'shopping', 'workout'])
    expect(await listed(first, ['--all'])).toEqual(['creatine (another’s)', 'shopping', 'workout'])
    expect(await listed(second, ['--all'])).toEqual(['creatine', 'shopping', 'workout (another’s)'])
    // A page that the first conversation takes takes what waits on it along
    await said(['create', 'Creatine', '--id', 'creatine', '--html', '<p>again</p>', '--take'], first)
    expect(await until(async () => (await listed(first)).join() === 'creatine,shopping,workout')).toBe(true)
    expect(await listed(second)).toEqual(['shopping'])
  }, 180_000)

  test('`it serve` where another program has one of the door’s ports says so at once, before the backend program is started', async () => {
    makeConfig()
    // The port of a page, which the door listens on beside the site's
    const taken = (await listening(Number(process.env.IT_PORT) + 1))!
    try {
      const ran = run(['serve', '--log', path.join(folder, 'service.log')])
      expect(await ran.ended).toBe(1)
      expect(lines()).toEqual(['could not start: port_taken'])
      // Nothing of the backend was begun: no program was started on the folder, and nothing was loaded
      expect(readdirSync(path.join(folder, 'backend'))).toEqual([])
      expect(readConfig()!.functions).toBeUndefined()
    } finally {
      await closed(taken)
    }
  }, 120_000)

  test('a door that cannot be opened once the backend is running stops the backend, and nothing is written down of a backend that ended by itself', async () => {
    makeConfig()
    // Taken under IPv6 only, where the door listens as well and nothing looks beforehand. A machine without IPv6 has no such port to take.
    const taken = await new Promise<net.Server | null>((resolve) => {
      const server = net.createServer((socket) => socket.destroy())
      server.once('error', () => resolve(null)).listen({ port: Number(process.env.IT_PORT), host: '::1', ipv6Only: true }, () => resolve(server))
    })
    if (!taken) return
    try {
      const ran = run(['serve', '--log', path.join(folder, 'service.log')])
      expect(await ran.ended).toBe(1)
      expect(lines().map((line) => line.replace(/ \(.*$/, ''))).toEqual([
        'backend: started',
        'backend: functions loaded',
        'backend: stopped',
        'could not start: port_taken',
      ])
      expect(log()).not.toContain('ended by itself')
      expect(existsSync(path.join(folder, 'backend', 'lock'))).toBe(false)
    } finally {
      await closed(taken)
    }
  }, 120_000)

  test('a connector that cannot start is written down by one fixed word, and nothing of the reason’s own words, which name the folder', async () => {
    expect(await well(run(['setup', '--none', '--no-service']))).toBe(0)
    // A connector is already running for this folder, by itself, as on a machine whose backend is elsewhere: the service's own cannot take its place
    const alone = run(['serve', '--log', path.join(folder, 'alone.log')], { IT_URL: backendAt(Number(process.env.IT_PORT)).api })
    expect(await until(() => existsSync(path.join(folder, 'connector.json')))).toBe(true)
    const service = run(['serve', '--log', path.join(folder, 'service.log')])
    expect(await until(() => lines().some((line) => line.startsWith('connector: could not start')))).toBe(true)
    expect(lines().filter((line) => line.startsWith('connector'))).toEqual(['connector: could not start: already_running'])
    // What the refusal itself says is for a person at a terminal: none of it is in the line, nor anywhere else in what was written down
    expect(log()).not.toMatch(/A connector is already running|for this folder/)
    expect(log()).not.toContain(folder)
    // The rest of the service goes on: the site is served meanwhile
    expect(await health()).toBe(true)
    expect(service.child.exitCode).toBeNull()
    alone.child.kill('SIGTERM')
    await alone.ended
  }, 120_000)

  test('a service asked to stop by the file in its folder, as a system that has no signal asks it, stops as it does for a signal: the backend program by being asked, and nothing killed', async () => {
    expect(await well(run(['setup', '--none', '--no-service']))).toBe(0)
    // A request left from before the service began asks nothing of it
    writeFileSync(path.join(folder, 'service.stop'), '')
    const ran = run(['serve', '--log', path.join(folder, 'service.log')])
    expect(await until(() => lines().some((line) => /^connector \S+ started/.test(line)))).toBe(true)
    expect(existsSync(path.join(folder, 'service.stop'))).toBe(false)
    const program = (JSON.parse(readFileSync(path.join(folder, 'backend', 'lock'), 'utf8')) as { program: number }).program
    writeFileSync(path.join(folder, 'service.stop'), '')
    expect(await well(ran)).toBe(0)
    const after = lines().slice(lines().indexOf('asked to stop'))
    expect(after).toEqual(['asked to stop', 'stopping (SIGTERM)', 'stopped', 'door closed', 'backend: stopped', 'service stopped'])
    expect(alive(program)).toBe(false)
    expect(existsSync(path.join(folder, 'backend', 'lock'))).toBe(false)
    expect(existsSync(path.join(folder, 'service.stop'))).toBe(false)
  }, 120_000)

  test('`it serve` asked to stop before this machine is enrolled, with no connector yet to stop, stops the backend and ends well', async () => {
    makeConfig()
    const ran = run(['serve', '--log', path.join(folder, 'service.log')])
    expect(await until(() => lines().some((line) => line.startsWith('service started')))).toBe(true)
    ran.child.kill('SIGINT')
    expect(await ran.ended).toBe(0)
    expect(lines().map((line) => line.replace(/ \(pid.*$/, ''))).toEqual([
      'backend: started',
      expect.stringMatching(/^backend: functions loaded/),
      expect.stringMatching(/^door open on port \d+/),
      'service started',
      'door closed',
      'backend: stopped',
      'service stopped',
    ])
  }, 120_000)

  test('`it serve` ends as a failure when the backend program ends by itself, having stopped the connector, so that whatever keeps it running starts it again', async () => {
    expect(await well(run(['setup', '--yes', '--no-service']))).toBe(0)
    const ran = run(['serve', '--log', path.join(folder, 'service.log')])
    expect(await until(() => lines().some((line) => /^connector \S+ started/.test(line)))).toBe(true)
    // The backend program is ended from outside, as a fault in it or in the machine would end it
    process.kill((kept('backend/lock') as { program: number }).program, 'SIGKILL')
    expect(await ran.ended).toBe(1)
    const after = lines().slice(lines().findIndex((line) => line.startsWith('backend: ended by itself')))
    expect(after[0]).toBe('backend: ended by itself (SIGKILL); stopping')
    // The connector was told to stop, though no signal came, and did
    expect(after).toContain('stopped')
    expect(after.at(-1)).toBe('service stopped')
    expect(existsSync(path.join(folder, 'backend', 'lock'))).toBe(false)
    expect(existsSync(path.join(folder, 'connector.json'))).toBe(false)
  }, 120_000)

  test('a backend program that ends by itself is counted under the reporting id there was as it ended, and not under one made while the service stops', async () => {
    const failed: string[] = []
    const receiver = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        for (const e of JSON.parse(body).events as { name: string }[]) if (e.name === 'service.failed') failed.push(e.name)
        res.writeHead(204).end()
      })
    })
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve))
    const { port } = receiver.address() as { port: number }
    const reporting = { IT_TELEMETRY_URL: `http://127.0.0.1:${port}/usage` }
    try {
      expect(await well(run(['setup', '--yes', '--no-service'], reporting))).toBe(0)
      expect(usage.counting()).toBe(true)
      const ran = run(['serve', '--log', path.join(folder, 'service.log')], reporting)
      expect(await until(() => lines().some((line) => /^connector \S+ started/.test(line)))).toBe(true)
      process.kill((kept('backend/lock') as { program: number }).program, 'SIGKILL')
      expect(await until(() => lines().some((line) => line.startsWith('backend: ended by itself')), 20_000)).toBe(true)
      // While the service stops what else it runs, reporting is turned off and on again, which makes a new id
      usage.set(false)
      usage.set(true)
      expect(await ran.ended).toBe(1)
      expect(failed).toEqual([])
    } finally {
      receiver.closeAllConnections()
      await new Promise<void>((resolve) => receiver.close(() => resolve()))
    }
  }, 120_000)

  test('a backend program left running by a service that was killed is asked to stop before another is started on its data', async () => {
    const config = makeConfig()
    const at = backendAt(config.port)
    const first = run(['serve', '--log', path.join(folder, 'service.log')])
    expect(
      await until(() =>
        fetch(`${at.site}/health`).then(
          (r) => r.ok,
          () => false,
        ),
      ),
    ).toBe(true)
    const left = (JSON.parse(readFileSync(path.join(folder, 'backend', 'lock'), 'utf8')) as { program: number }).program
    // Killed, the service stops nothing: the backend program goes on by itself
    first.child.kill('SIGKILL')
    await first.ended
    expect(alive(left)).toBe(true)
    const said: string[] = []
    const backend = await startBackend(config, (line) => void (line.startsWith('timing: ') || said.push(line)))
    try {
      expect(said[0]).toBe(`backend: one left running by a service that is gone is asked to stop (pid ${left})`)
      expect(alive(left)).toBe(false)
      expect(await fetch(`${at.site}/health`).then((r) => r.ok)).toBe(true)
    } finally {
      await backend.stop()
    }
  }, 120_000)
})

describe.skipIf(process.platform === 'win32')('a service that is the connector alone, by what the It it joined answers its proof of who it is', () => {
  let scratch: string
  let it: string
  beforeAll(async () => {
    scratch = mkdtempSync(path.join(os.tmpdir(), 'it-joined-'))
    it = path.join(scratch, 'it.mjs')
    await build({
      entryPoints: [path.join(__dirname, 'src/main.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: it,
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
      loader: { '.md': 'text', '.txt': 'text' },
      logLevel: 'silent',
    })
    mkdirSync(path.join(scratch, 'commands'))
    symlinkSync(process.execPath, path.join(scratch, 'commands', 'node'))
  })
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))

  /** What the It that was joined answers at its door when asked which address it signs under. */
  type Door = 'the same address' | 'not answering'
  const started: { child: ChildProcess; it: http.Server }[] = []
  afterEach(async () => {
    for (const { child, it } of started.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
        await new Promise((resolve) => child.once('exit', resolve))
      }
      it.closeAllConnections()
      await closed(it)
    }
  }, STOPPING)
  /**
   * A machine that joined an It on another computer, whose service is the connector alone, run
   * as the program itself against a stand-in for that It: one that takes every call, answers
   * every proof of who the machine is as the test says, and takes no live connection.
   */
  async function service(refusal: string, door: Door) {
    let tokens = 0
    let at = ''
    const joined = http.createServer((req, res) => {
      req.resume().on('end', () => {
        const answer = (status: number, body: string) => res.writeHead(status, { 'content-type': 'application/json' }).end(body)
        if (req.url === '/cli/config')
          return door === 'not answering'
            ? answer(500, '')
            : answer(200, JSON.stringify({ protocol: PROTOCOL_VERSION, issuer: at, takes: Object.values(TAKES), now: Date.now() }))
        if (req.url === '/bridge/token') {
          tokens++
          return answer(401, refusal)
        }
        answer(200, JSON.stringify({ status: 'success', value: null, logLines: [] }))
      })
    })
    joined.on('upgrade', (_req, socket) => socket.destroy())
    await new Promise<void>((resolve) => joined.listen(0, '127.0.0.1', resolve))
    at = `http://127.0.0.1:${(joined.address() as net.AddressInfo).port}`
    const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
    writeFileSync(path.join(folder, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the laptop', key, at, issuer: at }))
    const child = spawn(process.execPath, [it, 'serve', '--log', path.join(folder, 'service.log')], {
      cwd: folder,
      env: {
        PATH: path.join(scratch, 'commands'),
        HOME: folder,
        IT_HOME: folder,
        IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage',
        IT_HARNESSES: 'none',
        IT_SHELL_ENV: 'off',
        IT_OFFLINE_PICTURES: '0',
      },
      stdio: 'ignore',
    })
    started.push({ child, it: joined })
    const ended = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
    const lines = () => logLines(existsSync(path.join(folder, 'service.log')) ? readFileSync(path.join(folder, 'service.log'), 'utf8') : '')
    return { child, ended, lines, tokens: () => tokens }
  }
  const said = (reason: unknown) => JSON.stringify({ error: 'Refused.', reason })
  const NOT_OURS = "this machine is not one of It's machines any more; stopping"

  test.each([
    ['that the machine was revoked', said('revoked')],
    ['that It holds no record of the machine, as after everything was erased', said('unknown')],
  ])(
    'answered %s, the service says so, stops, and ends well by itself',
    async (_name, refusal) => {
      const ran = await service(refusal, 'the same address')
      expect(await Promise.race([ran.ended, new Promise((resolve) => setTimeout(() => resolve('still running'), 40_000))])).toBe(0)
      expect(ran.lines()).toContain(NOT_OURS)
      expect(ran.lines().slice(-2)).toEqual(['stopped', 'service stopped'])
      expect(existsSync(path.join(folder, 'connector.json'))).toBe(false)
    },
    60_000,
  )

  test.each([
    ['nothing that can be read', 'not JSON at all', 'the same address'],
    ['no reason', '{}', 'the same address'],
    ['a reason this program does not know', said('a-reason-of-a-later-it'), 'the same address'],
    ['that the proof does not verify, while its door does not answer which address it signs under', said('signature'), 'not answering'],
    ['that the machine’s clock is wrong', JSON.stringify({ reason: 'clock', now: 1 }), 'the same address'],
  ] as [string, string, Door][])(
    'answered %s, the service runs on with its connector, which asks again',
    async (_name, refusal, door) => {
      const ran = await service(refusal, door)
      expect(await until(() => existsSync(path.join(folder, 'connector.json')))).toBe(true)
      // Refused as it started, and asked again and again since: the refusal is waited out
      expect(await until(() => ran.tokens() >= 4 || ran.child.exitCode !== null, 40_000)).toBe(true)
      expect([ran.child.exitCode, ran.tokens() >= 4]).toEqual([null, true])
      expect(ran.lines()).not.toContain(NOT_OURS)
      expect(ran.lines()).not.toContain('stopped')
      expect(existsSync(path.join(folder, 'connector.json'))).toBe(true)
      // Asked to stop, it stops as it always does
      ran.child.kill('SIGTERM')
      expect(await ran.ended).toBe(0)
    },
    90_000,
  )

  test('answered that the proof does not verify, under the address it has, the connector stops, and the service waits where it is and does not end', async () => {
    const ran = await service(said('signature'), 'the same address')
    expect(await until(() => ran.lines().includes('stopped'), 40_000)).toBe(true)
    // It does not say that the machine was revoked, which It did not say
    expect(ran.lines()).not.toContain(NOT_OURS)
    expect(ran.lines()).toContain('It would not take this machine for one of its machines, and did not say that it was revoked; stopping')
    await new Promise((resolve) => setTimeout(resolve, 3000))
    expect(ran.child.exitCode).toBeNull()
    expect(ran.lines()).not.toContain('service stopped')
    ran.child.kill('SIGTERM')
    expect(await ran.ended).toBe(0)
    expect(ran.lines().at(-1)).toBe('service stopped')
  }, 90_000)
})

describe('a backend program that cannot be run on this system at all', () => {
  test('is said as that, with the version of the C library it needs, and nothing is guessed where it failed another way', () => {
    // What the system's loader says of a program built against a newer library, as Rocky Linux 9 says it of this one
    const older = [
      "/home/u/.it/backend/bin/x/convex-local-backend: /lib64/libm.so.6: version `GLIBC_2.35' not found (required by /home/u/.it/backend/bin/x/convex-local-backend)",
      "/home/u/.it/backend/bin/x/convex-local-backend: /lib64/libc.so.6: version `GLIBC_2.33' not found (required by /home/u/.it/backend/bin/x/convex-local-backend)",
    ].join('\n')
    expect(cannotRunHere(older, undefined, true)).toMatch(/needs version 2\.35 of the system’s C library \(glibc\)/)
    // The program is there and the system says no such file: its loader is what is missing, as with musl
    expect(cannotRunHere('', 'ENOENT', true)).toMatch(/built for the GNU C library/)
    // Not there at all, or failed with words of its own: not this
    expect(cannotRunHere('', 'ENOENT', false)).toBeNull()
    expect(cannotRunHere('error: unexpected argument', undefined, true)).toBeNull()
  })
})
