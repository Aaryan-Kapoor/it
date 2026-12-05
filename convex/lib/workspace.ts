// What the workspaces share with the rest of the backend, kept apart from workspaces.ts so that
// delivery, the pages, the machines and the displays can know a workspace without importing the
// workspaces' own functions, which import theirs.
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { stillPaired } from './aim'
import { log } from './log'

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

/**
 * A page a workspace's conversation opened is the one the workspace shows from then on. Where the
 * person chose a screen for the workspace to appear on (`showOn`), that screen is asked to show
 * it now, once, and the choice is let go of whatever came of it: `shownOn` are the displays the
 * opening itself brought the page up on, which are not asked twice.
 */
export async function opened(ctx: MutationCtx, page: Doc<'artifacts'>, shownOn: Id<'displays'>[] = []) {
  if (!page.machineId || !page.session || page.workspace !== undefined) return
  const ws = await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id)
  if (!ws) return
  if (ws.face !== page._id || ws.showOn !== undefined) await ctx.db.patch(ws._id, { face: page._id, showOn: undefined, updatedAt: Date.now() })
  if (ws.showOn === undefined) return
  const d = await ctx.db.get(ws.showOn)
  // Put away since, the person no longer looks for it anywhere; and a screen that showed it already is not asked again
  const came =
    !d || d.userId !== ws.userId ? 'gone' : ws.archivedAt !== undefined ? 'archived' : shownOn.includes(d._id) ? 'shown' : await showOnDisplay(ctx, d, page)
  log('workspace.shown_on', { workspaceId: ws._id, displayId: ws.showOn, came })
}

/**
 * Asks one display of the person's to bring a page up, as the owner's browser does with
 * `displays.showOn`, and says what came of it: `shown`; `notPaired` where the display's browser's
 * pairing has ended, which shows nothing until it is paired again; or `locked` where it is
 * locked to another page, which only the person at it changes.
 */
export async function showOnDisplay(ctx: MutationCtx, d: Doc<'displays'>, page: Doc<'artifacts'>): Promise<'shown' | 'notPaired' | 'locked'> {
  if (!(await stillPaired(ctx, d))) return 'notPaired'
  if (d.lockedTo && d.lockedTo.artifactId !== page._id) return 'locked'
  // The time of a showing never goes back, so that the display takes it for a new one (`displays.show`)
  await ctx.db.patch(d._id, { showing: { artifactId: page._id, at: Math.max(Date.now(), (d.showing?.at ?? 0) + 1) } })
  return 'shown'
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
