// The lock that the system keeps for a program for as long as it lives: that no other program is
// given it meanwhile, and that it is free once the program is gone, however it went. Tried from
// other programs under each runtime that is on this machine, since a service under one may meet
// one under the other.
//
// Nothing here depends on which runtime runs it: `bun test ./packages/cli/system-lock.test.ts` runs the
// same tests as the standalone program would.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { isKept, keep } from './src/serve/system-lock'

const here = path.dirname(fileURLToPath(import.meta.url))
const scratch = mkdtempSync(path.join(os.tmpdir(), 'it-kept-'))
const onPath = (name: string) =>
  (process.env.PATH ?? '')
    .split(path.delimiter)
    .map((dir) => path.join(dir, process.platform === 'win32' ? `${name}.exe` : name))
    .find((file) => existsSync(file))
const RUNTIMES = [process.execPath, onPath(process.versions.bun ? 'node' : 'bun')].filter((file): file is string => file !== undefined)

const running: ChildProcess[] = []
beforeAll(async () => {
  await build({
    stdin: {
      contents: `
        import { isKept, keep } from './src/serve/system-lock'
        const [, , what, file] = process.argv
        if (what === 'ask') console.log(isKept(file))
        else if (what === 'ask-much') {
          let kept = 0
          for (let i = 0; i < 100; i++) {
            if (isKept(file) !== false) kept++
            await new Promise((r) => setTimeout(r, Math.random() * 5))
          }
          console.log(kept)
        }
        else {
          const had = keep(file) !== undefined
          // Whatever nothing names any more is cleaned up, as it is in a program that runs for long
          for (let i = 0; i < 3; i++) globalThis.Bun?.gc(true)
          console.log(had)
          setInterval(() => globalThis.Bun?.gc(true), 100)
        }`,
      resolveDir: here,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: path.join(scratch, 'kept.mjs'),
  })
})
afterEach(() => {
  for (const child of running.splice(0)) child.kill('SIGKILL')
})
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** The first line that a program under a runtime says, and the program, which goes on where it was told to keep the lock. */
const says = (runtime: string, what: 'keep' | 'ask' | 'ask-much', file: string) =>
  new Promise<{ said: string; child: ChildProcess }>((resolve, reject) => {
    const child = spawn(runtime, [path.join(scratch, 'kept.mjs'), what, file], { stdio: ['ignore', 'pipe', 'pipe'] })
    running.push(child)
    let out = ''
    let err = ''
    child.stderr.on('data', (data) => (err += data))
    child.stdout.on('data', (data) => {
      out += data
      if (out.includes('\n')) resolve({ said: out.trim(), child })
    })
    child.once('exit', (code) => reject(new Error(`ended with ${code}: ${err}`)))
  })
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
let files = 0
const fresh = () => path.join(scratch, `lock-${++files}.kept`)

describe.each(RUNTIMES.map((file) => [path.basename(file, '.exe'), file]))('a lock kept by a program under %s', (_name, runtime) => {
  test('is given to no other for as long as the program lives, and is free as soon as it was killed', async () => {
    const file = fresh()
    const { said, child } = await says(runtime, 'keep', file)
    expect(said).toBe('true')
    // Longer than the runtime takes to clean up what nothing names any more
    await pause(500)
    for (const other of RUNTIMES) expect((await says(other, 'ask', file)).said).toBe('true')
    expect(isKept(file)).toBe(true)
    expect(keep(file)).toBeUndefined()
    const gone = new Promise((resolve) => child.once('close', resolve))
    child.kill('SIGKILL')
    await gone
    expect(isKept(file)).toBe(false)
    const letGo = keep(file)
    expect(letGo).toBeTypeOf('function')
    for (const other of RUNTIMES) expect((await says(other, 'ask', file)).said).toBe('true')
    letGo!()
    expect((await says(runtime, 'ask', file)).said).toBe('false')
  }, 60_000)
})

// Such a lock is asked after on Linux alone (`keepsIt` in serve/backend.ts). A slow Windows takes longer over it than is waited for
test.skipIf(process.platform !== 'linux')(
  'nobody is told that a lock is kept because another asks after it in the same moment',
  async () => {
    const file = fresh()
    writeFileSync(file, '')
    const all = await Promise.all(Array.from({ length: 6 }, (_, i) => says(RUNTIMES[i % RUNTIMES.length]!, 'ask-much', file)))
    expect(all.map((one) => one.said)).toEqual(all.map(() => '0'))
  },
  60_000,
)

test('a program that keeps a lock and asks for it or after it once more goes on keeping it', async () => {
  const file = fresh()
  const letGo = keep(file)
  expect([keep(file), isKept(file)]).toEqual([undefined, true])
  for (const other of RUNTIMES) expect((await says(other, 'ask', file)).said).toBe('true')
  letGo!()
  for (const other of RUNTIMES) expect((await says(other, 'ask', file)).said).toBe('false')
}, 60_000)

test('a lock is one file, with nothing beside it, and asking after it makes none', () => {
  const file = fresh()
  expect(isKept(file)).toBeUndefined()
  expect(existsSync(file)).toBe(false)
  const letGo = keep(file)
  expect(readdirSync(scratch).filter((name) => name.startsWith(path.basename(file)))).toEqual([path.basename(file)])
  letGo!()
  // Letting go twice is nothing
  letGo!()
  expect(isKept(file)).toBe(false)
})

test('nothing is known of a file that is no lock, and none is kept on it', () => {
  const file = fresh()
  writeFileSync(file, 'the words of somebody else, longer than the beginning of a database is, so that it cannot be taken for one'.repeat(20))
  expect(isKept(file)).toBeUndefined()
  expect(keep(file)).toBeUndefined()
})
