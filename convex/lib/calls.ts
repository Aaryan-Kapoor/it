// What the calls share with the rest of the backend, kept apart from attention.ts so that the
// pages, the workspaces and the cleanup can know a call without importing the calls' own
// functions, which import theirs.
import { type AttentionCall, LIMITS, QUOTA } from '@it/protocol'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { removeLater } from '../content'
import { log } from './log'
import { workspaceOf } from './workspace'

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

/**
 * The call its agent made for the workspace itself, of the workspace that shows this page: one
 * that is not the page's own. It is what the workspace's card says, and is told to whoever opens
 * the page as itself, where the workspace's seat is not there to say it. None where the workspace
 * is archived or its machine was removed, as the workspace says none then.
 */
export async function callOver(ctx: QueryCtx, page: Doc<'artifacts'>, machine: Doc<'machines'> | null): Promise<AttentionCall | null> {
  if (!machine || machine.revoked || !page.session) return null
  const ws = await workspaceOf(ctx, machine._id, page.session.harness, page.session.id)
  if (!ws || ws.held || ws.archivedAt !== undefined || ws.face !== page._id) return null
  const c = await openCall(ctx, ws.page)
  return c ? callSaid(c) : null
}

/** Puts away the notification that told of a call, where it is still in a tray. */
async function untell(ctx: MutationCtx, c: Doc<'calls'>): Promise<void> {
  const n = c.notificationId ? await ctx.db.get(c.notificationId) : null
  if (n && !n.dismissedAt) await ctx.db.patch(n._id, { dismissedAt: Date.now() })
}

/**
 * A call goes: answered, put away by the person unanswered, taken back, replaced by another, stopped, seen where it was its sentence
 * alone, never opened because its small page did not arrive, put away with its workspace when the
 * person archives it, or gone with its machine when the person removes that. Its record goes, the
 * notification that told of it is put away, and its small page's bytes are removed by the
 * content service, a second time later where a grant to upload them may still be good.
 */
export async function endCall(
  ctx: MutationCtx,
  c: Doc<'calls'>,
  why: 'answered' | 'away' | 'off' | 'replaced' | 'stopped' | 'seen' | 'handed' | 'unsent' | 'archived' | 'removed',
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

/**
 * The records whose call the person may have put away that a click on `page` is told of: the
 * page's own, and the other of a workspace's two, its own record and the page it shows, since
 * what is typed to a workspace and what is done on its page reach the one conversation.
 */
async function awayWith(ctx: QueryCtx, page: Doc<'artifacts'>): Promise<Doc<'artifacts'>[]> {
  const ws =
    page.workspace !== undefined
      ? await ctx.db.get(page.workspace)
      : page.machineId && page.session
        ? await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id)
        : null
  const other = ws ? (ws.page === page._id ? ws.face : ws.face === page._id ? ws.page : undefined) : undefined
  const also = other ? await ctx.db.get(other) : null
  return [page, ...(also ? [also] : [])]
}

/**
 * The call the person put away unanswered that a click on `page` is the first word after, for its
 * agent to be told it with the click, in its agent's sentence: the last one put away, where there
 * is one. It is let go of as it is told, so that it is told with this click alone.
 */
export async function takeAway(ctx: MutationCtx, page: Doc<'artifacts'>): Promise<{ sentence: string } | null> {
  const put = (await awayWith(ctx, page)).filter((p) => p.callAway !== undefined)
  if (!put.length) return null
  for (const p of put) await ctx.db.patch(p._id, { callAway: undefined })
  const last = put.sort((a, b) => b.callAway!.at - a.callAway!.at)[0]!
  return { sentence: last.callAway!.sentence }
}
