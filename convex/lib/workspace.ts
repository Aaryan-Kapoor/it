// What the workspaces share with the rest of the backend, kept apart from workspaces.ts so that
// delivery, the pages, the machines and the displays can know a workspace without importing the
// workspaces' own functions, which import theirs.
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

/**
 * The conversation a workspace's own record is addressed to before It knows which conversation
 * the workspace runs in: no agent app's, so that no route by which a click reaches an app, and no
 * conversation that asks for what waits for it, comes to what waits there. What is typed to the
 * workspace meanwhile waits under it, and goes to the workspace's conversation once it is bound.
 */
export const UNBOUND = 'it:unbound'

/** The slug of a workspace's own record: its id after a dot, which no page may have (`isSlug`). */
export const pageSlugOf = (key: string): string => `.${key}`

/** The workspace's id, from its own record. */
export const keyOfPage = (page: Doc<'artifacts'>): string | null => (page.workspace !== undefined && page.slug.startsWith('.') ? page.slug.slice(1) : null)

/** The workspace a conversation on a machine is bound to, where it is one's. */
export async function workspaceOf(ctx: QueryCtx, machineId: Id<'machines'>, harness: string, conversation: string): Promise<Doc<'workspaces'> | null> {
  return ctx.db
    .query('workspaces')
    .withIndex('by_conversation', (q) => q.eq('machineId', machineId).eq('harness', harness).eq('conversation', conversation))
    .first()
}

/**
 * A conversation that a workspace runs in carries on as another, on the same machine or another
 * (`artifacts.carryOn`, `machines.inherit`): the workspace goes with its own record.
 */
export async function followPage(ctx: MutationCtx, page: Doc<'artifacts'>, to: { machineId?: Id<'machines'>; session?: { harness: string; id: string } }) {
  if (page.workspace === undefined) return
  const ws = await ctx.db.get(page.workspace)
  if (!ws) return
  await ctx.db.patch(ws._id, {
    ...(to.machineId ? { machineId: to.machineId } : {}),
    ...(to.session && to.session.harness !== UNBOUND ? { harness: to.session.harness, conversation: to.session.id } : {}),
  })
}

/** A page a workspace's conversation opened is the one the workspace shows from then on. */
export async function opened(ctx: MutationCtx, page: Doc<'artifacts'>) {
  if (!page.machineId || !page.session || page.workspace !== undefined) return
  const ws = await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id)
  if (ws && ws.face !== page._id) await ctx.db.patch(ws._id, { face: page._id, updatedAt: Date.now() })
}

/** The workspace a page belongs to, by its conversation, as `artifacts.list` and `artifacts.get` say it. */
export async function workspaceOfPage(ctx: QueryCtx, page: Doc<'artifacts'>): Promise<string | null> {
  if (!page.machineId || !page.session) return null
  return (await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id))?.key ?? null
}

/** A workspace of the person's by its id, whatever it stands at, or nothing. */
export async function workspaceByKey(ctx: QueryCtx, userId: Id<'users'>, key: string): Promise<Doc<'workspaces'> | null> {
  return ctx.db
    .query('workspaces')
    .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', key))
    .unique()
}
