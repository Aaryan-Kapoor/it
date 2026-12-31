/// <reference types="vite/client" />
// What a machine writes to say that it is there: a small record apart from its own, so that no
// list of pages, workspaces or machines is read and sent again for it; that whatever goes by when
// a machine was last heard from goes by both, whoever asks and in whichever way; and that nothing
// of it is left once the machine has gone.
import { ALIVE, APPROVE_AGAIN_MS } from '@it/protocol'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { HEARD_WRITTEN_MS } from './lib/heard'
import { same } from './lib/same'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const made: ReturnType<typeof convexTest>[] = []
const SITE = 'https://backend.test'
const DISPLAY = 'owner-display-key-0001'

beforeEach(() => {
  process.env.CONVEX_SITE_URL = SITE
  process.env.IT_PORT = '39000'
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2026, 11, 1, 12))
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ ok: true, removed: 1, more: false }))),
  )
})
afterEach(async () => {
  for (const t of made.splice(0)) await t.finishInProgressScheduledFunctions().catch(() => {})
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** With its fields in an order that is not the one the database gives them back in, as a report's are. */
const HARNESSES = ['claude-code', 'codex'].map((id) => ({ version: '2.1', id, detail: 'Ready', addon: 'connected' }))

async function fixture() {
  const t = convexTest(schema, modules)
  made.push(t)
  const ids = await t.run(async (ctx) => {
    const now = Date.now()
    const user = await ctx.db.insert('users', { subject: 'owner', createdAt: now })
    const paired = { userId: user, createdAt: now, lastSeenAt: now, cookieAt: now }
    const session = await ctx.db.insert('sessions', { ...paired, secretHash: 'owner-only', role: 'owner' })
    const phone = await ctx.db.insert('sessions', { ...paired, secretHash: 'screen-only', role: 'screen' })
    const publicKey = { kty: 'EC' as const, crv: 'P-256' as const, x: 'x', y: 'y' }
    const machine = { userId: user, publicKey, revoked: false, createdAt: now, lastSeenAt: now, connectorVersion: '0.2.0', wanted: ['claude-code'] }
    const laptop = await ctx.db.insert('machines', { ...machine, name: 'laptop' })
    const studio = await ctx.db.insert('machines', { ...machine, name: 'studio' })
    const page = { userId: user, title: 'A page', currentVersion: 1, lastVersion: 1, bytes: 1, createdAt: now, updatedAt: now }
    await ctx.db.insert('artifacts', { ...page, slug: 'garden', machineId: laptop, session: { harness: 'claude-code', id: 'a' } })
    // Begun there and never published, which no list gives
    await ctx.db.insert('artifacts', { ...page, slug: 'unfinished', machineId: studio, currentVersion: undefined })
    return { user, session, phone, laptop, studio }
  })
  const browser = (sid: string) => t.withIdentity({ issuer: SITE, subject: ids.user, kind: 'browser', sid })
  const owner = browser(ids.session)
  const laptop = t.withIdentity({ issuer: SITE, subject: ids.laptop, kind: 'machine' })
  await owner.mutation(api.displays.register, { key: DISPLAY, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0' })
  const report = (over: Record<string, unknown> = {}) =>
    laptop.mutation(api.machines.report, { connectorVersion: '0.2.0', harnesses: HARNESSES, system: 'linux', starts: ['claude-code'], ...over })
  const start = () =>
    owner.mutation(api.workspaces.start, {
      machineId: ids.laptop,
      harness: 'claude-code',
      folder: '/home/ana/garden',
      prompt: 'Plan the garden',
      displayKey: DISPLAY,
      clientId: 'start-1-0000',
    })
  const own = () => t.run((ctx) => ctx.db.get(ids.laptop))
  const apart = () => t.run(async (ctx) => (await ctx.db.query('rateLimits').collect()).filter((r) => r.key.startsWith('heard:')))
  return { t, ids, owner, screen: browser(ids.phone), laptop, report, start, own, apart }
}

/** Every half minute a report, as a connector that has nothing new to say makes them. */
async function beats(f: Awaited<ReturnType<typeof fixture>>, n: number) {
  for (let i = 0; i < n; i++) {
    vi.advanceTimersByTime(ALIVE.everyMs)
    await f.report()
  }
}

describe('the hooks of It’s that wait on a machine for the person’s approval', () => {
  const HOOKS = [{ event: 'stop', command: '/home/ana/.it/bin/it hook codex' }]
  const SHOWN = { harness: 'codex', token: 'a'.repeat(64), hooks: HOOKS }
  async function waiting() {
    const f = await fixture()
    const beat = async (n = 1) => {
      for (let i = 0; i < n; i++) {
        vi.advanceTimersByTime(ALIVE.everyMs)
        await f.report({ harnesses: [{ id: 'codex', version: '0.180.0', addon: 'needs_approval' }] })
      }
    }
    await f.laptop.mutation(api.machines.choose, { harnesses: ['codex'] })
    await beat()
    await f.laptop.mutation(api.machines.review, SHOWN)
    return {
      ...f,
      beat,
      approve: () => f.owner.mutation(api.machines.approve, { machineId: f.ids.laptop, ...SHOWN }),
      answer: (what: Record<string, unknown>) => f.laptop.mutation(api.machines.approving, { harness: 'codex', ...what } as never),
      /** The machine as an open tab has it: from the list that is sent only with something new in it. */
      inTab: async () => (await f.owner.query(api.machines.list, { heard: false })).find((m) => m.id === f.ids.laptop)!,
    }
  }

  test('can be approved on a machine that has long had nothing new to say, and not on one that has gone quiet or said that it stops', async () => {
    const f = await waiting()
    await f.beat(20)
    // Its own record is as old as when it last said something new, and it is there all the same
    expect(Date.now() - (await f.own())!.lastSeenAt).toBeGreaterThan(ALIVE.onlineMs)
    await expect(f.approve()).resolves.toBeNull()
    expect((await f.inTab()).approve).toMatchObject([{ state: 'asked' }])
    await f.beat(20)
    vi.advanceTimersByTime(ALIVE.onlineMs + 1)
    await expect(f.approve()).rejects.toThrow('That machine is off')
    await f.beat()
    await expect(f.approve()).resolves.toBeNull()
    await f.laptop.mutation(api.machines.stopping, {})
    await expect(f.approve()).rejects.toThrow('That machine is off')
  })

  test('and each step of the approval are in the list that an open tab is sent, as soon as they are so and with no report between', async () => {
    const f = await waiting()
    await f.beat(20)
    expect(await f.inTab()).toMatchObject({ review: [SHOWN], approves: ['codex'], approve: [], off: false })
    await f.approve()
    expect((await f.inTab()).approve).toMatchObject([{ state: 'asked', token: SHOWN.token }])
    await f.answer({ state: 'working' })
    expect((await f.inTab()).approve).toMatchObject([{ state: 'working' }])
    await f.answer({ state: 'failed', token: SHOWN.token, why: 'Codex refused to note the approval.' })
    expect((await f.inTab()).approve).toMatchObject([{ state: 'failed', why: 'Codex refused to note the approval.' }])
    vi.advanceTimersByTime(APPROVE_AGAIN_MS)
    await f.approve()
    await f.answer({ state: 'working' })
    await f.answer({ state: 'done', token: SHOWN.token, open: true })
    expect((await f.inTab()).approve).toMatchObject([{ state: 'done', open: true }])
    // Others wait there by now, or none can be approved
    await f.laptop.mutation(api.machines.review, { harness: 'codex', why: 'Codex cannot read its settings file there.' })
    expect((await f.inTab()).review).toEqual([{ harness: 'codex', why: 'Codex cannot read its settings file there.' }])
    await f.laptop.mutation(api.machines.stopping, {})
    expect((await f.inTab()).off).toBe(true)
  })
})

describe('a machine that says it is there', () => {
  test('writes one small record and leaves its own as it was, and all that goes by it knows that it is there', async () => {
    const f = await fixture()
    await f.report()
    await f.start()
    // The lists say when a machine was last heard from only of what is not over there: a turn that runs, a start that waits
    await f.laptop.mutation(api.turns.say, { for: { harness: 'claude-code', id: 'a' }, running: true })
    const was = await f.own()
    const machines = () => f.owner.query(api.machines.list, { heard: false })
    const told = await machines()
    await beats(f, 6)
    const now = Date.now()
    expect(await f.own()).toEqual(was)
    expect(await f.apart()).toMatchObject([{ who: f.ids.laptop, updatedAt: now }])
    // Nothing of the machines as a new site asks for them has changed, and the one thing that has is told by itself
    expect(await machines()).toEqual(told)
    expect(await f.owner.query(api.machines.heard, {})).toMatchObject({ [f.ids.laptop]: now })
    // Whoever asks as before is told as before
    expect(await f.owner.query(api.artifacts.list, {})).toMatchObject([{ slug: 'garden', work: { machineSeenAt: now } }])
    expect(await f.owner.query(api.workspaces.list, {})).toMatchObject([{ facts: { machine: { seenAt: now } } }])
    expect(await f.owner.query(api.machines.list, {})).toMatchObject([{ name: 'laptop', lastSeenAt: now }, { name: 'studio' }])
    expect(await f.owner.query(api.artifacts.get, { slug: 'garden' })).toMatchObject({ machineSeenAt: now })
    const { key } = (await f.owner.query(api.workspaces.list, {}))[0]!
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ machineSeenAt: now })
    // Its connector is told again what to do each time, which is how it tries again what it could not do
    expect(await f.laptop.query(api.machines.me, {})).toMatchObject({ lastSeenAt: now })
    // And an agent can be started there
    await f.owner.mutation(api.workspaces.start, {
      machineId: f.ids.laptop,
      harness: 'claude-code',
      folder: '/home/ana/garden',
      prompt: 'And water it',
      displayKey: DISPLAY,
      clientId: 'start-2-0000',
    })
  })

  test('is still believed of the conversations that have not loaded the add-on, and no longer once it is quiet', async () => {
    const f = await fixture()
    await f.report()
    await f.laptop.mutation(api.machines.notLoaded, { conversations: [{ harness: 'claude-code', sessionId: 'a', since: 1 }] })
    await beats(f, 6)
    expect(await f.owner.query(api.artifacts.notLoaded, {})).toMatchObject([{ slugs: ['garden'], seenAt: Date.now() }])
    expect(await f.owner.query(api.artifacts.get, { slug: 'garden' })).toMatchObject({ listening: 'not_loaded' })
    vi.advanceTimersByTime(ALIVE.onlineMs)
    expect(await f.owner.query(api.artifacts.notLoaded, {})).toEqual([])
    expect(await f.owner.query(api.artifacts.get, { slug: 'garden' })).toMatchObject({ listening: null })
  })

  test('writes its own record with anything new, once an hour, and as it comes back', async () => {
    const f = await fixture()
    await f.report()
    await beats(f, 2)
    vi.advanceTimersByTime(5_000)
    await f.report({ harnesses: HARNESSES.slice(0, 1) })
    expect(await f.own()).toMatchObject({ lastSeenAt: Date.now(), harnesses: [{ id: 'claude-code' }] })
    expect(await f.apart()).toEqual([])
    await f.report()
    const from = (await f.own())!.lastSeenAt
    await beats(f, HEARD_WRITTEN_MS / ALIVE.everyMs - 1)
    expect((await f.own())!.lastSeenAt).toBe(from)
    await beats(f, 1)
    expect((await f.own())!.lastSeenAt).toBe(Date.now())
    // It says that it is stopping, and is off though it was heard from a moment ago
    await f.laptop.mutation(api.turns.say, { for: { harness: 'claude-code', id: 'a' }, running: true })
    await beats(f, 1)
    expect(await f.owner.query(api.artifacts.list, {})).toMatchObject([{ work: { machineSeenAt: Date.now() } }])
    await f.laptop.mutation(api.machines.stopping, {})
    expect(await f.owner.query(api.machines.list, {})).toMatchObject([{ off: true, lastSeenAt: Date.now() }, {}])
    expect(await f.owner.query(api.artifacts.list, {})).toMatchObject([{ work: { machineSeenAt: null } }])
    await f.report()
    expect((await f.own())!.offAt).toBeUndefined()
  })

  test('is not taken to be there from a time noted before the clock was set back', async () => {
    const f = await fixture()
    await f.report()
    await beats(f, 2)
    const right = Date.now()
    vi.setSystemTime(right + 1_800_000)
    await f.report()
    vi.setSystemTime(right + 1_000)
    await f.report()
    expect(await f.owner.query(api.machines.heard, {})).toMatchObject({ [f.ids.laptop]: Date.now() })
    // Nor where it was written to the machine's own record
    vi.setSystemTime(right + 2 * HEARD_WRITTEN_MS)
    await f.report()
    vi.setSystemTime(right + 2_000)
    await f.report()
    expect((await f.own())!.lastSeenAt).toBe(Date.now())
    expect(await f.owner.query(api.machines.heard, {})).toMatchObject({ [f.ids.laptop]: Date.now() })
  })

  test('is there until it has been quiet long enough since a report that came early, though the next ones are lost', async () => {
    const f = await fixture()
    await f.report()
    await beats(f, 2)
    vi.advanceTimersByTime(ALIVE.everyMs - 6_000)
    await f.report()
    const early = Date.now()
    // The two that would have come after it are lost on the way
    vi.advanceTimersByTime(ALIVE.onlineMs - 1_000)
    expect(await f.owner.query(api.machines.heard, {})).toMatchObject({ [f.ids.laptop]: early })
    await f.start()
  })

  test('is there for a screen too, by the lists alone: a screen is told of no machine by itself', async () => {
    const f = await fixture()
    await f.report()
    // The one machine has no page any more, and a workspace that has none yet
    await f.t.run(async (ctx) => {
      for (const a of await ctx.db.query('artifacts').collect()) await ctx.db.delete(a._id)
    })
    await f.start()
    await beats(f, 6)
    expect(await f.screen.query(api.workspaces.list, {})).toMatchObject([{ status: 'waiting', facts: { machine: { seenAt: Date.now() } } }])
    await expect(f.screen.query(api.machines.heard, {})).rejects.toThrow()
    expect(Object.keys(await f.owner.query(api.machines.heard, {})).sort()).toEqual([f.ids.laptop, f.ids.studio].sort())
  })

  test('is told of by itself as the list says it, at every moment, so that the site can go by either', async () => {
    const f = await fixture()
    const same = async () => {
      const [heard, whole, own] = await Promise.all([
        f.owner.query(api.machines.heard, {}),
        f.owner.query(api.machines.list, {}),
        f.owner.query(api.machines.list, { heard: false }),
      ])
      expect(heard).toEqual(Object.fromEntries(whole.map((m) => [m.id, m.lastSeenAt])))
      for (const m of own) expect(heard[m.id]).toBeGreaterThanOrEqual(m.lastSeenAt)
    }
    await same()
    await f.report()
    await same()
    await beats(f, 3)
    await same()
    await f.report({ harnesses: HARNESSES.slice(0, 1) })
    await same()
    await f.laptop.mutation(api.machines.stopping, {})
    await same()
    await beats(f, 2)
    await same()
    // The clock is set back
    vi.setSystemTime(Date.now() - 600_000)
    await same()
    await f.report()
    await same()
    await f.owner.mutation(api.machines.revoke, { machineId: f.ids.studio })
    await same()
  })
})

describe('what a machine noted', () => {
  test('is no trouble where it is there twice, and is one again with the next new thing', async () => {
    const f = await fixture()
    await f.report()
    await beats(f, 1)
    await f.t.run((ctx) => ctx.db.insert('rateLimits', { key: `heard:${f.ids.laptop}`, who: f.ids.laptop, tokens: 0, updatedAt: 1 }))
    await beats(f, 5)
    expect(await f.owner.query(api.machines.heard, {})).toMatchObject({ [f.ids.laptop]: Date.now() })
    expect(await f.owner.query(api.machines.list, {})).toMatchObject([{ lastSeenAt: Date.now() }, {}])
    await f.report({ harnesses: HARNESSES.slice(0, 1) })
    expect(await f.apart()).toEqual([])
  })

  test('is written to its own record as the cleaning removes it, so that it is still said when it was last there', async () => {
    const f = await fixture()
    await f.report()
    await beats(f, 20)
    const last = Date.now()
    vi.advanceTimersByTime(3 * 3_600_000)
    await f.t.mutation(internal.retention.sweepRecords, {})
    expect(await f.apart()).toEqual([])
    expect(await f.owner.query(api.machines.list, {})).toMatchObject([{ lastSeenAt: last }, {}])
  })

  test('goes with everything the person has', async () => {
    const f = await fixture()
    await f.report()
    await beats(f, 1)
    expect(await f.apart()).toHaveLength(1)
    await f.owner.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: f.ids.user })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.t.run((ctx) => ctx.db.query('machines').collect())).toEqual([])
    expect(await f.apart()).toEqual([])
  })
})

test('what says the same is the same in whatever order its fields come, and nothing else is', () => {
  expect(same([{ id: 'a', addon: 'b' }], [{ addon: 'b', id: 'a' }])).toBe(true)
  expect(same([{ id: 'a', version: undefined }], [{ id: 'a' }])).toBe(true)
  expect(same({ a: { c: 1, b: [2, { e: 1, d: 2 }] } }, { a: { b: [2, { d: 2, e: 1 }], c: 1 } })).toBe(true)
  expect(same(undefined, null)).toBe(true)
  expect(same([1, 2], [2, 1])).toBe(false)
  expect(same({ a: 1 }, { a: 2 })).toBe(false)
  expect(same([], undefined)).toBe(false)
})
