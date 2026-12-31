import { afterEach, expect, test } from 'vitest'
import { askTime, BEHIND_MS, behindSaid, clockBehind, momentHere } from './src/serve/time'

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
