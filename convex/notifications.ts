// A notification is the agent speaking to the person outside any one page. It is stored, so it
// survives a reload; it shows as a toast and in a tray; and when the display it is meant for
// does not have the site open, it goes out as a web push (push.ts).
import { LIMITS, MESSAGE, QUOTA, START, waitsForPerson } from '@it/protocol'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { type MutationCtx, mutation, type QueryCtx, query } from './_generated/server'
import { madeAt, record } from './actions'
import { aim, nameOf, targetOf } from './lib/aim'
import { artifactBySlug, type Browser, displayByKey, findDisplay, requireBrowser, requireMachine } from './lib/authz'
import { MOST_OPEN, openCall } from './lib/calls'
import { counted } from './lib/counted'
import { fail } from './lib/errors'
import { rateLimit } from './lib/limits'
import { keyOfPage, workspaceByKey, workspaceOf } from './lib/workspace'
import { button } from './schema'
import { revisionNow } from './state'

const LATE_PUSH_MS = 180_000
/** How many notifications a display's tray holds. */
const TRAY = 60

export const send = mutation({
  args: {
    text: v.string(),
    slug: v.optional(v.string()),
    display: v.optional(v.string()),
    displayId: v.optional(v.string()),
    everywhere: v.optional(v.boolean()),
    sticky: v.optional(v.boolean()),
    buttons: v.optional(v.array(button)),
  },
  handler: async (ctx, { text, slug, display, displayId: byId, everywhere, sticky, buttons }) => {
    const { user } = await requireMachine(ctx)
    const target = targetOf({ display, displayId: byId, everywhere })
    await rateLimit(ctx, 'notify', user._id)
    const clean = text.trim()
    if (!clean || clean.length > LIMITS.notificationText) fail('invalid', `A notification is 1 to ${LIMITS.notificationText} characters.`)
    const artifact = slug ? ((await artifactBySlug(ctx, user._id, slug)) ?? fail('not_found', 'No such page.')) : null
    if (buttons?.length) {
      // A button's press comes back as a click on a page, so it needs a page to belong to
      if (!artifact) fail('invalid', 'Buttons need a page for the answer to come back on. Pass its id.')
      if (buttons.length > LIMITS.notificationButtons) fail('limit', `At most ${LIMITS.notificationButtons} buttons.`)
      for (const b of buttons) {
        if (!b.label.trim() || b.label.length > 40 || !/^[A-Za-z0-9_.:-]{1,64}$/.test(b.action))
          fail('invalid', 'A button is a short label and an action name.')
        // Pressing a button records an action of its name, and this name is kept for what a
        // person types above a page: a press would be refused, with the button still offered
        if (b.action === MESSAGE) fail('invalid', `A button may not send an action named ${MESSAGE}, which is what a person types above a page.`)
        // Nor the name a workspace's start goes under, which a press would be refused as well
        if (b.action === START) fail('invalid', `A button may not send an action named ${b.action}, which only It's site records.`)
      }
    }
    // To the display named, by its name or its id, to every display agents may use, or else to
    // the one display the person is most likely using, as a page is shown. Where nothing is open,
    // that is first of all a display that takes notifications, which is how one reaches a closed display
    const aimed = await aim(ctx, user._id, target, { pushed: true })
    // Two displays that came to share a name under an earlier It cannot be told apart by it, and
    // neither is sent it: each has an id of its own. Said without the name, which is the person's
    if ('name' in target && aimed.asked.length > 1)
      fail('conflict', 'More than one display has that name. Send it to one of them by its id, with --on-id; `it displays` lists the ids.', {
        sharedName: true,
      })
    // A display named that cannot take it is sent nothing, and the refusal says why: its pairing
    // ended, or agents may not use it
    if (aimed.to.length === 0 && ('id' in target || 'name' in target))
      fail('forbidden', 'That display takes nothing from agents now.', { notSent: aimed.notShown[0]?.reason ?? 'not_paired' })
    // Where none can take it, nothing is sent either: kept, it would reach the very displays that
    // were left out as soon as one was paired again or opened to agents
    if (aimed.to.length === 0) fail('forbidden', 'No display can take this notification now.', { notSent: 'nowhere' })
    // Sent to every display, it is for the displays that can take it now, and for no display
    // paired later
    const every = 'everywhere' in target
    const displayId: Id<'displays'> | undefined = every ? undefined : aimed.to[0]!._id
    const createdAt = Date.now()
    const id = await ctx.db.insert('notifications', {
      userId: user._id,
      text: clean,
      artifactId: artifact?._id,
      displayId,
      ...(every ? { to: aimed.to.map((d) => d._id), listed: true } : {}),
      sticky: sticky ?? false,
      buttons: buttons?.length ? buttons : undefined,
      // What the page shows now is what a button of this is about, however much later it is pressed
      ...(artifact && buttons?.length
        ? { contentVersion: artifact.currentVersion ?? 0, stateRevision: await revisionNow(ctx, artifact._id), title: artifact.title }
        : {}),
      createdAt,
    })
    // Sent to every display, a row in each of their trays: a tray reads its own rows, however
    // many went to other displays meanwhile. What is sent to one display is read by its own index
    if (every)
      for (const d of aimed.to)
        await ctx.db.insert('recipients', { userId: user._id, notificationId: id, displayId: d._id, artifactId: artifact?._id, createdAt })
    // Pushed now to displays that are closed. A display that was open a moment ago may have just
    // been closed, so a second look a few minutes on pushes to it if nobody has seen this yet.
    await ctx.scheduler.runAfter(0, internal.push.deliver, { notificationId: id })
    await ctx.scheduler.runAfter(LATE_PUSH_MS, internal.push.deliver, { notificationId: id })
    return {
      id,
      displays: aimed.to.map(nameOf),
      displayIds: aimed.to.map((d) => d._id),
      notShown: aimed.notShown,
      ...(aimed.chosen ? { chosen: aimed.chosen } : {}),
    }
  },
})

