// Whether the agent a page belongs to is at work, as the machine its conversation runs on says.
//
// A page says that its agent is at work for as long as a turn of its conversation runs, and
// shows a line that moves for as long as something done on it is with its agent. What the agent
// does to the page says nothing of whether it has finished: it may change the page at once and
// work on for minutes. So the machine says when a turn of the conversation is running and when
// it has ended, for a conversation it has handed something to and for one whose add-on says a
// turn of it is running, and the page goes by that where it is known. All of it is kept in a record of its own: see `turns` in the schema.
import { isWorkspaceId } from '@it/protocol'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, type MutationCtx, mutation, type QueryCtx } from './_generated/server'
import { requireMachine } from './lib/authz'
import { rateLimit } from './lib/limits'
import { workspaceByKey } from './lib/workspace'
import { session } from './schema'

/** How many of a machine's records are removed in one step: more than it may have, so that one step mostly does. */
const BATCH = 250
/**
 * How many conversations a machine may have a record for at once. Its connector listens for
 * forty conversations at a time and tells of each under up to three ids, its own and the ones it
 * had before it was cleared, so that every one that is running has its record however many have
 * ended. A record of a turn that ended is kept for a week, so this is room for what a machine
 * does in that time and no more than a faulty one can fill.
 */
export const TURNS_MOST = 200

const kept = (ctx: QueryCtx, machineId: Id<'machines'>, harness: string, sessionId: string) =>
  ctx.db
    .query('turns')
    .withIndex('by_conversation', (q) => q.eq('machineId', machineId).eq('harness', harness).eq('sessionId', sessionId))
    .unique()

/**
 * What is known of the turn of a page's conversation, for the page: since when one has been
 * running, and when it ended, where it has. Nothing where the machine has said nothing of that
 * conversation, or is no longer one of the person's. A turn that was cut off when It stopped on
 * the machine is nothing known to a page, as it was before It kept that; a workspace asks with
 * `cut`, and is told it was cut off.
 */
export async function turnOf(
  ctx: QueryCtx,
  machine: Doc<'machines'> | null,
  conversation: { harness: string; id: string } | undefined,
  withCut = false,
): Promise<{ since: number; endedAt: number | null; cut?: true } | null> {
  if (!machine || machine.revoked || !conversation) return null
  const row = await kept(ctx, machine._id, conversation.harness, conversation.id)
  if (!row || (row.cut && !withCut)) return null
  return { since: row.since, endedAt: row.endedAt ?? null, ...(row.cut ? { cut: true as const } : {}) }
}

/**
 * The machine says how the turn of one of its conversations stands: running, ended, or, with
 * neither said, not known any more, as when the conversation's add-on has gone quiet in the
 * middle of a turn. With no conversation named, that none of its turns is known any more, which
 * is so when its connector starts: a turn it last said was running is kept as cut off then.
 *
 * A turn said to be running that is running already keeps the moment it was first said, and
 * one said to have ended that was never said to be running is nothing to keep, so that an
 * ending said twice is the first one. `untold` says that the turn which ended is one the
 * machine never said was running, as a short one can be over before its machine has heard
 * that it began: that is kept as a turn that began and ended at this moment, in the place of
 * whatever was kept of an earlier one. A machine has room for `TURNS_MOST` records, and a new
 * one past that takes the place of the turn that ended longest ago, or of the one that has
 * been running longest where none has ended.
 *
 * `cut` says that a run It made of the conversation was cut off as It stopped on the machine: that
 * is kept as a turn that was cut off, since most apps say nothing of their turns, and their
 * workspaces would be said to have finished. Not over a turn that is known to have ended. It may
 * name a workspace in place of its conversation, which a machine that died in the middle of a
 * start's run was not told of.
 */
