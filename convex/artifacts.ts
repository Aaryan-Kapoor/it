import { CODEX_MIN_VERSION, HARNESSES, LIMITS, newer, QUOTA, WAKES, wakesOn } from '@it/protocol'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, type MutationCtx, mutation, type QueryCtx, query } from './_generated/server'
import { dropMissed, pressedAt, type Stop, stopAsPressed } from './actions'
import { removeLater } from './content'
import { artifactBySlug, ownArtifact, requireBrowser, requireCaller, requireMachine, requireMachineOrOwner, requireOwner } from './lib/authz'
import { callOver, callSaid, endCallOn, MOST_OPEN, openCall } from './lib/calls'
import { fail } from './lib/errors'
import { heardFrom, withHeard } from './lib/heard'
import { rateLimit } from './lib/limits'
import { addonNotLoaded } from './lib/listening'
import { log } from './lib/log'
import { lookChanged } from './lib/look'
import { lastOf, standsOf } from './lib/stands'
import { bump } from './lib/tally'
import { faceGoes, followPage, hasCard, nowOf, saidOverFace, showing, workspaceOf, workspaceOfPage } from './lib/workspace'
import { forgetPictures } from './pictures'
import { session } from './schema'
import { turnOf } from './turns'

export const prefixOf = (userId: Id<'users'>, artifactId: Id<'artifacts'>, n?: number) => `u/${userId}/${artifactId}/${n === undefined ? '' : `${n}/`}`

const card = (a: Doc<'artifacts'>, pending: number, machineName: string | null) => ({
  id: a._id,
  slug: a.slug,
  title: a.title,
  version: a.currentVersion ?? null,
  updatedAt: a.updatedAt,
  agent: a.agent ?? null,
  machine: machineName,
  session: a.session ?? null,
  pending,
  pinned: a.pinned ?? false,
  folder: a.folder ?? null,
  order: a.order ?? null,
  // Which page of It's own tour this is, where it is one and has not been made anything else since
  tour: a.tour?.name ?? null,
})

/** When a person last stopped a page's agent, by the page's own note of it and its machine's of its conversation, or null where nobody has. */
const stoppedAt = (a: Doc<'artifacts'>, machine: Doc<'machines'> | null): number | null =>
  Math.max(
    a.stoppedThrough ?? 0,
    (machine && !machine.revoked && a.session && (machine.stops ?? []).find((s) => s.harness === a.session?.harness && s.sessionId === a.session?.id)?.at) || 0,
  ) || null

/** When a page's machine was last heard from, or null when it has no connector, its connector said it was stopping, or it was revoked. */
const machineSeenAt = async (ctx: QueryCtx, machine: Doc<'machines'> | null): Promise<number | null> =>
  machine !== null && !machine.revoked && machine.connectorVersion !== undefined && machine.offAt === undefined ? heardFrom(ctx, machine) : null

async function resolve(ctx: QueryCtx, userId: Id<'users'>, ref: { slug?: string; artifactId?: Id<'artifacts'> }) {
  if (ref.artifactId) return ownArtifact(ctx, userId, ref.artifactId)
  if (ref.slug) return (await artifactBySlug(ctx, userId, ref.slug)) ?? fail('not_found', 'No such page.')
  return fail('invalid', 'Say which page, by slug or id.')
}
export const ref = { slug: v.optional(v.string()), artifactId: v.optional(v.id('artifacts')) }
export { resolve as resolveArtifact }

/** Every record of a person's pages, newest first: as many as there may be of both pages and workspaces' own records, which are read with them and are no pages. */
const pagesOf = async (ctx: QueryCtx, userId: Id<'users'>): Promise<Doc<'artifacts'>[]> =>
  (
    await ctx.db
      .query('artifacts')
      // A workspace's own record has a slug that begins with a dot, and no page's does: every page comes after them
      .withIndex('by_user_slug', (q) => q.eq('userId', userId).gte('slug', '/'))
      .take(QUOTA.artifacts + LIMITS.workspaces)
  )
    .filter((a) => a.currentVersion !== undefined && a.workspace === undefined)
    .sort((a, b) => b.updatedAt - a.updatedAt || b._creationTime - a._creationTime)

/**
 * Every page the caller has, newest first, each with how many clicks are waiting. With `lately`
 * false it says neither whether a page's agent is at work nor when it last said something above
 * the page, which `atWork` and `spoken` tell by themselves: an agent's turns and words come far
 * oftener than a page changes, and each had every page sent again to every open tab, as had its
 * machine, twice a minute, for as long as it was at work.
 */
