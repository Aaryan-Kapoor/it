import { FAULT, LIMITS, MESSAGE, PROTOCOL_VERSION, parseJson, QUOTA, RETENTION, START } from '@it/protocol'
import { ConvexError, type ObjectType, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, type MutationCtx, mutation, type QueryCtx, query } from './_generated/server'
import { ref, resolveArtifact } from './artifacts'
import { type Browser, findDisplay, ownArtifact, requireBrowser, requireCaller, requireOwner } from './lib/authz'
import { takeAway } from './lib/calls'
import { counted } from './lib/counted'
import { fail } from './lib/errors'
import { rateLimit } from './lib/limits'
import { log } from './lib/log'
import { bump, nextSequence, tally } from './lib/tally'
import { byPerson, offeredUnder, workspaceOfPage } from './lib/workspace'

const DAY = 86_400_000
/**
 * How long before it arrives a browser may say a click was made. A browser keeps a click it
 * could not send for seven days by its own clock (web/src/outbox.ts), and a day more allows for
 * that clock being out.
 */
const MADE_BACK_MS = 8 * DAY
/**
 * The latest a click a browser sent can have been made, which is what It judges it by. The
 * browser says when it was made, by the backend's clock as it had learned it, and how many
 * milliseconds that can be out either way (`within`), and It takes the latest moment that leaves
 * open: a click is dropped by a Stop, or left out of Auto-wake's reopening, only where it was
 * certainly made before. Where it may have been made after, it is delivered, as any click is that
 * arrives after a Stop. That moment is believed only within bounds: never later than now, which
 * no clock can make a click newer than, never before the browser was paired, which is the
 * earliest it could have been made there, and never longer ago than a browser keeps a click.
 * Said by nobody, as by a site from before browsers said it, or said without how far out it can
 * be, it is now.
 */
export function madeAt(c: Browser, said: number | undefined, within: number | undefined, now = Date.now()): number {
  if (said === undefined || within === undefined || !Number.isFinite(said) || !Number.isFinite(within) || within < 0) return now
  return Math.min(now, Math.max(said + within, c.session.createdAt, now - MADE_BACK_MS))
}
/** When a click was made, as far as It knows: one kept before It kept that was made when it arrived. */
export const madeOf = (x: Doc<'actions'>): number => x.madeAt ?? x.createdAt

