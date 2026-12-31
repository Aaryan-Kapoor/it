/// <reference types="vite/client" />
// What a person's pages come to is kept beside them, so that an update of one need not read them all.
import { LIMITS, STORAGE } from '@it/protocol'
import { ConvexError } from 'convex/values'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { heldAtMost } from './lib/held'
import { forgetCounts } from './lib/limits'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const SITE = 'https://backend.test'
process.env.CONVEX_SITE_URL = SITE
process.env.IT_PORT = '39000'
const MB = 1024 * 1024

const homes: Home[] = []
interface Home {
  t: ReturnType<typeof convexTest>
  user: Id<'users'>
  agent: ReturnType<ReturnType<typeof convexTest>['withIdentity']>
}
async function household(): Promise<Home> {
  const t = convexTest(schema, modules)
  const made = await t.mutation(internal.bridge.enroll, { subject: 'owner', name: 'laptop', publicKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } })
  if ('error' in made) throw new Error(made.error)
  const user = (await t.run((ctx) => ctx.db.query('users').first()))!._id
  const home = { t, user, agent: t.withIdentity({ issuer: SITE, subject: made.machineId, kind: 'machine' }) }
  homes.push(home)
  return home
}
const settle = (h: Home) => h.t.finishAllScheduledFunctions(vi.runAllTimers)
const begin = (h: Home, slug: string, size: number) =>
  h.agent.action(api.publish.begin, { slug, title: slug, files: [{ path: 'index.html', size, sha256: 'a'.repeat(64) }] })
async function publish(h: Home, slug: string, size: number) {
  const begun = await begin(h, slug, size)
  await h.agent.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version })
  await settle(h)
  await vi.advanceTimersByTimeAsync(1000)
}
/** The code a publish was refused with, or `ok`. */
const code = (asked: Promise<unknown>): Promise<string> =>
  asked.then(
    () => 'ok',
    (err) => {
      if (!(err instanceof ConvexError)) throw err
      // Written out once more by each function it passed through on its way here
      let data = err.data
      while (typeof data === 'string') data = JSON.parse(data)
      return data.code
    },
  )
const kept = (h: Home) => h.t.run((ctx) => heldAtMost(ctx as never, h.user, Date.now()))
/** What the pages come to, read from them and from the publishes under way. */
const truly = (h: Home) =>
  h.t.run(async (ctx) => {
    const pages = (await ctx.db.query('artifacts').collect()).reduce((sum, a) => sum + a.bytes, 0)
    return pages + ((await ctx.db.query('tallies').first())?.stagingBytes ?? 0)
  })

beforeEach(() => {
  vi.useFakeTimers()
  // Stands in for the content service
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (url: string) => new Response(JSON.stringify(String(url).endsWith('/control/delete') ? { removed: 1, more: false } : { ok: true, missing: [] })),
    ),
  )
})
afterEach(async () => {
  for (const h of homes.splice(0)) await settle(h)
  delete process.env[STORAGE.pages.setting]
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('what a person’s pages come to', () => {
  test('is never kept as less than it is, whatever is published, given up or deleted', async () => {
    const h = await household()
    expect(await kept(h)).toBeNull()
    const holds = async (bytes: number) => {
      expect(await kept(h)).toBe(bytes)
      expect(await truly(h)).toBeLessThanOrEqual(bytes)
    }
    await publish(h, 'one', 100)
    await holds(100)
    await publish(h, 'one', 200)
    await holds(300)
    // One that is under way counts from when it began, and is not taken off as it is given up
    const begun = await begin(h, 'one', 1000)
    await holds(1300)
    await h.agent.mutation(api.publish.abandon, { artifactId: begun.artifactId, version: begun.version })
    await holds(1300)
    // Making a page reads them all, and so finds what they truly come to
    await vi.advanceTimersByTimeAsync(1000)
    await publish(h, 'two', 50)
    await holds(350)
    // Past the versions that are kept, each publish has an older one go
    for (let i = 0; i < LIMITS.versionsKept + 2; i++) await publish(h, 'one', 10)
    await holds(350 + 10 * (LIMITS.versionsKept + 2))
    expect(await truly(h)).toBe(50 + 10 * LIMITS.versionsKept)
    await h.agent.mutation(api.artifacts.remove, { slug: 'one' })
    expect(await truly(h)).toBe(50)
  })

  test('is added up anew before anything is refused for it, and what is too much is refused', async () => {
    process.env[STORAGE.pages.setting] = '0.5'
    const h = await household()
    await publish(h, 'plan', 1 * MB)
    await publish(h, 'gone', 300 * MB)
    await h.agent.mutation(api.artifacts.remove, { slug: 'gone' })
    // What is kept says 301 MB, and the pages say one: 300 MB more fit
    expect(await kept(h)).toBe(301 * MB)
    expect(await code(begin(h, 'plan', 300 * MB))).toBe('ok')
    expect(await kept(h)).toBe(301 * MB)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await code(begin(h, 'plan', 300 * MB))).toBe('limit')
    // What was refused is not added on
    expect(await kept(h)).toBe(301 * MB)
    // Let go of with the limits' counts, it is found again and holds
    await h.t.run((ctx) => forgetCounts(ctx as never, h.user))
    expect(await kept(h)).toBeNull()
    expect(await code(begin(h, 'plan', 300 * MB))).toBe('limit')
    expect(await code(begin(h, 'plan', 100 * MB))).toBe('ok')
    expect(await kept(h)).toBe(401 * MB)
  })

  test('is not gone by where an It of another version has published since, or the clock was set back', async () => {
    const h = await household()
    await publish(h, 'plan', 100)
    // As an It that does not know of this records a publish
    await h.t.run(async (ctx) => {
      const { _id, _creationTime, ...one } = (await ctx.db.query('publications').first())!
      await ctx.db.insert('publications', { ...one, key: 'made-by-another-it', version: 9, createdAt: Date.now() })
      const page = (await ctx.db.query('artifacts').first())!
      await ctx.db.patch(page._id, { bytes: 5000 })
    })
    expect(await kept(h)).toBeNull()
    await vi.advanceTimersByTimeAsync(1000)
    await begin(h, 'plan', 50)
    expect(await kept(h)).toBe(5050)
    vi.setSystemTime(Date.now() - 3_600_000)
    expect(await kept(h)).toBeNull()
    expect(await code(begin(h, 'plan', 50))).toBe('ok')
  })
})
