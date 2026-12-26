import {
  ALIVE,
  APPROVE_AGAIN_MS,
  APPROVE_MS,
  APPROVED_SAID_MS,
  APPROVES,
  CONVERSATIONS_OWN,
  HARNESSES,
  type Harness,
  HOOKS_MOST,
  LIMITS,
  modesKnown,
  newer,
  noWakeHere,
  QUOTA,
  startHow,
  startModeOf,
  TURN_ON_AGAIN_MS,
  TURN_ON_MS,
  TURNS_ON,
  UPGRADE_MS,
  WAKE_MODE_LEGACY,
  WAKE_MODES,
  WAKES,
  wakeModeOf,
  wakeModeRank,
  wakeNoteFits,
  wakesOn,
} from '@it/protocol'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, type MutationCtx, mutation, query } from './_generated/server'
import { pressedAt, stoppedSince } from './actions'
import { type Browser, ownMachine, requireMachine, requireOwner } from './lib/authz'
import { fail } from './lib/errors'
import { forgetHeard, HEARD_WRITTEN_MS, heardFrom, heardNow, withHeard } from './lib/heard'
import { NOT_LOADED_MOST } from './lib/listening'
import { log } from './lib/log'
import { same as says } from './lib/same'
import { byPerson, followPage, workspaceOf } from './lib/workspace'
import { addonRuntime, session } from './schema'
import { lineOf, pairedOf, revokeMachine } from './sessions'
import { runsAgain } from './turns'

const view = (m: Doc<'machines'>) => ({
  id: m._id,
  name: m.name,
  lastSeenAt: m.lastSeenAt,
  connectorVersion: m.connectorVersion ?? null,
  system: m.system ?? null,
  // Why it hands nothing to an agent for now, though it is there: 'unfit' where it and this It are of versions that do not work together, 'unchecked' where it has not yet been able to ask
  paused: m.paused ?? null,
  off: m.offAt !== undefined,
  latest: m.latest ?? null,
  upgrade: m.upgrade ?? null,
  turnOn: m.turnOn ?? [],
  review: m.review ?? [],
  approves: m.approves ?? [],
  approve: m.approve ?? [],
  harnesses: m.harnesses ?? [],
  wanted: m.wanted ?? [],
  reopens: m.reopens ?? false,
  // Whether its It reopens a conversation in the mode chosen for it, as it says in its reports: one from before the choice runs each app as it always did
  modes: modesKnown(m.modes),
  // Only where It reopens conversations at all: what was switched on for a machine of another system says nothing
  wakes: wakesOn(m.system, m.reopens) ? (m.wakes ?? []) : [],
  // The permission mode each app's reopened conversations run in, where one was chosen: any other is `automatic` (see `wakeModeOf`)
  wakeModes: m.wakeModes ?? [],
  runs: m.runs ?? [],
  // The starts its connector says it can make (`startRoute`), and the folders its conversations ran in, newest first
  starts: m.starts ?? [],
  folders: m.folders ?? [],
  // The models and the efforts a start may choose, by the route of each way of starting: a route with none offers no choice
  startModels: m.startModels ?? {},
  // How many conversations open there have not loaded It's add-on: `it status` says so
  notLoaded: m.offAt === undefined ? (m.notLoaded ?? []).length : 0,
})

/**
 * The person's machines. Shown, and changed, only in the owner's browser. Beside each is what
 * revoking it would take along: how many paired browsers descend from it, whether the browser
 * that asks is one of them, and how many machines. `runsIt` says that the machine was enrolled
 * by the service itself and with nobody's code: it is the machine It runs on. With `heard` false
 * `lastSeenAt` is what the machine's own record says, and `heard` tells the rest.
 */
export const list = query({
  args: { heard: v.optional(v.boolean()) },
  handler: async (ctx, { heard }) => {
    const { user, session } = await requireOwner(ctx)
    const all = await ctx.db
      .query('machines')
      .withIndex('by_user', (q) => q.eq('userId', user._id).eq('revoked', false))
      .take(QUOTA.machines)
    const paired = await pairedOf(ctx, user._id)
    const seen = heard === false ? all : await Promise.all(all.map((m) => withHeard(ctx, m)))
    return seen.map((m) => {
      // The machine itself, and every machine that enrolled with a code it or one of its own asked for
      const line = lineOf(all, [m._id])
      const browsers = paired.filter((s) => s.byMachine && line.has(s.byMachine))
      return {
        ...view(m),
        runsIt: !m.byMachine && !m.bySession,
        descendants: { browsers: browsers.length, mine: browsers.some((s) => s._id === session._id), machines: line.size - 1 },
      }
    })
  },
})

/**
 * When each of the person's machines was last heard from, by its id: the one thing in `list` that
 * changes while nothing happens, told by itself so that the machines are not read and sent again
 * for it. The site joins it to them (web/src/heard.ts), and asks `list` for all of it where this
 * does not say it of every machine there.
 */
export const heard = query({
  args: {},
  handler: async (ctx) => {
    const { user } = await requireOwner(ctx)
    const all = await ctx.db
      .query('machines')
      .withIndex('by_user', (q) => q.eq('userId', user._id).eq('revoked', false))
      .take(QUOTA.machines)
    return Object.fromEntries(await Promise.all(all.map(async (m) => [m._id, await heardFrom(ctx, m)] as const))) as Record<string, number>
  },
})

/** The person revokes a machine. What descends from it goes with it. */
export const revoke = mutation({
  args: { machineId: v.id('machines') },
  handler: async (ctx, { machineId }) => {
    const { user } = await requireOwner(ctx)
    const m = await ownMachine(ctx, user._id, machineId)
    // One that was revoked already has nothing left to end
    if (!m.revoked) await revokeMachine(ctx, m, 'person')
    return null
  },
})

/**
 * A name that another machine already goes by, in any letter case, is refused, as a display's is:
 * the menus that choose a machine, and the cards of what was made on it, tell machines apart by
 * their names alone. Machines that already share a name keep it, as two computers that gave the
 * same one as they enrolled do.
 */
async function refuseTakenName(ctx: MutationCtx, m: Doc<'machines'>, name: string): Promise<void> {
  const wanted = name.toLowerCase()
  // Its own name, said again or in other letters, is kept, even where another machine shares it
  if (m.name.toLowerCase() === wanted) return
  const all = await ctx.db
    .query('machines')
    .withIndex('by_user', (q) => q.eq('userId', m.userId).eq('revoked', false))
    .take(QUOTA.machines)
  if (all.some((other) => other._id !== m._id && other.name.toLowerCase() === wanted))
    fail('conflict', 'Another machine already has that name. Pick another name.', { nameTaken: true })
}

