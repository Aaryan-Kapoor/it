import { afterEach, expect, test } from 'vitest'
import { askTime, BEHIND_MS, behindSaid, clockBehind, clockSet, clockUnset, momentHere } from './src/serve/time'

const NOW = Date.UTC(2026, 6, 29, 12, 0, 0)
const HOUR = 3_600_000
let said: string[] = []
const ask = (time: () => Promise<unknown>, now = NOW) =>
  askTime(
    time,
    (line) => said.push(line),
    () => now,
  )
afterEach(async () => {
  said = []
  await ask(async () => 0)
})

test('a clock that was set back is behind until it has come to the time in the database, and the log says so once', async () => {
  await ask(async () => NOW + HOUR)
  expect(clockBehind(NOW)).toBe(NOW + HOUR)
  expect(said).toEqual([expect.stringMatching(/^backend: this computer's clock is 60 minutes behind .* until 2026-07-29T13:00:00\.000Z .* \(clock_behind\)$/)])
  expect(clockBehind(NOW + HOUR - BEHIND_MS)).toBeUndefined()
  // Set right again, nothing has to be asked for it to be behind no more
  expect(clockBehind(NOW + 2 * HOUR)).toBeUndefined()
})

test('nothing is said of a clock that is right, of what was written a moment ago, or where the database does not say', async () => {
  for (const time of [
    async () => NOW + 5,
    async () => NOW + BEHIND_MS,
    async () => NOW - HOUR,
    async () => null,
    async () => 'soon',
    () => Promise.reject(new Error('no such function')),
  ]) {
    await ask(time)
    expect([clockBehind(NOW), said]).toEqual([undefined, []])
  }
  // Nor is what an earlier start was told kept where this one is told nothing
  await ask(async () => NOW + HOUR)
  await ask(() => Promise.reject(new Error('the backend is busy')))
  expect(clockBehind(NOW)).toBeUndefined()
})

test('the moment is said with its day where that is not today, and what to do with it', () => {
  const now = new Date(2026, 6, 29, 12, 0).getTime()
  expect(momentHere(now + HOUR, now)).not.toContain('2026')
  expect(momentHere(now + 24 * HOUR, now)).toContain('2026')
  expect(behindSaid(now + HOUR, now)).toContain(momentHere(now + HOUR, now))
  expect(behindSaid(now + HOUR, now)).toMatch(/clock was set back.*set it right/)
})

test('a start just after that of the computer waits until the network has set the clock, no longer than it may, and not at all otherwise', async () => {
  const on = new AbortController()
  const run = async (more: Parameters<typeof clockSet>[2], signal = on.signal) => {
    said = []
    let asked = 0
    const began = performance.now()
    const answers = more?.asked ?? (async () => false)
    const counted = () => {
      asked++
      return answers()
    }
    await clockSet(() => said.push('waits'), signal, { linux: true, up: 20, wait: 5, within: 200, ...more, asked: counted })
    return { asked, said: said.length, took: performance.now() - began }
  }
  let left = 3
  expect(await run({ asked: async () => left-- > 0 })).toMatchObject({ asked: 4, said: 1 })
  // Never set, as with no network
  const never = await run({ asked: async () => true })
  expect(never.said).toBe(1)
  expect(never.took).toBeGreaterThanOrEqual(190)
  // Set already, or nothing is said of it
  expect(await run({ asked: async () => false })).toMatchObject({ asked: 1, said: 0 })
  // Long after the computer's start, and on another system, it is not even asked
  expect(await run({ up: 600, asked: async () => true })).toMatchObject({ asked: 0, said: 0 })
  expect(await run({ linux: false, asked: async () => true })).toMatchObject({ asked: 0, said: 0 })
  // A service that is asked to stop meanwhile does
  const stopped = new AbortController()
  stopped.abort()
  expect((await run({ within: 60_000, asked: async () => true }, stopped.signal)).took).toBeLessThan(5_000)
})

test('a command finds the clock still to be set only on a Linux computer that has just started and says so', async () => {
  const no = { linux: true, up: 20, asked: async () => true }
  expect(await clockUnset(no)).toBe(true)
  for (const other of [{ linux: false }, { up: 181 }, { asked: async () => false }]) expect(await clockUnset({ ...no, ...other })).toBe(false)
})