/** Stores a click. Shared by the page's own actions and by a notification's buttons. */
export async function record(
  ctx: MutationCtx,
  artifact: Doc<'artifacts'>,
  input: {
    displayId?: Id<'displays'>
    clientActionId: string
    name: string
    /** JSON text. */
    payload: string
    contentVersion: number
    baseStateRevision?: number
    attended?: boolean
    /** The page's title as whoever is recording this knew it then, where they kept it: a notification's button knows the title its page had when it was sent. */
    title?: string
    /** Typed by a person in the site's own box above the page, which only the function for that box says. */
    typed?: boolean
    /** The files it carries beside its data, taken for this very click before it was sent (files.ts). */
    attachment?: Id<'attachments'>
    /** When it was made, where that was before now (see `madeAt`). */
    madeAt?: number
    /** The workspace whose own record this is recorded on, as only the workspaces' own functions say (workspaces.ts). */
    workspace?: Id<'workspaces'>
    /** Typed above a page by a paired screen's browser, and not the owner's: never the person's words to a workspace (`byPerson`). */
    screenTyped?: boolean
    /** The call it answers, where the small page of a call sent it, as only the calls' own function says (attention.ts). */
    call?: { id: string; sentence: string }
  },
): Promise<{ actionId: Id<'actions'>; duplicate: boolean }> {
  if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(input.clientActionId)) fail('invalid', 'That is not an action id.')
  if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(input.name))
    fail('invalid', `An action name is 1 to ${LIMITS.actionName} letters, digits, dots, colons, dashes or underscores.`)
  // The name what a person typed above a page is kept under is the site's own. A page that
  // sends an action of that name is refused: its agent would read the page's words as the person's
  if (input.name === MESSAGE && !input.typed) fail('invalid', `A page may not send an action named ${MESSAGE}.`)
  // So is the name a workspace is begun under, which only the site's composer records
  if (input.name === START && input.workspace === undefined) fail('invalid', `A page may not send an action named ${START}.`)
  // A workspace's own record takes what that workspace is sent and nothing else, and what a
  // workspace is sent goes on its own record alone
  if (artifact.workspace !== input.workspace) fail('not_found', 'No such page.')
  const bytes = new TextEncoder().encode(input.payload).length
  if (bytes > LIMITS.actionPayloadBytes) fail('limit', `An action carries at most ${LIMITS.actionPayloadBytes / 1024} KB.`)
  if (parseJson(input.payload) === undefined) fail('invalid', 'What an action carries must be JSON.')
  // The same click sent twice, after a dropped connection, is one click. The id is the page's
  // own, so it only means something within that page.
  const again = await ctx.db
    .query('actions')
    .withIndex('by_artifact_client', (q) => q.eq('artifactId', artifact._id).eq('clientActionId', input.clientActionId))
    .first()
  if (again) return { actionId: again._id, duplicate: true }
  // Its files were taken for this click on this page, and are all there whole: an agent is never
  // told of a file that has not arrived. Where they have not all arrived yet the click is sent
  // again, and its files with it, once they have
  const attachment = input.attachment ? await ctx.db.get(input.attachment) : null
  if (input.attachment) {
    if (!attachment || attachment.artifactId !== artifact._id || attachment.clientActionId !== input.clientActionId || attachment.actionId)
      fail('invalid', 'Those files were not sent with this action.')
    if (!attachment.stored) fail('unavailable', 'The files of this action have not all arrived yet.')
    // The list of its files is kept with what it carries, and counted in it, so that a click's
    // record is never more than the most a click may come to
    if (bytes + new TextEncoder().encode(JSON.stringify(attachment.files)).length > LIMITS.actionPayloadBytes)
      fail('limit', `An action carries at most ${LIMITS.actionPayloadBytes / 1024} KB, with the names of its files counted in.`)
  }
  await rateLimit(ctx, 'submitActionPage', artifact._id)
  await rateLimit(ctx, 'submitAction', artifact.userId)
  await rateLimit(ctx, 'actionKilobytes', artifact.userId, Math.max(1, Math.ceil(bytes / 1024)))
  if ((artifact.waiting ?? 0) >= QUOTA.pendingActionsPerPage) {
    log('quota.reached', { what: 'actions waiting on a page', who: artifact._id, max: QUOTA.pendingActionsPerPage }, 'warn')
    fail('limit', 'Too many actions on this page are waiting for its agent.')
  }
  if ((await tally(ctx, artifact.userId)).waiting >= QUOTA.pendingActions) {
    log('quota.reached', { what: 'actions waiting', who: artifact.userId, max: QUOTA.pendingActions }, 'warn')
    fail('limit', 'Too many actions are waiting for your agents.')
  }
  // It goes to the machine that owns the page, unless that machine has been revoked: then it
  // waits where any of the person's machines can pick it up
  const to = await destination(ctx, { artifactId: artifact._id, attended: input.attended, screenTyped: input.screenTyped })
  // The title the page had at the version the person acted on is kept with the click: by the
  // time it is delivered the page may have another, and that version may be gone
  const title =
    input.title !== undefined
      ? input.title
      : input.contentVersion === artifact.currentVersion
        ? artifact.title
        : // A version that is not kept any more: its title is not known, and the page's present one is not put in its place
          ((
            await ctx.db
              .query('versions')
              .withIndex('by_artifact_n', (q) => q.eq('artifactId', artifact._id).eq('n', input.contentVersion))
              .first()
          )?.title ?? '')
  const now = Date.now()
  // A call its agent made that the person put away unanswered is told with the first thing they do
  // or type for that agent after it: never with an answer to a call, which is to a call made since,
  // nor with what the page sent, or said of its own script, with no sign of anyone at it
  const away = input.call || input.name === FAULT || input.attended === false ? null : await takeAway(ctx, artifact)
  // Its number on the page, read and written under the page's record: two clicks recorded at
  // once on one page touch the same record, so one of them is run again after the other, and the
  // one committed later always has the higher number (`delivery.waitingPage` reads by it)
  // The record as it is now, not as the caller read it: a caller may record more than one click
  const seq = ((await ctx.db.get(artifact._id))?.actionSeq ?? 0) + 1
  const actionId = await ctx.db.insert('actions', {
    userId: artifact.userId,
    artifactId: artifact._id,
    displayId: input.displayId,
    clientActionId: input.clientActionId,
    name: input.name,
    payload: input.payload,
    contentVersion: input.contentVersion,
    baseStateRevision: input.baseStateRevision,
    title,
    attended: input.attended,
    ...(input.screenTyped ? { screenTyped: true } : {}),
    createdAt: now,
    madeAt: Math.min(input.madeAt ?? now, now),
    delivery: 'pending',
    seq,
    // Its place among all of the person's clicks and stops, taken as it is written: what tells
    // whether a stop was written before it or after, whatever the clock says of either
    sequence: await nextSequence(ctx, artifact.userId),
    ...to,
    ...(attachment ? { attachment: attachment._id, files: attachment.files } : {}),
    ...(input.call ? { call: input.call } : {}),
    ...(away ? { callPutAway: away } : {}),
  })
  if (attachment) await ctx.db.patch(attachment._id, { actionId })
  await ctx.db.patch(artifact._id, { waiting: (artifact.waiting ?? 0) + 1, actionSeq: seq })
  await bump(ctx, artifact.userId, { waiting: 1 })
  // Made before the person stopped the conversation it is for, and only arriving now, as a click
  // saved while It could not be reached does: it goes with the stop, as it would have had it
  // arrived in time. Kept waiting, it would stand among what was done after the stop, which is
  // read from the moment of the stop on.
  const made = (await ctx.db.get(actionId))!
  if (await stoppedSince(ctx, made)) await dropStopped(ctx, made)
  return { actionId, duplicate: false }
}