/** `over` is the name it went by as it was given this one, as for a display. */
export const rename = mutation({
  args: { machineId: v.id('machines'), name: v.string(), over: v.optional(v.string()) },
  handler: async (ctx, { machineId, name, over }) => {
    const { user } = await requireOwner(ctx)
    const m = await ownMachine(ctx, user._id, machineId)
    const clean = name.trim()
    if (!clean || clean.length > LIMITS.machineName) fail('invalid', `A machine name is 1 to ${LIMITS.machineName} characters.`)
    if (over !== undefined && m.name !== over && m.name !== clean)
      fail('conflict', 'That machine was named on another screen meanwhile, and keeps that name.', { meanwhile: true })
    await refuseTakenName(ctx, m, clean)
    await ctx.db.patch(m._id, { name: clean })
    return null
  },
})

/**
 * Reopening for the agent apps that are being connected on a machine and were not connected
 * before: it comes on with the connecting, since a page whose click does nothing because its
 * conversation was closed is what It is for. Not for an app the person has switched it off
 * for there, which stays off whoever connects the app again, and by whatever means: a
 * machine can connect an app (`choose`), and so could an agent on it, and neither undoes
 * what the person said. Nor on a system that is known not to be one It reopens on. Nothing
 * where nothing changes, so that a machine set up before this, and one whose setup is run
 * again, keeps its switches as they are.
 */
function wakingToo(
  m: Doc<'machines'>,
  wanted: string[],
  system: string | undefined = m.system,
  reopens: boolean | undefined = m.reopens,
): NonNullable<Doc<'machines'>['wakes']> | undefined {
  if (system !== undefined && !wakesOn(system, reopens)) return undefined
  const had = new Set(m.wanted ?? [])
  const now = m.wakes ?? []
  const fresh = wanted.filter(
    (h) => !had.has(h) && (WAKES as readonly string[]).includes(h) && !(m.wakesOff ?? []).includes(h) && !now.some((w) => w.harness === h),
  )
  return fresh.length ? [...now, ...fresh.map((harness) => ({ harness, since: Date.now() }))] : undefined
}

type Choice = NonNullable<Doc<'machines'>['chosenAt']>[number]
/** When a choice of the person's was last changed, kept beside those of the others. */
const changedAt = (m: Doc<'machines'>, what: Choice['what'], apps: string[], at: number): { chosenAt: Choice[] } => ({
  chosenAt: [...(m.chosenAt ?? []).filter((c) => c.what !== what || !apps.includes(c.harness)), ...apps.map((harness) => ({ harness, what, at }))],
})
/** When a press was made, as its browser says it, with how far out that can be. */
const made = { madeAt: v.optional(v.number()), madeWithin: v.optional(v.number()) }
/**
 * What is kept of a choice as it is changed now. One pressed before it was last changed, which
 * waited in a browser meanwhile, is let go of and not made: it would connect an app, or have
 * agents run there with nobody watching, after the person said elsewhere that they should not. One
 * that is as it stands already (`same`) changes nothing of when that was.
 */
function choosing(c: Browser, m: Doc<'machines'>, what: Choice['what'], harness: string, same: boolean, said: { madeAt?: number; madeWithin?: number }) {
  if (same) return {}
  const at = pressedAt(c, said.madeAt, said.madeWithin)
  if ((m.chosenAt ?? []).some((x) => x.what === what && x.harness === harness && at < x.at))
    fail('conflict', 'That was changed elsewhere meanwhile, and stays as it was set there.', { meanwhile: true })
  return changedAt(m, what, [harness], at)
}

/** The person ticks or unticks one of the harnesses found on a machine. Two in quick succession each change their own harness, and neither undoes the other. */
export const toggle = mutation({
  args: { machineId: v.id('machines'), harness: v.string(), on: v.boolean(), ...made },
  handler: async (ctx, { machineId, harness, on, ...said }) => {
    const c = await requireOwner(ctx)
    const m = await ownMachine(ctx, c.user._id, machineId)
    if (!(HARNESSES as readonly string[]).includes(harness)) fail('invalid', 'That is not an agent app It knows.')
    const wanted = new Set(m.wanted ?? [])
    const chosen = choosing(c, m, 'app', harness, wanted.has(harness) === on, said)
    if (on) wanted.add(harness)
    else wanted.delete(harness)
    const wakes = on ? wakingToo(m, [...wanted]) : undefined
    await ctx.db.patch(m._id, { wanted: [...wanted], ...(wakes ? { wakes } : {}), ...chosen })
    return null
  },
})

/**
 * The person says whether a closed conversation of one agent app on a machine is reopened when
 * they use a page it made. It is on from when the app is connected (see `wakingToo`), and
 * reopening runs their agent there with nobody watching, so the switch is theirs alone: from a
 * browser paired as their own, and never by a machine, which is to say never by an agent for
 * itself. What they switch off is kept as switched off, and only they switch it on again.
 */
export const wake = mutation({
  args: { machineId: v.id('machines'), harness: v.string(), on: v.boolean(), ...made },
  handler: async (ctx, { machineId, harness, on, ...said }) => {
    const c = await requireOwner(ctx)
    const m = await ownMachine(ctx, c.user._id, machineId)
    if (!(WAKES as readonly string[]).includes(harness)) fail('invalid', 'It cannot reopen a closed conversation of that agent app.')
    const now = m.wakes ?? []
    const is = now.some((w) => w.harness === harness)
    const chosen = choosing(c, m, 'wake', harness, is === on, said)
    if (on && !wakesOn(m.system, m.reopens)) fail('invalid', noWakeHere(m.system))
    if (
      on &&
      (!(m.wanted ?? []).includes(harness) || !(m.harnesses ?? []).some((h) => h.id === harness && (h.addon === 'connected' || h.addon === 'needs_approval')))
    )
      fail('invalid', 'Connect that agent app before turning on Auto-wake.')
    const off = (m.wakesOff ?? []).filter((h) => h !== harness)
    // Switched on again while it is on, it stays on since when it was: nothing older is let in by asking twice
    if (on) await ctx.db.patch(m._id, { ...(is ? {} : { wakes: [...now, { harness, since: Date.now() }] }), wakesOff: off, ...chosen })
    else await ctx.db.patch(m._id, { ...(is ? { wakes: now.filter((w) => w.harness !== harness) } : {}), wakesOff: [...off, harness], ...chosen })
    return null
  },
})