/**
 * Whether a notification belongs to a display: one sent to it, or one sent to every display that
 * it was among when that was sent. A display that agents may not use is shown none of what went
 * to every display. An earlier It kept no list of who a notification to every display went to:
 * such a one is for each display that was there when it was sent.
 */
export function isFor(n: Doc<'notifications'>, d: Doc<'displays'>): boolean {
  if (n.displayId) return n.displayId === d._id
  if (d.agentsOff) return false
  return n.to ? n.to.includes(d._id) : d.createdAt <= n.createdAt
}

/**
 * The newest of what went to every display that is for this one, up to a tray's worth, which is
 * read by this display's own rows in `recipients` and by nothing that went to other displays. A
 * display closed to agents is shown none of it, and reads none.
 *
 * What an earlier It sent to every display has no rows. It was for every display that was there
 * when it was sent, so every one of it since this display was registered is for this display, and
 * the newest tray's worth of it is read by itself (`by_user_unlisted`), passing over nothing.
 * There is no more of it from now on, and it goes when a month has passed.
 */
async function broadcastsFor(ctx: QueryCtx, userId: Id<'users'>, display: Doc<'displays'>): Promise<{ n: Doc<'notifications'>; seen: boolean }[]> {
  if (display.agentsOff) return []
  const rows = await ctx.db
    .query('recipients')
    .withIndex('by_display_time', (q) => q.eq('displayId', display._id).eq('dismissedAt', undefined))
    .order('desc')
    .take(TRAY)
  const out: { n: Doc<'notifications'>; seen: boolean }[] = []
  for (const r of rows) {
    const n = await ctx.db.get(r.notificationId)
    // Seen by the person, or on this screen alone
    if (n && n.userId === userId && !n.dismissedAt && isFor(n, display)) out.push({ n, seen: n.seenAt !== undefined || r.seenAt !== undefined })
  }
  const earlier = await ctx.db
    .query('notifications')
    .withIndex('by_user_unlisted', (q) =>
      q.eq('userId', userId).eq('displayId', undefined).eq('listed', undefined).eq('dismissedAt', undefined).gte('createdAt', display.createdAt),
    )
    .order('desc')
    .take(TRAY)
  for (const n of earlier) if (isFor(n, display)) out.push({ n, seen: n.seenAt !== undefined })
  return out
}

/**
 * The workspace a notification is opened in, or null where its page is opened as itself, or where it
 * has none and tells of no call. A notification leads where what it speaks of is shown: to the
 * workspace that shows its page now, and to the workspace whose own call it told of (`call`), which
 * the workspace shows whichever page it shows, and before it has any. A page its workspace has moved
 * on from is opened as itself, as the call of such a page is (`attention.open`).
 */