export const say = mutation({
  args: { for: v.optional(session), running: v.optional(v.boolean()), untold: v.optional(v.boolean()), cut: v.optional(v.boolean()) },
  handler: async (ctx, { for: s, running, untold, cut }) => {
    const { user, machine } = await requireMachine(ctx)
    await rateLimit(ctx, 'turn', machine._id)
    if (!s) {
      await forgetTurns(ctx, machine._id, Date.now(), true)
      return null
    }
    const harness = s.harness.slice(0, 40)
    let sessionId = s.id.slice(0, 200)
    if (cut && isWorkspaceId(sessionId)) {
      const ws = await workspaceByKey(ctx, user._id, sessionId)
      if (!ws?.conversation || ws.machineId !== machine._id) return null
      sessionId = ws.conversation
    }
    const row = await kept(ctx, machine._id, harness, sessionId)
    const now = Date.now()
    if (cut) {
      if (row?.endedAt !== undefined && !row.cut) return null
      // Since the run began, where that is known: one the person asked to stop before it was found cut off was stopped
      const run = (machine.runs ?? []).find((r) => r.harness === harness && (r.sessionId === sessionId || r.sessionId === s.id))
      if (row && row.endedAt === undefined) await ctx.db.patch(row._id, { endedAt: now, cut: true })
      else {
        if (row) await ctx.db.delete(row._id)
        else await makeRoom(ctx, machine._id)
        await ctx.db.insert('turns', { userId: user._id, machineId: machine._id, harness, sessionId, since: run?.since ?? now, endedAt: now, cut: true })
      }
    } else if (running === undefined) {
      if (row) await ctx.db.delete(row._id)
    } else if (running) {
      if (!row) {
        await makeRoom(ctx, machine._id)
        await ctx.db.insert('turns', { userId: user._id, machineId: machine._id, harness, sessionId, since: now })
      } else if (row.endedAt !== undefined) await ctx.db.replace(row._id, { userId: row.userId, machineId: row.machineId, harness, sessionId, since: now })
    } else if (row && row.endedAt === undefined) await ctx.db.patch(row._id, { endedAt: now })
    // One that was taken to be cut off went on after all, and has ended now
    else if (row?.cut && !untold) await ctx.db.patch(row._id, { endedAt: now, cut: undefined })
    else if (untold && row) await ctx.db.patch(row._id, { since: now, endedAt: now, cut: undefined })
    else if (untold) {
      await makeRoom(ctx, machine._id)
      await ctx.db.insert('turns', { userId: user._id, machineId: machine._id, harness, sessionId, since: now, endedAt: now })
    }
    return null
  },
})

/**
 * A conversation is reopened: that a turn of it was cut off before is over. Where its app tells
 * nothing of its turns, nothing else would take that back.
 */
export async function runsAgain(ctx: MutationCtx, machineId: Id<'machines'>, s: { harness: string; id: string }): Promise<void> {
  const row = await kept(ctx, machineId, s.harness, s.id)
  if (row?.cut) await ctx.db.delete(row._id)
}

/** Makes room for one more record of a machine's, where it has as many as it may. */
async function makeRoom(ctx: MutationCtx, machineId: Id<'machines'>): Promise<void> {
  const rows = await ctx.db
    .query('turns')
    .withIndex('by_conversation', (q) => q.eq('machineId', machineId))
    .take(TURNS_MOST + 1)
  // Oldest first: those that ended, by when, and then those still running, by since when
  const oldest = rows.sort((a, b) => (a.endedAt ?? Number.POSITIVE_INFINITY) - (b.endedAt ?? Number.POSITIVE_INFINITY) || a.since - b.since)
  for (const row of oldest.slice(0, Math.max(0, rows.length - TURNS_MOST + 1))) await ctx.db.delete(row._id)
}

/**
 * Removes what a machine said of its conversations' turns, a batch at a time: when its
 * connector starts and knows of none of them, and when the machine is revoked. When its connector
 * starts (`cut`), a turn it last said was running was going when It stopped there, which ended
 * whatever It ran of it: that one is kept as ended then and cut off, for its workspace to say
 * so, and is kept through later starts until it is told of again or ends its week.
 */
export async function forgetTurns(ctx: MutationCtx, machineId: Id<'machines'>, before = Date.now(), cut = false): Promise<void> {
  const rows = await ctx.db
    .query('turns')
    .withIndex('by_conversation', (q) => q.eq('machineId', machineId))
    .take(BATCH)
  // Only what was there when the machine said so: what it says after that, before a later step
  // has run, is of turns it knows of, and stays
  const old = rows.filter((row) => row.since <= before && !(cut && row.cut))
  let gone = 0
  for (const row of old) {
    if (cut && row.endedAt === undefined) await ctx.db.patch(row._id, { endedAt: before, cut: true })
    else {
      await ctx.db.delete(row._id)
      gone++
    }
  }
  if (rows.length === BATCH && gone > 0) await ctx.scheduler.runAfter(0, internal.turns.forget, { machineId, before, ...(cut ? { cut } : {}) })
}

export const forget = internalMutation({
  args: { machineId: v.id('machines'), before: v.optional(v.number()), cut: v.optional(v.boolean()) },
  handler: async (ctx, { machineId, before, cut }) => {
    await forgetTurns(ctx, machineId, before, cut)
    return null
  },
})
