// The loading of It's functions into the backend program, where a connection to it is refused or
// breaks. The backend program is the real one: what stands in for the network here lets a request
// through and loses its answer, or lets it through not at all.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type Running, startBackend } from './src/serve/backend'
import { makeConfig, RELEASE } from './src/serve/config'
import { bases } from './test-ports'

const net = vi.hoisted(() => ({
  /** Every request of a loading that was made, by its route. */
  sent: [] as string[],
  /** What becomes of the next requests of a route, one after another: lost once it was answered, or never sent, with the code that is named. */
  next: {} as Record<string, string[]>,
  /** Done as a request is made, before anything becomes of it. */
  meanwhile: null as null | ((route: string) => unknown),
}))
vi.mock('./src/lib', async (original) => {
  const real = await original<typeof import('./src/lib')>()
  const failed = (code: string) => Object.assign(new Error('words of an error, with /home/someone in them'), { code })
  return {
    ...real,
    direct: async (...asked: Parameters<typeof real.direct>) => {
      const route = String(asked[0]).split('/api/')[1]
      if (route === undefined) return real.direct(...asked)
      net.sent.push(route)
      await net.meanwhile?.(route)
      const what = net.next[route]?.shift()
      if (what && what !== 'lost') throw failed(what)
      const answer = await real.direct(...asked)
      if (what === 'lost') throw failed('ECONNRESET')
      return answer
    },
  }
})

const START = 'deploy2/start_push'
const SCHEMA = 'deploy2/wait_for_schema'
const FINISH = 'deploy2/finish_push'
const SETTINGS = 'update_environment_variables'
const program = [process.env.IT_BACKEND_BIN, path.join(os.homedir(), '.cache/convex/binaries', RELEASE, 'convex-local-backend')].find(
  (at): at is string => !!at && existsSync(at),
)
if (!program)
  console.log('  skip  loading It’s functions over a connection that fails: the backend program is not on this machine, and IT_BACKEND_BIN names none')
const ports = bases(30_200, 5)

describe.skipIf(!program)('It’s functions are loaded', () => {
  const KEPT = ['IT_HOME', 'IT_PORT', 'IT_BACKEND_BIN', 'IT_URL', 'IT_SITE_URL'] as const
  let before: Record<string, string | undefined>
  let folder: string
  let said: string[]
  let running: Running | undefined
  /** Starts the service's backend, and gives why it did not start where it did not. */
  const start = async (signal?: AbortSignal) => {
    try {
      running = await startBackend(makeConfig(), (line) => void (line.startsWith('timing: ') || said.push(line)), signal)
      return 'started'
    } catch (err) {
      return (err as { code?: string }).code
    }
  }
  const again = (code: string) => `backend: a connection failed while functions were being loaded; asked again (${code})`
  const times = (route: string) => net.sent.filter((sent) => sent === route).length
  beforeEach(async () => {
    before = Object.fromEntries(KEPT.map((name) => [name, process.env[name]]))
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-functions-load-'))
    process.env.IT_HOME = folder
    process.env.IT_PORT = String(await ports.next())
    process.env.IT_BACKEND_BIN = program
    delete process.env.IT_URL
    delete process.env.IT_SITE_URL
    Object.assign(net, { sent: [], next: {}, meanwhile: null })
    said = []
    running = undefined
  })
  afterEach(async () => {
    await running?.stop()
    for (const name of KEPT)
      if (before[name] === undefined) delete process.env[name]
      else process.env[name] = before[name]
    rmSync(folder, { recursive: true, force: true })
    await ports.release()
  }, 120_000)

  test('though connections cannot be made, and break after a request was heard, wherever it may be made twice', async () => {
    net.next = {
      [START]: ['ECONNREFUSED', 'lost'],
      [SCHEMA]: ['lost'],
      [FINISH]: ['ECONNREFUSED', 'ENOBUFS', 'EADDRINUSE', 'EADDRNOTAVAIL'],
      [SETTINGS]: ['lost'],
    }
    expect(await start()).toBe('started')
    expect([times(START), times(FINISH), times(SETTINGS)]).toEqual([3, 5, 2])
    expect(said).toEqual([
      expect.stringMatching(/^backend: started/),
      ...['ECONNREFUSED', 'ECONNRESET', 'ECONNRESET', 'ECONNREFUSED', 'ENOBUFS', 'EADDRINUSE', 'EADDRNOTAVAIL', 'ECONNRESET'].map(again),
      expect.stringMatching(/^backend: functions loaded/),
    ])
    // They answer, with the settings they read
    expect(await fetch(`${running!.site}/health`).then((answer) => answer.json())).toMatchObject({ ok: true, it: true })
  }, 120_000)

  test('not a second time where it is not known whether the backend took them', async () => {
    net.next = { [FINISH]: ['lost'] }
    expect(await start()).toBe('backend_silent')
    expect(times(FINISH)).toBe(1)
    expect(said.filter((line) => /loaded/.test(line))).toEqual(['backend: functions not loaded (unreachable, ECONNRESET)'])
  }, 120_000)

  test('no longer than some seconds, and why is written down by its code and never in the error’s own words', async () => {
    net.next = { [START]: Array.from({ length: 20 }, () => 'ECONNREFUSED') }
    expect(await start()).toBe('backend_silent')
    expect(times(START)).toBe(5)
    expect(said.filter((line) => /loaded/.test(line))).toEqual([
      ...Array.from({ length: 4 }, () => again('ECONNREFUSED')),
      'backend: functions not loaded (unreachable, ECONNREFUSED)',
    ])
    expect(said.join('\n')).not.toMatch(/words of an error|someone/)
  }, 120_000)

  test('no more once the service is asked to stop, at once and in the middle of a wait', async () => {
    const stop = new AbortController()
    let asked = 0
    net.next = { [START]: Array.from({ length: 20 }, () => 'ECONNREFUSED') }
    // The wait after the fourth is two seconds, and nothing is asked at its end
    net.meanwhile = (route) => {
      if (route !== START || times(START) !== 4) return
      setTimeout(() => {
        asked = performance.now()
        stop.abort()
      }, 200)
    }
    expect(await start(stop.signal)).toBe('stopped')
    // On Windows a helper ends the backend program, which takes a time of its own
    if (process.platform !== 'win32') expect(performance.now() - asked).toBeLessThan(1500)
    expect([times(START), said.some((line) => line.includes('not loaded'))]).toEqual([4, false])
  }, 120_000)

  test('no more once the backend program has ended', async () => {
    net.next = { [SCHEMA]: Array.from({ length: 20 }, () => 'ECONNREFUSED') }
    net.meanwhile = async (route) => {
      if (route !== SCHEMA) return
      process.kill(Number(/pid (\d+)/.exec(said[0]!)![1]), 'SIGKILL')
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    expect(await start()).toBe('backend_silent')
    expect(times(SCHEMA)).toBe(1)
    expect(said).toContain('backend: functions not loaded (unreachable, ECONNREFUSED)')
  }, 120_000)
})