export const list = query({
  args: { lately: v.optional(v.boolean()) },
  handler: async (ctx, { lately }) => {
    const { user } = await requireCaller(ctx)
    const all = await pagesOf(ctx, user._id)
    // The machine each page's conversation runs on, read once for each, for whether a turn of it is running
    const machines = new Map<string, Promise<Doc<'machines'> | null>>()
    // The turn of each page's conversation, as its machine says of it, read once for each conversation
    const turns = new Map<string, ReturnType<typeof turnOf>>()
    // The workspace each page's conversation runs, by the conversation, read once for each
    const workspaces = new Map<string, Promise<Doc<'workspaces'> | null>>()
    // The calls that are open, every one of them, read once: each page says the one made for it (attention.ts)
    const calls = new Map<string, Doc<'calls'>>()
    for (const c of await ctx.db
      .query('calls')
      .withIndex('by_user_open', (q) => q.eq('userId', user._id).eq('open', true))
      .take(MOST_OPEN))
      calls.set(c.artifactId, c)
    // All of it is asked for at once: one after another, each reading waits for the one before it
    return Promise.all(
      all.map(async (a) => {
        if (a.machineId && !machines.has(a.machineId)) machines.set(a.machineId, ctx.db.get(a.machineId))
        const its = a.machineId ? machines.get(a.machineId)! : null
        const conversation = a.machineId && a.session ? JSON.stringify([a.machineId, a.session.harness, a.session.id]) : null
        if (conversation && !workspaces.has(conversation)) workspaces.set(conversation, workspaceOf(ctx, a.machineId!, a.session!.harness, a.session!.id))
        if (conversation && lately !== false && !turns.has(conversation))
          turns.set(
            conversation,
            Promise.resolve(its).then((m) => turnOf(ctx, m, a.session)),
          )
        const machine = await its
        const workspace = conversation ? await workspaces.get(conversation)! : null
        const turn = (conversation && (await turns.get(conversation))) || null
        return {
          ...card(a, a.waiting ?? 0, machine?.name ?? null),
          workspace: workspace?.key ?? null,
          // Whether it is the page its workspace shows, and then the name it goes by on the site, which
          // is the workspace's (`nameOfPage`): another of its pages is shown as itself
          ...(workspace?.face === a._id ? { face: true, shownAs: workspace.title } : {}),
          call: calls.has(a._id) ? callSaid(calls.get(a._id)!) : null,
          // What the grid's card goes by to say that the page's agent is at work, as the page's own
          // bar does: the turn of its conversation, when its machine was last heard from, and when a
          // person last stopped it. A machine is heard from twice a minute, and what changes in one
          // card has the whole list sent again to every open tab: so when it was is said only while a
          // turn is running, which is all it is asked for, and a list with no agent at work rests:
          // it is not so much as looked up then, and the list is not read again as a machine says that it is there
          work: {
            turn,
            machineSeenAt: turn && turn.endedAt === null ? await machineSeenAt(ctx, machine) : null,
            stoppedAt: stoppedAt(a, machine),
          },
          // When its agent last said something above the page, which is no change to the page itself
          saidAt: lately === false ? null : (a.said?.at ?? null),
        }
      }),
    )
  },
})

/** How many running turns `atWork` reads at the most: far more of them would have it refused, and with it every page. */
const RUNNING_READ = 1_000
/**
 * The pages whose agent is at work, by their ids: those of a conversation of which a turn is
 * running, as its machine last said. Each with since when, and with when that machine was last heard
 * from, null where it is off: what `list` says of such a page. Whether the machine is still there to
 * say so is judged where it is read. Null in place of all of it where more turns run than are read
 * here, as turns that never ended may come to over time: a page left out would be shown at rest, and
 * the site asks for the whole list then, which says it of every page.
 */
export const atWork = query({
  args: {},
  handler: async (ctx) => {
    const { user } = await requireBrowser(ctx)
    const running = await ctx.db
      .query('turns')
      .withIndex('by_ended', (q) => q.eq('endedAt', undefined))
      .filter((q) => q.eq(q.field('userId'), user._id))
      .take(RUNNING_READ + 1)
    if (running.length > RUNNING_READ) return null
    const seen = new Map(
      await Promise.all(
        [...new Set(running.map((t) => t.machineId))].map(async (id) => {
          const machine = await ctx.db.get(id)
          // Of one that was removed no turn is known any more (`turnOf`)
          return [id, !machine || machine.revoked ? undefined : await machineSeenAt(ctx, machine)] as const
        }),
      ),
    )
    const out: Record<string, { since: number; machineSeenAt: number | null }> = {}
    await Promise.all(
      running.map(async (t) => {
        const at = seen.get(t.machineId)
        if (at === undefined) return
        const pages = await ctx.db
          .query('artifacts')
          .withIndex('by_user_conversation', (q) => q.eq('userId', user._id).eq('session.harness', t.harness).eq('session.id', t.sessionId))
          .take(QUOTA.artifacts)
        for (const a of pages)
          if (a.machineId === t.machineId && a.currentVersion !== undefined && a.workspace === undefined) out[a._id] = { since: t.since, machineSeenAt: at }
      }),
    )
    return out
  },
})

/** The pages whose agent said something above them after they last changed, by their ids, each with when: of any other, when it changed says as much. */
export const spoken = query({
  args: {},
  handler: async (ctx) => {
    const { user } = await requireBrowser(ctx)
    return Object.fromEntries((await pagesOf(ctx, user._id)).flatMap((a) => (a.said && a.said.at > a.updatedAt ? [[a._id, a.said.at]] : []))) as Record<
      string,
      number
    >
  },
})

/**
 * A page, as the site shows it and as `it read` prints it. A screen that shows the page asks
 * this again after every change to it, to its state and to its machine's record, and a machine
 * says it is alive every half minute: so no more is read here than is told. With `history`
 * false the versions are not read at all, each of which holds the list of its files, and how
 * the state stands is read from the small record of its revision, never from the state.
 */
/**
 * The conversations on the person's machines that are open and have not loaded It's add-on,
 * of those that have pages here: for the site to ask the person to load it there. Each is said
 * by its pages alone, and never by the conversation's own id.
 */
export const notLoaded = query({
  args: {},
  handler: async (ctx) => {
    const caller = await requireCaller(ctx)
    // The owner's browsers alone are asked to do this, and a screen is told of none
    if (caller.kind !== 'browser' || caller.session.role !== 'owner') return []
    const { user } = caller
    const machines = await ctx.db
      .query('machines')
      .withIndex('by_user', (q) => q.eq('userId', user._id).eq('revoked', false))
      .take(QUOTA.machines)
    const found: { harness: string; slugs: string[]; title: string; seenAt: number }[] = []
    for (const said of machines) {
      if (!said.notLoaded?.length) continue
      const machine = await withHeard(ctx, said)
      for (const c of said.notLoaded) {
        if (!addonNotLoaded(machine, { harness: c.harness, id: c.sessionId })) continue
        const pages = (
          await ctx.db
            .query('artifacts')
            .withIndex('by_user_conversation', (q) => q.eq('userId', user._id).eq('session.harness', c.harness).eq('session.id', c.sessionId))
            .take(QUOTA.artifacts)
        ).filter((a) => a.machineId === machine._id && a.workspace === undefined)
        if (!pages.length) continue
        pages.sort((x, y) => y.updatedAt - x.updatedAt)
        // With when its machine was last heard from, for the site to let it go once the machine is quiet
        found.push({ harness: c.harness, slugs: pages.map((a) => a.slug), title: pages[0]!.title, seenAt: machine.lastSeenAt })
      }
    }
    return found
  },
})