/**
 * The person chooses the permission mode a conversation of one agent app that It reopens on a
 * machine runs in: one of the modes that app offers (`WAKE_MODES`). Only for an app that has a
 * choice. What is chosen decides what a press on any page of that app's may start on the machine
 * with nobody watching, so, as with Auto-wake, the choice is theirs alone: from a browser paired as
 * their own, and never by a machine, a screen, or a page.
 */
export const wakeMode = mutation({
  args: { machineId: v.id('machines'), harness: v.string(), mode: v.string(), ...made },
  handler: async (ctx, { machineId, harness, mode, ...said }) => {
    const c = await requireOwner(ctx)
    const { user } = c
    const m = await ownMachine(ctx, user._id, machineId)
    const list = WAKE_MODES[harness as Harness]
    if (!list) fail('invalid', 'There is no choice of how a conversation of that agent app is reopened.')
    if (!list.choices.some((c) => c.id === mode)) fail('invalid', 'That agent app has no such mode.')
    const others = (m.wakeModes ?? []).filter((w) => w.harness !== harness)
    const same = (m.wakeModes ?? []).some((w) => w.harness === harness && w.mode === mode)
    await ctx.db.patch(m._id, { wakeModes: [...others, { harness, mode }].slice(-HARNESSES.length), ...choosing(c, m, 'mode', harness, same, said) })
    log('machine.wake_mode', { userId: user._id, machineId: m._id, harness, mode })
    return null
  },
})

/**
 * The machine says how a conversation it is running for It was in fact reopened, where that is not
 * as the person chose (`WAKE_NOTE_WHYS`): by a code and the two modes' names, of its own run, by
 * its name. The page says it in It's own words (`wakeNoteText`), for as long as the run is there,
 * and never in words a machine sent.
 */
export const runNoted = mutation({
  args: { for: session, run: v.string(), why: v.string(), mode: v.string(), instead: v.string() },
  handler: async (ctx, { for: s, run, why, mode, instead }) => {
    const { machine } = await requireMachine(ctx)
    if (!wakeNoteFits(s.harness, why, mode, instead)) fail('invalid', 'That is not something It says of how a conversation was reopened.')
    const runs = machine.runs ?? []
    const its = (r: (typeof runs)[number]) => r.harness === s.harness && r.sessionId === s.id && r.run === run
    if (!runs.some(its)) return { noted: false }
    await ctx.db.patch(machine._id, { runs: runs.map((r) => (its(r) ? { ...r, note: `${why}:${mode}:${instead}` } : r)) })
    return { noted: true }
  },
})

/**
 * The person asks, from a browser of their own, for a machine to be brought to the newest
 * version of It. Nothing in the asking says which version or where from: the machine fetches
 * what the place releases are kept says is newest, and checks it as an install does, so the most
 * that someone in the person's browser can do with this is have a machine update itself.
 *
 * The machine It runs on goes first. Another machine at a newer version than that one would ask
 * for functions the backend there does not have yet.
 */
export const upgrade = mutation({
  args: { machineId: v.id('machines') },
  handler: async (ctx, { machineId }) => {
    const { user } = await requireOwner(ctx)
    const m = await ownMachine(ctx, user._id, machineId)
    if (m.revoked) fail('not_found', 'No such machine.')
    if (!newer(m.latest, m.connectorVersion)) fail('conflict', 'That machine knows of no newer version of It than the one it runs.')
    if (m.byMachine || m.bySession) {
      const all = await ctx.db
        .query('machines')
        .withIndex('by_user', (q) => q.eq('userId', user._id).eq('revoked', false))
        .take(QUOTA.machines)
      const runsIt = all.find((x) => !x.byMachine && !x.bySession)
      if (runsIt && newer(m.latest, runsIt.connectorVersion)) fail('conflict', 'Update the machine It runs on first.', { first: true })
      if (runsIt && newer(runsIt.connectorVersion, m.latest))
        fail('conflict', 'That release is older than the machine It runs on. Run `it upgrade --check` on this machine to check for a matching release.')
    }
    // Asked for again while it is at work, or starting again as the new program, it is the same asking
    if ((m.upgrade?.state === 'working' || m.upgrade?.state === 'restarting') && Date.now() - m.upgrade.at < UPGRADE_MS) return null
    await ctx.db.patch(m._id, { upgrade: { at: Date.now(), state: 'asked', version: m.latest } })
    log('machine.upgrade_asked', { userId: user._id, machineId: m._id })
    return null
  },
})

/** The machine says how far the upgrade it was asked for has got. Only one that was asked for is spoken of. */
export const upgrading = mutation({
  args: {
    state: v.union(v.literal('working'), v.literal('restarting'), v.literal('failed'), v.literal('installed'), v.literal('none')),
    why: v.optional(v.string()),
    version: v.optional(v.string()),
  },
  handler: async (ctx, { state, why, version }) => {
    const { machine } = await requireMachine(ctx)
    if (!machine.upgrade) return null
    if (state === 'none') await ctx.db.patch(machine._id, { upgrade: undefined })
    else
      await ctx.db.patch(machine._id, {
        upgrade: { at: machine.upgrade.at, state, ...(why ? { why: why.slice(0, 300) } : {}), version: (version ?? machine.upgrade.version)?.slice(0, 40) },
      })
    return null
  },
})

/**
 * The person asks, from a browser of their own, for a machine to turn It's add-on back on in an
 * agent app that has it turned off there. The add-on is never turned on again by itself, since
 * the person may have turned it off on purpose, so this is the one way the site has of turning it
 * on. Nothing in the asking but the app's name reaches the machine: its connector runs that
 * app's own command for turning It's add-on on, with nothing from the site on its command line,
 * and only where it finds the app connected there and the add-on turned off. So the most that
 * someone in the person's browser can do with this is have a machine turn on It's own add-on in
 * an app the person connected there. Answered by the machine with `turningOn`.
 */
