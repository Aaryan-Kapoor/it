// What the workspaces share with the rest of the backend, kept apart from workspaces.ts so that
// delivery, the pages, the machines and the displays can know a workspace without importing the
// workspaces' own functions, which import theirs.
import { LIMITS, QUOTA } from '@it/protocol'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { stillPaired } from './aim'
import { within } from './limits'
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

/** The page a workspace shows, where its conversation has opened one and still has it. */
export async function faceOf(ctx: QueryCtx, ws: Doc<'workspaces'>): Promise<Doc<'artifacts'> | null> {
  const face = ws.face ? await ctx.db.get(ws.face) : null
  if (!face || face.currentVersion === undefined || face.machineId !== ws.machineId) return null
  return face.session?.harness === ws.harness && face.session.id === ws.conversation ? face : null
}

/** The workspace that shows a page, and has a card on Pages by which it goes: none that is archived, or whose start waits for its files. */
export async function shownOver(ctx: QueryCtx, page: Doc<'artifacts'>): Promise<Doc<'workspaces'> | null> {
  if (!page.machineId || !page.session) return null
  const ws = await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id)
  return ws && !ws.held && ws.archivedAt === undefined && ws.face === page._id ? ws : null
}

/** The workspace a conversation on a machine is bound to, where it is one's. */
export async function workspaceOf(ctx: QueryCtx, machineId: Id<'machines'>, harness: string, conversation: string): Promise<Doc<'workspaces'> | null> {
  return ctx.db
    .query('workspaces')
    .withIndex('by_conversation', (q) => q.eq('machineId', machineId).eq('harness', harness).eq('conversation', conversation))
    .first()
}

/**
 * Whether a click is the person's own, for a workspace: done where the site saw a sign that
 * someone had just used the page (`attended`), and not words a paired screen typed above a page
 * (`screenTyped`), which only the owner's browsers may put to a workspace's agent as the person's.
 */
export const byPerson = (x: { attended?: boolean; screenTyped?: boolean }): boolean => x.attended === true && x.screenTyped !== true

/**
 * The workspace a click is offered to its machine under (an action's `workspaceId`), beside the
 * conversation it is addressed to, where the click is the person's own (`byPerson`): the one whose
 * own record it is on, for a start, for what is typed to a workspace and for an answer to its own
 * call; and, for a click on a page of a workspace's conversation, an answer to that page's call
 * among them, that workspace. Such a click reopens the workspace's conversation as what is typed
 * to it does, whether or not Auto-wake is on. A start and what is typed are always the person's,
 * since only the owner's own browsers record them. What a page or the small page of a call sent
 * with no sign of anyone at it, and what a screen typed above a page before the page's
 * conversation was a workspace's, are offered under none, and wait as they do on any page, for
 * Auto-wake and its limits.
 */
export async function offeredUnder(ctx: QueryCtx, page: Doc<'artifacts'> | null, person: boolean): Promise<Id<'workspaces'> | undefined> {
  if (!page || !person) return undefined
  if (page.workspace !== undefined) return page.workspace
  if (!page.machineId || !page.session) return undefined
  return (await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id))?._id
}

/**
 * A conversation that a workspace runs in carries on as another, on the same machine or another
 * (`artifacts.carryOn`, `machines.inherit`): the workspace goes with its own record.
 */
export async function followPage(ctx: MutationCtx, page: Doc<'artifacts'>, to: { machineId?: Id<'machines'>; session?: { harness: string; id: string } }) {
  if (page.workspace === undefined) return
  const ws = await ctx.db.get(page.workspace)
  if (!ws) return
  // Never onto a conversation that another workspace runs in, as binding refuses it (`carryOn`
  // refuses it before anything moves): the workspace stays where it was
  const machineId = to.machineId ?? ws.machineId
  const harness = to.session && to.session.harness !== UNBOUND ? to.session.harness : ws.harness
  const conversation = to.session && to.session.harness !== UNBOUND ? to.session.id : ws.conversation
  if (conversation !== undefined) {
    const other = await workspaceOf(ctx, machineId, harness, conversation)
    if (other && other._id !== ws._id) {
      log('workspace.follow_refused', { workspaceId: ws._id, machineId, reason: 'taken' }, 'warn')
      return
    }
  }
  await ctx.db.patch(ws._id, {
    ...(to.machineId ? { machineId: to.machineId } : {}),
    ...(to.session && to.session.harness !== UNBOUND ? { harness: to.session.harness, conversation: to.session.id } : {}),
  })
}

/**
 * A conversation opened one of its pages: the page notes when, and where the conversation is a
 * workspace's, it is the one the workspace shows from then on (`showFace`). `shownOn` are the
 * displays the opening itself brought the page up on. A conversation that It learns only later is
 * a workspace's, as a thread of T3 Code that is bound after its first page, has the page it opened
 * last taken as the face when it is bound (`faceOnBinding`).
 */