export const get = query({
  args: { ...ref, history: v.optional(v.boolean()) },
  handler: async (ctx, { history, ...args }) => {
    const caller = await requireCaller(ctx)
    const { user } = caller
    const a = await resolve(ctx, user._id, args)
    // The versions that can be gone back to are read by themselves: the one that is shown and
    // the ones kept from before it, which are never more than may be kept. Read together with
    // the publishes that were begun and not finished, a few of those hid them, and a dozen hid
    // every one. Of the unfinished, the newest two are listed with them.
    const ofStatus = (status: Doc<'versions'>['status'], most: number) =>
      ctx.db
        .query('versions')
        .withIndex('by_artifact_status', (q) => q.eq('artifactId', a._id).eq('status', status))
        .order('desc')
        .take(most)
    const versions =
      history === false
        ? []
        : [...(await ofStatus('live', 1)), ...(await ofStatus('retired', LIMITS.versionsKept)), ...(await ofStatus('staging', 2))].sort((x, y) => y.n - x.n)
    const noted = await ctx.db
      .query('revisions')
      .withIndex('by_artifact', (q) => q.eq('artifactId', a._id))
      .unique()
    // A record of the revision from before it kept when the agent last wrote, or none at all,
    // says nothing of that: the state is read for it then, until it is next written. Of the
    // two revisions the later is the page's: the state's own moves only when its agent writes
    const read =
      noted?.agentAt === undefined
        ? await ctx.db
            .query('states')
            .withIndex('by_artifact', (q) => q.eq('artifactId', a._id))
            .unique()
        : null
    const state =
      noted?.agentAt !== undefined
        ? { revision: noted.revision, agentAt: noted.agentAt }
        : read || noted
          ? { revision: Math.max(noted?.revision ?? 0, read?.revision ?? 0), agentAt: read?.agentAt }
          : null
    const machine = a.machineId ? await withHeard(ctx, await ctx.db.get(a.machineId)) : null
    /** The workspace that shows this page, for a browser, which may open the page as itself; and the same where it has a card. */
    const shows = caller.kind === 'browser' ? await showing(ctx, a) : null
    const over = shows && hasCard(shows) ? shows : null
    const open = await openCall(ctx, a._id)
    const call = open ? callSaid(open) : null
    const workspaceCall = await callOver(ctx, over, machine)
    return {
      ...card(a, a.waiting ?? 0, machine?.name ?? null),
      // Only this page's app readiness is shared with its readers, including paired screens.
      connection: connection(machine, a),
      // Which of the person's machines has the page, by what the machine itself knows itself
      // by: a machine tells its own page from one on another by this, and never by a name,
      // which two machines may share
      machineId: a.machineId ?? null,
      // Where the page's conversation is in an agent app It can reopen a closed conversation of:
      // the machine that would do it, and whether the person has switched that on there
      wake:
        machine !== null &&
        !machine.revoked &&
        wakesOn(machine.system, machine.reopens) &&
        a.session &&
        (machine.wanted ?? []).includes(a.session.harness) &&
        (machine.harnesses ?? []).some((h) => h.id === a.session?.harness && (h.addon === 'connected' || h.addon === 'needs_approval')) &&
        (WAKES as readonly string[]).includes(a.session.harness)
          ? { machineId: machine._id, harness: a.session.harness, on: (machine.wakes ?? []).some((w) => w.harness === a.session?.harness) }
          : null,
      // When the page's agent last changed it: published it, or wrote its state. What was done on
      // the page before then has, as far as can be seen from here, been answered there.
      answeredAt: Math.max(a.updatedAt, state?.agentAt ?? 0, a.said?.at ?? 0),
      // What its agent last said above the page, for an answer that has no place on the page itself
      said: a.said ?? null,
      // Whether the page's conversation is running now because It reopened it, which is what can be stopped from here
      run: running(machine, a),
      // Whether a turn of the page's conversation is running, as its machine says of a conversation
      // it handed something to: since when, and when it ended. Null where the machine has said nothing of it
      turn: await turnOf(ctx, machine, a.session),
      // Why it could not be reopened, the last time that was tried and did not work, and when
      wakeFailed: failed(machine, a),
      // Whether its conversation can hear what is done on it: 'not_loaded' where it is open and
      // has not loaded It's add-on, and null where It cannot say. The site reads it in one place
      listening: (addonNotLoaded(machine, a.session) ? 'not_loaded' : null) as 'yes' | 'no' | 'not_loaded' | null,
      // And when a person last stopped it, so that the page can say so of what was done before
      // then. The page keeps that moment itself, and goes on saying it when it has changed
      // conversation or machine since: what was dropped by the stop was stopped, and did not fail.
      // (With it, where that stop stands in the order the person's clicks and stops are written
      // in, by which the page tells what was done before it whatever the clock says. Null where
      // the stop is from before stops had a place in it.)
      ...lastStop(machine, a),
      // When the machine whose agent made this page was last heard from, for the site to judge
      // whether it is there to hear a click. Null when it has no connector, its connector said
      // it was stopping, or it was revoked.
      machineSeenAt: await machineSeenAt(ctx, machine),
      // Its machine is there and hands nothing to an agent for now, and why: what is done on the
      // page waits for that to change, and neither opening the conversation nor reopening it helps
      addonRuntime: a.session && machine && !machine.revoked ? (machine.harnesses?.find((h) => h.id === a.session?.harness)?.runtime ?? null) : null,
      machinePaused: machine !== null && !machine.revoked ? (machine.paused ?? null) : null,
      // The machine it was made on is no longer one of the person's. What is done on it reaches
      // its conversation only where that is open on one of their machines.
      machineGone: a.machineId !== undefined && (machine === null || machine.revoked),
      // The workspace the page's conversation runs, by its id, where it was started from It
      workspace: await workspaceOfPage(ctx, a),
      // The call its agent has open for it, where it has one (attention.ts)
      call,
      // And the one it has open for the workspace that shows this page, as the workspace's card
      // says it to every browser: its sentence, which a screen is shown and does not answer
      workspaceCall,
      // And how that workspace's agent stands, of which the card's mark is worked out: a screen opens the page with no seat over it to say so
      workspaceStands: over ? await standsOf(ctx, over, machine) : null,
      // And when something last came of that workspace, which its card and the bar over it go by with the
      // page's own changes, and whether the person archived it, which is said wherever its page is open
      shownBy: shows
        ? { updatedAt: lastOf(shows, await nowOf(ctx, shows._id), workspaceCall ?? (over ? call : null)), archived: shows.archivedAt !== undefined }
        : null,
      stateRevision: state?.revision ?? 0,
      versions: versions.map((x) => ({ n: x.n, bytes: x.bytes, files: x.files.length, status: x.status, createdAt: x.createdAt })),
    }
  },
})

