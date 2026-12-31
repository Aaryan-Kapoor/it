// How a workspace's agent stands, worked out of what It and the workspace's machine know of its start
// and its runs. Kept apart from workspaces.ts so that the page a workspace shows (artifacts.ts) can
// say it as the workspace's card does, without importing the workspaces' own functions, which import its.
import { isWorkspaceId, START, START_FAILURES, STARTS_AT_ONCE, type StartFailure, type WorkspaceFacts } from '@it/protocol'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { turnOf } from '../turns'
import { heardFrom } from './heard'
import { nowOf, UNBOUND, workspaceByKey, workspaceOf } from './workspace'

/** The conversation a workspace's runs are noted under on its machine: its own, or its id until It knows that. */
export const noted = (ws: Doc<'workspaces'>) => ({ harness: ws.harness, sessionId: ws.conversation ?? ws.key })

/** How many starts each machine is running, by its id, for whoever works out many workspaces at once: counted once for each. */
export type Running = Map<string, Promise<number>>

/** What a workspace's status is worked out from (`workspaceStatus`). */
export async function factsOf(
  ctx: QueryCtx,
  ws: Doc<'workspaces'>,
  machine: Doc<'machines'> | null,
  now: Doc<'workspaceNow'> | null,
  running: Running = new Map(),
): Promise<WorkspaceFacts> {
  const at = noted(ws)
  const [start, last] = await Promise.all([
    ws.start ? ctx.db.get(ws.start) : null,
    ws.conversation ? turnOf(ctx, machine, { harness: ws.harness, id: ws.conversation }, true) : null,
  ])
  const live = machine && !machine.revoked ? machine : null
  const run = live ? (live.runs ?? []).find((r) => r.harness === at.harness && r.sessionId === at.sessionId) : undefined
  // Its agent spoke after its turn was cut off: the person carried it on in the app's own window, whose turns the app may tell nothing of
  const turn = last?.cut && Math.max(now?.said?.at ?? 0, now?.doing?.at ?? 0) > (last.endedAt ?? 0) ? null : last
  // What its machine last said of not being able to reopen it: the page's bar says the same (`artifacts.list`)
  const woke = live ? (live.fails ?? []).find((f) => f.harness === at.harness && f.sessionId === at.sessionId) : undefined
  return {
    ...(start?.delivery === 'pending' && live ? { ahead: await startsAhead(ctx, live, start, running) } : {}),
    start: start ? start.delivery : null,
    startStopped: start?.route === 'stopped',
    bound: ws.conversation !== undefined,
    via: ws.via ?? null,
    run: run ? { since: run.since, stopping: run.stop === true } : null,
    turn,
    ended: ws.ended
      ? {
          at: ws.ended.at,
          outcome: ws.ended.outcome,
          failure: ws.ended.failure
            ? (START_FAILURES as readonly string[]).includes(ws.ended.failure)
              ? (ws.ended.failure as StartFailure)
              : 'unknown'
            : null,
        }
      : null,
    stoppedAt: ws.stoppedAt ?? null,
    machine: {
      // Said only while it decides anything (`workspaceStatus`, `heldBy`): its start waits for the
      // machine, or a run or a turn of it is not over. It changes twice a minute, and with it said of
      // one at rest the whole list of workspaces would be sent again to every open tab each time. Nor
      // is it looked up for one at rest, so that the list is not read again each time either
      seenAt:
        machine && machine.connectorVersion !== undefined && (start?.delivery === 'pending' || run || turn?.endedAt === null)
          ? await heardFrom(ctx, machine)
          : null,
      off: machine?.offAt !== undefined,
      revoked: !machine || machine.revoked,
    },
    // Its agent ran `it`: said something or what it was doing, opened a page, or bound its
    // conversation itself, once its run had begun. A conversation It chose the id of, as Claude
    // Code's, is bound before its app begins, which says nothing of its agent
    heard:
      now?.firstHeardAt !== undefined ||
      ws.face !== undefined ||
      (ws.boundAt !== undefined && (ws.beganAt === undefined || ws.boundAt >= ws.beganAt) && ws.via !== 't3'),
    woke: woke ? { at: woke.at, why: woke.why } : null,
  }
}

/**
 * How many workspaces' starts a machine is running now: the runs it noted that are a workspace's
 * start run (`began`), and not a conversation it reopened. A start that comes while
 * `STARTS_AT_ONCE` of them run waits to be taken until one ends.
 */
async function startsRunning(ctx: QueryCtx, machine: Doc<'machines'>): Promise<number> {
  let n = 0
  for (const r of machine.runs ?? []) {
    if (!r.run) continue
    const ws = isWorkspaceId(r.sessionId) ? await workspaceByKey(ctx, machine.userId, r.sessionId) : await workspaceOf(ctx, machine._id, r.harness, r.sessionId)
    if (ws && ws.machineId === machine._id && ws.run?.name === r.run) n++
  }
  return n
}

/**
 * How many starts stand before one that its machine has yet to take: those the machine is running
 * now, and, where that leaves it room for another, those that were made earlier and wait as well,
 * which it takes first. So as one run ends, the next start alone is about to begin and the rest
 * wait on. Counted no further than what leaves no room.
 */
async function startsAhead(ctx: QueryCtx, machine: Doc<'machines'>, start: Doc<'actions'>, running: Running): Promise<number> {
  const counted = running.get(machine._id) ?? startsRunning(ctx, machine)
  running.set(machine._id, counted)
  let n = await counted
  if (n >= STARTS_AT_ONCE) return n
  const earlier = ctx.db.query('actions').withIndex('by_harness_made', (q) =>
    q
      .eq('machineId', machine._id)
      .eq('delivery', 'pending')
      .eq('harness', UNBOUND)
      .lt('madeAt', start.madeAt ?? start.createdAt),
  )
  // What was typed to a workspace that has yet to begin is among them, and one its machine put back is not taken now
  for await (const x of earlier) if (x.name === START && !x.parkedBy && !x.heldBack && ++n >= STARTS_AT_ONCE) break
  return n
}

/**
 * How a workspace's agent stands, for the page it shows (`artifacts.get`): what the mark on its card
 * is worked out of, and nothing of what the agent said or was asked.
 */
export async function standsOf(ctx: QueryCtx, ws: Doc<'workspaces'>, machine: Doc<'machines'> | null) {
  const now = await nowOf(ctx, ws._id)
  return { harness: ws.harness, via: ws.via ?? null, facts: await factsOf(ctx, ws, machine, now), milestones: milestonesOf(ws, now) }
}

/**
 * When something last came of a workspace: it changed, or its agent said something, said what it
 * was doing or called. When its page changed is the page's own to say.
 */
export const lastOf = (ws: Doc<'workspaces'>, now: Doc<'workspaceNow'> | null, call: { at: number } | null): number =>
  Math.max(ws.updatedAt, now?.said?.at ?? 0, now?.doing?.at ?? 0, call?.at ?? 0)

/**
 * The steps of its start, each when it first happened: the person asked (the start was made),
 * its machine took the start, the start's run began, It learned the conversation, its agent
 * first said something through It, and how the start's run ended, with the app's exit code.
 */
export const milestonesOf = (ws: Doc<'workspaces'>, now: Doc<'workspaceNow'> | null) => ({
  asked: ws.createdAt,
  claimed: ws.claimedAt ?? null,
  began: ws.beganAt ?? null,
  bound: ws.boundAt ?? null,
  heard: now?.firstHeardAt ?? null,
  ended: ws.ended ? { at: ws.ended.at, outcome: ws.ended.outcome, failure: ws.ended.failure ?? null, code: ws.ended.code ?? null } : null,
})
