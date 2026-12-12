import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()
// A click whose connector died goes back in the queue within a minute
crons.interval('requeue expired leases', { minutes: 1 }, internal.delivery.reap, {})
// A click kept before It kept when clicks were made is given the time it arrived as that
crons.interval('date old clicks', { minutes: 1 }, internal.delivery.dateOld, {})
// What a stop from before stops had a place in the order took, and its own steps left waiting, is dropped
crons.interval('clear old stops', { minutes: 1 }, internal.artifacts.clearOldStops, {})
// A message to the content service whose retry was lost is started again
crons.interval('retry content jobs', { minutes: 5 }, internal.content.kick, {})
// The removing of what a change to thousands of a page's values left behind is carried on where a batch of it never came
crons.interval('carry on removing what a change left behind', { minutes: 5 }, internal.state.carryOnForgetting, {})
crons.interval('sweep old records', { hours: 1 }, internal.retention.sweep, {})
// What an It from before calls left of a workspace's questions is settled
crons.interval('settle old questions', { minutes: 1 }, internal.workspaces.settleOld, {})
// A call whose small page never arrived is let go of
crons.interval('sweep unsent calls', { hours: 1 }, internal.attention.sweep, {})
export default crons