/** A click stops counting as waiting: it was handed to an agent, or removed. */
export async function noLongerWaiting(ctx: MutationCtx, x: Doc<'actions'>): Promise<void> {
  const artifact = await ctx.db.get(x.artifactId)
  // A page that has been deleted already gave back everything that was waiting on it
  if (!artifact) return
  await ctx.db.patch(artifact._id, { waiting: Math.max(0, (artifact.waiting ?? 0) - 1) })
  if (await ctx.db.get(x.userId)) await bump(ctx, x.userId, { waiting: -1 })
}

/** A stop as it is kept: when, by the backend's clock, and its place in the order the person's clicks and stops are written in, where it has one. */
export interface Stop {
  at: number
  sequence?: number
}
/** A stop as its machine keeps it, by when it was pressed. */
export const pressedStop = (s: { at: number; pressed?: number; sequence?: number }): Stop => ({ at: s.pressed ?? s.at, sequence: s.sequence })

/** A stop that comes sooner than this after it was pressed did not wait in the browser. */
const HELD_MS = 1000
/** When a stop was pressed, as its browser says it (`madeAt`), or now for one that comes at once. */
export function pressedAt(c: Browser, said: number | undefined, within: number | undefined): number {
  const now = Date.now()
  const at = madeAt(c, said, within, now)
  return now - at < HELD_MS ? now : at
}
/** How many of the clicks that came while a stop waited are looked at to find its place, of those nobody has and of those a machine holds. */
const HELD_MOST = 50
/** What came while a stop waited in a browser and still waits, whether it was made before the stop was pressed or after: nothing, for one that did not wait. */
export async function cameSince(ctx: QueryCtx, userId: Id<'users'>, pressed: number): Promise<Doc<'actions'>[]> {
  if (pressed >= Date.now()) return []
  const came: Doc<'actions'>[] = []
  for (const delivery of ['pending', 'leased'] as const)
    came.push(
      ...(await ctx.db
        .query('actions')
        .withIndex('by_user_delivery', (q) => q.eq('userId', userId).eq('delivery', delivery).gt('createdAt', pressed))
        .take(HELD_MOST)),
    )
  return came
}
/**
 * When a stop was made and its place in the order the person's clicks and stops are written in.
 * One that was pressed while It could not be reached is written long after what the person did
 * meanwhile on another screen, and is before it all the same: it has the place before the first
 * of what still waits that was made after it was pressed. `missed` are those that came in that
 * time and were made before the press, which its place does not say: `dropMissed` sees to them.
 */
export async function stopAsPressed(ctx: MutationCtx, userId: Id<'users'>, pressed: number): Promise<Required<Stop> & { missed: Doc<'actions'>[] }> {
  const sequence = await nextSequence(ctx, userId)
  const came = await cameSince(ctx, userId, pressed)
  const after = came.filter((x) => madeOf(x) > pressed).flatMap((x) => x.sequence ?? [])
  return { at: pressed, sequence: after.length ? Math.min(...after) - 0.5 : sequence, missed: came.filter((x) => madeOf(x) <= pressed) }
}
/** Drops what was made before a stop that waited and came in the meantime, once the stop is noted. */
export async function dropMissed(ctx: MutationCtx, missed: Doc<'actions'>[]): Promise<void> {
  for (const { _id } of missed) {
    const x = await ctx.db.get(_id)
    if (x && x.delivery !== 'handed_off' && (await stoppedSince(ctx, x))) await dropStopped(ctx, x)
  }
}