export async function opened(ctx: MutationCtx, page: Doc<'artifacts'>, shownOn: Id<'displays'>[] = []) {
  if (!page.machineId || !page.session || page.workspace !== undefined) return
  // Never earlier than an opening noted before, so that the last opened is the last noted
  await ctx.db.patch(page._id, { openedAt: Math.max(Date.now(), (page.openedAt ?? 0) + 1) })
  const ws = await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id)
  if (ws) await showFace(ctx, ws, page, shownOn)
}

/**
 * A page of its conversation is the one a workspace shows from then on. Where the person chose a
 * screen for the workspace to appear on (`showOn`), that screen is asked to show it now, once, and
 * the choice is let go of whatever came of it: `shownOn` are the displays that show the page
 * already, which are not asked twice.
 */
async function showFace(ctx: MutationCtx, ws: Doc<'workspaces'>, page: Doc<'artifacts'>, shownOn: Id<'displays'>[]) {
  if (ws.face !== page._id || ws.showOn !== undefined) await ctx.db.patch(ws._id, { face: page._id, showOn: undefined, updatedAt: Date.now() })
  if (ws.showOn === undefined) return
  const d = await ctx.db.get(ws.showOn)
  // Put away since, the person no longer looks for it anywhere; and a screen that showed it already is not asked again
  const came =
    !d || d.userId !== ws.userId ? 'gone' : ws.archivedAt !== undefined ? 'archived' : shownOn.includes(d._id) ? 'shown' : await showOnDisplay(ctx, d, page)
  log('workspace.shown_on', { workspaceId: ws._id, displayId: ws.showOn, came })
}

/**
 * A workspace was just bound to its conversation, which may have opened pages before It knew it
 * was the workspace's. The one of them it opened last is taken as the face, as if it had been
 * opened after the binding, and a screen the person chose for the workspace is asked to show it
 * once; a screen that shows that page already is not asked again. With none opened, nothing
 * changes, and the first page the conversation opens from now on is the face.
 */
export async function faceOnBinding(ctx: MutationCtx, ws: Doc<'workspaces'>) {
  if (ws.conversation === undefined) return
  const pages = await ctx.db
    .query('artifacts')
    .withIndex('by_user_conversation', (q) => q.eq('userId', ws.userId).eq('session.harness', ws.harness).eq('session.id', ws.conversation))
    .take(QUOTA.artifacts)
  let last: Doc<'artifacts'> | null = null
  for (const p of pages)
    if (p.machineId === ws.machineId && p.workspace === undefined && p.currentVersion !== undefined && p.openedAt !== undefined)
      if (!last || p.openedAt > (last.openedAt ?? 0)) last = p
  if (!last) return
  const d = ws.showOn !== undefined ? await ctx.db.get(ws.showOn) : null
  await showFace(ctx, ws, last, d && d.showing?.artifactId === last._id ? [d._id] : [])
}

/**
 * A page is being removed. Where it is the page a workspace shows, the workspace shows the page
 * its conversation opened last of those it still has, as when it was bound, or none where it has
 * none left: the workspace does not go back to its words while one of its pages is there.
 */
export async function faceGoes(ctx: MutationCtx, page: Doc<'artifacts'>) {
  if (!page.machineId || !page.session || page.workspace !== undefined) return
  const ws = await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id)
  if (!ws || ws.face !== page._id || ws.conversation === undefined) return
  const pages = await ctx.db
    .query('artifacts')
    .withIndex('by_user_conversation', (q) => q.eq('userId', ws.userId).eq('session.harness', ws.harness).eq('session.id', ws.conversation))
    .take(QUOTA.artifacts)
  let last: Doc<'artifacts'> | null = null
  for (const p of pages)
    if (p._id !== page._id && p.machineId === ws.machineId && p.workspace === undefined && p.currentVersion !== undefined && p.openedAt !== undefined)
      if (!last || p.openedAt > (last.openedAt ?? 0)) last = p
  await ctx.db.patch(ws._id, { face: last?._id })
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
  await ctx.db.patch(d._id, askedOnto(d, page))
  return 'shown'
}

/**
 * What a display keeps of a page that is asked onto it, by an agent or by the person. The time of
 * a showing is what a display goes by to tell a new asking from one it has seen, and so it never
 * goes back: a clock that was set back would otherwise have every display ignore what it is asked
 * to show until the clock had caught up again. That the lock it had ended with its page is said no
 * more from then on: on a wall nobody puts that away, and it would lie over every page after it.
 */
export const askedOnto = (d: Doc<'displays'>, page: Doc<'artifacts'>) => ({
  showing: { artifactId: page._id, at: Math.max(Date.now(), (d.showing?.at ?? 0) + 1) },
  lockEnded: undefined,
})

