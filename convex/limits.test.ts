// What a limit allows where it is kept in parts (lib/limits.ts): the same as one count would.
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { rateLimit } from './lib/limits'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')

describe('a limit that everything a person has open counts against at once', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  const limit = () => {
    const t = convexTest(schema, modules)
    const take = (cost = 1) =>
      t
        .run((ctx) => rateLimit(ctx, 'patchState', 'someone', cost))
        .then(
          () => 'ok',
          (err) => {
            let data = err.data
            while (typeof data === 'string') data = JSON.parse(data)
            return data as { code: string; retryAfterMs: number }
          },
        )
    /** How many calls are taken before the first that is refused. */
    const taken = async () => {
      let n = 0
      while ((await take()) === 'ok') n++
      return n
    }
    return { t, take, taken, parts: () => t.run((ctx) => ctx.db.query('rateLimits').collect()) }
  }

  test('is kept in parts, and calls one after another seldom write the same one', async () => {
    const { take, parts } = limit()
    for (let i = 0; i < 48; i++) expect(await take()).toBe('ok')
    const rows = await parts()
    expect(rows.length).toBeGreaterThan(8)
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length)
    expect(rows.every((row) => row.who === 'someone' && row.key.startsWith('patchState:someone'))).toBe(true)
  })

  test('allows in all as many as one count would, at once and as time passes, and is written down once', async () => {
    const { t, take, taken, parts } = limit()
    // Two hundred at once
    expect(await taken()).toBe(200)
    expect(await take()).toMatchObject({ code: 'rate_limited', retryAfterMs: 100 })
    // Ten a second after that, and never more than two hundred however long it is
    vi.setSystemTime(Date.now() + 5000)
    expect(await taken()).toBe(50)
    vi.setSystemTime(Date.now() + 3_600_000)
    expect(await taken()).toBe(200)
    expect((await parts()).length).toBe(16)
    // The scheduler was asked for a line where the limit was reached, and not again within the minute
    expect(await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).toHaveLength(2)
  })

  test('gives one call as much as is left in all its parts, and takes nothing for one that asks for more', async () => {
    const { take } = limit()
    expect(await take(150)).toBe('ok')
    expect(await take(51)).toMatchObject({ code: 'rate_limited' })
    expect(await take(50)).toBe('ok')
    expect(await take()).toMatchObject({ code: 'rate_limited' })
  })

  test('goes on from a count that was one record before it was kept in parts', async () => {
    const { t, taken } = limit()
    await t.run((ctx) => ctx.db.insert('rateLimits', { key: 'patchState:someone', who: 'someone', tokens: 0, updatedAt: Date.now() }))
    const n = await taken()
    expect(n).toBeGreaterThan(180)
    expect(n).toBeLessThanOrEqual(200)
  })
})
