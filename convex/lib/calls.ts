// What the calls share with the rest of the backend, kept apart from attention.ts so that the
// pages, the workspaces and the cleanup can know a call without importing the calls' own
// functions, which import theirs.
import { type AttentionCall, LIMITS, QUOTA } from '@it/protocol'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { removeLater } from '../content'
import { log } from './log'

/**
 * Where the content service keeps the small page of one call: a folder of its own beside its
 * page's versions, named for the call, as the files sent with an action have one.
 */
export const callPrefix = (userId: Id<'users'>, artifactId: Id<'artifacts'>, key: string) => `u/${userId}/${artifactId}/c${key}/`

/**
 * How many calls of one person's can be open at once: one for each page, and one for each
 * workspace by its own record, of as many as a person may have. Whatever reads every open call
 * reads so many, so that none is left out however many there are.
 */
export const MOST_OPEN = QUOTA.artifacts + LIMITS.workspaces

/** The call that is open for a page, or for a workspace by its own record, where one is. */
export async function openCall(ctx: QueryCtx, artifactId: Id<'artifacts'>): Promise<Doc<'calls'> | null> {
  return ctx.db
    .query('calls')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId).eq('open', true))
    .first()
}

/** A call as the site is given it. */
export const callSaid = (c: Doc<'calls'>): AttentionCall => ({ id: c.key, sentence: c.sentence, at: c.at ?? c.createdAt, framed: c.html !== undefined })

/** Puts away the notification that told of a call, where it is still in a tray. */
async function untell(ctx: MutationCtx, c: Doc<'calls'>): Promise<void> {
  const n = c.notificationId ? await ctx.db.get(c.notificationId) : null
  if (n && !n.dismissedAt) await ctx.db.patch(n._id, { dismissedAt: Date.now() })
}

/**
 * A call goes: answered, taken back, replaced by another, stopped, seen where it was its sentence
 * alone, never opened because its small page did not arrive, put away with its workspace when the
 * person archives it, or gone with its machine when the person removes that. Its record goes, the
 * notification that told of it is put away, and its small page's bytes are removed by the
 * content service, a second time later where a grant to upload them may still be good.
 */
export async function endCall(
  ctx: MutationCtx,
  c: Doc<'calls'>,
  why: 'answered' | 'off' | 'replaced' | 'stopped' | 'seen' | 'handed' | 'unsent' | 'archived' | 'removed',
): Promise<void> {
  await ctx.db.delete(c._id)
  await untell(ctx, c)
  if (c.html) await removeLater(ctx, callPrefix(c.userId, c.artifactId, c.key), { grantMayBeLive: !c.open })
  log('attention.ended', { userId: c.userId, artifactId: c.artifactId, why, framed: c.html !== undefined })
}

/**
 * Ends every call of a page: the one that is open, and one that was made with a small page which
 * has not arrived, so that its finishing finds no call and opens nothing. Says whether there was
 * one. A page has one of each at most, and a few are looked for.
 */
export async function endCallOn(ctx: MutationCtx, artifactId: Id<'artifacts'>, why: Parameters<typeof endCall>[2]): Promise<boolean> {
  const calls = await ctx.db
    .query('calls')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
    .take(10)
  for (const c of calls) await endCall(ctx, c, why)
  return calls.length > 0
}

/**
 * The calls of a page that is being removed, one made and not yet open among them: their records
 * go, and the notifications that told of them are put away. Their bytes go with the page's own
 * folder.
 */
export async function forgetCalls(ctx: MutationCtx, artifactId: Id<'artifacts'>): Promise<void> {
  const calls = await ctx.db
    .query('calls')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
    .take(50)
  for (const c of calls) {
    await ctx.db.delete(c._id)
    await untell(ctx, c)
  }
}