/**
 * An agent says something above a page, in a line of its own words: an answer that has no
 * place on the page itself, shown where the person is looking. Each one takes the place of the
 * one before, and saying nothing takes it away. Said above the page a workspace shows, it is said
 * in the workspace too (`saidOverFace`).
 */
export const say = mutation({
  args: { slug: v.string(), text: v.string() },
  handler: async (ctx, { slug, text }) => {
    const { user, machine } = await requireMachine(ctx)
    await rateLimit(ctx, 'patchState', user._id)
    const a = await resolve(ctx, user._id, { slug })
    const said = text.trim()
    if (said.length > LIMITS.saidText)
      fail('limit', `What is said above a page is at most ${LIMITS.saidText} characters. Put anything longer on the page itself.`)
    const at = Date.now()
    await ctx.db.patch(a._id, { said: said ? { text: said, at } : undefined })
    await saidOverFace(ctx, a, machine._id, said, at)
    return { said: said !== '' }
  },
})

/** Requests deletion of a page already checked by its caller, in the same transaction. */
export async function removeArtifact(ctx: MutationCtx, a: Doc<'artifacts'>) {
  // Its waiting clicks stop counting against the person the moment it is gone
  if (a.waiting) await bump(ctx, a.userId, { waiting: -a.waiting })
  // What was sent to the bell about the page goes from the bell with it. Left there, it
  // offers a button for a page that is gone: the tour's last notice outlived the tour so.
  // The rest go in the bounded cleanup of this page, however old they are.
  const told = await ctx.db
    .query('notifications')
    .withIndex('by_artifact', (q) => q.eq('artifactId', a._id))
    .order('desc')
    .take(300)
  for (const n of told) if (n.artifactId === a._id && !n.dismissedAt) await ctx.db.patch(n._id, { dismissedAt: Date.now() })
  // A display locked to the page is locked no more, whoever deleted it, and says so to whoever is
  // at it: there is no page left to keep to
  const displays = await ctx.db
    .query('displays')
    .withIndex('by_user', (q) => q.eq('userId', a.userId))
    .take(QUOTA.displays)
  for (const d of displays) if (d.lockedTo?.artifactId === a._id) await ctx.db.patch(d._id, { lockedTo: undefined, lockEnded: Date.now() })
  // A workspace that showed it shows the page of its conversation opened before it, where there is one
  await faceGoes(ctx, a)
  const job = await ctx.db.insert('deletions', { userId: a.userId, artifactId: a._id, slug: a.slug, title: a.title, requestedAt: Date.now(), attempts: 0 })
  await ctx.db.delete(a._id)
  // Its pictures go in this same step, and not with the rest a moment later: no screen that was told of one is given it from here on
  await forgetPictures(ctx, a._id)
  await ctx.scheduler.runAfter(0, internal.retention.purgeArtifact, { artifactId: a._id, deletionId: job })
  // A publish of this page may be under way, with a grant that is still good
  await removeLater(ctx, prefixOf(a.userId, a._id), { grantMayBeLive: true, deletionId: job })
  return { job }
}

/** Requests deletion and returns its receipt. Completion waits for the records and files to be removed. */
export const remove = mutation({
  args: ref,
  handler: async (ctx, args) => {
    const { user } = await requireMachineOrOwner(ctx)
    const a = await resolve(ctx, user._id, args)
    await rateLimit(ctx, 'remove', user._id)
    return removeArtifact(ctx, a)
  },
})

/**
 * Gives a page to the conversation that is showing it. A conversation that brings a page up for
 * its person is the one they are talking to, also where another conversation made the page
 * the day before: what they then do on it must come to the one in front of them, and not to
 * one that is closed. Asked by the conversation that has it already, nothing changes.
 *
 * With `unowned`, the page is given only while no conversation has it, and that is told in the
 * same transaction that gives it: a page that a conversation made before OpenCode had loaded
 * It's add-on goes to the OpenCode conversation that next names it, and never away from one
 * that showed it or took it in the moment between. Such a page stays a tour's where it is one:
 * the tour that made it carries on in that conversation.
 */
export const take = mutation({
  args: { ...ref, session, agent: v.optional(v.string()), unowned: v.optional(v.boolean()) },
  handler: async (ctx, { session: mine, agent, unowned, ...which }) => {
    const { user, machine } = await requireMachine(ctx)
    const a = await resolve(ctx, user._id, which)
    if (unowned && a.session) return { took: false }
    return takePage(ctx, a, machine, mine, agent, unowned === true)
  },
})

/** Changes the owner inside the transaction that validated the requested operation. */
export async function takePage(
  ctx: MutationCtx,
  a: Doc<'artifacts'>,
  machine: Doc<'machines'>,
  mine: { harness: string; id: string },
  agent?: string,
  /** Whether a page that is a tour's stays one: where it had no conversation, and is given to its first. */
  keepTour = false,
) {
  // A conversation is named here in as many characters as publishing takes one in. A longer
  // name is kept whole on the page and cut short where the machine says the conversation is
  // running, so the page would never be seen to run and could not be stopped; and it is read
  // with every page of the person's, each time they are listed.
  if (mine.harness.length > 40 || mine.id.length > 200) fail('invalid', 'That is not a session.')
  if (a.tour !== null && !keepTour) await ctx.db.patch(a._id, { tour: null })
  if (a.machineId === machine._id && a.session?.harness === mine.harness && a.session?.id === mine.id) return { took: false }
  await rateLimit(ctx, 'take', a.userId)
  await handTo(ctx, a, machine, mine, agent?.slice(0, 60) ?? a.agent)
  return { took: true }
}

