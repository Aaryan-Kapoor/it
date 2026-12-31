import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()
// A click whose connector died goes back in the queue within a minute
crons.interval('requeue expired leases', { minutes: 1 }, internal.delivery.reap, {})
// A message to the content service whose retry was lost is started again
crons.interval('retry content jobs', { minutes: 5 }, internal.content.kick, {})
// The removing of what a change to thousands of a page's values left behind is carried on where a batch of it never came
crons.interval('carry on removing what a change left behind', { minutes: 5 }, internal.state.carryOnForgetting, {})
crons.interval('sweep old records', { hours: 1 }, internal.retention.sweep, {})
// A call whose small page never arrived is let go of
crons.interval('sweep unsent calls', { hours: 1 }, internal.attention.sweep, {})
// What an earlier It left in its own way of keeping it is seen to. Only an earlier It's functions
// write any of it, and an interval's first run comes as soon as these functions are first loaded,
// in the place of that It's: nothing of it waits for the hour
crons.interval('see to what an earlier It left', { hours: 1 }, internal.retention.seeToEarlier, {})
export default crons