async function shownIn(ctx: QueryCtx, n: Doc<'notifications'>, page: Doc<'artifacts'> | null, call: CallShown | null): Promise<Doc<'workspaces'> | null> {
  if (!page) return call?.workspace ? workspaceByKey(ctx, n.userId, call.workspace) : null
  if (!page.machineId || !page.session) return null
  const ws = await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id)
  if (!ws || ws.held) return null
  return ws.face === page._id || (await openCall(ctx, ws.page))?.notificationId === n._id ? ws : null
}

/** Where a notification is opened, as its workspace's key where one shows what it speaks of, and what it is from: the name of the card of that workspace, or else of its page. None for one about no page, which says neither. */
async function from(
  ctx: QueryCtx,
  n: Doc<'notifications'>,
  page: Doc<'artifacts'> | null,
  call: CallShown | null,
): Promise<{ workspace: string | null; name: string | null }> {
  const ws = await shownIn(ctx, n, page, call)
  return { workspace: ws?.key ?? null, name: ws?.title ?? page?.title ?? null }
}

/** Where one notification is opened and what it is from, as a push says them. */
export async function fromFor(
  ctx: QueryCtx,
  n: Doc<'notifications'>,
  page: Doc<'artifacts'> | null,
): Promise<{ workspace: string | null; name: string | null }> {
  // The call it told of is looked for only where nothing else says where it leads
  const call = page ? null : ((await callsTold(ctx, n.userId, [n], () => false)).get(n._id) ?? null)
  return from(ctx, n, page, call)
}

/** Where the call a notification told of is shown: the page that has it under its bar, and the workspace whose seat shows it. */
export interface CallShown {
  slug: string | null
  workspace: string | null
}

/**
 * Where the calls that are open and that these notifications told of are shown, by the
 * notification, so that the site does not tell the person again of one that is in front of them. A
 * workspace's own call is shown by the workspace, and under the bar of the page the workspace
 * shows where this browser opens that page as itself (`opensItself`). A page's is under the page's
 * own bar, and in the seat of the workspace that shows the page, where that has no call of its own,
 * which it shows first.
 */
async function callsTold(
  ctx: QueryCtx,
  userId: Id<'users'>,
  told: Doc<'notifications'>[],
  opensItself: (page: Id<'artifacts'>) => boolean,
): Promise<Map<Id<'notifications'>, CallShown>> {
  const out = new Map<Id<'notifications'>, CallShown>()
  if (!told.length) return out
  const ids = new Set(told.map((n) => n._id))
  const calls = await ctx.db
    .query('calls')
    .withIndex('by_user_open', (q) => q.eq('userId', userId).eq('open', true))
    .take(MOST_OPEN)
  for (const c of calls) {
    if (!c.notificationId || !ids.has(c.notificationId)) continue
    const page = await ctx.db.get(c.artifactId)
    if (!page) continue
    if (page.workspace !== undefined) {
      const face = (await ctx.db.get(page.workspace))?.face
      const itself = face && opensItself(face) ? await ctx.db.get(face) : null
      out.set(c.notificationId, { slug: itself?.slug ?? null, workspace: keyOfPage(page) })
      continue
    }
    const ws = page.machineId && page.session ? await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id) : null
    const inSeat = ws !== null && !ws.held && ws.face === page._id && (await openCall(ctx, ws.page)) === null
    out.set(c.notificationId, { slug: page.slug, workspace: inSeat ? ws.key : null })
  }
  return out
}

