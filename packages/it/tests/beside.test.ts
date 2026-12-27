// `it serve` and the program it starts beside itself. The other one is stood in for here by a small
// script, which writes down that it was started, by whom and with which words, and lives until it is
// asked to stop, so that what is counted is exactly what was started. The real one is in packages/cli/serve.test.ts.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { native, wholeIs } from '../../cli/test-native'
import { bases } from '../../cli/test-ports'

const windows = process.platform === 'win32'
const ports = bases(29_200, 6)
let folder: string
let port: number
const started: ChildProcess[] = []

const STAND_IN = `
const { appendFileSync, existsSync, rmSync, writeFileSync } = require('node:fs')
const say = (what) => appendFileSync('beside.log', JSON.stringify(what) + '\\n')
const begun = () => say({ pid: process.pid, parent: process.ppid, first: process.argv0, words: process.argv.slice(2) })
// As the real one: one that finds another service in this folder ends, and says so by how it ends
if (existsSync('taken')) {
  begun()
  process.exit(1)
}
writeFileSync('taken', '')
const end = (how) => { say({ asked: how }); setTimeout(() => { rmSync('taken', { force: true }); process.exit(0) }, 300) }
process.on('SIGTERM', () => end('SIGTERM'))
process.on('SIGINT', () => end('SIGINT'))
setInterval(() => { if (existsSync('ends')) process.exit(75); if (existsSync('stop')) { rmSync('stop'); end('stop') } }, 20)
// Said last: whoever finds it finds the folder taken, and one that hears what it is asked
begun()
`

beforeEach(async () => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-beside-'))
  port = await ports.next()
  writeFileSync(path.join(folder, 'beside.cjs'), STAND_IN)
  writeFileSync(
    path.join(folder, 'service.json'),
    JSON.stringify({ port, network: false, instanceSecret: 'a'.repeat(64), sessionSecret: 'b'.repeat(43), adminKey: 'it|c' }),
  )
})
afterEach(async () => {
  for (const child of started.splice(0)) if (child.exitCode === null && child.signalCode === null) await ended(child, () => child.kill('SIGKILL'))
  // What a test left by ending the one that had started it. Windows takes no folder away that a program still runs in
  for (const pid of told('pid').map((line) => line.pid as number))
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        break
      }
  await ports.release()
  for (const end = Date.now() + 10_000; ; await new Promise((r) => setTimeout(r, 50)))
    try {
      return rmSync(folder, { recursive: true, force: true })
    } catch (err) {
      if (Date.now() > end) throw err
    }
})

const serve = () => {
  const child = spawn(native, ['serve', '--log', path.join(folder, 'service.log')], {
    cwd: folder,
    env: { ...process.env, ...wholeIs(path.join(folder, 'beside.cjs')), IT_HOME: folder, IT_WITHOUT: process.env.IT_WITHOUT },
    stdio: 'ignore',
    windowsHide: true,
  })
  started.push(child)
  return child
}
const ended = (child: ChildProcess, ask: () => void = () => {}) =>
  new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code))
    ask()
  })
type Told = Record<string, unknown>
const told = (what: string): Told[] =>
  existsSync(path.join(folder, 'beside.log'))
    ? readFileSync(path.join(folder, 'beside.log'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Told)
        .filter((line) => what in line)
    : []
const door = () => (existsSync(path.join(folder, 'door.json')) ? (JSON.parse(readFileSync(path.join(folder, 'door.json'), 'utf8')) as Told) : null)
/** The site's own page, which the door has with it and answers whatever else runs. */
const answers = () =>
  fetch(`http://127.0.0.1:${port}/`).then(
    (r) => r.status,
    () => 0,
  )
const until = async (condition: () => unknown) => {
  for (const end = Date.now() + 20_000; !(await condition()); await new Promise((r) => setTimeout(r, 25)))
    if (Date.now() > end) throw new Error(`it did not happen: ${JSON.stringify([told('pid'), told('asked'), door()])}`)
}
/** Waits until a service has its door open and the other program it started has begun too, which on a slow computer comes a while after. */
const begun = (service: ChildProcess) => until(() => door()?.pid === service.pid && door()?.open && told('pid').some((other) => other.parent === service.pid))
/** Every program that runs with this folder's log among its words. */
const running = () =>
  (windows
    ? execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'], {
        encoding: 'utf8',
      })
    : execFileSync('ps', ['-A', '-ww', '-o', 'pid=,args='], { encoding: 'utf8' })
  )
    .split('\n')
    .filter((line) => line.includes(path.join(folder, 'service.log')) && !line.includes('Get-CimInstance'))
    .map((line) => Number(line.trim().split(' ')[0]))

test('`it serve` runs as exactly two programs: itself, which has the door, and the other once, started by it with the words it was given, and with what it is to do in the place of its name', async () => {
  const service = serve()
  await begun(service)
  // Long enough for whatever looks each second to have looked again
  await new Promise((resolve) => setTimeout(resolve, 2500))
  const [other, ...more] = told('pid')
  expect(more).toEqual([])
  expect(other).toMatchObject({ parent: service.pid, first: 'it tend', words: ['--log', path.join(folder, 'service.log')] })
  expect(running().sort()).toEqual([service.pid, other!.pid].sort())
  expect(door()).toMatchObject({ pid: service.pid, port, open: true, network: false })
  expect(await answers()).toBe(200)
}, 40_000)

