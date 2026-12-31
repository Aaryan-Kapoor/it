/// <reference types="vite/client" />
// That an agent's turns and what it says above a page are told by themselves: the list of every
// page answers the same before and after them where it is asked for without them, and joined with
// them says of each card what the whole list says.
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const made: ReturnType<typeof convexTest>[] = []
const SITE = 'https://backend.test'

beforeEach(() => {
  process.env.CONVEX_SITE_URL = SITE
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2026, 11, 1, 12))
})
afterEach(async () => {
  for (const t of made.splice(0)) await t.finishInProgressScheduledFunctions().catch(() => {})
  vi.useRealTimers()
})

const A = { harness: 'claude-code', id: 'a' }
async function fixture() {
  const t = convexTest(schema, modules)
  made.push(t)
  const ids = await t.run(async (ctx) => {
    const now = Date.now()
    const user = await ctx.db.insert('users', { subject: 'owner', createdAt: now })
    const other = await ctx.db.insert('users', { subject: 'other', createdAt: now })
    const paired = { userId: user, createdAt: now, lastSeenAt: now, cookieAt: now }
    const session = await ctx.db.insert('sessions', { ...paired, secretHash: 'owner-only', role: 'owner' })
    const phone = await ctx.db.insert('sessions', { ...paired, secretHash: 'screen-only', role: 'screen' })
    const publicKey = { kty: 'EC' as const, crv: 'P-256' as const, x: 'x', y: 'y' }
    const machine = { userId: user, name: 'laptop', publicKey, revoked: false, createdAt: now, lastSeenAt: now, connectorVersion: '0.2.0' }
    const laptop = await ctx.db.insert('machines', machine)
    const studio = await ctx.db.insert('machines', { ...machine, name: 'studio' })
    const theirs = await ctx.db.insert('machines', { ...machine, userId: other, name: 'theirs' })
    const page = { userId: user, title: 'A page', currentVersion: 1, lastVersion: 1, bytes: 1, createdAt: now, updatedAt: now, machineId: laptop }
    const garden = await ctx.db.insert('artifacts', { ...page, slug: 'garden', session: A })
    const shed = await ctx.db.insert('artifacts', { ...page, slug: 'shed', session: A })
    await ctx.db.insert('artifacts', { ...page, slug: 'unfinished', session: A, currentVersion: undefined })
    const roof = await ctx.db.insert('artifacts', { ...page, slug: 'roof', session: { harness: 'codex', id: 'b' } })
    // The same conversation's id on another machine is another conversation
    await ctx.db.insert('artifacts', { ...page, slug: 'elsewhere', session: A, machineId: studio })
    await ctx.db.insert('turns', { userId: other, machineId: theirs, harness: 'claude-code', sessionId: 'a', since: now })
    return { user, session, phone, laptop, garden, shed, roof }
  })
  const browser = (sid: string) => t.withIdentity({ issuer: SITE, subject: ids.user, kind: 'browser', sid })
  const laptop = t.withIdentity({ issuer: SITE, subject: ids.laptop, kind: 'machine' })
  return { t, ids, owner: browser(ids.session), screen: browser(ids.phone), laptop }
}

test('a turn and a line are told by themselves, to the owner and to a screen, and the list of pages stays as it was', async () => {
  const f = await fixture()
  for (const who of [f.owner, f.screen]) {
    const apart = () => who.query(api.artifacts.list, { lately: false })
    const atWork = () => who.query(api.artifacts.atWork, {})
    const spoken = () => who.query(api.artifacts.spoken, {})
    /** What the whole list says that a card goes by: since when a turn runs, and a line said since the page changed. */
    const whole = async () => {
      const list = await who.query(api.artifacts.list, {})
      return {
        atWork: Object.fromEntries(
          list.flatMap((p) => (p.work.turn && p.work.turn.endedAt === null ? [[p.id, { since: p.work.turn.since, machineSeenAt: p.work.machineSeenAt }]] : [])),
        ),
        spoken: Object.fromEntries(list.flatMap((p) => (p.saidAt !== null && p.saidAt > p.updatedAt ? [[p.id, p.saidAt]] : []))),
      }
    }
    const same = async () => expect({ atWork: await atWork(), spoken: await spoken() }).toEqual(await whole())
    const was = await apart()
    expect(was).toHaveLength(4)
    await same()

    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: A, running: true })
    const its = { since: Date.now() }
    expect(await atWork()).toMatchObject({ [f.ids.garden]: its, [f.ids.shed]: its })
    await same()
    // Its machine says that it is there for as long as that goes on: told with the turn, and no change to the list
    const during = await apart()
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(30_000)
      await f.laptop.mutation(api.machines.report, { connectorVersion: '0.2.0', harnesses: [] })
      await same()
    }
    expect(await atWork()).toMatchObject({ [f.ids.garden]: { machineSeenAt: Date.now() } })
    expect(await apart()).toEqual(during)
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.artifacts.say, { slug: 'roof', text: 'The roof is done' })
    expect(await spoken()).toEqual({ [f.ids.roof]: Date.now() })
    await same()
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: A, running: false })
    expect(await atWork()).toEqual({})
    await same()
    // One that was going when It stopped there is not at work either
    await f.laptop.mutation(api.turns.say, { for: A, running: true })
    await f.laptop.mutation(api.turns.say, {})
    expect(await atWork()).toEqual({})
    await same()
    // Nor on a machine that says it is stopping, whose turn is still said to run, with no time; the list says the same
    await f.laptop.mutation(api.turns.say, { for: A, running: true })
    const last = (await f.t.run((ctx) => ctx.db.get(f.ids.laptop)))!
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { offAt: Date.now() }))
    expect(Object.values((await atWork())!).map((w) => w.machineSeenAt)).toEqual([null, null])
    expect((await whole()).atWork).toMatchObject({ [f.ids.garden]: { machineSeenAt: null } })
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { offAt: undefined, revoked: true }))
    expect(await atWork()).toEqual({})
    await same()
    await f.t.run((ctx) => ctx.db.replace(f.ids.laptop, last))
    await f.laptop.mutation(api.turns.say, { for: A, running: false })
    // None of it is a change to the list asked for without it, so that nothing of that is sent again
    expect(await apart()).toEqual(was)
    await f.laptop.mutation(api.artifacts.say, { slug: 'roof', text: '' })
    expect(await spoken()).toEqual({})
  }
})

test('where more turns run than are read, no page is left out without a word: nothing is told, and the whole list says it of every page', async () => {
  const f = await fixture()
  await f.laptop.mutation(api.turns.say, { for: A, running: true })
  const its = [f.ids.garden, f.ids.shed].sort()
  // Turns that never ended, of conversations that are gone: with the one above, as many as are read
  await f.t.run(async (ctx) => {
    for (let i = 0; i < 999; i++)
      await ctx.db.insert('turns', { userId: f.ids.user, machineId: f.ids.laptop, harness: 'codex', sessionId: `gone-${i}`, since: Date.now() })
  })
  for (const who of [f.owner, f.screen]) expect(Object.keys((await who.query(api.artifacts.atWork, {}))!).sort()).toEqual(its)
  await f.t.run((ctx) => ctx.db.insert('turns', { userId: f.ids.user, machineId: f.ids.laptop, harness: 'codex', sessionId: 'one-more', since: Date.now() }))
  for (const who of [f.owner, f.screen]) {
    expect(await who.query(api.artifacts.atWork, {})).toBeNull()
    const list = await who.query(api.artifacts.list, {})
    expect(
      list
        .filter((p) => p.work.turn?.endedAt === null)
        .map((p) => p.id)
        .sort(),
    ).toEqual(its)
  }
})