/** The tray: what this display should show, newest first. */
export const list = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const c = await requireBrowser(ctx)
    const { user } = c
    const display = await findDisplay(ctx, c, key)
    // Read by who it is for, so that what is addressed to another display, or was dismissed,
    // never stands in front of what belongs here: the newest for this display, the newest of
    // what went to every display that this one was among, and then the newest of the two together.
    const forThis = display
      ? await ctx.db
          .query('notifications')
          .withIndex('by_user_target', (q) => q.eq('userId', user._id).eq('displayId', display._id).eq('dismissedAt', undefined))
          .order('desc')
          .take(TRAY)
      : []
    const recent = [...(display ? await broadcastsFor(ctx, user._id, display) : []), ...forThis.map((n) => ({ n, seen: n.seenAt !== undefined }))].sort(
      (a, b) => b.n.createdAt - a.n.createdAt,
    )
    const pages = new Map<string, Doc<'artifacts'> | null>()
    const calls = await callsTold(
      ctx,
      user._id,
      recent.map((r) => r.n),
      // As a screen opens every page, and a display the page it is locked to
      (page) => c.session.role !== 'owner' || display?.lockedTo?.artifactId === page,
    )
    const out = []
    for (const { n, seen } of recent) {
      if (out.length >= TRAY) break
      if (display && !isFor(n, display)) continue
      if (!display && n.displayId === undefined) continue
      if (n.artifactId && !pages.has(n.artifactId)) pages.set(n.artifactId, await ctx.db.get(n.artifactId))
      const page = n.artifactId ? (pages.get(n.artifactId) ?? null) : null
      // What was sent about a page that has since been deleted is shown no more. Deleting the
      // page puts away its notices in bounded steps. Until those finish, none offers a
      // button that can answer nothing.
      if (n.artifactId && page === null) continue
      // Where the call it told of is shown, for one that told of a call: such a call is still open, since what told of it goes with it
      const call = calls.get(n._id) ?? null
      out.push({
        id: n._id,
        text: n.text,
        slug: page?.slug ?? null,
        // Where it is opened, which is the workspace that shows what it speaks of, or else its page; and what it is from, by the name its card has
        ...(await from(ctx, n, page, call)),
        call,
        sticky: n.sticky,
        buttons: n.buttons ?? [],
        at: n.createdAt,
        seen,
        answer: n.answer ?? null,
      })
    }
    return out
  },
})

/** The notifications among `ids` that are this person's and belong in this display's tray, and the display. */
async function shownOn(ctx: MutationCtx, c: Browser, key: string, ids: Id<'notifications'>[]) {
  const display = await displayByKey(ctx, c, key)
  const shown = []
  for (const id of ids.slice(0, 100)) {
    const n = await ctx.db.get(id)
    if (n && n.userId === c.user._id && isFor(n, display)) shown.push(n)
  }
  return { display, shown }
}

/** The rows of a notification that was sent to every display, one for each of them. None for one sent to a single display, or by an earlier It. */
export async function rowsOf(ctx: QueryCtx, n: Doc<'notifications'>): Promise<Doc<'recipients'>[]> {
  if (!n.listed) return []
  return ctx.db
    .query('recipients')
    .withIndex('by_notification', (q) => q.eq('notificationId', n._id))
    .take(QUOTA.displays)
}
/**
 * The row that says what a screen did with a notification sent to every display, where that is
 * said of the screen alone. A screen may be in a guest's hands, or on a wall: what is seen or put
 * away there has not been seen by the person whose It this is, and stays new for them. What they
 * do in a browser of their own is done for every display.
 */
const rowOfScreen = (c: Browser, display: Doc<'displays'>, rows: Doc<'recipients'>[]): Doc<'recipients'> | undefined =>
  c.session.role === 'owner' ? undefined : rows.find((r) => r.displayId === display._id)

/**
 * The person opened the tray on this display, which is `opened`, or put one away that was over its
 * screen. Only what was actually shown is marked: `ids` says what that was. Opening the tray is no
 * answer to one that waits for the person: it is new, here and on the other displays, until it is
 * answered or put away. A site from before `opened` says it of neither, and both are then as one put away.
 */
export const seen = mutation({
  args: { key: v.string(), ids: v.array(v.id('notifications')), opened: v.optional(v.boolean()) },
  handler: async (ctx, { key, ids, opened }) => {
    const c = await requireBrowser(ctx)
    const { display, shown } = await shownOn(ctx, c, key, ids)
    for (const n of shown) {
      const as = opened && waitsForPerson(n) ? 'openedAt' : 'seenAt'
      if (n.seenAt || n[as]) continue
      const own = rowOfScreen(c, display, await rowsOf(ctx, n))
      if (!own) await ctx.db.patch(n._id, { [as]: Date.now() })
      else if (!own[as]) await ctx.db.patch(own._id, { [as]: Date.now() })
    }
    return null
  },
})