export const turnOn = mutation({
  args: { machineId: v.id('machines'), harness: v.string() },
  handler: async (ctx, { machineId, harness }) => {
    const { user } = await requireOwner(ctx)
    const m = await ownMachine(ctx, user._id, machineId)
    if (m.revoked) fail('not_found', 'No such machine.')
    if (!(TURNS_ON as readonly string[]).includes(harness)) fail('invalid', 'It cannot turn its add-on back on in that agent app from here.')
    if (!(m.wanted ?? []).includes(harness)) fail('invalid', 'Connect that agent app on this machine first.')
    if (!(m.harnesses ?? []).some((h) => h.id === harness && h.addon === 'disabled'))
      fail('conflict', 'That machine does not say that the app has It’s add-on turned off.')
    const now = m.turnOn ?? []
    const was = now.find((t) => t.harness === harness)
    // Asked for again while it is asked for or at work, it is the same asking
    if (was && (was.state === 'asked' || was.state === 'working') && Date.now() - was.at < TURN_ON_MS) return null
    // And not again at once after it failed, so that nobody can keep a machine running the app's command over and over
    if (was?.state === 'failed' && Date.now() - was.at < TURN_ON_AGAIN_MS) fail('rate_limited', 'Wait a few seconds before trying again.')
    await ctx.db.patch(m._id, {
      turnOn: [...now.filter((t) => t.harness !== harness), { harness, at: Date.now(), state: 'asked' as const }].slice(-HARNESSES.length),
    })
    log('machine.turn_on_asked', { userId: user._id, machineId: m._id, harness })
    return null
  },
})

/**
 * The machine says how far turning an add-on back on has got. Only an app that it was asked to
 * turn on for is spoken of. Answers whether it was: a machine runs the app's command only once
 * It has taken its word that it is at work on an asking It has.
 */
export const turningOn = mutation({
  args: { harness: v.string(), state: v.union(v.literal('working'), v.literal('failed'), v.literal('done')), why: v.optional(v.string()) },
  handler: async (ctx, { harness, state, why }) => {
    const { machine } = await requireMachine(ctx)
    const now = machine.turnOn ?? []
    const was = now.find((t) => t.harness === harness)
    // At work is said only of what was asked for, or of what a connector that stopped had begun
    if (!was || (state === 'working' && was.state !== 'asked' && was.state !== 'working')) return false
    await ctx.db.patch(machine._id, {
      turnOn: now.map((t) => (t === was ? { harness: t.harness, at: Date.now(), state, ...(state === 'failed' && why ? { why: why.slice(0, 300) } : {}) } : t)),
    })
    return true
  },
})

/**
 * The machine says which hooks of It's an agent app there asks the person to approve, as the app
 * itself lists them, or why they cannot be approved from the site, or, with neither, that nothing
 * waits. By saying any of these it says that it takes an approval of them from the site. This is what the person is shown before they approve, so nothing of it is cut short or
 * made over: one that is too much, or that holds a character which could make it read as
 * something else, is refused whole, and then nothing can be approved. An approval that was not
 * taken is said of what there was then, and no longer once the machine says something else: it
 * says what there is now before it says that one was not taken.
 */
export const review = mutation({
  args: {
    harness: v.string(),
    token: v.optional(v.string()),
    hooks: v.optional(v.array(v.object({ event: v.string(), command: v.string() }))),
    why: v.optional(v.string()),
  },
  handler: async (ctx, { harness, token, hooks, why }) => {
    const { machine } = await requireMachine(ctx)
    if (!(APPROVES as readonly string[]).includes(harness)) fail('invalid', 'That agent app asks for no approval that can be given from the site.')
    if (token !== undefined || hooks !== undefined) {
      const plain = (s: string) => s.length > 0 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(s)
      const fits =
        token !== undefined &&
        /^[0-9a-f]{64}$/.test(token) &&
        hooks !== undefined &&
        hooks.length > 0 &&
        hooks.length <= HOOKS_MOST.hooks &&
        hooks.every((h) => /^[A-Za-z]{1,40}$/.test(h.event) && h.command.length <= HOOKS_MOST.command && plain(h.command))
      if (!fits) fail('invalid', 'Those are not hooks that can be shown as they are.')
    }
    const others = (machine.review ?? []).filter((r) => r.harness !== harness)
    const now = token && hooks ? [{ harness, token, hooks }] : why ? [{ harness, why: why.slice(0, 300) }] : []
    const all = [...others, ...now]
    const approvals = (machine.approve ?? []).filter((a) => a.harness !== harness || a.state !== 'failed')
    await ctx.db.patch(machine._id, {
      review: all.length ? all : undefined,
      approves: [...new Set([...(machine.approves ?? []), harness])],
      approve: approvals.length ? approvals : undefined,
    })
    return null
  },
})

/**
 * The person approves It's hooks in an agent app on a machine, having been shown them: `hooks` is
 * what was on their screen and `token` what stood for it, and it is their approval of those and no
 * others. Both are held to what the machine says now, and are handed to it with the approval, for
 * it to hold to what the app lists. The app asks because
 * hooks run commands on the machine, so the answer is the person's alone: from a browser paired
 * as their own, and never from a machine, which is to say never from an agent there, nor from a
 * screen or a page. Nothing here runs anything. The machine hands the approval to the app, by the
 * app's own means, only where the app still lists exactly these hooks and they are as It wrote
 * them, and answers with `approving`. It is for now: a machine that is off is not asked, and one
 * that hears of it too late does not act on it.
 */
export const approve = mutation({
  args: { machineId: v.id('machines'), harness: v.string(), token: v.string(), hooks: v.array(v.object({ event: v.string(), command: v.string() })) },
  handler: async (ctx, { machineId, harness, token, hooks }) => {
    const { user } = await requireOwner(ctx)
    const m = await ownMachine(ctx, user._id, machineId)
    if (m.revoked) fail('not_found', 'No such machine.')
    if (!(APPROVES as readonly string[]).includes(harness)) fail('invalid', 'It’s hooks in that agent app cannot be approved from here.')
    if (!(m.wanted ?? []).includes(harness)) fail('invalid', 'Connect that agent app on this machine first.')
    if (!(m.harnesses ?? []).some((h) => h.id === harness && h.addon === 'needs_approval'))
      fail('conflict', 'That machine does not say that the app still waits for your approval.')
    // Its own record says when it was heard from only once an hour, where it had nothing else to say (lib/heard.ts)
    if (m.offAt !== undefined || Date.now() - (await heardFrom(ctx, m)) > ALIVE.onlineMs)
      fail('conflict', 'That machine is off, so nothing was approved. Approve once it is on.')
    const said = (m.review ?? []).find((r) => r.harness === harness)
    const same = said?.hooks?.length === hooks.length && hooks.every((h, i) => h.event === said.hooks![i]!.event && h.command === said.hooks![i]!.command)
    if (!said?.token || said.token !== token || !same)
      fail('conflict', 'It’s hooks there changed after you looked at them, so nothing was approved. Look at them again.')
    const now = m.approve ?? []
    const was = now.find((a) => a.harness === harness)
    // Given again while it is asked for or at work, it is the same approval
    if (was && was.token === token && (was.state === 'asked' || was.state === 'working') && Date.now() - was.at < APPROVE_MS) return null
    if (was?.state === 'failed' && Date.now() - was.at < APPROVE_AGAIN_MS) fail('rate_limited', 'Wait a few seconds before trying again.')
    await ctx.db.patch(m._id, {
      approve: [...now.filter((a) => a.harness !== harness), { harness, token, hooks, at: Date.now(), state: 'asked' as const }].slice(-APPROVES.length),
    })
    log('machine.approve_asked', { userId: user._id, machineId: m._id, harness })
    return null
  },
})

