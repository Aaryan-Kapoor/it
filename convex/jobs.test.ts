/// <reference types="vite/client" />
// After the computer slept, the backend program waits too long for the first job of all, and sees
// none that is asked for later than it. That job is asked for anew, once, and no other is touched.
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { internal } from './_generated/api'
import schema from './schema'

const MINUTE = 60_000
beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2026, 11, 26, 22) }))
afterEach(() => void vi.useRealTimers())

/** A backend with jobs that are due in 3, 36 and 600 minutes, two of them in the same 3, asked for in another order, and the time as it is once the computer has slept for so many minutes. */
async function slept(minutes: number) {
  const t = convexTest(schema, import.meta.glob('./**/*.ts'))
  const since = Date.now()
  const machine = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', { subject: 'owner', createdAt: since })
    return ctx.db.insert('machines', {
      userId,
      name: 'desk',
      publicKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
      createdAt: since,
      lastSeenAt: since,
      revoked: false,
    })
  })
  await t.run(async (ctx) => {
    await ctx.scheduler.runAfter(36 * MINUTE, internal.delivery.orphan, { machineId: machine })
    await ctx.scheduler.runAfter(3 * MINUTE, internal.workspaces.dropRest, { page: 'later' as never, at: 7 })
    await ctx.scheduler.runAfter(3 * MINUTE, internal.delivery.dateOld, {})
    await ctx.scheduler.runAfter(600 * MINUTE, internal.delivery.reap, {})
  })
  // The clock alone goes on: the program's own, which its waiting is counted by, stood still
  vi.setSystemTime(since + minutes * MINUTE)
  const jobs = () =>
    t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).map(({ name, args, scheduledTime, state }) => ({
        name,
        args,
        at: scheduledTime - since,
        state: state.kind,
      })),
    )
  return { t, machine, jobs }
}

const drop = { name: 'workspaces:dropRest', args: [{ page: 'later', at: 7 }] }
const old = { name: 'delivery:dateOld', args: [{}] }

test('the first jobs of all, those that are due in the same moment, are asked for anew with what they were given, to run at once where they came due meanwhile, and the others stay as they are', async () => {
  const { t, machine, jobs } = await slept(480)
  const orphan = { name: 'delivery:orphan', args: [{ machineId: machine }], at: 36 * MINUTE }
  const reap = { name: 'delivery:reap', args: [{}], at: 600 * MINUTE, state: 'pending' }
  await t.mutation(internal.jobs.goOn, {})
  const once = [
    { ...drop, at: 3 * MINUTE, state: 'canceled' },
    { ...old, at: 3 * MINUTE, state: 'canceled' },
    reap,
    { ...drop, at: 480 * MINUTE, state: 'pending' },
    { ...old, at: 480 * MINUTE, state: 'pending' },
  ]
  expect(await jobs()).toEqual([{ ...orphan, state: 'pending' }, ...once])
  // One that has been overdue for long, as from before the last sleep, is the first as well
  await t.mutation(internal.jobs.goOn, {})
  expect(await jobs()).toEqual([{ ...orphan, state: 'canceled' }, ...once, { ...orphan, at: 480 * MINUTE, state: 'pending' }])
})

test('a first job that is not due yet as the computer wakes is asked for anew for the very moment it had', async () => {
  const { t, machine, jobs } = await slept(2)
  await t.mutation(internal.jobs.goOn, {})
  expect(await jobs()).toEqual([
    { name: 'delivery:orphan', args: [{ machineId: machine }], at: 36 * MINUTE, state: 'pending' },
    { ...drop, at: 3 * MINUTE, state: 'canceled' },
    { ...old, at: 3 * MINUTE, state: 'canceled' },
    { name: 'delivery:reap', args: [{}], at: 600 * MINUTE, state: 'pending' },
    { ...drop, at: 3 * MINUTE, state: 'pending' },
    { ...old, at: 3 * MINUTE, state: 'pending' },
  ])
})

test('where nothing waits, nothing is asked for', async () => {
  const t = convexTest(schema, import.meta.glob('./**/*.ts'))
  await t.mutation(internal.jobs.goOn, {})
  expect(await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).toEqual([])
})