/** The workspace a page belongs to, by its conversation, as `artifacts.list` and `artifacts.get` say it. */
export async function workspaceOfPage(ctx: QueryCtx, page: Doc<'artifacts'>): Promise<string | null> {
  if (!page.machineId || !page.session) return null
  return (await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id))?.key ?? null
}

/** What a page goes by on the site: the page a workspace shows by the workspace's own name, as its card has it, and any other by its title. */
export async function nameOfPage(ctx: QueryCtx, page: Doc<'artifacts'>): Promise<string> {
  if (!page.machineId || !page.session) return page.title
  const ws = await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id)
  return ws?.face === page._id ? ws.title : page.title
}

/** A workspace of the person's by its id, whatever it stands at, or nothing. */
export async function workspaceByKey(ctx: QueryCtx, userId: Id<'users'>, key: string): Promise<Doc<'workspaces'> | null> {
  return ctx.db
    .query('workspaces')
    .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', key))
    .unique()
}

/** The one record of what changes as a workspace's agent works: its latest words, what it is doing, and how many messages are kept. */
export async function nowOf(ctx: QueryCtx, workspaceId: Id<'workspaces'>): Promise<Doc<'workspaceNow'> | null> {
  return ctx.db
    .query('workspaceNow')
    .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
    .unique()
}
/** Writes what changes as a workspace's agent works onto its one record of that, making the record where it has none yet. */
export async function setNow(ctx: MutationCtx, ws: Doc<'workspaces'>, now: Doc<'workspaceNow'> | null, fields: Partial<Doc<'workspaceNow'>>): Promise<void> {
  if (now) await ctx.db.patch(now._id, fields)
  else await ctx.db.insert('workspaceNow', { userId: ws.userId, workspaceId: ws._id, ...fields })
}

/** Notes one of a workspace's messages, and lets go of the oldest past what is kept. */
export async function addMessage(
  ctx: MutationCtx,
  ws: Doc<'workspaces'>,
  who: 'person' | 'agent',
  text: string,
  actionId?: Id<'actions'>,
  answers?: Doc<'workspaceMessages'>['answers'],
  files?: Doc<'attachments'>['files'],
) {
  const at = Date.now()
  await ctx.db.insert('workspaceMessages', {
    userId: ws.userId,
    workspaceId: ws._id,
    who,
    text,
    at,
    ...(actionId ? { actionId } : {}),
    ...(answers ? { answers } : {}),
    ...(files?.length ? { files: files.map((f) => ({ name: f.name, type: f.type, size: f.size })) } : {}),
  })
  const now = await nowOf(ctx, ws._id)
  const count = (now?.messages ?? 0) + 1
  const over = Math.max(0, count - LIMITS.workspaceMessages)
  if (over) {
    const oldest = await ctx.db
      .query('workspaceMessages')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', ws._id))
      .take(over)
    for (const m of oldest) await ctx.db.delete(m._id)
  }
  await setNow(ctx, ws, now, { messages: count - over, ...(who === 'person' ? { heardAt: at } : {}) })
}

/**
 * What a workspace's agent has to tell the person, whichever way it says it: with no page named
 * (`workspaces.say`), or above the page the workspace shows (`artifacts.say`). The workspace shows
 * it as its agent's latest words and keeps it among its messages, unless it is not `kept`. Empty
 * words take the latest away and keep nothing.
 */
export async function saidIn(ctx: MutationCtx, ws: Doc<'workspaces'>, words: string, at: number, kept = true): Promise<void> {
  const now = await nowOf(ctx, ws._id)
  await setNow(ctx, ws, now, { said: words ? { text: words, at } : undefined, ...(words && now?.firstHeardAt === undefined ? { firstHeardAt: at } : {}) })
  if (words && kept) await addMessage(ctx, ws, 'agent', words)
}

/**
 * Its agent said something above a page, in place of `before`. Where that page is the one its
 * workspace shows, the page's address leads the person to the workspace, which has no line above
 * the page, so the words are said there too. A machine speaks only for a workspace begun on it
 * (`spokenFor`): what another says stays above the page. Taken away, the words are the workspace's
 * latest no longer, where it has said nothing since. A page may be told far more lines a minute
 * than a conversation is kept of: one past that is shown as the latest all the same, and is only
 * not kept among the messages.
 */
export async function saidOverFace(ctx: MutationCtx, page: Doc<'artifacts'>, by: Id<'machines'>, words: string, at: number): Promise<void> {
  if (page.machineId !== by || !page.session || page.workspace !== undefined) return
  const ws = await workspaceOf(ctx, by, page.session.harness, page.session.id)
  if (!ws || ws.face !== page._id) return
  if (!words && (page.said === undefined || (await nowOf(ctx, ws._id))?.said?.at !== page.said.at)) return
  await saidIn(ctx, ws, words, at, await within(ctx, 'workspaceSay', ws._id))
}