/** Gives a page to a conversation, with the clicks already waiting on it. */
async function handTo(ctx: MutationCtx, a: Doc<'artifacts'>, machine: Doc<'machines'>, to: { harness: string; id: string }, agent: string | undefined) {
  await ctx.db.patch(a._id, { machineId: machine._id, session: to, agent })
  // A call the conversation it had before made for it is not the new one's to be answered
  if (a.workspace === undefined) await endCallOn(ctx, a._id, 'handed')
  // A workspace's own record goes only where its conversation carries on (`carryOn`), and the workspace with it
  await followPage(ctx, a, { machineId: machine._id, session: to })
  // Clicks already waiting on the page go where the page went
  await ctx.scheduler.runAfter(0, internal.actions.readdress, { artifactId: a._id })
}

/**
 * A conversation on this machine carries on as another. T3 Code runs a conversation for each of
 * its threads, and a thread that is switched to another agent app runs another conversation from
 * then on, under another id: the connector, which T3 Code tells which conversations a thread
 * has run, says which conversation the earlier one is now. Every page the earlier one has on
 * this machine goes to the later one, as when a conversation takes a page, with what is waiting
 * on it. A page the earlier one has on another machine stays where it is: the conversation there
 * is another, whatever its id.
 */
export const carryOn = mutation({
  args: { from: session, to: session },
  handler: async (ctx, { from, to }) => {
    const { user, machine } = await requireMachine(ctx)
    for (const s of [from, to]) if (s.harness.length > 40 || s.id.length > 200) fail('invalid', 'That is not a session.')
    // Only an agent app's conversations carry on as others: a workspace's own record that It has
    // not yet bound to a conversation is bound only by `workspaces.bind`, with its checks
    for (const s of [from, to]) if (!(HARNESSES as readonly string[]).includes(s.harness)) fail('invalid', 'That is not a session.')
    if (from.harness === to.harness && from.id === to.id) return { moved: 0 }
    // A workspace's conversation carries on only into one that no other workspace runs in, as
    // binding refuses it: nothing moves, and both stay as they were
    const moving = await workspaceOf(ctx, machine._id, from.harness, from.id)
    const there = await workspaceOf(ctx, machine._id, to.harness, to.id)
    if (moving && there && there._id !== moving._id) {
      log('workspace.follow_refused', { workspaceId: moving._id, machineId: machine._id, reason: 'taken' }, 'warn')
      fail('conflict', 'That conversation is another workspace.', { taken: true })
    }
    const pages = (
      await ctx.db
        .query('artifacts')
        .withIndex('by_user_conversation', (q) => q.eq('userId', user._id).eq('session.harness', from.harness).eq('session.id', from.id))
        .take(QUOTA.artifacts)
    ).filter((a) => a.machineId === machine._id)
    if (!pages.length) return { moved: 0 }
    await rateLimit(ctx, 'take', user._id)
    for (const a of pages) {
      // As when a conversation takes a page, the page is no tour's from then on
      if (a.tour !== null && a.tour !== undefined) await ctx.db.patch(a._id, { tour: null })
      // The app's name goes with it, where the page goes by that name, and a name the agent gave it stays
      await handTo(ctx, a, machine, to, a.agent === undefined || a.agent === from.harness ? to.harness : a.agent)
    }
    return { moved: pages.length }
  },
})

type Connection = {
  harness: string
  state: 'disconnected' | 'connecting' | 'needs_approval' | 'disabled' | 'error' | 'unavailable' | 'too_old' | 'connected' | 'unknown'
  queue: boolean
}

/** The owning app's reported capability, without claiming that this conversation is open. */
function connection(machine: Doc<'machines'> | null, a: Doc<'artifacts'>): Connection | null {
  if (!machine || machine.revoked || !a.session) return null
  const harness = a.session.harness
  if (!(machine.wanted ?? []).includes(harness)) return { harness, state: 'disconnected', queue: false }
  const report = machine.harnesses?.find((h) => h.id === harness)
  let state: Connection['state'] = 'unknown'
  switch (report?.addon) {
    case 'not_connected':
      state = 'connecting'
      break
    case 'needs_approval':
    // Turned off in the app on that machine: not connecting, and not to be waited for
    case 'disabled':
    case 'error':
    case 'unavailable':
    case 'too_old':
    case 'connected':
      state = report.addon
  }
  // An unreadable version proves nothing about whether the app supports queued clicks.
  const queue =
    harness === 'codex' &&
    (state === 'connected' || state === 'needs_approval') &&
    /^v?\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(report?.version ?? '') &&
    !newer(CODEX_MIN_VERSION, report?.version)
  return { harness, state, queue }
}

/** The reopened run of a page's conversation, where its machine says one is under way. */
function running(machine: Doc<'machines'> | null, a: Doc<'artifacts'>): { since: number; stopping: boolean; identity: string; note: string | null } | null {
  if (!machine || machine.revoked || !a.session) return null
  const run = (machine.runs ?? []).find((r) => r.harness === a.session?.harness && r.sessionId === a.session?.id)
  return run
    ? {
        since: run.since,
        stopping: run.stop === true,
        identity: JSON.stringify([machine._id, run.harness, run.sessionId, run.run ?? run.since]),
        // How it was reopened, where that is not as the person chose: the bar says it beside the run
        note: run.note ?? null,
      }
    : null
}

/** Why a page's conversation could not be reopened, where its machine last said that it could not. */
function failed(machine: Doc<'machines'> | null, a: Doc<'artifacts'>): { at: number; why: string } | null {
  if (!machine || machine.revoked || !a.session) return null
  const f = (machine.fails ?? []).find((x) => x.harness === a.session?.harness && x.sessionId === a.session?.id)
  return f ? { at: f.at, why: f.why } : null
}