/**
 * The machine says how far an approval has got. Only one that the person gave is spoken of. As it
 * begins it is answered with the hooks that were approved, as the person was shown them, and does
 * nothing without them: false where the person approved nothing there, or so long ago that they
 * were told it was not known to have been taken. As it ends it names the approval by its `token`,
 * so that what became of one is never taken for what became of another given since.
 */
export const approving = mutation({
  args: {
    harness: v.string(),
    state: v.union(v.literal('working'), v.literal('failed'), v.literal('done')),
    token: v.optional(v.string()),
    why: v.optional(v.string()),
    open: v.optional(v.boolean()),
  },
  handler: async (ctx, { harness, state, token, why, open }) => {
    const { machine } = await requireMachine(ctx)
    const now = machine.approve ?? []
    const was = now.find((a) => a.harness === harness)
    const under = was?.state === 'asked' || was?.state === 'working'
    if (!was || !under || (state === 'working' ? Date.now() - was.at > APPROVE_MS : token !== was.token)) return false
    await ctx.db.patch(machine._id, {
      approve: now.map((a) =>
        a !== was
          ? a
          : {
              harness: a.harness,
              token: a.token,
              hooks: a.hooks,
              // At work, it is as old as when the person gave it: a machine that begins again and again does not keep it alive
              at: state === 'working' ? a.at : Date.now(),
              state,
              ...(state === 'failed' && why ? { why: why.slice(0, 300) } : {}),
              ...(state === 'done' && open !== undefined ? { open } : {}),
            },
      ),
    })
    return { token: was.token, hooks: was.hooks }
  },
})

/** How many conversations a machine may say it is running at once. Its connector runs only a few commands at a time. */
export const RUNS_MOST = 20

/** Why a machine whose It is from before the choice of mode was not let reopen a conversation, as the page says it: which machine to update, and how. */
const olderIt = (name: string) =>
  `${name} runs an It from before the choice of mode, which cannot reopen this conversation in the mode chosen for it. Run \`it upgrade\` on ${name} for the choice to hold there, or choose another mode under Machines`

/** The machine says that it has reopened a conversation, which is running from now until it says otherwise. */
export const runBegan = mutation({
  /** `run` names this run among all there have been of the conversation, so that the ending of an earlier one, told late, does not take this one's place away. */
  /** `modes` says the machine's It reopens a conversation in the mode chosen for it: one from before that does not say so, and reopens it in `WAKE_MODE_LEGACY` whatever is chosen. */
  args: { for: session, run: v.optional(v.string()), ids: v.optional(v.array(v.string())), modes: v.optional(v.union(v.boolean(), v.array(v.string()))) },
  handler: async (ctx, { for: s, run, ids, modes }) => {
    const { machine } = await requireMachine(ctx)
    // What it is reopened for may have been stopped while the machine was getting ready: a
    // person who pressed Stop beside a run that was only still listed stopped that, and
    // dropped what was waiting, this run's clicks among it. Looked at in the same step that
    // would say the run is on, so that a stop falls before it and is seen here, or after it
    // and is told to the machine as this run's own.
    // A click that is no longer there, or whose page is not, is not there to be reopened for
    // either: its page was deleted meanwhile, and what the stop said of it went with it.
    const carried: Doc<'actions'>[] = []
    for (const id of ids ?? []) {
      const actionId = ctx.db.normalizeId('actions', id)
      const x = actionId ? await ctx.db.get(actionId) : null
      if (!x || x.userId !== machine.userId || !(await ctx.db.get(x.artifactId))) return { stopped: true }
      if (x.route === 'stopped' || (await stoppedSince(ctx, x))) return { stopped: true }
      carried.push(x)
    }
    // A conversation that a workspace begun on this machine runs in is reopened for what is sent
    // to it whether or not Auto-wake is on, since the person started it from It and works in it
    // there, and in the mode it was started in
    const workspace = wakesOn(machine.system, machine.reopens) ? await workspaceOf(ctx, machine._id, s.harness, s.id) : null
    // And reopening may have been switched off for this app since the machine last heard: it
    // is asked here, where it is kept, and not only of what the machine remembers of it. (A
    // connector that names no clicks is one from before this was asked, and is taken at its word)
    const wakeOn = wakesOn(machine.system, machine.reopens) && (machine.wakes ?? []).some((w) => w.harness === s.harness)
    if (!workspace && ids !== undefined && !wakeOn) return { stopped: false, off: true }
    // Without Auto-wake, a workspace's conversation is reopened only for what the person sent it:
    // what they typed to it or answered there, or did on one of its pages (`offeredUnder`). What a
    // page of it sent with no sign of anyone at it waits for Auto-wake, as on any page
    if (workspace && ids !== undefined && !wakeOn && !carried.some((x) => x.workspaceId === workspace._id && byPerson(x))) return { stopped: false, off: true }
    if (workspace) {
      const mode = startModeOf(s.harness, workspace.mode)
      const others = (machine.runs ?? []).filter((r) => r.harness !== s.harness || r.sessionId !== s.id)
      await ctx.db.patch(machine._id, {
        runs: [
          ...others,
          { harness: s.harness.slice(0, 40), sessionId: s.id.slice(0, 200), since: Date.now(), ...(run ? { run: run.slice(0, 64) } : {}) },
        ].slice(-RUNS_MOST),
      })
      await runsAgain(ctx, machine._id, s)
      return { stopped: false, ...(mode !== null ? { mode } : {}) }
    }
    // The mode it runs in is asked here too, where the person's choice is kept, so that one changed
    // a moment ago holds for this run
    const mode = wakeModeOf(machine.wakeModes, s.harness)
    // A machine whose It is from before the choice runs the app in its old mode whatever is chosen.
    // Where the person has chosen a mode that allows less than that, it is not let start a run, and
    // the page says which machine to update; where it allows more, the run goes ahead and the page
    // says the machine runs less. Where they have chosen nothing, it runs as that It always ran it,
    // and nothing is said: an update of the It a machine joined never takes Auto-wake away from it
    // An app with modes and no ceiling of its own is taken to be one an older It may run in its most permissive mode
    const legacy = WAKE_MODE_LEGACY[s.harness as Harness] ?? WAKE_MODES[s.harness as Harness]?.choices.find((c) => c.id !== CONVERSATIONS_OWN)?.id
    const chosen = (machine.wakeModes ?? []).some((m) => m.harness === s.harness)
    let said = {}
    // An app the machine does not say it knows the modes of is one it runs as an It from before the choice
    const knows = modesKnown(modes).includes(s.harness)
    if (mode !== null && legacy && !knows && chosen && mode !== legacy) {
      if (wakeModeRank(s.harness, mode) > wakeModeRank(s.harness, legacy)) {
        const others = (machine.fails ?? []).filter((f) => f.harness !== s.harness || f.sessionId !== s.id)
        // Kept through that It's word that nothing ran (`runEnded`), which would otherwise take it away
        await ctx.db.patch(machine._id, {
          fails: [
            ...others,
            {
              harness: s.harness.slice(0, 40),
              sessionId: s.id.slice(0, 200),
              at: Date.now(),
              why: olderIt((machine.name ?? 'This machine').slice(0, 60)),
              kept: true,
            },
          ].slice(-RUNS_MOST),
        })
        return { stopped: false, off: true }
      }
      said = { note: `older:${mode}:${legacy}` }
    }
    const others = (machine.runs ?? []).filter((r) => r.harness !== s.harness || r.sessionId !== s.id)
    // It runs now, so what was kept of its not being let run is over
    const fails = (machine.fails ?? []).filter((f) => !f.kept || f.harness !== s.harness || f.sessionId !== s.id)
    await ctx.db.patch(machine._id, {
      ...(fails.length !== (machine.fails ?? []).length ? { fails } : {}),
      runs: [
        ...others,
        { harness: s.harness.slice(0, 40), sessionId: s.id.slice(0, 200), since: Date.now(), ...(run ? { run: run.slice(0, 64) } : {}), ...said },
      ].slice(-RUNS_MOST),
    })
    return { stopped: false, ...(mode !== null ? { mode } : {}) }
  },
})