test('a second `it serve` for the same folder opens no door and leaves what is written of the first one’s, and ends as its other program does', async () => {
  const first = serve()
  await begun(first)
  expect(await ended(serve())).toBe(1)
  expect(told('pid')).toHaveLength(2)
  expect(door()).toMatchObject({ pid: first.pid, open: true })
  expect(await answers()).toBe(200)
  expect(first.exitCode).toBeNull()
}, 40_000)

test('asked to stop, it asks the other once, goes on answering until that one has ended, and then closes its door and ends as that one did', async () => {
  const service = serve()
  await begun(service)
  const over = ended(service, () => (windows ? writeFileSync(path.join(folder, 'stop'), '') : service.kill('SIGTERM')))
  await until(() => told('asked').length)
  expect(await answers()).toBe(200)
  expect(await over).toBe(0)
  expect(told('asked')).toHaveLength(1)
  expect(await answers()).toBe(0)
  expect(door()).toBeNull()
  expect(readFileSync(path.join(folder, 'service.log'), 'utf8').trim().split('\n').at(-1)).toMatch(/ door closed$/)
}, 40_000)

test('the other ending by itself ends it with the same code, by which whatever keeps the service running starts both again, and there is one of each again', async () => {
  const service = serve()
  await begun(service)
  const over = ended(service)
  writeFileSync(path.join(folder, 'ends'), '')
  expect(await over).toBe(75)
  expect([door(), await answers()]).toEqual([null, 0])
  rmSync(path.join(folder, 'ends'))
  rmSync(path.join(folder, 'taken'))
  const again = serve()
  await begun(again)
  expect(door()).toMatchObject({ pid: again.pid })
  expect(running().sort()).toEqual([again.pid, told('pid')[1]!.pid].sort())
}, 40_000)

test('nothing is said to whoever listens at the backend’s ports, and nothing they say is believed, until the other says that its own backend does, and once it has taken that back', async () => {
  // Somebody else on this computer, who took the ports while It did not run
  let came = 0
  const others = [40, 41].map((n) =>
    http
      .createServer((_, res) => res.setHeader('content-type', 'application/json').end('{"keys":[]}'))
      .on('connection', () => came++)
      .listen(port + n, '127.0.0.1'),
  )
  const mark = path.join(folder, 'backed.json')
  try {
    const service = serve()
    await begun(service)
    const [site, json] = [{ origin: `http://127.0.0.1:${port}`, 'x-it-site': '1', cookie: 'it_session=secret' }, { 'content-type': 'application/json' }]
    const signed = `${[{ alg: 'ES256', kid: 'a' }, { iss: `http://127.0.0.1:${port + 41}` }].map((o) => Buffer.from(JSON.stringify(o)).toString('base64url')).join('.')}.${'a'.repeat(86)}`
    const live = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': `${'a'.repeat(22)}==` }
    const ask = (to: number, at: string, method = 'GET', headers = {}, body = '') =>
      new Promise<number | undefined>((resolve, reject) => {
        const asked = http.request({ host: '127.0.0.1', port: to, path: at, method, headers, agent: false }, (res) => resolve(res.resume().statusCode))
        asked
          .on('upgrade', (res, socket) => resolve(socket.destroy() && res.statusCode))
          .on('error', reject)
          .end(body)
      })
    const all = async () => [
      await ask(port, '/health'),
      await ask(port, '/session/token', 'POST', { ...site, ...json }, '{}'),
      await ask(port, '/api/query', 'POST', json, '{}'),
      await ask(port, '/api/1.32.0/sync', 'GET', live),
      await ask(port + 1, `/open/${signed}`),
      await ask(port, '/control/delete', 'POST', { ...json, authorization: `Bearer ${signed}` }, '{}'),
    ]
    const none = [502, 502, 502, 502, 503, 503]
    expect(await all()).toEqual(none)
    // Said of another start of It, which was ended before it could take that back
    writeFileSync(mark, JSON.stringify({ door: service.pid! + 1 }))
    expect(await all()).toEqual(none)
    expect(came).toBe(0)
    writeFileSync(mark, JSON.stringify({ door: service.pid }))
    expect(await ask(port, '/health')).toBe(200)
    expect(came).toBe(1)
    rmSync(mark)
    expect(await all()).toEqual(none)
    expect(came).toBe(1)
    // One that is there as it starts is of a service before it
    writeFileSync(mark, '{}')
    await ended(service, () => service.kill('SIGKILL'))
    rmSync(path.join(folder, 'taken'))
    const next = serve()
    await begun(next)
    expect(existsSync(mark)).toBe(false)
  } finally {
    for (const other of others) other.close()
  }
}, 40_000)

test.skipIf(windows)(
  'the other being ended by a signal ends it by the same, which is what systemd goes by',
  async () => {
    for (const signal of ['SIGKILL', 'SIGABRT'] as const) {
      const service = serve()
      await begun(service)
      const how = new Promise((resolve) => service.once('exit', (code, by) => resolve([code, by])))
      process.kill(told('pid').at(-1)!.pid as number, signal)
      expect(await how).toEqual([null, signal])
      expect(door()).toBeNull()
      rmSync(path.join(folder, 'taken'))
    }
  },
  40_000,
)

test('killed, it leaves its folder to the next one: a lock of a program that is gone holds nobody back', async () => {
  const service = serve()
  await begun(service)
  await ended(service, () => service.kill('SIGKILL'))
  rmSync(path.join(folder, 'taken'))
  const next = serve()
  await begun(next)
  expect(await answers()).toBe(200)
}, 40_000)