/**
 * The last stop a page tells of: the page's own, or the one noted with its machine for the
 * conversation it belongs to now, whichever was written later. One with a place in the order the
 * person's clicks and stops are written in is later than one without, and two without are told
 * apart by the clock, as they were when they were made.
 */
function lastStop(machine: Doc<'machines'> | null, a: Doc<'artifacts'>): { stoppedAt: number | null; stoppedSequence: number | null } {
  const noted =
    machine && !machine.revoked && a.session ? (machine.stops ?? []).find((s) => s.harness === a.session?.harness && s.sessionId === a.session?.id) : undefined
  const stops: Stop[] = [...(a.stoppedThrough ? [{ at: a.stoppedThrough, sequence: a.stoppedSequence }] : []), ...(noted?.at ? [noted] : [])]
  const last = stops.sort((x, y) => (y.sequence ?? 0) - (x.sequence ?? 0) || y.at - x.at)[0]
  return { stoppedAt: last?.at ?? null, stoppedSequence: last?.sequence ?? null }
}

/** How many stopped conversations a machine remembers: the last few, which is as many as anyone stops in a day. */
export const STOPS_KEPT = 40

/**
 * Stops the agent that It reopened for a page: the machine running it is told, and ends it.
 * What was waiting for that conversation by now is not reopened for either, so that stopping
 * stops, and the next thing done on the page reopens it as before. Any browser that can use the
 * page can stop it, since stopping asks less of an agent than a click does, except where the
 * page's conversation is a workspace's: that agent is stopped only from the owner's own
 * browsers, here as in the workspace itself. A machine cannot, so no agent stops another.
 */
export const stop = mutation({
  args: {
    artifactId: v.id('artifacts'),
    expectedRun: v.optional(v.string()),
    /** When Stop was pressed, by the backend's clock as the browser had learned it, and how far out that can be: a stop may wait in the browser for It. */
    madeAt: v.optional(v.number()),
    madeWithin: v.optional(v.number()),
    expectedSession: v.optional(v.string()),
  },
  handler: async (ctx, { artifactId, expectedRun, madeAt: said, madeWithin, expectedSession }) => {
    const c = await requireBrowser(ctx, expectedSession)
    const { user, session } = c
    const a = await ownArtifact(ctx, user._id, artifactId)
    if (session.role !== 'owner' && (await workspaceOfPage(ctx, a)) !== null) fail('forbidden', 'Only a browser paired as yours can stop a workspace’s agent.')
    const machine = a.machineId ? await ctx.db.get(a.machineId) : null
    const run = running(machine, a)
    if (!machine || !run) return { stopping: false }
    if (expectedRun === undefined) fail('conflict', 'Reload It before stopping this agent, so the request names the run you saw.', { reload: true })
    if (run.identity !== expectedRun) return { stopping: false }
    if (run.stopping) return { stopping: true }
    const dropped = await stopConversation(ctx, user._id, machine, a, pressedAt(c, said, madeWithin))
    log('run.stop_asked', { userId: user._id, artifactId, dropped })
    return { stopping: true }
  },
})

/**
 * Stops a page's conversation on its machine, which must have one: the run It holds of it, where
 * there is one, is told to end, and what waits for the conversation from before now goes with
 * the stop, on that page and on every other page of the conversation's. Answers how many waiting
 * clicks the first step dropped. Shared by Stop above a page and Stop in a workspace, whose own
 * record is addressed to its conversation as a page is. `pressed` is when the person stopped it,
 * which for a stop that waited in a browser is before now: what they did after that is kept.
 */
export async function stopConversation(ctx: MutationCtx, userId: Id<'users'>, machine: Doc<'machines'>, a: Doc<'artifacts'>, pressed: number): Promise<number> {
  const is = (r: { harness: string; sessionId: string }) => r.harness === a.session?.harness && r.sessionId === a.session?.id
  const stopped = (machine.runs ?? []).find(is)
  // Its place among the person's clicks and stops, taken as it is written: every click written
  // before this step is before the stop and every click written after it is after, whatever
  // the backend's clock says of either. The clock's moment is kept beside it, for what is
  // shown, and for a click that a browser held and sends after a stop it was made before.
  const { at, sequence, missed } = await stopAsPressed(ctx, userId, pressed)
  const now = Date.now()
  await ctx.db.patch(machine._id, {
    runs: (machine.runs ?? []).map((r) => (is(r) ? { ...r, stop: true } : r)),
    // Kept with the run's name, so that the machine is told of it whenever it says that run is over, however often it says so
    stops: [
      ...(machine.stops ?? []).filter((r) => !is(r)),
      {
        harness: a.session!.harness,
        sessionId: a.session!.id,
        at: now,
        ...(at < now ? { pressed: at } : {}),
        sequence,
        ...(stopped?.run ? { run: stopped.run } : {}),
      },
    ].slice(-STOPS_KEPT),
  })
  // What was still waiting for that conversation goes with the stop: the person stopped the
  // agent, and did not mean it to take up, an hour later, what they had done before that.
  // Left waiting, each such thing was counted on the page for a month with no way to clear
  // it, and was handed over all the same the next time its conversation was opened.
  // Whether nobody has them yet or the machine has them in hand: while a conversation runs
  // because It reopened it, everything of its that a machine holds is held for that very
  // run, as what it was started with or as what its add-on is about to be given. Both are
  // what the person is stopping. Left out, what the add-on held came back with the next click.
  // A page may have hundreds waiting, and one step drops so many: the rest follow in steps of
  // their own, up to the stop's place in the order and no further, so that what the person does
  // on the page after stopping is kept.
  // A conversation may have made several pages, and it is the conversation that is stopped:
  // what waits on any of them goes. Each page keeps the moment for good: what was done on it
  // up to now is delivered to nobody, also where the page changes hands before the steps
  // below have come to all of it.
  const pages = (
    await ctx.db
      .query('artifacts')
      .withIndex('by_machine', (q) => q.eq('machineId', machine._id))
      .collect()
  ).filter((p) => p._id !== a._id && p.session !== undefined && is({ harness: p.session.harness, sessionId: p.session.id }))
  for (const p of [a, ...pages]) await ctx.db.patch(p._id, { stoppedThrough: at, stoppedSequence: sequence })
  // A call the conversation had open, for any of its pages or for the workspace it is, is about what the stop ends
  for (const p of [a, ...pages]) await endCallOn(ctx, p._id, 'stopped')
  const rest = { userId, machineId: machine._id, session: a.session!, at, sequence }
  const dropped = await dropWaiting(ctx, userId, machine._id, a.session!, { at, sequence }, a._id)
  await dropMissed(ctx, missed)
  if (dropped.more) await ctx.scheduler.runAfter(0, internal.artifacts.dropRest, { ...rest, artifactId: a._id })
  // And what waits on each of its other pages, read by the page in a step of its own: a click
  // there may be addressed to nobody for the moment, and is then found no other way
  for (const p of pages) if ((p.waiting ?? 0) > 0) await ctx.scheduler.runAfter(0, internal.artifacts.dropRest, { ...rest, artifactId: p._id })
  return dropped.count
}