/**
 * And that the conversation it reopened has ended. With none named, that nothing it reopened is
 * running, which is so when its connector starts. Where it ran, anything said earlier of why it
 * could not be reopened is taken back. Answers whether what it took away had been asked to stop.
 */
export const runEnded = mutation({
  args: { for: v.optional(session), ok: v.optional(v.boolean()), run: v.optional(v.string()) },
  handler: async (ctx, { for: s, ok, run }) => {
    const { machine } = await requireMachine(ctx)
    const now = machine.runs ?? []
    // Only the run that is named is over: another of the same conversation that has begun since
    // stays as it is. An ending that names none is of a run that was begun with no name, as an
    // earlier It begins them, and never of one that has a name.
    const left = s ? now.filter((r) => r.harness !== s.harness || r.sessionId !== s.id || r.run !== run) : []
    const fails = machine.fails ?? []
    // What was said of a machine whose It is too old for the mode chosen stays, though that It says its run went well: it never ran
    const stillFailed = s && ok ? fails.filter((f) => f.kept || f.harness !== s.harness || f.sessionId !== s.id) : fails
    if (left.length !== now.length || stillFailed.length !== fails.length) await ctx.db.patch(machine._id, { runs: left, fails: stillFailed })
    // Whether a person had asked for that run to be stopped: the connector may not have heard of
    // it yet, and the run that carried the word is gone with this. Asked of the stops kept as
    // well, by the run's name, so that a connector that says so again, having missed the answer,
    // is told the same
    const stopped =
      now.some((r) => r.stop === true && !left.includes(r)) ||
      (s !== undefined && run !== undefined && (machine.stops ?? []).some((x) => x.harness === s.harness && x.sessionId === s.id && x.run === run))
    return { stopped }
  },
})

/** The machine says that a conversation could not be reopened, and why, in its connector's own words: the page then says so to the person. */
export const wakeFailed = mutation({
  args: { for: session, why: v.string() },
  handler: async (ctx, { for: s, why }) => {
    const { machine } = await requireMachine(ctx)
    const others = (machine.fails ?? []).filter((f) => f.harness !== s.harness || f.sessionId !== s.id)
    await ctx.db.patch(machine._id, {
      fails: [...others, { harness: s.harness.slice(0, 40), sessionId: s.id.slice(0, 200), at: Date.now(), why: why.slice(0, 300) }].slice(-RUNS_MOST),
    })
    return null
  },
})

/**
 * What a machine's connector says of the Claude Code conversations open there that have not
 * loaded It's add-on, said whenever that changes, and taken whole: what it said before is
 * replaced. A connector of its own sets it, and nothing else does.
 */
export const notLoaded = mutation({
  args: { conversations: v.array(v.object({ harness: v.string(), sessionId: v.string(), since: v.number() })) },
  handler: async (ctx, { conversations }) => {
    const { machine } = await requireMachine(ctx)
    const kept = conversations
      .filter((c) => c.harness === 'claude-code')
      .slice(0, NOT_LOADED_MOST)
      .map((c) => ({ harness: c.harness, sessionId: c.sessionId.slice(0, 200), since: c.since }))
    await ctx.db.patch(machine._id, { notLoaded: kept.length ? kept : undefined })
    return null
  },
})

/**
 * Which harnesses are to be connected, chosen on the machine itself by `it setup`, which also
 * says what system the machine runs, and on Windows that it reopens closed conversations there:
 * setup is run before any connector has reported either. Answers with the apps of them that It
 * reopens closed conversations of on this machine from here on, for setup to say so to the person.
 */
