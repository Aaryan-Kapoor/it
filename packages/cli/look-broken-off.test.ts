// A look at the agent apps with a real command that hangs: broken off it gives up at once, and out
// of time it gives up then. Either way it leaves nothing running, on Windows too, where a shell
// starts the command
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { alive } from './src/serve/task'
import { detectAll } from './src/setup'

const windows = process.platform === 'win32'
const before = { ...process.env }
let folder = ''
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name]
  Object.assign(process.env, before)
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const until = async (so: () => boolean, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 20))) if (so()) return true
  return so()
}

/**
 * Puts a command of Codex's in the way that hangs, and gives which processes it has begun so far.
 * `begins` gives the files it is made of, the one it is started by first.
 */
function hanging(begins: (note: string) => { file: string; holds: string }[]): () => number[] {
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-look-'))
  const bin = path.join(folder, 'bin')
  mkdirSync(bin)
  const began = path.join(folder, 'began')
  const files = begins(`require('node:fs').appendFileSync(${JSON.stringify(began)}, process.pid + '\\n')`)
  for (const { file, holds } of files) writeFileSync(path.join(folder, file), holds)
  const first = path.join(folder, files[0]!.file)
  if (windows) writeFileSync(path.join(bin, 'codex.cmd'), `@echo off\r\n"${process.execPath}" "${first}"\r\n`)
  else {
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nexec '${process.execPath}' '${first}'\n`)
    chmodSync(path.join(bin, 'codex'), 0o755)
  }
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
  process.env.IT_HOME = path.join(folder, 'it')
  process.env.CODEX_HOME = path.join(folder, 'codex')
  process.env.IT_HARNESSES = 'codex'
  return () => (existsSync(began) ? readFileSync(began, 'utf8').trim().split('\n').map(Number) : [])
}
/** A command that only starts another program, as npm's of Codex does: it gives the program its own output to write to, passes on that it is to end, and ends once it has. */
const wrapped = (note: string) => [
  {
    file: 'wraps.cjs',
    holds: `${note}
const child = require('node:child_process').spawn(process.execPath, [require('node:path').join(__dirname, 'hangs.cjs')], { stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
child.on('exit', () => process.exit(1))`,
  },
  { file: 'hangs.cjs', holds: `${note}; setInterval(() => {}, 1000)` },
]

/** Breaks a look off once the command is as many processes as it is by the time it hangs, and says how long it then took, having seen that none of them was left. */
async function brokenOff(processes: number, begins: Parameters<typeof hanging>[0]): Promise<number> {
  const started = hanging(begins)
  const stop = new AbortController()
  const looking = detectAll(stop.signal)
  expect(await until(() => started().length >= processes)).toBe(true)
  const were = started()
  const at = Date.now()
  stop.abort()
  await looking
  const took = Date.now() - at
  expect(await until(() => !were.some(alive))).toBe(true)
  // And no other command was begun
  expect(started()).toEqual(were)
  return took
}

// The command is given fifteen seconds where nothing breaks the look off
const AT_ONCE = 5000

test('ends the command that hangs, runs no other, and comes back at once', async () => {
  const took = await brokenOff(1, (note) => [{ file: 'hangs.cjs', holds: `${note}; setInterval(() => {}, 1000)` }])
  expect(took).toBeLessThan(AT_ONCE)
}, 60_000)

test('ends the program behind a command that only starts it, as npm’s of Codex does', async () => {
  const took = await brokenOff(2, wrapped)
  expect(took).toBeLessThan(AT_ONCE)
}, 60_000)

test.skipIf(windows)(
  'ends a command that does not end when it is told to',
  async () => {
    const took = await brokenOff(1, (note) => [{ file: 'stays.cjs', holds: `process.on('SIGTERM', () => {}); ${note}; setInterval(() => {}, 1000)` }])
    expect(took).toBeLessThan(AT_ONCE)
  },
  60_000,
)

test('a command that runs out of its time is ended with the program behind it, look after look', async () => {
  const started = hanging(wrapped)
  // Long enough for both processes to have begun, on a slow machine too
  for (let look = 1; look <= 3; look++) {
    const before = started().length
    await detectAll(undefined, 5000)
    expect(started().length).toBeGreaterThanOrEqual(before + 2)
  }
  expect(await until(() => !started().some(alive))).toBe(true)
}, 120_000)