/**
 * How many waiting clicks one step drops, of every way a click can be waiting taken together.
 * A click carries up to 32 KB, and the backend counts it once when it is read and once more
 * when it is changed, against the 16 MB it lets one step read: a hundred of the largest are
 * well within that. A hundred of each way, which is what a step once took, came to six hundred,
 * and the backend refused the step whole, the word to the machine to stop with it.
 */
const DROP_AT_ONCE = 100

/**
 * Drops what is waiting for a conversation that the person stopped, as far as one step goes:
 * the clicks made up to the stop, whether nobody has them yet or a machine has them in hand.
 * Says how many it dropped, and whether there may be more.
 *
 * Only what is addressed to the machine the conversation was stopped on, or was set aside by
 * it: a conversation of the same name on another of the person's machines is another
 * conversation, which nobody stopped.
 *
 * What was waiting at the stop is what was written before it, in the order the person's clicks
 * and stops are written in: every step reads by the stop's place in that order, however many
 * steps it takes and whatever the clock does in between. A click with no place was recorded
 * before clicks had one, and is before the stop.
 *
 * A step with no place to go by is of a stop made before stops had one. It takes only the
 * clicks of that time, every click with a place having been written after that stop, and of
 * those the ones made up to the stop's moment, which is what such a stop covers wherever a
 * click is judged against it (`madeBefore`): by when the person made it, so that a click a
 * browser held from before the stop goes with it though it arrived with a later time than the
 * stop's, and one kept before It kept when a click was made by when it arrived.
 *
 * Either way a step reads only what it drops, by an index: nothing is read and then left where
 * it is, so no number of clicks that a stop keeps can stand in front of one it takes, and a step
 * that drops nothing has nothing left to drop.
 */
async function dropWaiting(
  ctx: MutationCtx,
  userId: Id<'users'>,
  machineId: Id<'machines'>,
  of: { harness: string; id: string },
  { at, sequence }: Stop,
  /** The page the stop was asked from: everything that waits on it from before the stop goes, however it is addressed. */
  artifactId?: Id<'artifacts'>,
): Promise<{ count: number; more: boolean }> {
  // What a stop takes of the clicks that wait in one way, as the readings of an index that hold
  // exactly that. A stop with a place takes everything before it, in one reading. A stop with
  // none takes, of the clicks that have none either, those made up to its moment, and those
  // with no word of when they were made that arrived up to it: two readings, since the second
  // are kept apart from the first, before every time a click can have been made at
  const readings = sequence === undefined ? (['made', 'arrived'] as const) : (['placed'] as const)
  let count = 0
  // How many of them still counted as waiting for the person: all but those of a page that has
  // been deleted meanwhile, which gave back everything that was waiting on it when it went
  let tallied = 0
  let more = false
  const drop = async (batch: Doc<'actions'>[]) => {
    for (const x of batch) {
      await ctx.db.patch(x._id, {
        delivery: 'handed_off',
        route: 'stopped',
        stoppedSequence: sequence,
        handedAt: Date.now(),
        outcome: 'failed',
        leaseMachineId: undefined,
        leaseExpiresAt: undefined,
      })
      count++
      // It stops counting as waiting, on its page and for the person, as any click does that is no longer waiting
      const page = await ctx.db.get(x.artifactId)
      if (page) {
        await ctx.db.patch(page._id, { waiting: Math.max(0, (page.waiting ?? 0) - 1) })
        tallied++
      }
    }
  }
  for (const delivery of ['pending', 'leased'] as const)
    for (const [addressed, aside] of [
      [machineId, undefined],
      [undefined, machineId],
    ] as const)
      for (const reading of readings) {
        // What this step may take has been taken: whatever waits in the ways not yet looked at is the next step's
        const room = DROP_AT_ONCE - count
        if (room <= 0) {
          more = true
          break
        }
        // Written after the stop: the person did that knowing the agent was stopped, and it is kept
        const batch = await ctx.db
          .query('actions')
          .withIndex('by_user_route_sequence', (q) => {
            const waiting = q
              .eq('userId', userId)
              .eq('delivery', delivery)
              .eq('harness', of.harness)
              .eq('sessionId', of.id)
              .eq('machineId', addressed)
              .eq('parkedBy', aside)
            if (sequence !== undefined) return waiting.lt('sequence', sequence)
            const unplaced = waiting.eq('sequence', undefined)
            return reading === 'made' ? unplaced.gte('madeAt', 0).lte('madeAt', at) : unplaced.eq('madeAt', undefined).lte('createdAt', at)
          })
          .take(room)
        if (batch.length === room) more = true
        await drop(batch)
      }
  // And whatever else waits on the page the stop was asked from, from before the stop: a click
  // that is addressed to nobody for the moment, as one is while its page changes hands, or
  // that has been addressed afresh since. Read by the page, so that nothing of another page
  // stands in front of it.
  if (artifactId)
    for (const delivery of ['pending', 'leased'] as const)
      for (const reading of readings) {
        const room = DROP_AT_ONCE - count
        if (room <= 0) {
          more = true
          break
        }
        const batch = await ctx.db
          .query('actions')
          .withIndex('by_artifact_delivery_sequence', (q) => {
            const waiting = q.eq('artifactId', artifactId).eq('delivery', delivery)
            if (sequence !== undefined) return waiting.lt('sequence', sequence)
            const unplaced = waiting.eq('sequence', undefined)
            return reading === 'made' ? unplaced.gte('madeAt', 0).lte('madeAt', at) : unplaced.eq('madeAt', undefined).lte('createdAt', at)
          })
          .take(room)
        if (batch.length === room) more = true
        await drop(batch)
      }
  if (tallied) await bump(ctx, userId, { waiting: -tallied })
  return { count, more: more && count > 0 }
}