export const choose = mutation({
  args: { harnesses: v.array(v.string()), system: v.optional(v.string()), reopens: v.optional(v.boolean()) },
  handler: async (ctx, { harnesses, system, reopens }) => {
    const { machine } = await requireMachine(ctx)
    const known = [...new Set(harnesses.filter((h) => (HARNESSES as readonly string[]).includes(h)))]
    const on = system === undefined ? machine.system : system.slice(0, 20)
    // What the setup says of it is so, and a setup that does not say is of an It that does not
    // reopen conversations on Windows: one that does says so whenever the It it tells takes it
    const can = reopens || undefined
    const first = firstWord(machine, on, can)
    const was = first ? { ...machine, ...first } : machine
    const wakes = wakingToo(was, known, on, can) ?? first?.wakes
    const had = machine.wanted ?? []
    const changed = HARNESSES.filter((h) => had.includes(h) !== known.includes(h))
    await ctx.db.patch(machine._id, {
      wanted: known,
      ...(changed.length ? changedAt(machine, 'app', changed, Date.now()) : {}),
      ...(wakes ? { wakes } : {}),
      ...(first ? { reopensFrom: first.reopensFrom } : {}),
      ...(on !== machine.system ? { system: on } : {}),
      ...(can !== machine.reopens ? { reopens: can } : {}),
    })
    const woken = wakesOn(on, can) ? (wakes ?? was.wakes ?? []).map((w) => w.harness).filter((h) => known.includes(h)) : []
    return { wakes: woken }
  },
})

/**
 * What is kept of a machine's switches where a machine on Windows says that it reopens
 * conversations there and did not say so before, and since when it has said so. Undefined where
 * nothing changes. What was switched on for it before it first said so never reopened anything,
 * and may have been noted long ago, by an It from before machines said what they run, which
 * switched it on whatever the system. Let stand, it would come on now, and reach back to what
 * was done then. So it is let go of, and only the person, or a setup that connects an app
 * afresh, switches it on. What was switched on since, before an It that does not say so ran
 * there for a while, stays as it was.
 */
function firstWord(
  m: Doc<'machines'>,
  system: string | undefined,
  reopens: boolean | undefined,
): { wakes: NonNullable<Doc<'machines'>['wakes']>; reopensFrom: number } | undefined {
  if (system !== 'win32' || reopens !== true || m.reopens === true) return undefined
  const from = m.reopensFrom ?? Date.now()
  return { wakes: (m.wakes ?? []).filter((w) => w.since >= from), reopensFrom: from }
}

/** The machine gives up its own access. Its key is useless from here on, and what descends from it goes with it, as when the person revokes it. */
export const leave = mutation({
  args: {},
  handler: async (ctx) => {
    const { machine } = await requireMachine(ctx)
    await revokeMachine(ctx, machine, 'itself')
    return null
  },
})

/** The pages one identity of a computer made go to the identity that replaced it, a batch at a time, and their waiting clicks with them. */
export const inherit = internalMutation({
  args: { from: v.id('machines'), to: v.id('machines'), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { from, to, cursor }) => {
    // The identity these were to go to may itself have been replaced since, more than once:
    // they go to whichever identity of the computer is live now, however many came between
    let heir = await ctx.db.get(to)
    const passed = new Set<string>()
    while (heir?.revoked && heir.replacedBy && !passed.has(heir._id) && passed.size < 100) {
      passed.add(heir._id)
      heir = await ctx.db.get(heir.replacedBy)
    }
    if (!heir || heir.revoked) return null
    const owner = heir.userId
    const batch = await ctx.db
      .query('artifacts')
      .withIndex('by_user_slug', (q) => q.eq('userId', owner))
      .paginate({ cursor: cursor ?? null, numItems: 100 })
    for (const a of batch.page) {
      if (a.machineId !== from) continue
      await ctx.db.patch(a._id, { machineId: heir._id })
      // A workspace begun on that identity is the later one's, with its own record
      await followPage(ctx, a, { machineId: heir._id })
      await ctx.scheduler.runAfter(0, internal.actions.readdress, { artifactId: a._id })
    }
    if (!batch.isDone) await ctx.scheduler.runAfter(0, internal.machines.inherit, { from, to: heir._id, cursor: batch.continueCursor })
    return null
  },
})

/**
 * What the connector on this machine should be doing. It subscribes to this, and is told it again
 * each time it reports, which is how what it could not do the first time is tried once more.
 */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const { machine } = await requireMachine(ctx)
    return {
      ...view(await withHeard(ctx, machine)),
      // The stops the person asked of this machine's conversations, each by its conversation and
      // when it was asked, the newest of each: the connector puts one asked since it last heard to
      // the thread of T3 Code that holds the conversation, where one does, since It runs nothing
      // there to end itself. A workspace whose conversation It does not know yet is named by its id
      stops: (machine.stops ?? []).map((s) => ({ harness: s.harness, sessionId: s.sessionId, at: s.at })),
    }
  },
})

/** The harnesses found on a machine, as it reports them, and as they are kept: only the ones It knows, and nothing long. */
const found = v.array(
  v.object({ id: v.string(), version: v.optional(v.string()), addon: v.string(), detail: v.optional(v.string()), runtime: v.optional(addonRuntime) }),
)
const kept = (
  harnesses: {
    id: string
    version?: string
    addon: string
    detail?: string
    runtime?: { state: 'active' | 'inactive' | 'unverified' | 'incompatible'; version?: string; idle?: boolean; outdated?: boolean; detail: string }
  }[],
) =>
  harnesses
    .filter((h) => (HARNESSES as readonly string[]).includes(h.id))
    .slice(0, HARNESSES.length)
    .map((h) => ({
      id: h.id,
      version: h.version?.slice(0, 40),
      addon: h.addon.slice(0, 40),
      detail: h.detail?.slice(0, 600),
      ...(h.runtime
        ? {
            runtime: {
              state: h.runtime.state,
              version: h.runtime.version?.slice(0, 40),
              ...(h.runtime.idle === undefined ? {} : { idle: h.runtime.idle }),
              ...(h.runtime.outdated ? { outdated: true } : {}),
              detail: h.runtime.detail.slice(0, 600),
            },
          }
        : {}),
    }))

/**
 * `it setup` says what it found on the machine, so that the site can show it before a connector
 * has ever run there. It says nothing about a connector: when the machine was last heard from
 * and which connector it runs are the connector's own to say (`report`), and are what the site
 * reads to call a machine online.
 */