/**
 * Whether a click was made before a stop, so that it goes with it.
 *
 * What was written before the stop was waiting when the person stopped, and that is told by the
 * order the two were written in and never by the clock: a click has a place in that order from
 * the step that recorded it, and a stop from the step that noted it, so a clock that is set back
 * between them changes nothing. A click with no place was recorded before clicks had one, and is
 * before every stop that has one. Where neither has a place, both are from that time, and the
 * clock is all there is to go by, as it was then.
 *
 * What was written after the stop the person did knowing the agent was stopped, and it is kept:
 * but for a click that a browser held while It could not be reached, which arrives after a stop
 * it was made before. That one is told by the clock, since the browser's word for when is all
 * that says so, and only where the clock leaves no doubt. The browser said it was made before
 * it arrived, and no later than the stop's moment (by `madeOf`, the latest it can have been
 * made), and it arrived no earlier than that moment. A click that arrives after a stop with an
 * earlier time than the stop's shows that the clock was set back in between: nothing the clock
 * says of the two can then be gone by, and it is delivered. So is one that arrives in the very
 * moment of the stop, after it, with no word of having been made earlier.
 */
export function madeBefore(x: Pick<Doc<'actions'>, 'sequence' | 'createdAt' | 'madeAt'>, stop: Stop): boolean {
  const made = x.madeAt ?? x.createdAt
  if (x.sequence === undefined) return stop.sequence !== undefined || stop.at >= made
  if (stop.sequence !== undefined && x.sequence < stop.sequence) return true
  return made < x.createdAt && made <= stop.at && x.createdAt >= stop.at
}

/**
 * The stop a click goes with, where the person stopped the conversation it is for and the click
 * was made before that (`madeBefore`): the earliest of those, where more than one is known. Such
 * a click is delivered by no way at all from that moment, though the step that marks it so may
 * not have come to it yet: a stop drops what was waiting in steps, and what a step has not
 * reached must not be taken, or moved out of its reach, in between.
 *
 * A stop is noted with the machine the conversation ran on. It is looked for under the
 * conversation the click is addressed to as it stands, and under the one its page belongs to
 * now: a page that has changed hands since takes its waiting clicks along a step at a time,
 * and one made before the stop is stopped whichever of the two it is found under.
 */
export async function stoppedBy(ctx: QueryCtx, x: Doc<'actions'>): Promise<Stop | null> {
  const found: Stop[] = []
  const noted = async (machineId: Id<'machines'> | undefined, harness: string | undefined, sessionId: string | undefined) => {
    if (!machineId || !harness || !sessionId) return
    const machine = await ctx.db.get(machineId)
    for (const s of machine?.stops ?? []) if (s.harness === harness && s.sessionId === sessionId && madeBefore(x, pressedStop(s))) found.push(pressedStop(s))
  }
  // The page itself keeps when it was last stopped from, which stands whoever it belongs to by now
  const page = await ctx.db.get(x.artifactId)
  if (page?.stoppedThrough !== undefined) {
    const stop = { at: page.stoppedThrough, sequence: page.stoppedSequence }
    if (madeBefore(x, stop)) found.push(stop)
  }
  await noted(x.machineId ?? x.parkedBy, x.harness, x.sessionId)
  await noted(page?.machineId, page?.session?.harness, page?.session?.id)
  // One with a place in the order is after every one without
  const first = (a: Stop, b: Stop) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.at - b.at
  return found.sort(first)[0] ?? null
}
/** Whether the person stopped the conversation a click is for after the click was made (see `stoppedBy`). */
export async function stoppedSince(ctx: QueryCtx, x: Doc<'actions'>): Promise<boolean> {
  return (await stoppedBy(ctx, x)) !== null
}
/** Marks a click as stopped with its conversation, as the stop itself does for what it reaches: handed over to nobody, and waiting no more. */
export async function dropStopped(ctx: MutationCtx, x: Doc<'actions'>): Promise<void> {
  await ctx.db.patch(x._id, {
    delivery: 'handed_off',
    route: 'stopped',
    // Which stop it went with, so that the page can count what went with that one
    stoppedSequence: (await stoppedBy(ctx, x))?.sequence,
    handedAt: Date.now(),
    outcome: 'failed',
    leaseMachineId: undefined,
    leaseExpiresAt: undefined,
  })
  await noLongerWaiting(ctx, x)
}

