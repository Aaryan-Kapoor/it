/// <reference types="vite/client" />
// The order of clicks and stops, which the backend's clock does not decide. A person who stops a
// page's agent stops what was waiting for it by then, and what they do on the page afterwards is
// delivered: which of the two a click is, is told by the order the click and the stop were
// written in, so that a clock that is set back in between changes nothing. Every test goes
// through the functions a browser and a machine call, with the backend's clock set as the test says.
import { getFunctionName } from 'convex/server'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const SITE = 'https://backend.test'
process.env.CONVEX_SITE_URL = SITE
process.env.IT_PORT = '39000'
const KEY = 'display-key-of-the-laptop-0123456789'
const SESSION = { harness: 'claude-code', id: 'conversation-1' }
const OTHER = { harness: 'claude-code', id: 'conversation-2' }
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

type T = ReturnType<typeof convexTest>
const begun: T[] = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-18T12:00:00Z'))
})
afterEach(async () => {
  for (const t of begun.splice(0)) await t.finishInProgressScheduledFunctions().catch(() => {})
  vi.useRealTimers()
})

/**
 * A backend with one person, a machine of theirs on which Auto-wake is on for Claude Code, a
 * browser of theirs, and one page that a conversation on that machine made.
 */
async function setup() {
  const t = convexTest(schema, modules)
  begun.push(t)
  const made = await t.mutation(internal.bridge.enroll, { subject: 'owner', name: 'this machine', publicKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } })
  if ('error' in made) throw new Error(made.error)
  const machineId = made.machineId as Id<'machines'>
  const { user, session } = await t.run(async (ctx) => {
    const user = (await ctx.db.query('users').first())!
    const now = Date.now()
    await ctx.db.patch(machineId, { system: 'linux', wanted: ['claude-code'], harnesses: [{ id: 'claude-code', addon: 'connected' }] })
    const session = await ctx.db.insert('sessions', {
      userId: user._id,
      secretHash: 'no-secret',
      role: 'owner',
      createdAt: now,
      lastSeenAt: now,
      cookieAt: now,
    })
    return { user: user._id, session }
  })
  /** A page of a conversation on the machine, as publishing leaves it. */
  const pageOf = (slug: string, of = SESSION) =>
    t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: user,
        slug,
        title: slug,
        currentVersion: 1,
        lastVersion: 1,
        bytes: 10,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        machineId,
        session: of,
        agent: of.harness,
      }),
    )
  const page = await pageOf('plan')
  const browser = t.withIdentity({ issuer: SITE, subject: user, kind: 'browser', sid: session, role: 'owner' })
  const mutation = browser.mutation
  // As the site does: a click is sent with the deadline the backend gave for sending it again,
  // and a stop names the run the person was shown
  browser.mutation = (async (fn, args) => {
    if (getFunctionName(fn) === 'actions:submit') return mutation(fn, { ...args, replayUntil: (await mutation(api.actions.replayGrant, {})).until })
    if (getFunctionName(fn) === 'artifacts:stop') {
      const shown = await browser.query(api.artifacts.get, args as { artifactId: Id<'artifacts'> })
      return mutation(fn, { ...args, expectedRun: shown.run?.identity })
    }
    return mutation(fn, args)
  }) as typeof mutation
  const machine = t.withIdentity({ issuer: SITE, subject: machineId, kind: 'machine' })
  await browser.mutation(api.displays.register, { key: KEY, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0.0.0 Safari/537.36' })
  await browser.mutation(api.machines.wake, { machineId, harness: 'claude-code', on: true })
  let clicks = 0
  /** Something the person does on a page, sent by their browser: at once, or saying when it was made where the browser held it. */
  const click = async (on = page, held?: { madeAt: number; madeWithin?: number }) =>
    (
      await browser.mutation(api.actions.submit, {
        artifactId: on,
        displayKey: KEY,
        envelope: { v: 1, clientActionId: `click-${String(++clicks).padStart(6, '0')}`, name: 'approve', payload: '{"n":1}', contentVersion: 1 },
        ...(held ? { madeAt: held.madeAt, madeWithin: held.madeWithin ?? 0 } : {}),
      })
    ).actionId as Id<'actions'>
  /** The machine reopens the page's conversation, and the person stops it from the page. */
  const run = (of = SESSION) => machine.mutation(api.machines.runBegan, { modes: ['claude-code'], for: of })
  const stop = async (on = page) => expect(await browser.mutation(api.artifacts.stop, { artifactId: on })).toEqual({ stopping: true })
  const row = async (id: Id<'actions'>) => (await t.run((ctx) => ctx.db.get(id)))!
  const stoppedOf = async (ids: Id<'actions'>[]) => Promise.all(ids.map(async (id) => (await row(id)).route === 'stopped'))
  /**
   * What every way of offering clicks to a machine gives: to a conversation that is open, to one
   * that may be reopened, and a page at a time. Which clicks, and not in which order: each way
   * orders them by their times, which a clock that was set back makes another order.
   */
  const offered = async (of = SESSION) => ({
    listening: (await machine.query(api.delivery.inbox, { listening: [of], queues: [] })).map((c) => c.id).sort(),
    reopened: (await machine.query(api.delivery.inbox, { listening: [], queues: [of.harness] }))
      .filter((c) => c.session?.id === of.id)
      .map((c) => c.id)
      .sort(),
    paged: (await machine.query(api.delivery.inboxPage, { listening: [], queues: [of.harness], after: [] })).clicks
      .filter((c) => c.session?.id === of.id)
      .map((c) => c.id)
      .sort(),
  })
  const everyWay = (ids: Id<'actions'>[]) => ({ listening: [...ids].sort(), reopened: [...ids].sort(), paged: [...ids].sort() })
  /** The stop the machine keeps for the conversation. */
  const stopOf = async (of = SESSION) => (await t.run((ctx) => ctx.db.get(machineId)))!.stops!.find((s) => s.harness === of.harness && s.sessionId === of.id)!
  /** Every step a function scheduled, run to the end with the clock where the test left it. */
  const settle = async () => {
    const now = Date.now()
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.setSystemTime(now)
  }
  /** The clock of the machine the backend runs on is corrected. */
  const setClock = (by: number) => vi.setSystemTime(Date.now() + by)
  /**
   * A click as It before clicks had a place in the order kept it: waiting, with none. With
   * `more`, what it differs in: when the person made it, where a browser held it before it
   * arrived, what it carried, or whether the person was there.
   */
  const legacyClick = (on: Id<'artifacts'>, at: number, of = SESSION, more: { madeAt?: number; payload?: string; attended?: boolean } = {}) =>
    t.run(async (ctx) => {
      const a = (await ctx.db.get(on))!
      const id = await ctx.db.insert('actions', {
        userId: user,
        artifactId: on,
        clientActionId: `legacy-${String(++clicks).padStart(6, '0')}`,
        name: 'approve',
        payload: '{"n":1}',
        contentVersion: 1,
        title: a.title,
        createdAt: at,
        madeAt: at,
        delivery: 'pending',
        machineId,
        harness: of.harness,
        sessionId: of.id,
        seq: (a.actionSeq ?? 0) + 1,
        ...more,
      })
      await ctx.db.patch(on, { waiting: (a.waiting ?? 0) + 1, actionSeq: (a.actionSeq ?? 0) + 1 })
      const tally = await ctx.db.query('tallies').first()
      if (tally) await ctx.db.patch(tally._id, { waiting: tally.waiting + 1 })
      else await ctx.db.insert('tallies', { userId: user, waiting: 1, stagingCount: 0, stagingBytes: 0 })
      return id
    })
  /** A stop as It before stops had a place in the order kept it: its time alone, with the machine and with each page of the conversation. */
  const legacyStop = (at: number, pages = [page], of = SESSION) =>
    t.run(async (ctx) => {
      await ctx.db.patch(machineId, { stops: [{ harness: of.harness, sessionId: of.id, at }] })
      for (const p of pages) await ctx.db.patch(p, { stoppedThrough: at })
    })
  /** A step of such a stop that It before this left to run: scheduled with the stop's time and the page, which is all it was given. */
  const legacyStep = (at: number, on = page, of = SESSION) =>
    t.run(async (ctx) => {
      await ctx.scheduler.runAfter(0, internal.artifacts.dropRest, { userId: user, machineId, session: of, at, artifactId: on })
    })
  /** How many steps of a stop were scheduled in all, besides the one the stop itself is. */
  const steps = async () =>
    (await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).filter((job) => job.name === 'artifacts:dropRest').length
  /** How many clicks count as waiting: on each of the pages named, and for the person. */
  const waitingOn = async (...pages: Id<'artifacts'>[]) =>
    t.run(async (ctx) => [
      ...(await Promise.all(pages.map(async (p) => (await ctx.db.get(p))!.waiting ?? 0))),
      (await ctx.db.query('tallies').first())!.waiting,
    ])
  return {
    t,
    user,
    machineId,
    page,
    pageOf,
    browser,
    machine,
    click,
    run,
    stop,
    stopOf,
    row,
    stoppedOf,
    offered,
    everyWay,
    settle,
    setClock,
    legacyClick,
    legacyStop,
    legacyStep,
    steps,
    waitingOn,
  }
}

describe('the order of clicks and stops, which the clock does not decide', () => {
  test('a click made after Stop is delivered though the backend’s clock was set back past the stop, and what was waiting at the stop is not', async () => {
    const { machine, browser, page, click, run, stop, row, offered, everyWay, settle, setClock } = await setup()
    await run()
    const before = await click()
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    await stop()
    await settle()
    expect(await row(before)).toMatchObject({ delivery: 'handed_off', route: 'stopped' })
    // A minute later the clock of the machine It runs on is corrected by an hour, backward: from
    // now on every time it gives is earlier than the stop's
    await vi.advanceTimersByTimeAsync(MINUTE)
    setClock(-HOUR)
    const stopped = (await browser.query(api.artifacts.get, { artifactId: page })).stoppedAt!
    expect(Date.now()).toBeLessThan(stopped)
    // The person does something more on the page. It carries an earlier time than the stop, and was done after it
    const after = await click()
    expect((await row(after)).createdAt).toBeLessThan(stopped)
    expect(await row(after)).toMatchObject({ delivery: 'pending' })
    expect((await row(after)).route).toBeUndefined()
    // It is offered by every way a click is, a machine may take it, and it is handed over
    expect(await offered()).toEqual(everyWay([after]))
    expect(await machine.mutation(api.machines.runBegan, { modes: ['claude-code'], for: SESSION, ids: [after] })).toMatchObject({ stopped: false })
    expect(await machine.mutation(api.delivery.claim, { ids: [after], for: SESSION })).toEqual([after])
    expect(await machine.mutation(api.delivery.renew, { ids: [after] })).toEqual([after])
    expect(await machine.mutation(api.delivery.handedOff, { id: after, route: 'addon' })).toMatchObject({ already: false })
    expect(await row(after)).toMatchObject({ delivery: 'handed_off', route: 'addon' })
    // And the page tells the two apart by their places: the one before the stop went with it, and the one after did not
    const shown = await browser.query(api.artifacts.get, { artifactId: page })
    const recent = await browser.query(api.actions.forArtifact, { artifactId: page })
    expect(recent.map((x) => x.id)).toEqual([after, before])
    expect(recent[0]!.sequence!).toBeGreaterThan(shown.stoppedSequence!)
    expect(recent[1]).toMatchObject({ route: 'stopped', stoppedSequence: shown.stoppedSequence })
    expect(recent[1]!.sequence!).toBeLessThan(shown.stoppedSequence!)
  })

  test('of a click, a stop and a click in the same millisecond, the first goes with the stop and the second is delivered', async () => {
    const { machine, click, run, stop, stopOf, stoppedOf, offered, everyWay, settle, row } = await setup()
    await run()
    const first = await click()
    await stop()
    const second = await click()
    await settle()
    expect(new Set([(await row(first)).createdAt, (await row(second)).createdAt, (await stopOf()).at]).size).toBe(1)
    expect(await stoppedOf([first, second])).toEqual([true, false])
    expect(await offered()).toEqual(everyWay([second]))
    expect(await machine.mutation(api.delivery.claim, { ids: [first, second], for: SESSION })).toEqual([second])
  })

  test('a stop drops all that was waiting in steps that go by its place in the order, though the clock is set back a day between them, and nothing made since', async () => {
    const { t, machine, page, click, run, stop, stopOf, row, offered, everyWay, settle, setClock, legacyClick, pageOf } = await setup()
    const second = await pageOf('second')
    await run()
    // More than one step drops, on two pages of the conversation: some from before clicks had a place in the order
    const waiting: Id<'actions'>[] = []
    for (let i = 0; i < 120; i++) waiting.push(await legacyClick(i % 2 ? second : page, Date.now() - HOUR + i))
    for (let i = 0; i < 130; i++) {
      await vi.advanceTimersByTimeAsync(2000)
      waiting.push(await click(i % 2 ? second : page))
    }
    // One of them a machine has in hand
    expect(await machine.mutation(api.delivery.claim, { ids: [waiting.at(-1)!], for: SESSION })).toEqual([waiting.at(-1)])
    await stop()
    // The stop's own step dropped a hundred. Before the rest of its steps run, the clock is set back a day, and the person does two things more
    const droppedAtOnce = (await t.run((ctx) => ctx.db.query('actions').collect())).filter((x) => x.route === 'stopped').length
    expect(droppedAtOnce).toBe(100)
    setClock(-DAY)
    const after = [await click(page), await click(second)]
    // What the steps have not come to yet is given to nobody meanwhile, and what was made since is
    expect((await offered()).listening).toEqual(after)
    expect(await machine.mutation(api.delivery.claim, { ids: [waiting.find((id) => !after.includes(id))!, waiting.at(-2)!], for: SESSION })).toEqual([])
    await settle()
    const all = await t.run((ctx) => ctx.db.query('actions').collect())
    expect(
      all
        .filter((x) => x.route === 'stopped')
        .map((x) => x._id)
        .sort(),
    ).toEqual([...waiting].sort())
    for (const id of after) expect(await row(id)).toMatchObject({ delivery: 'pending' })
    expect(await offered()).toEqual(everyWay(after))
    // What went with the stop says which stop, and counts as waiting nowhere
    expect(new Set(all.filter((x) => x.route === 'stopped').map((x) => x.stoppedSequence))).toEqual(new Set([(await stopOf()).sequence]))
    expect((await t.run((ctx) => ctx.db.get(page)))!.waiting).toBe(1)
    expect((await t.run((ctx) => ctx.db.get(second)))!.waiting).toBe(1)
    expect((await t.run((ctx) => ctx.db.query('tallies').first()))!.waiting).toBe(2)
  })

  test('a click a browser held from before Stop still goes with the stop when it arrives, one made after it is delivered, and so is one that arrives once the clock was set back', async () => {
    const { click, run, stop, stoppedOf, offered, everyWay, settle, setClock } = await setup()
    await run()
    const made = Date.now()
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    await stop()
    await settle()
    const stopped = Date.now()
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    // Held in the browser since before the stop, since a minute after it, and since its very moment
    const before = await click(undefined, { madeAt: made })
    const at = await click(undefined, { madeAt: stopped })
    const since = await click(undefined, { madeAt: stopped + MINUTE })
    expect(await stoppedOf([before, at, since])).toEqual([true, true, false])
    // The clock is set back past the stop. What a browser now sends with a time before the stop
    // may have been made after it, by a clock that no longer agrees with the one the stop was
    // noted by: it is delivered
    setClock(-HOUR)
    const unsure = await click(undefined, { madeAt: Date.now() - MINUTE })
    expect(await stoppedOf([unsure])).toEqual([false])
    expect(await offered()).toEqual(everyWay([since, unsure]))
  })

  test('a page that changes hands after a stop takes along what was done on it since, though the clock was set back, and nothing from before', async () => {
    const { t, machine, page, click, run, stop, stoppedOf, offered, everyWay, settle, setClock } = await setup()
    await run()
    const before = [await click(), await click()]
    // The stop's steps have come to neither yet when the page is taken over by another conversation
    await t.run(async (ctx) => {
      for (const id of before) await ctx.db.patch(id, { machineId: undefined })
    })
    await stop()
    setClock(-HOUR)
    const after = await click()
    await t.run((ctx) => ctx.db.patch(page, { session: OTHER }))
    await t.mutation(internal.actions.readdress, { artifactId: page })
    await settle()
    expect(await stoppedOf([...before, after])).toEqual([true, true, false])
    expect(await offered(OTHER)).toEqual(everyWay([after]))
    expect(await machine.mutation(api.delivery.claim, { ids: [...before, after], for: OTHER })).toEqual([after])
  })

  test('a stop with nothing waiting leaves no step to run, and one with exactly as many as a step takes looks once more and ends', async () => {
    const { click, run, stop, stoppedOf, steps, waitingOn, page, settle } = await setup()
    await run()
    await stop()
    expect(await steps()).toBe(0)
    // A hundred are what one step takes: the stop's own step drops them all, and the one it leaves to run finds nothing and leaves none
    const waiting: Id<'actions'>[] = []
    for (let i = 0; i < 100; i++) waiting.push(await click())
    await run()
    await stop()
    expect((await stoppedOf(waiting)).filter(Boolean)).toHaveLength(100)
    await settle()
    expect(await steps()).toBe(1)
    const after = await click()
    await settle()
    expect(await stoppedOf([after])).toEqual([false])
    expect(await waitingOn(page)).toEqual([1, 1])
  })

  test('a stop made while the steps of an earlier one are still to run takes what they had not come to, and each thing goes once', async () => {
    const { click, run, stop, stopOf, row, stoppedOf, steps, waitingOn, page, settle } = await setup()
    const waiting: Id<'actions'>[] = []
    for (let i = 0; i < 150; i++) {
      await vi.advanceTimersByTimeAsync(2000)
      waiting.push(await click())
    }
    await run()
    await stop()
    const first = (await stopOf()).sequence!
    expect((await stoppedOf(waiting)).filter(Boolean)).toHaveLength(100)
    // The step for the other fifty has not run when the person does three things more, the conversation is reopened, and they stop it again
    for (let i = 0; i < 3; i++) waiting.push(await click())
    await run()
    await stop()
    const second = (await stopOf()).sequence!
    expect(second).toBeGreaterThan(first)
    expect((await stoppedOf(waiting)).filter(Boolean)).toHaveLength(153)
    const after = await click()
    await settle()
    // The earlier stop's step found nothing left for it, and ended
    expect(await steps()).toBe(1)
    const by = await Promise.all(waiting.map(async (id) => (await row(id)).stoppedSequence))
    expect(by.filter((n) => n === first)).toHaveLength(100)
    expect(by.filter((n) => n === second)).toHaveLength(53)
    expect(await stoppedOf([after])).toEqual([false])
    expect(await waitingOn(page)).toEqual([1, 1])
  })
})

describe('clicks and stops kept before they had a place in the order', () => {
  test('a click that was waiting when It was brought up to date is delivered once, and a stop made since takes one that is still waiting', async () => {
    const { machine, page, click, run, stop, row, stoppedOf, offered, everyWay, settle, legacyClick } = await setup()
    const waited = [await legacyClick(page, Date.now() - HOUR), await legacyClick(page, Date.now() - HOUR + 1)]
    expect((await row(waited[0]!)).sequence).toBeUndefined()
    // It is offered as it was, taken, and handed over, and a second word of the hand-over is the same one
    expect(await offered()).toEqual(everyWay(waited))
    expect(await machine.mutation(api.delivery.claim, { ids: [waited[0]!], for: SESSION })).toEqual([waited[0]])
    expect(await machine.mutation(api.delivery.handedOff, { id: waited[0]!, route: 'addon' })).toMatchObject({ already: false })
    expect(await machine.mutation(api.delivery.handedOff, { id: waited[0]!, route: 'addon' })).toMatchObject({ already: true })
    expect(await machine.mutation(api.delivery.claim, { ids: [waited[0]!], for: SESSION })).toEqual([])
    expect(await offered()).toEqual(everyWay([waited[1]!]))
    // The other is still waiting when the person stops the conversation: it was there before the stop, and goes with it
    await run()
    await stop()
    await settle()
    const after = await click()
    expect(await stoppedOf([waited[0]!, waited[1]!, after])).toEqual([false, true, false])
    expect(await row(waited[0]!)).toMatchObject({ delivery: 'handed_off', route: 'addon' })
    expect(await offered()).toEqual(everyWay([after]))
  })

  test('a stop from before stops had a place takes what was made up to it by the clock, as it did, and nothing made since, also once the clock was set back', async () => {
    const { t, machine, machineId, user, page, click, stoppedOf, offered, everyWay, setClock, legacyClick, browser } = await setup()
    // As It before this kept them: a stop noted by its time alone, with the page and with the
    // machine, a click from before it that its steps have not come to, and one made after it
    const stopped = Date.now() - 10 * MINUTE
    const before = await legacyClick(page, stopped - MINUTE)
    const since = await legacyClick(page, stopped + MINUTE)
    await t.run(async (ctx) => {
      await ctx.db.patch(machineId, { stops: [{ harness: SESSION.harness, sessionId: SESSION.id, at: stopped }] })
      await ctx.db.patch(page, { stoppedThrough: stopped })
    })
    expect(await browser.query(api.artifacts.get, { artifactId: page })).toMatchObject({ stoppedAt: stopped, stoppedSequence: null })
    expect(await offered()).toMatchObject({ reopened: [since], paged: [since] })
    expect(await machine.mutation(api.delivery.claim, { ids: [before, since], for: SESSION })).toEqual([since])
    expect(await stoppedOf([before, since])).toEqual([true, false])
    await machine.mutation(api.delivery.release, { id: since })
    // The step of that stop that was still to run when It was brought up to date carries no
    // place. It takes what is left of that time, and nothing that has a place, whatever the clock says
    setClock(-HOUR)
    const late = await legacyClick(page, stopped - 2 * MINUTE)
    const after = await click()
    await t.mutation(internal.artifacts.dropRest, { userId: user, machineId, session: SESSION, at: stopped, artifactId: page })
    expect(await stoppedOf([late, since, after])).toEqual([true, false, false])
    expect(await offered()).toEqual(everyWay([since, after]))
    expect(await machine.mutation(api.delivery.claim, { ids: [since, after], for: SESSION })).toEqual([since, after])
  })

  test('a step of such a stop that was still to run when It was brought up to date comes to what was made up to the stop, though a hundred clicks made since were recorded before it', async () => {
    const { machine, page, row, stoppedOf, settle, legacyClick, legacyStop, legacyStep, steps, waitingOn } = await setup()
    // As It before this left them. A hundred things were done on the page. Then the clock of the
    // machine It ran on was set back, a hundred and one more were done, and the person stopped
    // the conversation: the first hundred carry later times than the stop, and are kept. Of the
    // rest the stop's own step dropped a hundred, and left the last to a step of its own
    const stopped = Date.now() - 10 * MINUTE
    const since: Id<'actions'>[] = []
    for (let i = 0; i < 100; i++) since.push(await legacyClick(page, stopped + MINUTE + i))
    const left = await legacyClick(page, stopped - MINUTE)
    await legacyStop(stopped)
    await legacyStep(stopped)
    // It is brought up to date, and the step runs as these functions
    await settle()
    expect(await row(left)).toMatchObject({ delivery: 'handed_off', route: 'stopped' })
    expect(await row(left)).not.toHaveProperty('stoppedSequence')
    expect((await stoppedOf(since)).filter(Boolean)).toEqual([])
    expect(await waitingOn(page)).toEqual([100, 100])
    // One step was all it took: it read what it was to drop, and nothing was left for another
    expect(await steps()).toBe(1)
    expect(await machine.mutation(api.delivery.claim, { ids: [left, since[0]!], for: SESSION })).toEqual([since[0]])
  })

  test('the steps of such a stop take all that was made up to it, a hundred at a time, from among any number made since, on each page and however each is addressed, and nothing that has a place', async () => {
    const { t, machineId, page, pageOf, click, row, stoppedOf, settle, setClock, legacyClick, legacyStop, legacyStep, steps, waitingOn } = await setup()
    const second = await pageOf('second')
    const stopped = Date.now() - 10 * MINUTE
    const on = (i: number) => (i % 2 ? second : page)
    // What was made since the stop was recorded first, more of it on each page than one step reads, and more again among what was made before
    const since: Id<'actions'>[] = []
    const before: Id<'actions'>[] = []
    for (let i = 0; i < 240; i++) since.push(await legacyClick(on(i), stopped + MINUTE + i))
    for (let i = 0; i < 260; i++) {
      before.push(await legacyClick(on(i), stopped - HOUR + i))
      if (i % 5 === 0) since.push(await legacyClick(on(i), stopped + 2 * MINUTE + i))
    }
    await t.run(async (ctx) => {
      // Some of each are addressed to nobody, as they are while their page changes hands: only their page finds those
      for (const id of [...before.slice(0, 8), ...since.slice(0, 4)]) await ctx.db.patch(id, { machineId: undefined })
      // One the machine has in hand, and one it set aside
      await ctx.db.patch(before[20]!, { delivery: 'leased', leaseMachineId: machineId, leaseExpiresAt: Date.now() + MINUTE })
      await ctx.db.patch(before[21]!, { machineId: undefined, parkedBy: machineId })
    })
    await legacyStop(stopped, [page, second])
    // It is brought up to date. The clock is set back past the stop, and what the person does
    // now has a place in the order and an earlier time than the stop
    setClock(-HOUR)
    const placed = [await click(page), await click(second)]
    for (const id of placed) expect((await row(id)).createdAt).toBeLessThan(stopped)
    // The steps that were left to run, one for each page, as the stop scheduled them
    await legacyStep(stopped, page)
    await legacyStep(stopped, second)
    await settle()
    expect((await stoppedOf(before)).filter(Boolean)).toHaveLength(260)
    for (const id of before) expect(await row(id)).not.toHaveProperty('stoppedSequence')
    expect((await stoppedOf([...since, ...placed])).filter(Boolean)).toEqual([])
    // What is left counts as waiting, and nothing else does: 292 made since and the two with a place, half on each page
    expect(since).toHaveLength(292)
    expect(await waitingOn(page, second)).toEqual([147, 147, 294])
    // More steps than the two that were left: each took a hundred at most and left the rest to the next
    expect(await steps()).toBeGreaterThan(3)
  })

  test('such a step that finds exactly as many as a step takes looks once more and ends, and one that finds nothing ends at once', async () => {
    const { page, stoppedOf, settle, legacyClick, legacyStop, legacyStep, steps, waitingOn } = await setup()
    const stopped = Date.now() - 10 * MINUTE
    const since: Id<'actions'>[] = []
    const before: Id<'actions'>[] = []
    for (let i = 0; i < 100; i++) {
      since.push(await legacyClick(page, stopped + MINUTE + i))
      before.push(await legacyClick(page, stopped - MINUTE - i))
    }
    await legacyStop(stopped)
    await legacyStep(stopped)
    await settle()
    expect((await stoppedOf(before)).filter(Boolean)).toHaveLength(100)
    expect((await stoppedOf(since)).filter(Boolean)).toEqual([])
    expect(await steps()).toBe(2)
    // Another step of the same stop, with nothing left that was made up to it and a hundred made since: it takes nothing and leaves no step
    await legacyStep(stopped)
    await settle()
    expect(await steps()).toBe(3)
    expect((await stoppedOf(since)).filter(Boolean)).toEqual([])
    expect(await waitingOn(page)).toEqual([100, 100])
  })

  test('a stop made while a step of such a stop is still to run takes what that step had not come to and what its stop had kept, and each thing goes once', async () => {
    const { page, click, run, stop, stopOf, row, stoppedOf, settle, legacyClick, legacyStop, legacyStep, waitingOn } = await setup()
    const stopped = Date.now() - 10 * MINUTE
    const since: Id<'actions'>[] = []
    const before: Id<'actions'>[] = []
    for (let i = 0; i < 100; i++) since.push(await legacyClick(page, stopped + MINUTE + i))
    for (let i = 0; i < 150; i++) before.push(await legacyClick(page, stopped - MINUTE - i))
    await legacyStop(stopped)
    await legacyStep(stopped)
    // It is brought up to date before that step runs. The person does something on the page, the
    // conversation is reopened for it, and they stop it: everything there by then was there
    // before this stop, also what the earlier one had kept
    const again = await click()
    await run()
    await stop()
    const placed = (await stopOf()).sequence!
    const after = await click()
    await settle()
    expect((await stoppedOf([...before, ...since, again])).filter(Boolean)).toHaveLength(251)
    // What the earlier stop kept went with this one, and so did what was done after it was brought up to date
    for (const id of [...since, again]) expect(await row(id)).toMatchObject({ stoppedSequence: placed })
    expect(await stoppedOf([after])).toEqual([false])
    expect(await waitingOn(page)).toEqual([1, 1])
  })
})

describe('what a stop took stands in front of nothing that is offered', () => {
  // A click that a browser held arrived, and then the clock of the machine It ran on was set
  // back and the person stopped the conversation: the click was made before the stop and carries
  // a later time of arriving than the stop's. It before clicks had a place judged it by when it
  // was made, so it went with the stop and was offered to nobody, and its steps, which went by
  // when a click arrived, left it waiting.
  test.each([8, 40])(
    'what was made since a stop from before stops had a place is offered past %i clicks that a browser held from before it and that still wait',
    async (many) => {
      const { machine, page, click, row, stoppedOf, offered, legacyClick, legacyStop, steps, waitingOn } = await setup()
      const stopped = Date.now() - 10 * MINUTE
      const held: Id<'actions'>[] = []
      for (let i = 0; i < many; i++) held.push(await legacyClick(page, stopped + MINUTE + i, SESSION, { madeAt: stopped - MINUTE + i }))
      const since = await legacyClick(page, stopped + 2 * MINUTE)
      await legacyStop(stopped)
      // It is brought up to date with every step of that stop long over, and the person does one thing more
      expect(await steps()).toBe(0)
      const after = await click()
      for (const id of held) expect(await row(id)).toMatchObject({ delivery: 'pending' })
      // Both ways a conversation that may be reopened is offered clicks give what was made since, at the first asking
      const now = await offered()
      expect({ paged: now.paged, reopened: now.reopened }).toEqual({ paged: [since, after].sort(), reopened: [since, after].sort() })
      // And what the stop took is given to nobody that asks for it by name: it is marked as stopped there
      expect(await machine.mutation(api.delivery.claim, { ids: [...held, since, after], for: SESSION })).toEqual([since, after])
      expect((await stoppedOf(held)).filter(Boolean)).toHaveLength(many)
      expect(await waitingOn(page)).toEqual([2, 2])
    },
  )

  test('where the oldest clicks of a queue hold what such a stop took of a conversation, the array inbox offers the first of the rest of them, in their order', async () => {
    const { machine, page, pageOf, legacyClick, legacyStop } = await setup()
    const other = await pageOf('other', OTHER)
    const stopped = Date.now() - 10 * MINUTE
    // The oldest of the queue: three that the stop took and left, and twelve made since
    for (let i = 0; i < 3; i++) await legacyClick(page, stopped + MINUTE + i, SESSION, { madeAt: stopped - MINUTE + i })
    const since: Id<'actions'>[] = []
    for (let i = 0; i < 12; i++) since.push(await legacyClick(page, stopped + 2 * MINUTE + i))
    // And more of another conversation than the array inbox reads of a queue's oldest, so that it has not read the whole queue
    for (let i = 0; i < 40; i++) await legacyClick(other, stopped + 3 * MINUTE + i, OTHER)
    await legacyStop(stopped)
    const offered = (await machine.query(api.delivery.inbox, { listening: [], queues: [SESSION.harness] })).filter((c) => c.session?.id === SESSION.id)
    expect(offered.map((c) => c.id)).toEqual(since.slice(0, 8))
  })

  test('the oldest thing a person did themselves is found past what such a stop took, beside the timer clicks of a page', async () => {
    const { page, offered, legacyClick, legacyStop } = await setup()
    const stopped = Date.now() - 10 * MINUTE
    // What the stop took and its steps left: held clicks of the person's own, in both forms a click says that in
    for (let i = 0; i < 3; i++) await legacyClick(page, stopped + MINUTE + i, SESSION, { madeAt: stopped - MINUTE + i, attended: true })
    for (let i = 0; i < 3; i++) await legacyClick(page, stopped + MINUTE + 10 + i, SESSION, { madeAt: stopped - MINUTE + 10 + i })
    // Made since: more timer clicks than one reopening carries, and then something the person did
    const timers: Id<'actions'>[] = []
    for (let i = 0; i < 12; i++) timers.push(await legacyClick(page, stopped + 2 * MINUTE + i, SESSION, { attended: false }))
    const own = await legacyClick(page, stopped + 3 * MINUTE, SESSION, { attended: true })
    await legacyStop(stopped)
    // The oldest timer clicks, and with them the person's own, which passes the later timers
    expect((await offered()).paged).toEqual([...timers.slice(0, 7), own].sort())
  })

  test('what was done after a stop is offered while the steps of that stop have not come to all it takes', async () => {
    const { click, run, stop, stoppedOf, offered, steps, settle } = await setup()
    const waiting: Id<'actions'>[] = []
    for (let i = 0; i < 150; i++) {
      await vi.advanceTimersByTimeAsync(2000)
      waiting.push(await click())
    }
    await run()
    await stop()
    // The stop's own step took a hundred, and left fifty to a step that has not run
    expect((await stoppedOf(waiting)).filter(Boolean)).toHaveLength(100)
    expect(await steps()).toBe(1)
    const after = await click()
    const now = await offered()
    expect((await stoppedOf(waiting)).filter(Boolean)).toHaveLength(100)
    expect({ paged: now.paged, reopened: now.reopened }).toEqual({ paged: [after], reopened: [after] })
    await settle()
    expect((await stoppedOf(waiting)).filter(Boolean)).toHaveLength(150)
    expect(await offered()).toMatchObject({ paged: [after], reopened: [after] })
  })

  test('a step of a stop from before stops had a place takes a click by when it was made, as that stop was judged: one a browser held from before it, and one from before It kept that by when it arrived', async () => {
    const { t, machine, page, click, row, stoppedOf, settle, setClock, legacyClick, legacyStop, legacyStep, steps, waitingOn } = await setup()
    const stopped = Date.now() - 10 * MINUTE
    // Recorded first, a hundred from before It kept when a click was made, which arrived after the stop: as many as one step takes
    const undatedSince: Id<'actions'>[] = []
    for (let i = 0; i < 100; i++) undatedSince.push(await legacyClick(page, stopped + MINUTE + i, SESSION, { madeAt: undefined }))
    const undatedBefore = await legacyClick(page, stopped - MINUTE, SESSION, { madeAt: undefined })
    // Held in a browser from before the stop, and arrived with a later time than the stop's
    const held = [
      await legacyClick(page, stopped + MINUTE, SESSION, { madeAt: stopped - MINUTE }),
      await legacyClick(page, stopped + MINUTE, SESSION, { madeAt: stopped }),
    ]
    // Addressed to nobody for the moment, which only its page finds
    await t.run((ctx) => ctx.db.patch(held[1]!, { machineId: undefined }))
    const since = [await legacyClick(page, stopped + MINUTE, SESSION, { madeAt: stopped + 1 }), await legacyClick(page, stopped + 2 * MINUTE)]
    for (const id of [...undatedSince, undatedBefore]) expect(await row(id)).not.toHaveProperty('madeAt')
    await legacyStop(stopped)
    setClock(-HOUR)
    const placed = await click()
    expect((await row(placed)).madeAt).toBeLessThan(stopped)
    await legacyStep(stopped)
    await settle()
    expect(await stoppedOf([undatedBefore, ...held])).toEqual([true, true, true])
    expect((await stoppedOf([...undatedSince, ...since, placed])).filter(Boolean)).toEqual([])
    expect(await waitingOn(page)).toEqual([103, 103])
    // It read only what it took: one step, with nothing left for another
    expect(await steps()).toBe(1)
    // Each place that judges a click against that stop says the same of what is left
    expect(await machine.mutation(api.delivery.claim, { ids: [...undatedSince.slice(0, 2), ...since, placed], for: SESSION })).toEqual([
      ...undatedSince.slice(0, 2),
      ...since,
      placed,
    ])
  })

  test('where such a stop took more than one asking may read, what was made since is offered once It has seen to the stops it kept from before, which it does once for each machine', async () => {
    const { t, machineId, page, pageOf, offered, stoppedOf, settle, legacyClick, legacyStop, steps, waitingOn, run, stop, click, stopOf } = await setup()
    const other = await pageOf('other', OTHER)
    const stopped = Date.now() - 10 * MINUTE
    // As large as clicks get, and more of them than a machine may read at one asking
    const payload = JSON.stringify({ text: 'x'.repeat(30_000) })
    const held: Id<'actions'>[] = []
    for (let i = 0; i < 420; i++) held.push(await legacyClick(page, stopped + MINUTE + i, SESSION, { madeAt: stopped - HOUR + i, payload }))
    const since = await legacyClick(page, stopped + 2 * MINUTE)
    const elsewhere = await legacyClick(other, stopped + 2 * MINUTE, OTHER)
    await legacyStop(stopped)
    // One asking does not come to the end of them. Another conversation is offered its own all the same
    expect(await offered()).toMatchObject({ paged: [], reopened: [] })
    expect(await offered(OTHER)).toMatchObject({ paged: [elsewhere], reopened: [elsewhere] })
    // It sees to the stops it kept from before stops had a place: what each took and left waiting goes, a hundred at a step
    expect((await t.run((ctx) => ctx.db.get(machineId)))!.stopsCleared).toBeUndefined()
    await t.mutation(internal.artifacts.clearOldStops, {})
    await settle()
    expect((await stoppedOf(held)).filter(Boolean)).toHaveLength(420)
    expect(await stoppedOf([since, elsewhere])).toEqual([false, false])
    expect(await waitingOn(page, other)).toEqual([1, 1, 2])
    expect(await offered()).toMatchObject({ paged: [since], reopened: [since] })
    expect((await t.run((ctx) => ctx.db.get(machineId)))!.stopsCleared).toBe(true)
    // Once for each machine: asked again it finds none to see to, and a stop that has a place is never among them
    const ran = await steps()
    expect(ran).toBeGreaterThan(4)
    await t.mutation(internal.artifacts.clearOldStops, {})
    await settle()
    expect(await steps()).toBe(ran)
    await run()
    await stop()
    expect((await stopOf()).sequence).toBeDefined()
    const after = await click()
    await t.run((ctx) => ctx.db.patch(machineId, { stopsCleared: undefined }))
    await t.mutation(internal.artifacts.clearOldStops, {})
    await settle()
    expect(await steps()).toBe(ran)
    expect(await stoppedOf([after])).toEqual([false])
  })

  test('It sees to the stops of more machines than one step takes, each machine once', async () => {
    const { t, user, page, row, settle, legacyClick } = await setup()
    const stopped = Date.now() - 10 * MINUTE
    // Eleven more machines of the person's, each with a stop from before stops had a place
    const more: Id<'machines'>[] = []
    for (let i = 0; i < 11; i++)
      more.push(
        await t.run((ctx) =>
          ctx.db.insert('machines', {
            userId: user,
            name: `machine ${i}`,
            publicKey: { kty: 'EC', crv: 'P-256', x: `x${i}`, y: 'y' },
            revoked: false,
            createdAt: Date.now(),
            lastSeenAt: Date.now(),
            stops: [{ harness: SESSION.harness, sessionId: SESSION.id, at: stopped }],
          }),
        ),
      )
    // On the last of them a click that a browser held from before its stop still waits, and one made since
    const held = await legacyClick(page, stopped + MINUTE, SESSION, { madeAt: stopped - MINUTE })
    const since = await legacyClick(page, stopped + 2 * MINUTE)
    await t.run(async (ctx) => {
      for (const id of [held, since]) await ctx.db.patch(id, { machineId: more.at(-1) })
    })
    await t.mutation(internal.artifacts.clearOldStops, {})
    await settle()
    expect((await t.run((ctx) => ctx.db.query('machines').collect())).map((m) => m.stopsCleared)).toEqual(Array.from({ length: 12 }, () => true))
    expect(await row(held)).toMatchObject({ delivery: 'handed_off', route: 'stopped' })
    expect(await row(since)).toMatchObject({ delivery: 'pending' })
  })
})