/** Dismisses notifications this display's tray is showing: one, or all of those it shows. */
export const dismiss = mutation({
  args: { key: v.string(), ids: v.array(v.id('notifications')) },
  handler: async (ctx, { key, ids }) => {
    const c = await requireBrowser(ctx)
    const { display, shown } = await shownOn(ctx, c, key, ids)
    if (ids.length === 1 && shown.length === 0) fail('not_found', 'No such notification.')
    for (const n of shown)
      if (!n.dismissedAt) {
        const at = Date.now()
        const rows = await rowsOf(ctx, n)
        const own = rowOfScreen(c, display, rows)
        // Put away from the screen's own tray, or, by the person, from every tray it is in
        for (const r of own ? [own] : rows) if (!r.dismissedAt) await ctx.db.patch(r._id, { dismissedAt: at })
        // It has ended once the last of the displays it went to has put it away
        if (own && rows.some((r) => r !== own && !r.dismissedAt)) continue
        await ctx.db.patch(n._id, { dismissedAt: at })
        // Counted where it was put away unanswered: one that was answered has been counted as that
        if (!n.answeredAt) await counted(ctx, 'notification.ended', { how: 'dismissed', pushed: (n.pushedTo?.length ?? 0) > 0 })
      }
    return null
  },
})

/** Pressing a notification's button records an ordinary click on its page: one inbox, one set of rules. */
export const answer = mutation({
  args: {
    id: v.id('notifications'),
    action: v.string(),
    displayKey: v.string(),
    expectedSession: v.optional(v.string()),
    /** When the person pressed it, by the backend's clock as the browser knew it, and how far out that can be (see `madeAt` in actions.ts). */
    madeAt: v.optional(v.number()),
    madeWithin: v.optional(v.number()),
  },
  handler: async (ctx, { id, action, displayKey, expectedSession, madeAt: said, madeWithin }) => {
    const c = await requireBrowser(ctx, expectedSession)
    const { user } = c
    const n = await ctx.db.get(id)
    if (!n || n.userId !== user._id) fail('not_found', 'No such notification.')
    const display = await displayByKey(ctx, c, displayKey)
    // Like the tray it is pressed in, a display answers what is for every display or for itself.
    // This comes before anything is said of the notification: one that is for another display
    // is, to this one, no notification, whatever has become of it.
    if (!isFor(n, display)) fail('not_found', 'No such notification.')
    // Answered before: with which answer, so that whoever gave another is told that theirs was not
    // sent. The same one again is a request that was sent twice, its first answer from here being lost
    if (n.answeredAt)
      return { actionId: null, stands: n.answer ? { action: n.answer, label: n.buttons?.find((b) => b.action === n.answer)?.label ?? n.answer } : null }
    if (expectedSession === undefined)
      fail('conflict', 'Reload It before answering this notification, so the request belongs to your current pairing.', { reload: true })
    // A notification has buttons only where it was sent about a page, and it then says which version and state of the page it was sent about
    if (!n.artifactId || n.contentVersion === undefined || n.stateRevision === undefined || !n.buttons?.some((b) => b.action === action))
      fail('invalid', 'That is not one of its buttons.')
    const artifact = await ctx.db.get(n.artifactId)
    if (!artifact) fail('not_found', 'The page this was about is gone.')
    const { actionId } = await record(ctx, artifact, {
      displayId: display._id,
      clientActionId: `notification:${String(id).replace(/[^A-Za-z0-9_.-]/g, '_')}`,
      name: action,
      payload: JSON.stringify({ notification: n.text }),
      attended: true,
      // The version and the state the notification was sent about, not the ones the page has reached since
      contentVersion: n.contentVersion,
      baseStateRevision: n.stateRevision,
      ...(n.title === undefined ? {} : { title: n.title }),
      madeAt: madeAt(c, said, madeWithin),
    })
    await ctx.db.patch(id, { answeredAt: Date.now(), answer: action, seenAt: n.seenAt ?? Date.now() })
    // Counted: that a notification was answered, from what kind of screen, and whether it had been pushed to a closed one
    await counted(ctx, 'notification.ended', { how: 'answered', pushed: (n.pushedTo?.length ?? 0) > 0 })
    await counted(ctx, 'answer.sent', { screen: display.screen ?? 'computer', from: 'notification' })
    return { actionId }
  },
})