/**
 * Where a click on a page should go now: the machine and conversation that own the page at this
 * moment, and the workspace it is offered under for that (`offeredUnder`). This is the one place
 * a click's address is worked out, so that every way a click is put back to waiting or sent on to
 * another conversation addresses all of it afresh, the workspace with the rest.
 */
export async function destination(ctx: QueryCtx, x: { artifactId: Id<'artifacts'>; attended?: boolean; screenTyped?: boolean }) {
  const artifact = await ctx.db.get(x.artifactId)
  const owner = artifact?.machineId ? await ctx.db.get(artifact.machineId) : null
  return {
    machineId: owner && !owner.revoked ? owner._id : undefined,
    harness: artifact?.session?.harness,
    sessionId: artifact?.session?.id,
    workspaceId: await offeredUnder(ctx, artifact, byPerson(x)),
  }
}

/**
 * A page changed hands (its machine was revoked, or another conversation took it over). The
 * clicks already waiting on it go where the page went, a batch at a time, so they are offered
 * to the conversation that now owns the page and not left addressed to one that will never ask.
 * Run too where the conversation a page belongs to came to be a workspace's, or stopped being one,
 * so that each click is offered under the workspace it now belongs to (`offeredUnder`).
 */
export const readdress = internalMutation({
  args: { artifactId: v.id('artifacts'), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { artifactId, cursor }) => {
    if (!(await ctx.db.get(artifactId))) return null
    // Where each goes, with the workspace it is offered under: that of the conversation the page
    // belongs to now for what the person did on it, and none where that conversation is no workspace's
    const forPerson = await destination(ctx, { artifactId, attended: true })
    const forPage = await destination(ctx, { artifactId, attended: false })
    // The database's own paging, which never skips a record, however many share a moment.
    // Clicks that are out on a lease are sent on their way when the lease ends (see delivery.ts).
    const batch = await ctx.db
      .query('actions')
      .withIndex('by_artifact_delivery', (q) => q.eq('artifactId', artifactId).eq('delivery', 'pending'))
      .paginate({ cursor: cursor ?? null, numItems: 50 })
    for (const x of batch.page) {
      // Stopped with the conversation it was waiting for, before the page changed hands: it
      // is marked so here, and not carried over to a conversation the stop was never about
      if (await stoppedSince(ctx, x)) {
        await dropStopped(ctx, x)
        continue
      }
      // A click its old machine had set aside is the new owner's to try afresh
      // A click set aside for the very conversation that still owns the page stays so. One set
      // aside for an earlier owner, on another machine or the same one, is the new owner's to try.
      const to = byPerson(x) ? forPerson : forPage
      const aside = x.parkedBy !== undefined && x.parkedBy === to.machineId && x.harness === to.harness && x.sessionId === to.sessionId
      if (!aside && (x.machineId !== to.machineId || x.harness !== to.harness || x.sessionId !== to.sessionId || x.parkedBy))
        await ctx.db.patch(x._id, { ...to, parkedBy: undefined })
      else if (x.workspaceId !== to.workspaceId) await ctx.db.patch(x._id, { workspaceId: to.workspaceId })
    }
    if (!batch.isDone) await ctx.scheduler.runAfter(0, internal.actions.readdress, { artifactId, cursor: batch.continueCursor })
    return null
  },
})

/**
 * The person asks, from a page, for what its machine set aside there to be tried again. A click
 * is set aside after four tries that came to nothing, and is otherwise tried again only when its
 * conversation is heard from: the person may have put right what stood in the way (installed the
 * app, brought back the folder, signed in again) and not want to wait for that. Each click is
 * addressed again to whoever owns the page now, as when its conversation comes back, and is
 * marked with when this was asked, by which a machine that had given up on it forgets that it
 * did. Only the owner's browser may ask, as only it may turn Auto-wake on: what is tried again
 * may reopen a conversation, with nobody at that machine to watch it.
 *
 * What is not set aside is left exactly as it is: a click that its conversation, or an agent
 * waiting on the page, has taken since the page last said so is not touched. Answers with how
 * many it brought back, of the first few: any more follow by themselves, a batch at a time.
 */
export const retry = mutation({
  args: { artifactId: v.id('artifacts'), expectedSession: v.optional(v.string()) },
  handler: async (ctx, { artifactId, expectedSession }): Promise<{ retried: number }> => {
    const { user } = await requireOwner(ctx, expectedSession)
    const a = await ownArtifact(ctx, user._id, artifactId)
    const retried = await bringBack(ctx, a._id, Date.now(), null)
    if (retried) log('actions.retried', { artifactId: a._id, count: retried })
    return { retried }
  },
})

