// When a machine was last heard from. A connector says that it is there every half minute, and
// mostly has nothing else to say. Written to the machine's own record, which every list of the
// person's pages, workspaces and machines reads, that had each of them read again and sent whole
// to every open tab for each machine, every half minute, though nothing had changed. So it is kept
// apart, in a small record that only `machines.heard` and what asks after a single page or
// workspace read, and the machine's own record is written when it says something new, and once an hour.
//
// The record is one of those that hold what is only counted for a while (`rateLimits`), under a
// key no limit has: It from before this passes it over, and removes it with everything else that
// is kept there under the machine's id, or once an hour has gone by.
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

const KEY = 'heard:'
/** How old the machine's own record may become while it says nothing new: what an It from before this goes by. */
export const HEARD_WRITTEN_MS = 3_600_000

const kept = (ctx: QueryCtx, machineId: Id<'machines'>) =>
  ctx.db
    .query('rateLimits')
    .withIndex('by_key', (q) => q.eq('key', `${KEY}${machineId}`))
    .unique()

/** When a machine was last heard from. A live query that asks this is asked again each time the machine says that it is there. */
export async function heardFrom(ctx: QueryCtx, machine: Doc<'machines'>): Promise<number> {
  return Math.max(machine.lastSeenAt, (await kept(ctx, machine._id))?.updatedAt ?? 0)
}

/** A machine's record with `lastSeenAt` as when it was last heard from, for what tells by it whether the machine is there. */
export async function withHeard<M extends Doc<'machines'> | null>(ctx: QueryCtx, machine: M): Promise<M> {
  return machine ? { ...machine, lastSeenAt: await heardFrom(ctx, machine) } : machine
}

/** Notes that a machine was heard from now, apart from its own record. */
export async function heardNow(ctx: MutationCtx, machineId: Id<'machines'>): Promise<void> {
  const row = await kept(ctx, machineId)
  if (row) await ctx.db.patch(row._id, { updatedAt: Date.now() })
  else await ctx.db.insert('rateLimits', { key: `${KEY}${machineId}`, who: machineId, tokens: 0, updatedAt: Date.now() })
}

/** Lets go of what is noted apart, as the machine's own record says it anew: a time noted before the clock was set back would stand past it. */
export async function forgetHeard(ctx: MutationCtx, machineId: Id<'machines'>): Promise<void> {
  const row = await kept(ctx, machineId)
  if (row) await ctx.db.delete(row._id)
}

/** Writes onto its machine's own record what a record that is about to be removed says, where it is one of these. */
export async function keepHeard(ctx: MutationCtx, row: Doc<'rateLimits'>): Promise<void> {
  const id = row.key.startsWith(KEY) ? ctx.db.normalizeId('machines', row.key.slice(KEY.length)) : null
  const machine = id && (await ctx.db.get(id))
  if (machine && machine.lastSeenAt < row.updatedAt) await ctx.db.patch(machine._id, { lastSeenAt: row.updatedAt })
}
