/// <reference types="vite/client" />
// An agent looking at a display and moving what it shows (`control.ts`): which display is asked,
// when none may be, who may answer for it, and how long what it said is kept.
import { VIEW } from '@it/protocol'
import { ConvexError } from 'convex/values'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const SITE = 'https://backend.test'
process.env.CONVEX_SITE_URL = SITE
process.env.IT_PORT = '39000'

type T = ReturnType<typeof convexTest>
const begun: T[] = []

beforeEach(() => {
  vi.useFakeTimers()
  // The content service, which a sign-out tells: nothing listens, and it answers as it would
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body ?? '{}'))
      return new Response(JSON.stringify({ epoch: body.epoch, removed: 0, more: false, ok: true }))
    }),
  )
})
afterEach(async () => {
  for (const t of begun.splice(0)) await t.finishInProgressScheduledFunctions().catch(() => {})
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** What a refusal said, however deep it was raised. */
function refusalOf(e: unknown): Record<string, unknown> {
  let data: unknown = e instanceof ConvexError ? e.data : undefined
  for (let i = 0; i < 3 && typeof data === 'string'; i++) {
    try {
      data = JSON.parse(data)
    } catch {
      break
    }
  }
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : { code: `threw: ${String((e as Error)?.message ?? e).slice(0, 200)}` }
}
const refused = (p: Promise<unknown>) =>
  p.then(
    () => ({ code: 'ok' }) as Record<string, unknown>,
    (e) => refusalOf(e),
  )
const code = async (p: Promise<unknown>) => String((await refused(p)).code)

const UA = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0'
let made = 0

/**
 * A person with an agent's machine, and a way to pair browsers for them, as the owner's or as
 * screens. What pairing makes is made here directly: the tests of pairing go through its routes.
 */
async function household(t: T = convexTest(schema, modules), who = 'owner') {
  begun.push(t)
  const { user, machine } = await t.run(async (ctx) => {
    const now = Date.now()
    const user = await ctx.db.insert('users', { subject: `user_${who}`, createdAt: now })
    const machine = await ctx.db.insert('machines', {
      userId: user,
      name: `${who}'s laptop`,
      publicKey: { kty: 'EC', crv: 'P-256', x: `x${++made}`, y: 'y' },
      revoked: false,
      createdAt: now,
      lastSeenAt: now,
    })
    return { user, machine }
  })
  const agent = t.withIdentity({ issuer: SITE, subject: machine, kind: 'machine' })
  /** A browser paired for this person, registered as a display with that key. */
  const browser = async (role: 'owner' | 'screen', key: string) => {
    const session = await t.run(async (ctx) => {
      const now = Date.now()
      return ctx.db.insert('sessions', { userId: user, secretHash: `secret-${++made}`, role, createdAt: now, lastSeenAt: now, cookieAt: now })
    })
    const as = t.withIdentity({ issuer: SITE, subject: user, kind: 'browser', sid: session, role })
    const display = await as.mutation(api.displays.register, { key, userAgent: UA })
    return { as, session: session as string, key, id: display.id as Id<'displays'> }
  }
  /** A page of this person's, with something published. */
  const page = (slug: string) =>
    t.run(async (ctx) => {
      const now = Date.now()
      return ctx.db.insert('artifacts', {
        userId: user,
        slug,
        title: `Title of ${slug}`,
        currentVersion: 1,
        lastVersion: 1,
        bytes: 10,
        createdAt: now,
        updatedAt: now,
      })
    })
  const row = (id: Id<'displays'>): Promise<Doc<'displays'>> => t.run(async (ctx) => (await ctx.db.get(id))!)
  return { t, user, agent, browser, page, row }
}
const key = (n: number) => `display-key-number-${String(n).padStart(4, '0')}`

const asked = async (b: { as: any; key: string }) => b.as.query(api.control.mine, { key: b.key })
const answer = (b: { as: any; key: string; session: string }, control: string, more: Record<string, unknown> = {}) =>
  b.as.mutation(api.control.answer, { key: b.key, control, ok: true, answer: '{"zoom":{"scale":2}}', expectedSession: b.session, ...more })

describe('an agent asking a display to move what it shows', () => {
  test('the display hears what was asked, says what it did, and the machine that asked reads that', async () => {
    const { agent, browser, page, row } = await household()
    const tv = await browser('screen', key(1))
    const plan = await page('plan')
    const { control, display, displayId } = await agent.mutation(api.control.ask, { does: 'zoom', target: '  Revenue ', by: 2, slug: 'plan' })
    expect([display, displayId]).toEqual(['Chrome on Linux', tv.id])
    expect(await agent.query(api.control.answered, { control })).toEqual({ done: false })
    const heard = await asked(tv)
    expect(heard).toMatchObject({ id: control, done: false, page: { id: plan, slug: 'plan', workspace: null } })
    expect(JSON.parse(heard.ask)).toEqual({ does: 'zoom', target: 'Revenue', by: 2 })
    // The page it names is asked onto the display as `it open` asks, once
    const at = (await row(tv.id)).showing
    expect(at?.artifactId).toBe(plan)
    vi.advanceTimersByTime(5)
    await agent.mutation(api.control.ask, { does: 'look', slug: 'plan' })
    expect((await row(tv.id)).showing).toEqual(at)
    const second = (await asked(tv)).id
    expect(await answer(tv, second, { shows: plan })).toBe(true)
    expect(await agent.query(api.control.answered, { control: second })).toEqual({
      done: true,
      ok: true,
      answer: '{"zoom":{"scale":2}}',
      page: { id: 'plan', title: 'Title of plan' },
    })
    // Another tab of it that says so after is not heard
    expect(await answer(tv, second, { answer: '{}' })).toBe(false)
    // And the first, which another took the place of, is said to be gone and not left waiting
    expect(await agent.query(api.control.answered, { control })).toEqual({ done: true, gone: true })
  })

  test('a display closed to agents, not open, not paired or of a shared name is refused with why, and nothing is asked of it', async () => {
    const { t, agent, browser } = await household()
    expect(await refused(agent.mutation(api.control.ask, { does: 'look' }))).toMatchObject({ notSent: 'nowhere' })
    const tv = await browser('screen', key(1))
    await tv.as.mutation(api.displays.allowAgents, { displayId: tv.id, allowed: false })
    expect(await refused(agent.mutation(api.control.ask, { does: 'look', displayId: tv.id }))).toMatchObject({ notSent: 'agents_off' })
    await tv.as.mutation(api.displays.allowAgents, { displayId: tv.id, allowed: true })
    await t.run((ctx) => ctx.db.patch(tv.id, { lastSeenAt: Date.now() - 600_000 }))
    expect(await refused(agent.mutation(api.control.ask, { does: 'look' }))).toMatchObject({ code: 'unavailable', notSent: 'not_open' })
    const two = await browser('screen', key(2))
    await t.run(async (ctx) => {
      await ctx.db.patch(tv.id, { name: 'TV', lastSeenAt: Date.now() })
      await ctx.db.patch(two.id, { name: 'TV' })
    })
    expect(await refused(agent.mutation(api.control.ask, { does: 'look', display: 'tv' }))).toMatchObject({ code: 'conflict', sharedName: true })
    expect(await t.run((ctx) => ctx.db.query('controls').collect())).toEqual([])
    // What a display was asked before the person closed it to agents is not done after
    await agent.mutation(api.control.ask, { does: 'look', displayId: tv.id })
    await tv.as.mutation(api.displays.allowAgents, { displayId: tv.id, allowed: false })
    expect(await asked(tv)).toBeNull()
  })

  test('a display locked to a page can be zoomed there, and is not taken from it', async () => {
    const { t, agent, browser, page } = await household()
    const tv = await browser('screen', key(1))
    const menu = await page('menu')
    await page('plan')
    await t.run((ctx) => ctx.db.patch(tv.id, { lockedTo: { artifactId: menu, at: 1 } }))
    expect(await refused(agent.mutation(api.control.ask, { does: 'home', displayId: tv.id }))).toMatchObject({ notSent: 'locked' })
    expect(await refused(agent.mutation(api.control.ask, { does: 'zoom', slug: 'plan', displayId: tv.id }))).toMatchObject({ notSent: 'locked' })
    expect(await code(agent.mutation(api.control.ask, { does: 'zoom', target: 'Soup', displayId: tv.id }))).toBe('ok')
  })

  test('only the display that was asked answers, only the machine that asked reads it, and it is gone two minutes later', async () => {
    const t = convexTest(schema, modules)
    const { agent, browser } = await household(t)
    const tv = await browser('screen', key(1))
    const phone = await browser('owner', key(2))
    const others = await household(t, 'other')
    const theirs = await others.browser('owner', key(3))
    const { control } = await agent.mutation(api.control.ask, { does: 'look', displayId: tv.id })
    expect(await asked(phone)).toBeNull()
    expect(await answer(phone, control)).toBe(false)
    expect(await answer(theirs, control)).toBe(false)
    expect(await code(phone.as.mutation(api.control.answer, { key: tv.key, control, ok: true, answer: '{}', expectedSession: phone.session }))).toBe(
      'not_found',
    )
    expect(await code(answer(tv, control, { answer: 'not json' }))).toBe('invalid')
    expect(await code(answer(tv, control, { answer: JSON.stringify('x'.repeat(VIEW.answer)) }))).toBe('invalid')
    expect(await answer(tv, control)).toBe(true)
    expect(await others.agent.query(api.control.answered, { control })).toEqual({ done: true, gone: true })
    vi.advanceTimersByTime(VIEW.keepMs + 1)
    await t.finishInProgressScheduledFunctions()
    expect(await t.run((ctx) => ctx.db.query('controls').collect())).toEqual([])
    expect(await agent.query(api.control.answered, { control })).toEqual({ done: true, gone: true })
  })

  test('what no display could do is refused', async () => {
    const { agent, browser } = await household()
    await browser('owner', key(1))
    for (const args of [
      { does: 'zoom', by: 0 },
      { does: 'zoom', by: 100 },
      { does: 'zoom', target: ' ' },
      { does: 'zoom', target: 'x'.repeat(VIEW.target + 1) },
      { does: 'zoom', area: { x: 0, y: 0, width: 0, height: 5 } },
    ] as const)
      expect([args, await code(agent.mutation(api.control.ask, args))]).toEqual([args, 'invalid'])
    expect(await code(agent.mutation(api.control.ask, { does: 'look', slug: 'nothing' }))).toBe('not_found')
  })
})
