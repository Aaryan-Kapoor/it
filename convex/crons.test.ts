/// <reference types="vite/client" />
// How often the backend looks by itself for something to do. Every run is written down by the
// backend program, whether or not it found anything, so a job that runs every minute on an It
// that is left alone is much of what the disk is given to do.
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { internal } from './_generated/api'
import crons from './crons'
import schema from './schema'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

test('only the look for clicks a connector took and did not hand over is every minute: nobody waits for what the others see to', () => {
  const everyMinute = Object.values(crons.crons).filter(({ schedule }) => schedule.type === 'interval' && 'minutes' in schedule && schedule.minutes === 1)
  expect(everyMinute.map((job) => job.name)).toEqual(['delivery:reap'])
})

test('what an earlier It left is looked for at once, and again a minute and five minutes later, so that a look that failed does not leave it for an hour', async () => {
  const t = convexTest(schema, import.meta.glob('./**/*.ts'))
  const now = Date.now()
  await t.mutation(internal.retention.seeToEarlier, {})
  const asked = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())
  const looks = (name: string) => asked.filter((job) => job.name.replace('.js', '') === name).map((job) => (job.scheduledTime - now) / 60_000)
  for (const name of ['delivery:dateOld', 'artifacts:clearOldStops', 'workspaces:settleOld']) expect(looks(name)).toEqual([0, 1, 5])
  expect(asked).toHaveLength(9)
})
