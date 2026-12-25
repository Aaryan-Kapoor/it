// A child this program waits for, with a limit on how long it may run (`src/child.ts`).
//
// The last group starts real children after a quiet stretch longer than their limit. A Bun
// before 1.4.0 ended such a child at once on Windows. CI also runs this file with
// `bun test ./packages/cli/child.test.ts` on Windows, under the Bun that the standalone program
// is built with, which is where it shows that a child there is given its whole limit.
import { execFile, type SpawnSyncReturns, spawnSync } from 'node:child_process'
import { describe, expect, test } from 'vitest'
import { cutShort, printed } from './src/child'

const timedOut = () => Object.assign(new Error('spawnSync child ETIMEDOUT'), { code: 'ETIMEDOUT' })
const ran = (over: Partial<SpawnSyncReturns<string>>): SpawnSyncReturns<string> => ({
  pid: 1,
  output: [],
  stdout: '',
  stderr: '',
  status: 0,
  signal: null,
  ...over,
})
const cut = ran({ status: null, signal: 'SIGTERM', error: timedOut() })
const fine = ran({ stdout: 'answer' })

test('a child ended well before its limit was ended by something else, and one that came back about then by the limit', () => {
  expect(cutShort(25, 60_000)).toBe(true)
  // Its clock read a few milliseconds apart from the runtime's, either way
  for (const ms of [60_004, 59_990]) expect(cutShort(ms, 60_000)).toBe(false)
})

describe('what a child printed', () => {
  test('is given where it ended well, and thrown for as execFileSync throws where it did not', () => {
    expect(printed(fine)).toBe('answer')
    expect(() => printed(cut)).toThrow(/ETIMEDOUT/)
    let thrown: unknown
    try {
      printed(ran({ status: 1 }))
    } catch (err) {
      thrown = err
    }
    expect(thrown).toMatchObject({ status: 1, signal: null, message: 'ended with exit code 1' })
  })
})

// A child that takes a moment and says so, and the limit it is given: long enough for any
// runner to start the runtime twice over, and shorter than the quiet stretch before it
const CHILD = [process.execPath, ['-e', 'setTimeout(() => console.log("done"), 100)']] as const
const LIMIT = 1500
const QUIET = 2000
const quiet = () => new Promise((resolve) => setTimeout(resolve, QUIET))
const runtime =
  typeof (globalThis as { Bun?: { version: string } }).Bun === 'undefined'
    ? `Node ${process.version}`
    : `Bun ${(globalThis as { Bun?: { version: string } }).Bun!.version}`

describe(`a real child after a quiet stretch longer than its limit, under ${runtime} on ${process.platform}`, () => {
  test('is given its whole limit when It waits for it', async () => {
    spawnSync(...CHILD, { encoding: 'utf8', timeout: LIMIT })
    await quiet()
    const began = performance.now()
    const after = spawnSync(...CHILD, { encoding: 'utf8', timeout: LIMIT })
    const ms = Math.round(performance.now() - began)
    expect({ status: after.status, error: (after.error as NodeJS.ErrnoException | undefined)?.code, out: after.stdout.trim() }, `after ${ms} ms`).toEqual({
      status: 0,
      error: undefined,
      out: 'done',
    })
  }, 20_000)

  test('is given its whole limit when it is not waited for', async () => {
    spawnSync(...CHILD, { encoding: 'utf8', timeout: LIMIT })
    await quiet()
    const began = performance.now()
    const said = await new Promise<{ code?: string | number; signal?: string; out: string }>((resolve) =>
      execFile(CHILD[0], [...CHILD[1]], { encoding: 'utf8', timeout: LIMIT }, (err, out) =>
        resolve({
          code: (err as NodeJS.ErrnoException | null)?.code ?? undefined,
          signal: (err as { signal?: string } | null)?.signal ?? undefined,
          out: out.trim(),
        }),
      ),
    )
    expect(said, `after ${Math.round(performance.now() - began)} ms`).toEqual({ code: undefined, signal: undefined, out: 'done' })
  }, 20_000)
})
