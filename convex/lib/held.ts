// What a person's pages come to in bytes, as a publish is held to it: every version that is kept,
// and what the publishes that are not finished have declared.
//
// Added up, that reads every page the person has. It was most of what beginning a publish took,
// and it had the publish begin again whenever any page changed meanwhile, by a click on it or by
// another publish. So once it has been added up it is kept, with each publish since added on. It
// is then never less than what the pages come to, and may be more, since what went is not taken
// off. A publish that fits beside it fits. For one that does not, the pages are read and added up
// again, so that nothing is refused, or let through, that would not have been.
//
// It is kept among the limits' counts (`rateLimits`): that goes with everything of the person's,
// and an hour after the last publish, after which the pages are read once more.
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

/** How far ahead of now it may be dated: of publishes at once, one that began earlier may come after one that began later. Further ahead, and the clock was set back since. */
const SET_BACK_MS = 60_000
const kept = (ctx: MutationCtx, userId: Id<'users'>): Promise<Doc<'rateLimits'> | null> =>
  ctx.db
    .query('rateLimits')
    .withIndex('by_key', (q) => q.eq('key', `held:${userId}`))
    .unique()

/** The most the person's pages can come to, or null where that is not known. */
export async function heldAtMost(ctx: MutationCtx, userId: Id<'users'>, now: number): Promise<number | null> {
  const row = await kept(ctx, userId)
  if (!row || row.updatedAt > now + SET_BACK_MS) return null
  // Every publish is recorded in `publications` too. One there that is later was made by an It of
  // another version, which knows nothing of this and has not added itself on
  const later = await ctx.db
    .query('publications')
    .withIndex('by_created', (q) => q.gt('createdAt', row.updatedAt))
    .first()
  return later ? null : row.tokens
}

/** Keeps it, with the publish that begins now added on. */
export async function holdAtMost(ctx: MutationCtx, userId: Id<'users'>, bytes: number, now: number): Promise<void> {
  const row = await kept(ctx, userId)
  const updatedAt = row && row.updatedAt <= now + SET_BACK_MS ? Math.max(row.updatedAt, now) : now
  if (row) await ctx.db.patch(row._id, { tokens: bytes, updatedAt })
  else await ctx.db.insert('rateLimits', { key: `held:${userId}`, who: userId, tokens: bytes, updatedAt })
}