/** The rest of what was set aside on a page that the person asked to have tried again, a batch at a time. */
export const retryRest = internalMutation({
  args: { artifactId: v.id('artifacts'), at: v.number(), cursor: v.string() },
  handler: async (ctx, { artifactId, at, cursor }) => {
    if (await ctx.db.get(artifactId)) await bringBack(ctx, artifactId, at, cursor)
    return null
  },
})

/** Gives one batch of what waits on a page and was set aside back to whoever owns the page, marked with when that was asked. */
async function bringBack(ctx: MutationCtx, artifactId: Id<'artifacts'>, at: number, cursor: string | null): Promise<number> {
  const forPerson = await destination(ctx, { artifactId, attended: true })
  const forPage = await destination(ctx, { artifactId, attended: false })
  // Its machine and conversation, which are the same whoever did what waits there
  const to = forPerson
  const batch = await ctx.db
    .query('actions')
    .withIndex('by_artifact_delivery', (q) => q.eq('artifactId', artifactId).eq('delivery', 'pending'))
    .paginate({ cursor, numItems: 100 })
  let n = 0
  for (const x of batch.page) {
    if (x.parkedBy === undefined) continue
    // Stopped with its conversation since: marked so, and tried by no one
    if (await stoppedSince(ctx, x)) {
      await dropStopped(ctx, x)
      continue
    }
    await ctx.db.patch(x._id, { ...(byPerson(x) ? forPerson : forPage), parkedBy: undefined, retriedAt: at })
    n++
  }
  // Why the page's conversation could not be reopened is the machine's word on the tries that
  // are over. Left, the bar would go on saying so while the click is being tried again, whichever
  // batch brought it back. Only what was said before the person asked goes: a try since that
  // came to nothing has said it again
  if (n && to.machineId) {
    const machine = await ctx.db.get(to.machineId)
    const fails = machine?.fails ?? []
    const left = fails.filter((f) => f.harness !== to.harness || f.sessionId !== to.sessionId || f.at > at)
    if (machine && left.length !== fails.length) await ctx.db.patch(machine._id, { fails: left })
  }
  if (!batch.isDone) await ctx.scheduler.runAfter(0, internal.actions.retryRest, { artifactId, at, cursor: batch.continueCursor })
  return n
}

/** Each browser may replay a saved request until a deadline issued by the backend. */
export const replayGrant = mutation({
  args: {},
  handler: async (ctx) => {
    const c = await requireBrowser(ctx)
    const now = Date.now()
    const until = Math.floor(now / DAY) * DAY + 7 * DAY
    const kept = (c.session.replayUntil ?? []).filter((at) => at > now)
    if (!kept.includes(until)) await ctx.db.patch(c.session._id, { replayUntil: [...kept, until] })
    return { until }
  },
})
/**
 * A deadline is fixed before dispatch and checked against server time. Handled actions remain
 * for seven days after acceptance, so their receipt cannot disappear while a grant is valid.
 * Old clients have no grant: an existing receipt can be confirmed, but an unknown old id
 * cannot safely be accepted because its previous receipt may already have expired.
 */
export async function replayAllowed(
  ctx: MutationCtx,
  c: Browser,
  artifactId: Id<'artifacts'>,
  clientActionId: string,
  until?: number,
  /** What was done on the page just before it, by its id, where that may still be on its way. */
  behind?: string,
) {
  const has = (id: string) =>
    ctx.db
      .query('actions')
      .withIndex('by_artifact_client', (q) => q.eq('artifactId', artifactId).eq('clientActionId', id))
      .first()
  if (await has(clientActionId)) return
  if (until === undefined)
    fail('conflict', 'This tab still has the site of an older It. Reload it, and check what your agent received before you do this again.', { reload: true })
  if (until <= Date.now() || !(c.session.replayUntil ?? []).includes(until))
    fail('conflict', 'This was done too long ago to be sent safely. Check what your agent received before you do it again.')
  // The browser sends it again once it has heard what became of the one before: taken now, it would be ahead of it for good
  if (behind !== undefined && !(await has(behind))) fail('behind', 'What was done before this has not arrived yet.')
}
/** What was done on the page just before this, by its id, where the browser has not heard yet that It has it. */
export const behindArg = v.optional(v.string())

