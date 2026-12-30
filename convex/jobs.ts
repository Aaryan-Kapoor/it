// What the backend program was given to run later (`ctx.scheduler`), after the computer slept.
//
// The program has all of it in the order it is due. It reads that list as far as the first that
// is not due yet, and looks again once that one is, by a clock that stands still while a Linux
// computer or a Mac sleeps, or as soon as anything changes in what it has read. After a sleep it
// waits too long, by as long as the sleep was, whether or not that one is overdue on waking.
// From the moment it is, whatever is asked for is due later than that one, past what was read,
// and so it is not seen: no notification is sent and nothing is deleted until the program's own
// clock has come to where the first was due, which is up to half an hour after a page was deleted.
import { type FunctionReference, makeFunctionReference } from 'convex/server'
import { internalMutation } from './_generated/server'

/** How many of the program's notes are looked through, the newest first: as many as a day of deleting leaves in an hour, which is as long as it keeps one that has run. */
const LOOKED = 4000

/**
 * Has the program look at its list again, after the computer slept or its clock was set on. The
 * first job that waits is the one the program waits for, due or not. It is taken away and asked
 * for anew in one step, for its own time, or at once where that is over. That changes what the
 * program has read, so it looks again, runs all that is overdue, and counts anew until the first
 * that is not. Where several were asked for in one step they are due at the very same moment,
 * and which of them it waits for cannot be told: so each of those is asked for anew.
 */
export const goOn = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const jobs = await ctx.db.system.query('_scheduled_functions').order('desc').take(LOOKED)
    const waiting = jobs.filter((job) => job.state.kind === 'pending')
    const first = Math.min(...waiting.map((job) => job.scheduledTime))
    for (const job of waiting.filter((job) => job.scheduledTime - first < 1).reverse()) {
      await ctx.scheduler.cancel(job._id)
      // The program writes a function's name with its file's ending, as `content.js:run`
      const same = makeFunctionReference(job.name.replace('.js:', ':')) as unknown as FunctionReference<'mutation', 'internal'>
      await ctx.scheduler.runAt(Math.max(now, job.scheduledTime), same, job.args[0] ?? {})
    }
    return null
  },
})
