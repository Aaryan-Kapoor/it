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

const notes = (ctx: QueryCtx, machineId: Id<'machines'>) => ctx.db.query('rateLimits').withIndex('by_key', (q) => q.eq('key', `${KEY}${machineId}`))

/** When a machine was last heard from. A live query that asks this is asked again each time the machine says that it is there. */
export async function heardFrom(ctx: QueryCtx, machine: Doc<'machines'>): Promise<number> {
  return Math.max(machine.lastSeenAt, (await notes(ctx, machine._id).first())?.updatedAt ?? 0)
}

/** A machine's record with `lastSeenAt` as when it was last heard from, for what tells by it whether the machine is there. */
export async function withHeard<M extends Doc<'machines'> | null>(ctx: QueryCtx, machine: M): Promise<M> {
  return machine ? { ...machine, lastSeenAt: await heardFrom(ctx, machine) } : machine
}

/**
 * Notes that a machine was heard from now, apart from its own record, and answers whether whoever
 * asks is told so from now on. Where they would not be, its own record has to say it, as it did
 * before this: a fault here then costs what it saves, and no machine is said to be gone for it.
 */
export async function heardNow(ctx: MutationCtx, machine: Doc<'machines'>): Promise<boolean> {
  const now = Date.now()
  const ago = now - (await heardFrom(ctx, machine))
  // Of one that comes right after another it is said already. One that comes early on a slow line
  // is noted: passed over, with the next ones lost, it would have the machine called off while it is there
  if (ago >= 0 && ago <= 5_000) return true
  const row = await notes(ctx, machine._id).first()
  if (row) await ctx.db.patch(row._id, { updatedAt: now })
  else await ctx.db.insert('rateLimits', { key: `${KEY}${machine._id}`, who: machine._id, tokens: 0, updatedAt: now })
  return (await heardFrom(ctx, machine)) === now
}

/** Lets go of what is noted apart, as the machine's own record says it anew: a time noted before the clock was set back would stand past it. */
export async function forgetHeard(ctx: MutationCtx, machineId: Id<'machines'>): Promise<void> {
  for (const row of await notes(ctx, machineId).collect()) await ctx.db.delete(row._id)
}

/** Writes onto its machine's own record what a record that is about to be removed says, where it is one of these. */
export async function keepHeard(ctx: MutationCtx, row: Doc<'rateLimits'>): Promise<void> {
  const id = row.key.startsWith(KEY) ? ctx.db.normalizeId('machines', row.key.slice(KEY.length)) : null
  const machine = id && (await ctx.db.get(id))
  if (machine && machine.lastSeenAt < row.updatedAt) await ctx.db.patch(machine._id, { lastSeenAt: row.updatedAt })
}
