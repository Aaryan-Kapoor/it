// A page whose look may have changed, noted for what draws the pictures of pages (pictures.ts).
//
// The machine It runs on draws a page again when it is published, taken back to an earlier
// version, or its state changes. So that it is told of that page, and need not look through all of
// them for it, each of those changes leaves a note here in its own transaction, and the note is
// taken away as the page is given to be drawn: a page has one at most, however often it changes.
//
// It says whether a version was published since, by its number, as such a page is waited for.
//
// A note is a row of `undrawn` at a version no page is ever at. An earlier It reads such a row as
// one of a page tried at another version than it is at now, which is to say as nothing.
import type { Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

/** The version a row of `undrawn` is at where it notes that the page changed, and no try at drawing it. */
export const CHANGED = -1

/** Notes that a page's look may have changed, and the version it is at now where that is what changed. Nothing is written where that is noted already. */
export async function lookChanged(ctx: MutationCtx, artifactId: Id<'artifacts'>, version = 0): Promise<void> {
  const noted = await ctx.db
    .query('undrawn')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
    .unique()
  if (noted?.version === CHANGED && (version === 0 || noted.revision === version)) return
  if (noted) await ctx.db.delete(noted._id)
  await ctx.db.insert('undrawn', { artifactId, version: CHANGED, revision: version })
}