const clickArgs = {
  artifactId: v.id('artifacts'),
  displayKey: v.string(),
  replayUntil: v.optional(v.number()),
  expectedSession: v.optional(v.string()),
  /** When the person made it, by the backend's clock as the browser knew it, and how far out that can be (see `madeAt`). */
  madeAt: v.optional(v.number()),
  madeWithin: v.optional(v.number()),
  behind: behindArg,
  /** The files the action carries beside its data, taken for it beforehand (files.ts). */
  attachment: v.optional(v.id('attachments')),
  envelope: v.object({
    v: v.number(),
    clientActionId: v.string(),
    name: v.string(),
    /** JSON text: a page may use any keys it likes. */
    payload: v.string(),
    contentVersion: v.number(),
    baseStateRevision: v.optional(v.number()),
    attended: v.optional(v.boolean()),
  }),
}
async function takeClick(
  ctx: MutationCtx,
  { artifactId, displayKey, envelope, replayUntil, expectedSession, attachment, madeAt: said, madeWithin, behind }: ObjectType<typeof clickArgs>,
) {
  const c = await requireBrowser(ctx, expectedSession)
  if (envelope.v !== PROTOCOL_VERSION) fail('invalid', 'This page speaks a version of the protocol the site does not.')
  const artifact = await ownArtifact(ctx, c.user._id, artifactId)
  // Which display it was made on is noted when that display is registered. A click is the
  // person's own whether or not it is: a display's record can be let go to make room while
  // its tab sleeps, and what the person did there before must not be lost for that.
  await replayAllowed(ctx, c, artifactId, envelope.clientActionId, replayUntil, behind)
  const display = await findDisplay(ctx, c, displayKey)
  const { actionId, duplicate } = await record(ctx, artifact, {
    ...envelope,
    ...(display ? { displayId: display._id } : {}),
    ...(attachment ? { attachment } : {}),
    madeAt: madeAt(c, said, madeWithin),
  })
  // Counted: that something was sent from a page, and from what kind of screen. Never its name or what it carried
  if (!duplicate) await counted(ctx, 'answer.sent', { screen: display?.screen ?? 'computer', from: 'page' })
  return { actionId }
}
/** A person acted on a page. The site sends this on the page's behalf, as the browser it is paired as. */
export const submit = mutation({ args: clickArgs, handler: takeClick })

const messageArgs = {
  artifactId: v.id('artifacts'),
  displayKey: v.string(),
  clientActionId: v.string(),
  text: v.string(),
  replayUntil: v.optional(v.number()),
  expectedSession: v.optional(v.string()),
  /** When the person sent it, by the backend's clock as the browser knew it, and how far out that can be (see `madeAt`). */
  madeAt: v.optional(v.number()),
  madeWithin: v.optional(v.number()),
  behind: behindArg,
}
async function takeMessage(
  ctx: MutationCtx,
  { artifactId, displayKey, clientActionId, text, replayUntil, expectedSession, madeAt: said, madeWithin, behind }: ObjectType<typeof messageArgs>,
) {
  const c = await requireBrowser(ctx, expectedSession)
  const artifact = await ownArtifact(ctx, c.user._id, artifactId)
  // Only the owner's own browsers type to a workspace's agent, here as in the workspace itself:
  // a page of a workspace's conversation, whenever it was made, takes words from no screen
  const screen = c.session.role !== 'owner'
  if (screen && (await workspaceOfPage(ctx, artifact)) !== null) fail('forbidden', 'Only a browser paired as yours can type to a workspace’s agent.')
  const typed = text.trim()
  if (!typed) fail('invalid', 'There is nothing to send.')
  if (typed.length > LIMITS.messageText) fail('limit', `A message is at most ${LIMITS.messageText} characters.`)
  if (artifact.currentVersion === undefined) fail('invalid', 'This page has nothing published yet.')
  await replayAllowed(ctx, c, artifactId, clientActionId, replayUntil, behind)
  const display = await findDisplay(ctx, c, displayKey)
  const { actionId, duplicate } = await record(ctx, artifact, {
    ...(display ? { displayId: display._id } : {}),
    clientActionId,
    name: MESSAGE,
    payload: JSON.stringify({ text: typed }),
    contentVersion: artifact.currentVersion,
    // Typed on the site itself, where no page's script can type
    attended: true,
    typed: true,
    ...(screen ? { screenTyped: true } : {}),
    madeAt: madeAt(c, said, madeWithin),
  })
  // Counted: that something was typed to an agent above a page, and from what kind of screen. Never the words
  if (!duplicate) await counted(ctx, 'answer.sent', { screen: display?.screen ?? 'computer', from: 'message' })
  return { actionId }
}
/**
 * A person typed something to a page's agent, in the box the site has above the page. It is
 * kept and delivered as anything done on the page is, under a name of the site's own, so that
 * its agent is told it as the person's words. Nothing in a page can call this: a page has no
 * session of the browser's, and reaches It only through what the site sends for it.
 */