/**
 * The rest of what a stop drops, a step at a time, until none that was waiting at the stop is
 * left. Each step is given the stop's place in the order the person's clicks and stops are
 * written in, and gives the next the same. A step with none is of a stop made before stops had
 * one: left to run by It before this, or begun by `clearOldStops`.
 */
export const dropRest = internalMutation({
  args: {
    userId: v.id('users'),
    machineId: v.id('machines'),
    session,
    at: v.number(),
    sequence: v.optional(v.number()),
    artifactId: v.optional(v.id('artifacts')),
  },
  handler: async (ctx, { userId, machineId, session: of, at, sequence, artifactId }) => {
    const dropped = await dropWaiting(ctx, userId, machineId, of, { at, sequence }, artifactId)
    if (dropped.more) await ctx.scheduler.runAfter(0, internal.artifacts.dropRest, { userId, machineId, session: of, at, sequence, artifactId })
    return null
  },
})

/** How many machines one step of `clearOldStops` sees to: each keeps forty stops at the most, and a step may leave a thousand others to run. */
const MACHINES_AT_ONCE = 10

/**
 * Sees to the stops that machines keep from before stops had a place in the order clicks and
 * stops are written in. Such a stop covers the clicks of its time that were made up to its
 * moment, and nothing judged against it is delivered: it is marked as stopped where a machine
 * asks for it by name, and a conversation that may be reopened is not offered it. The steps It
 * ran for such a stop then went by when a click arrived, so that one a browser had held, which
 * arrived before the stop with a later time than the stop's, was left waiting: counted on its
 * page, and read past at every asking for what was made since. Here each such stop is given a
 * step of its own, which takes what it covers as every other place judges that, a hundred at a
 * time until none is left.
 *
 * Run once these functions are loaded, and every hour. A machine is marked once its stops have
 * their steps, and no stop is made without a place any more, so once every machine has been seen
 * to this reads nothing.
 */
export const clearOldStops = internalMutation({
  args: {},
  handler: async (ctx) => {
    const machines = await ctx.db
      .query('machines')
      .withIndex('by_stops_cleared', (q) => q.eq('stopsCleared', undefined))
      .take(MACHINES_AT_ONCE)
    for (const machine of machines) {
      for (const stop of machine.stops ?? [])
        if (stop.sequence === undefined)
          await ctx.scheduler.runAfter(0, internal.artifacts.dropRest, {
            userId: machine.userId,
            machineId: machine._id,
            session: { harness: stop.harness, id: stop.sessionId },
            at: stop.at,
          })
      await ctx.db.patch(machine._id, { stopsCleared: true })
    }
    // Each step takes what it saw to out of the list it reads from, so the next starts afresh
    if (machines.length === MACHINES_AT_ONCE) await ctx.scheduler.runAfter(0, internal.artifacts.clearOldStops, {})
    return null
  },
})

/** Pinning, folders and order: how the person arranges their pages. */
export const organize = mutation({
  args: { artifactId: v.id('artifacts'), pinned: v.optional(v.boolean()), folder: v.optional(v.union(v.string(), v.null())), order: v.optional(v.number()) },
  handler: async (ctx, { artifactId, pinned, folder, order }) => {
    const { user } = await requireOwner(ctx)
    const a = await ownArtifact(ctx, user._id, artifactId)
    if (typeof folder === 'string' && folder.length > 60) fail('invalid', 'A folder name is at most 60 characters.')
    await ctx.db.patch(a._id, {
      ...(pinned === undefined ? {} : { pinned }),
      ...(folder === undefined ? {} : { folder: folder === null ? undefined : folder }),
      ...(order === undefined ? {} : { order }),
    })
    return null
  },
})

/** Goes back to an earlier version whose bytes are still kept. */
export const rollback = mutation({
  args: { slug: v.string(), version: v.number() },
  handler: async (ctx, { slug, version }) => {
    const { user } = await requireMachineOrOwner(ctx)
    const a = (await artifactBySlug(ctx, user._id, slug)) ?? fail('not_found', 'No such page.')
    const target = await ctx.db
      .query('versions')
      .withIndex('by_artifact_n', (q) => q.eq('artifactId', a._id).eq('n', version))
      .unique()
    if (!target || target.status === 'staging') fail('not_found', 'That version is not kept.')
    if (a.currentVersion !== undefined && a.currentVersion !== version) {
      const live = await ctx.db
        .query('versions')
        .withIndex('by_artifact_n', (q) => q.eq('artifactId', a._id).eq('n', a.currentVersion!))
        .unique()
      if (live) await ctx.db.patch(live._id, { status: 'retired' })
    }
    await ctx.db.patch(target._id, { status: 'live' })
    // The page takes the title that version was published with
    await ctx.db.patch(a._id, { currentVersion: version, updatedAt: Date.now(), title: target.title ?? a.title, tour: null })
    // What was taken back is shown no more, a card's picture of it included
    if (a.currentVersion !== version) {
      await forgetPictures(ctx, a._id)
      await lookChanged(ctx, a._id, version)
    }
    return { version }
  },
})