export const inventory = mutation({
  args: { harnesses: found },
  handler: async (ctx, { harnesses }) => {
    const { machine } = await requireMachine(ctx)
    const clean = kept(harnesses)
    if (!says(machine.harnesses ?? [], clean)) await ctx.db.patch(machine._id, { harnesses: clean })
    return null
  },
})

/** The connector reports what it found on the machine, and that it is alive. */
export const report = mutation({
  args: {
    connectorVersion: v.string(),
    harnesses: found,
    latest: v.optional(v.string()),
    system: v.optional(v.string()),
    paused: v.optional(v.string()),
    reopens: v.optional(v.boolean()),
    /** The apps its It reopens in the mode chosen for them, or `true` from an It that knew Codex's alone: one from before the choice does not say. */
    modes: v.optional(v.union(v.boolean(), v.array(v.string()))),
    /** The starts its connector can make, by their routes (`startRoute`), where the backend names `TAKES.workspaces`: one from before workspaces does not say. */
    starts: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { connectorVersion, harnesses, latest, system, paused, reopens, modes, starts }) => {
    const { machine } = await requireMachine(ctx)
    const clean = kept(harnesses)
    // The newest version it has learned of is kept until it learns of another: a report made before it has looked says nothing of it
    const knows = latest === undefined ? machine.latest : latest.slice(0, 40)
    // What it runs on is kept as it last said: a report from a connector that does not say leaves it as it was
    const on = system === undefined ? machine.system : system.slice(0, 20)
    // A connector of another version than the last is what an upgrade that was asked for was for, and ends it
    const moved = machine.connectorVersion !== undefined && machine.connectorVersion !== connectorVersion
    // Whether it hands nothing over for now, and why: said by a connector that says it at
    // all, with an empty word where it is not so. A report that does not say leaves it as it
    // was, as the plainer report does that a connector falls back on for a while after one of
    // its reports was refused, which a moment without a connection is enough for. Only a
    // connector of another version that does not say is taken not to be paused.
    const held = paused === undefined ? (moved ? undefined : machine.paused) : paused ? paused.slice(0, 20) : undefined
    // That it reopens closed conversations on Windows, likewise: kept from a report that does not
    // say, as the plainer report does not, and only where it comes from the same version
    const can = reopens === undefined ? (moved ? undefined : machine.reopens) : reopens || undefined
    // That it reopens a conversation in the mode chosen for it, likewise
    const chooses =
      modes === undefined
        ? moved
          ? undefined
          : machine.modes
        : modesKnown(modes)
            .slice(0, 20)
            .map((h) => h.slice(0, 40))
    // What it can start, likewise, and only routes It knows
    const known = (r: string) => {
      const [via, harness] = r.includes(':') ? r.split(':', 2) : [undefined, r]
      return startHow(harness ?? '', via) !== null
    }
    const startsNow = starts === undefined ? (moved ? undefined : machine.starts) : [...new Set(starts.filter(known))].slice(0, 20)
    const first = firstWord(machine, on, can)
    // Turning an add-on back on is over, done or not, once the machine no longer has it turned off: nothing is left to say of it
    const turns = (machine.turnOn ?? []).filter(
      (t) => t.state === 'asked' || t.state === 'working' || clean.some((h) => h.id === t.harness && h.addon === 'disabled'),
    )
    // What there was to approve goes once the app asks for it no more, and with a connector of another
    // version, which may be one that takes no approval from here: one that does says it again
    const waits = (harness: string) => clean.some((h) => h.id === harness && h.addon === 'needs_approval')
    const reviews = moved ? [] : (machine.review ?? []).filter((r) => waits(r.harness))
    // That one was not taken is said for as long as the app asks, and that one was for a while after.
    // One that nothing more was heard of was cut short: the machine is there, and says how its app stands
    const approvals = (machine.approve ?? []).filter((a) =>
      a.state === 'failed' ? waits(a.harness) : Date.now() - a.at < (a.state === 'done' ? APPROVED_SAID_MS : APPROVE_MS),
    )
    const same =
      says(machine.harnesses ?? [], clean) &&
      turns.length === (machine.turnOn ?? []).length &&
      reviews.length === (machine.review ?? []).length &&
      approvals.length === (machine.approve ?? []).length &&
      machine.connectorVersion === connectorVersion &&
      machine.latest === knows &&
      machine.system === on &&
      machine.paused === held &&
      machine.reopens === can &&
      JSON.stringify(machine.modes ?? null) === JSON.stringify(chooses ?? null) &&
      JSON.stringify(machine.starts ?? null) === JSON.stringify(startsNow ?? null) &&
      !first
    // Its own record is written with something new, and once an hour for an It from before what it
    // says otherwise was kept apart (lib/heard.ts), or where it says a time that is still to come,
    // from before the clock was set back. That it is there is noted apart each time it says so
    const quiet = Date.now() - machine.lastSeenAt
    const nothingNew = same && machine.offAt === undefined && quiet >= 0 && quiet < HEARD_WRITTEN_MS
    if (!nothingNew || !(await heardNow(ctx, machine))) {
      await forgetHeard(ctx, machine._id)
      await ctx.db.patch(machine._id, {
        harnesses: clean,
        connectorVersion: connectorVersion.slice(0, 40),
        lastSeenAt: Date.now(),
        offAt: undefined,
        latest: knows,
        system: on,
        paused: held,
        reopens: can,
        modes: chooses,
        starts: startsNow,
        turnOn: turns.length ? turns : undefined,
        review: reviews.length ? reviews : undefined,
        ...(moved ? { approves: undefined } : {}),
        approve: approvals.length ? approvals : undefined,
        ...(first ?? {}),
        // An upgrade that was asked for on the site is over once the machine runs another version:
        // it is kept as done, with the version, for the site to say what is left to do there
        ...(moved
          ? {
              upgrade:
                machine.upgrade && machine.upgrade.state !== 'done'
                  ? { at: Date.now(), state: 'done' as const, version: connectorVersion.slice(0, 40) }
                  : undefined,
            }
          : {}),
      })
    }
    return null
  },
})

/**
 * The connector says that it has been asked to stop. Its machine is off from this moment, so
 * that a click on one of its pages is said to be waiting for the machine, and not for a
 * conversation that is taken to be closed. The next report, from the connector that starts
 * next, undoes it.
 */
export const stopping = mutation({
  args: {},
  handler: async (ctx) => {
    const { machine } = await requireMachine(ctx)
    await ctx.db.patch(machine._id, { offAt: Date.now() })
    return null
  },
})