export const message = mutation({ args: messageArgs, handler: takeMessage })

/**
 * Several clicks on pages and messages typed above them at once, taken in the order they are given
 * in. The site sends so what a tab still held as it closed. What It refuses is answered with null,
 * for the browser to send by itself and hear why; one refused for now stops those after it, which
 * then come after it as they were made.
 */
export const together = mutation({
  args: {
    calls: v.array(
      v.union(v.object({ kind: v.literal('submit'), args: v.object(clickArgs) }), v.object({ kind: v.literal('message'), args: v.object(messageArgs) })),
    ),
  },
  handler: async (ctx, { calls }) => {
    if (calls.length > LIMITS.actionsTogether) fail('limit', `At most ${LIMITS.actionsTogether} actions are taken at once.`)
    const said: ({ actionId: Id<'actions'> } | null)[] = []
    for (const one of calls) {
      try {
        said.push(one.kind === 'submit' ? await takeClick(ctx, one.args) : await takeMessage(ctx, one.args))
      } catch (err) {
        // Refused before anything of it was written. Anything else that goes wrong undoes them all
        if (!(err instanceof ConvexError)) throw err
        said.push(null)
        if (!['invalid', 'not_found', 'conflict', 'forbidden'].includes((err.data as { code?: string }).code ?? '')) break
      }
    }
    return said
  },
})

/** What became of the recent clicks on a page: accepted, handed to the agent, done. */
export const forArtifact = query({
  args: ref,
  handler: async (ctx, args) => {
    const c = await requireCaller(ctx)
    const a = await resolveArtifact(ctx, c.user._id, args)
    // The last of them by the order they were written in, which a clock that was set back does
    // not change: those from before clicks had a place in it are the oldest, in the order they came
    const recent = await ctx.db
      .query('actions')
      .withIndex('by_artifact_sequence', (q) => q.eq('artifactId', a._id))
      .order('desc')
      .take(30)
    return recent.map((x) => ({
      id: x._id,
      name: x.name,
      at: x.createdAt,
      // Its place among the person's clicks and stops, and the place of the stop it went with,
      // where each has one: the page tells by them what was done before its last stop
      sequence: x.sequence ?? null,
      stoppedSequence: x.stoppedSequence ?? null,
      // When the person made it, which for a click that waited in a browser is before It got it.
      // What Auto-wake would reopen a conversation for is judged by this (see `madeOf`)
      madeAt: madeOf(x),
      delivery: x.delivery,
      route: x.route ?? null,
      outcome: x.outcome ?? null,
      attended: x.attended ?? null,
      // When it was handed over, or dropped by a stop: the site tells by it which stop dropped what
      handedAt: x.handedAt ?? null,
      // When its agent said what became of it: an answer on the page after that is later news than a failure
      settledAt: x.settledAt ?? null,
      // Set aside by its machine after tries that came to nothing: no machine offers it to an
      // agent again until its conversation is heard from, though it is still waiting all the same.
      // One that an agent waiting on the page has taken meanwhile is being delivered, and is not
      // said to be set aside, though it is still marked as such, to be set aside again if that
      // delivery comes to nothing
      parked: x.delivery === 'pending' && x.parkedBy !== undefined,
      // Why the machine it waits for will not start its conversation for it, for as long as it
      // waits there and nobody has taken it: said on the bar however many other conversations
      // have failed since, which the machine's own list of failures does not keep
      heldBack: x.delivery === 'pending' && x.heldBack && x.heldBack.by === x.machineId ? x.heldBack.why : null,
      // When it goes if no agent has taken it by then, as the hourly sweep of what nobody took
      // counts it: from when It got it. What was handed over goes a week after, and is done with
      expiresAt: x.delivery === 'handed_off' ? null : x.createdAt + RETENTION.pendingActionDays * 86_400_000,
      // What the person typed above the page, by the id their browser sent it under: a tab that was
      // loaded again since, or did not send it itself, finds by it what became of what it says was sent
      ...(x.name === MESSAGE ? { typedAs: x.clientActionId } : {}),
      // Which call it answered: a tab in which that call was being answered as well does not say of it that theirs was sent
      ...(x.call ? { answersCall: x.call.id } : {}),
      // What a click carried is for the agent; the site only needs to show where it got to
      ...(c.kind === 'machine' ? { payload: x.payload } : {}),
    }))
  },
})
