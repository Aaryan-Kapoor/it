// Workspaces: an agent the person starts from It's site, in the agent app they chose, on one of
// their machines, and the pages that agent makes.
//
// What a workspace is sent travels as actions, through the delivery every click takes (inbox,
// claim, lease, hand-over, stop, Auto-wake), and nothing of delivery is written again here. The
// actions hang on a record of the workspace's own (`page`), which is an artifact that is never
// published and that nothing which finds a page by its id or slug finds (`ownArtifact`,
// `artifactBySlug`). That record is addressed as any page is: to the workspace's machine, and to
// its conversation once It knows it. Until then it is addressed to `UNBOUND`, which is no agent
// app's, so that what is typed to the workspace waits for the conversation. Binding addresses it
// to the conversation, as a page that changes hands is, and what waits there goes with it.
//
// Its agent may call for the person with `it attention`, for the workspace itself or for a page of
// its conversation (attention.ts). A call for the workspace is kept on the workspace's own record,
// and what its small page sends goes as an action there, as what is typed to the workspace goes,
// so that it reaches the agent by the same delivery.
//
// Only the owner's own browsers start a workspace, type to it, stop it, rename it, pin it and
// archive it. Any paired browser may list and look, so that a screen can show one. A
// machine binds the conversation and speaks for its agent, and only for a workspace begun on
// that machine.
import {
  ALIVE,
  type AttentionCall,
  againId,
  againOf,
  fileName,
  fileType,
  HARNESSES,
  LIMITS,
  MESSAGE,
  type MessageFate,
  QUOTA,
  START,
  START_FAILURES,
  type StartFailure,
  type StartPayload,
  startChoiceOffered,
  startHow,
  startModeOf,
  startModes,
  startPayloadOf,
  startRoute,
  timeBand,
  type WorkspaceWaitsOn,
  wakeModeOf,
  workspaceStatus,
} from '@it/protocol'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, type MutationCtx, mutation, type QueryCtx, query } from './_generated/server'
import { behindArg, cameSince, dropMissed, dropStopped, madeAt, madeOf, noLongerWaiting, pressedAt, record, replayAllowed, stoppedSince } from './actions'
import { prefixOf, STOPS_KEPT, stopConversation } from './artifacts'
import { removeLater } from './content'
import { asked, takeFiles } from './files'
import { stillPaired } from './lib/aim'
import { findDisplay, ownDisplay, ownMachine, requireBrowser, requireMachine, requireOwner } from './lib/authz'
import { callSaid, endCallOn, MOST_OPEN, openCall } from './lib/calls'
import { agentWord, counted } from './lib/counted'
import { fail } from './lib/errors'
import { heardFrom, withHeard } from './lib/heard'
import { forgetCounts, rateLimit } from './lib/limits'
import { log } from './lib/log'
import { keepOffers, offersOf } from './lib/offers'
import { same } from './lib/same'
import { factsOf, lastOf, milestonesOf, noted, type Running } from './lib/stands'
import { bump } from './lib/tally'
import { addMessage, faceOf, faceOnBinding, nowOf, pageSlugOf, saidIn, setNow, showOnDisplay, UNBOUND, workspaceByKey, workspaceOf } from './lib/workspace'
import { RUNS_MOST } from './machines'
import { session, startModelOffer } from './schema'
import { turnOf } from './turns'

/** The letters a workspace's id is made of: 32 of them, so that each of its twenty is five random bits. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'
const newKey = () => `w${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => ALPHABET[b & 31]).join('')}`
/** The id the site gives a start, as an action's id is. */
const CLIENT_ID = /^[A-Za-z0-9_.:-]{8,128}$/
/** Whether text holds a line's end, or anything else that is not to be seen. */
const unseen = (text: string): boolean => [...text].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
/** A conversation's id, as an agent app gives it: as long as a page's conversation may be, with no space and nothing unseen in it. */
const isConversation = (id: string): boolean => id.length >= 1 && id.length <= 200 && !/\s/.test(id) && !unseen(id)
/** How many of a workspace's own actions are said with it, the newest. */
const ACTIONS_SHOWN = 30
/** How many of a workspace's messages, or of what waits on its record, one step removes. */
const BATCH = 100
/** How many starts one after another are followed from one that failed to the last. */
const AGAIN_FOLLOWED = 20

const nameOfFolder = (path: string): string =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path
/** The name a workspace has until it is given one: the first line of what the person asked, cut short. */
function titleOf(prompt: string): string {
  const line = (prompt.split('\n').find((l) => l.trim()) ?? '').replace(/\s+/g, ' ').trim()
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

/** A workspace by its id, unless its start still waits for the files sent with it: such a one is nobody's to see or reach yet. */
async function byKey(ctx: QueryCtx, userId: Id<'users'>, key: string): Promise<Doc<'workspaces'> | null> {
  const ws = await workspaceByKey(ctx, userId, key)
  return ws && !ws.held ? ws : null
}
async function ownWorkspace(ctx: QueryCtx, userId: Id<'users'>, key: string): Promise<Doc<'workspaces'>> {
  return (await byKey(ctx, userId, key)) ?? fail('not_found', 'No such workspace.')
}
/**
 * What a workspace that failed was started again as, or nothing where it was not: known by the id
 * the start that followed it was sent under (`againId`). Of several, as where something else was
 * added to what each asked, the newest; and where that one was started again as well, what came of
 * that, so that whoever still has the first open is led to the one there is now.
 */
async function startedAgainAs(ctx: QueryCtx, userId: Id<'users'>, key: string): Promise<string | null> {
  let last: string | null = null
  for (let n = 0; n < AGAIN_FOLLOWED; n++) {
    const of = againId(last ?? key)
    const after = await ctx.db
      .query('workspaces')
      // Its own id, and those with something after a hyphen: a full stop is the character after that
      .withIndex('by_user_client', (q) => q.eq('userId', userId).gte('clientId', of).lt('clientId', `${of}.`))
      .take(BATCH)
    const newest = after.filter((w) => !w.held).sort((a, b) => b._creationTime - a._creationTime)[0]
    if (!newest) break
    last = newest.key
  }
  return last
}
/**
 * The call a workspace shows: the one its agent made for the workspace itself, or else the one it
 * made for the page the workspace shows. None for one that is archived, or whose machine was
 * removed: such a call ends with that (`archive`, `revokeMachine`), and one an It from before left
 * open is not shown. `calls` are all that are open, by the page of each, where they were read already.
 */
async function callOf(
  ctx: QueryCtx,
  ws: Doc<'workspaces'>,
  face: Doc<'artifacts'> | null,
  machine: Doc<'machines'> | null,
  calls?: ReadonlyMap<string, Doc<'calls'>>,
): Promise<AttentionCall | null> {
  if (ws.archivedAt !== undefined || !machine || machine.revoked) return null
  const open = (page: Id<'artifacts'>) => (calls ? (calls.get(page) ?? null) : openCall(ctx, page))
  const c = (await open(ws.page)) ?? (face ? await open(face._id) : null)
  return c ? callSaid(c) : null
}
/**
 * The call a message answers, where it is the person's answer to one. An answer an It from before
 * calls kept, to a question its agent asked, is read as a call of that question's words.
 */
export const answeredOf = (answers: Doc<'workspaceMessages'>['answers']): { call: string; sentence: string } | null =>
  answers === undefined ? null : 'ask' in answers ? { call: answers.ask, sentence: answers.question } : answers
/** The lines its agent gave of what it was doing, oldest first: those kept, or for a workspace from before they were kept, the one it has. */
const doingsOf = (now: Doc<'workspaceNow'> | null) => now?.doings ?? (now?.doing ? [now.doing] : [])
/** Whether a machine is there to take a start now: it has a connector, which has not said it is stopping and has been heard from lately. */
const isOn = (m: Doc<'machines'>) => !m.revoked && m.connectorVersion !== undefined && m.offAt === undefined && Date.now() - m.lastSeenAt < ALIVE.onlineMs

/**
 * What a workspace waits on the person for (`WorkspaceWaitsOn`): a call its agent made that is
 * open, whatever became of its run, since the call can still be answered; or, with no call open
 * and its agent between turns that it ended, the agent having answered since the person last
 * typed to it or answered it, on the page it shows where it has one and nothing done on that page
 * waits for the agent, and in its words where it has none.
 */
async function waitsOnOf(
  ctx: QueryCtx,
  ws: Doc<'workspaces'>,
  now: Doc<'workspaceNow'> | null,
  face: Doc<'artifacts'> | null,
  status: string,
  call: AttentionCall | null,
): Promise<WorkspaceWaitsOn | null> {
  if (call) return 'call'
  if (status !== 'idle') return null
  const heard = now?.heardAt ?? ws.createdAt
  if (!face) return (now?.said?.at ?? 0) > heard ? 'words' : null
  if ((face.waiting ?? 0) > 0) return null
  // Its agent changed the page since: published it, said something above it, or wrote its state. The
  // state is looked at last, and only where the others say nothing: it changes far oftener than they
  // do, and whatever reads of it is worked out again each time
  if (Math.max(now?.said?.at ?? 0, face.updatedAt, face.said?.at ?? 0) > heard) return 'page'
  const state = await ctx.db
    .query('revisions')
    .withIndex('by_artifact', (q) => q.eq('artifactId', face._id))
    .unique()
  return (state?.agentAt ?? 0) > heard ? 'page' : null
}

/** A workspace as Pages lists it, and as the top of its own view says it, with the newest `doings` of the lines its agent gave of what it was doing. `read` is what was read once for all of a list. */
async function summary(
  ctx: QueryCtx,
  ws: Doc<'workspaces'>,
  machine: Doc<'machines'> | null,
  doings = 2,
  read: { calls?: ReadonlyMap<string, Doc<'calls'>>; running?: Running } = {},
) {
  // Side by side, and not each after the last: a list of many workspaces waited for some hundreds of
  // small readings one by one, which on a computer that is busy took longer than a question may
  const [now, face] = await Promise.all([nowOf(ctx, ws._id), faceOf(ctx, ws)])
  const [facts, call] = await Promise.all([factsOf(ctx, ws, machine, now, read.running), callOf(ctx, ws, face, machine, read.calls)])
  const { status, failure, stopping } = workspaceStatus(facts, Date.now())
  const waitsOn = await waitsOnOf(ctx, ws, now, face, status, call)
  return {
    key: ws.key,
    title: ws.title,
    harness: ws.harness,
    via: ws.via ?? null,
    machine: { id: ws.machineId, name: machine?.name ?? null },
    folder: nameOfFolder(ws.folder),
    folderPath: ws.folder,
    mode: ws.mode ?? null,
    // How its latest run differed from that, where it ran in a mode that allows less
    note: ws.note ?? null,
    status,
    failure,
    stopping,
    facts,
    said: now?.said ?? null,
    doing: now?.doing ?? null,
    doings: doingsOf(now).slice(-doings),
    // What it waits on the person for, if anything
    waitsOn,
    // The call its agent has open, for the workspace or for the page it shows (attention.ts)
    call,
    pinned: ws.pinned === true,
    // The screen the person chose for it to appear on, which is asked to show its page when its agent opens one
    showOn: ws.showOn ?? null,
    milestones: milestonesOf(ws, now),
    face: face ? { slug: face.slug, title: face.title, version: face.currentVersion! } : null,
    createdAt: ws.createdAt,
    updatedAt: lastOf(ws, now, call),
    archivedAt: ws.archivedAt ?? null,
  }
}

/**
 * The person starts an agent from the site: on one of their machines, in one of the agent apps
 * connected there, in a folder of that machine, in one of the app's modes or its default. The
 * workspace is made with its own record and its start, an action addressed to that machine,
 * which the machine's connector takes from its inbox and runs with the app's own command. The
 * same `clientId` sent again, as after a lost answer, is the same start. One that starts again what
 * failed, just as it was (`againId`), is answered with the start that followed that already, where
 * one did: pressed in two browsers, or late by one that was cut off, it is one start.
 *
 * Files the person sent with what they asked go with the start as files go with a page's action
 * (files.ts). The first asking names them (`files`): the workspace is made with its record, and
 * the files are recorded on that record under the start's id, but the start is not made, and
 * nobody sees the workspace. The answer gives the files' record (`attachment`), and the site
 * uploads them as for any action: `files.prepare` with the workspace, the uploads, and
 * `files.prepare` again, which finds them whole. Asked again with `attachment`, the start is made
 * with them, and the workspace is there from then on. Files that never all arrive go after the
 * days any click's do, and the workspace with them.
 *
 * `showOn` is a display of the person's that the workspace is to appear on: once its agent opens
 * a page, that display is asked to show it (`opened`).
 */
export const start = mutation({
  args: {
    machineId: v.id('machines'),
    harness: v.string(),
    via: v.optional(v.literal('t3')),
    folder: v.string(),
    mode: v.optional(v.string()),
    /** The model and the effort chosen, each one its machine offers for this way of starting (`startModels`), or absent for the app's own default. */
    model: v.optional(v.string()),
    effort: v.optional(v.string()),
    prompt: v.string(),
    displayKey: v.string(),
    clientId: v.string(),
    expectedSession: v.optional(v.string()),
    /** The display the workspace is to appear on, once its agent opens a page. */
    showOn: v.optional(v.id('displays')),
    /** The files sent with what was asked, each with its name, kind, size and checksum, as `files.prepare` takes them. */
    files: v.optional(v.array(asked)),
    /** The files' record, once `files.prepare` has found them all whole: the start is made with them. */
    attachment: v.optional(v.id('attachments')),
  },
  handler: async (ctx, args): Promise<{ key: string; attachment?: Id<'attachments'> }> => {
    const c = await requireOwner(ctx, args.expectedSession)
    const userId = c.user._id
    if (!CLIENT_ID.test(args.clientId)) fail('invalid', 'That is not a start id.')
    const failed = againOf(args.clientId)
    const followed = failed && (await startedAgainAs(ctx, userId, failed))
    if (followed) return { key: followed }
    const again = await ctx.db
      .query('workspaces')
      .withIndex('by_user_client', (q) => q.eq('userId', userId).eq('clientId', args.clientId))
      .unique()
    if (again) {
      if (!again.held) return { key: again.key }
      // Its files are still to come: the start is made with them, and only once they are all here
      if (args.attachment === undefined) return { key: again.key, attachment: again.held.attachment }
      if (args.attachment !== again.held.attachment) fail('invalid', 'Those files were not sent with this start.')
      const files = await ctx.db.get(again.held.attachment)
      if (!files) fail('conflict', 'The files sent with this start are not kept any more. Start it again.', { filesGone: true })
      if (!files.stored) fail('unavailable', 'The files sent with this start have not all arrived yet.')
      const page = (await ctx.db.get(again.page)) ?? fail('not_found', 'No such workspace.')
      await begin(ctx, again, page, again.held.prompt, files)
      return { key: again.key }
    }
    if (args.attachment !== undefined) fail('invalid', 'Those files were not sent with this start.')
    const machine = await ownMachine(ctx, userId, args.machineId)
    if (machine.revoked) fail('not_found', 'No such machine.')
    if (!(HARNESSES as readonly string[]).includes(args.harness) || startHow(args.harness, args.via) === null)
      fail('invalid', 'It cannot start that agent app that way.')
    const folder = args.folder.trim()
    if (!folder || folder.length > LIMITS.folderPath || unseen(folder))
      fail('invalid', `A folder is a path of 1 to ${LIMITS.folderPath} characters, on one line.`)
    const prompt = args.prompt.trim()
    if (!prompt) fail('invalid', 'Say what you want the agent to do.')
    if (prompt.length > LIMITS.startPrompt) fail('limit', `What you ask is at most ${LIMITS.startPrompt} characters.`)
    const modes = startModes(args.harness)
    if (args.mode !== undefined && !modes.some((m) => m.id === args.mode)) fail('invalid', 'That agent app has no such mode.')
    // The one mode it runs in, settled now and kept, for its start and for every time its
    // conversation is reopened: the one asked for, else the one the person chose for that app on
    // that machine, else the app's default. One chosen there that no start runs in, as "the
    // conversation's own", which a new conversation does not have, is the app's default.
    const machineMode = wakeModeOf(machine.wakeModes, args.harness)
    const mode = args.mode ?? (modes.some((m) => m.id === machineMode) ? machineMode! : (startModeOf(args.harness) ?? undefined))
    if (!isOn(await withHeard(ctx, machine))) fail('unavailable', 'That machine is off. Start It there, or choose another machine.', { off: true })
    if (machine.paused) fail('unavailable', 'That machine hands nothing to an agent for now. Update It there.', { paused: true })
    // The app is connected there, and the machine's connector says it can start it this way
    const connected =
      args.via !== undefined ||
      ((machine.wanted ?? []).includes(args.harness) &&
        (machine.harnesses ?? []).some((h) => h.id === args.harness && (h.addon === 'connected' || h.addon === 'needs_approval')))
    if (!connected) fail('invalid', 'That agent app is not connected to It on that machine.', { notConnected: true })
    if (!(machine.starts ?? []).includes(startRoute(args.harness, args.via)))
      fail('invalid', 'That machine cannot start that agent app from It. Update It there.', { cannotStart: true })
    // A model and an effort only as that machine last said it offers them for this way of starting
    const chosen = args.model !== undefined || args.effort !== undefined
    if (chosen && !startChoiceOffered(await offersOf(ctx, machine), startRoute(args.harness, args.via), args.model, args.effort))
      fail('invalid', 'That machine does not offer that model or effort for that agent app. Choose another, or the default.', { notOffered: true })
    // The screen it is to appear on is refused now for what would keep it from showing the
    // workspace's page then, as `displays.showOn` refuses it: a screen whose pairing has ended, or
    // one locked to a page, which the workspace's page, not made yet, is not
    if (args.showOn !== undefined) {
      const d = await ownDisplay(ctx, userId, args.showOn)
      if (!(await stillPaired(ctx, d))) fail('unavailable', 'That screen is not paired now. Pair it again to show pages there.', { notPaired: true })
      if (d.lockedTo) fail('conflict', 'That screen is locked to another page. Unlock it under Displays.', { locked: true })
    }
    const sent = args.files?.length ? args.files : undefined
    const payload: StartPayload = {
      workspace: '',
      harness: args.harness as StartPayload['harness'],
      ...(args.via ? { via: args.via } : {}),
      folder,
      ...(mode !== undefined ? { mode } : {}),
      ...(args.model !== undefined ? { model: args.model } : {}),
      ...(args.effort !== undefined ? { effort: args.effort } : {}),
      prompt,
    }
    // What a start carries is held to what any action may carry, with the list of its files counted
    // in as `record` counts it: a prompt of many characters that each take several bytes is refused sooner
    const listed = sent ? JSON.stringify(sent.map((f) => ({ name: fileName(f.name), type: fileType(f.type), size: f.size, sha256: f.sha256 }))) : ''
    if (new TextEncoder().encode(JSON.stringify({ ...payload, workspace: 'w'.repeat(33) }) + listed).length > LIMITS.actionPayloadBytes)
      fail(
        'limit',
        `What you ask is too long to send: at most ${LIMITS.actionPayloadBytes / 1024} KB${sent ? ', with the names of its files counted in' : ''}.`,
      )
    await rateLimit(ctx, 'start', userId)
    await makeRoom(ctx, userId)

    let key = newKey()
    while (await workspaceByKey(ctx, userId, key)) key = newKey()
    const now = Date.now()
    const display = await findDisplay(ctx, c, args.displayKey)
    const pageId = await ctx.db.insert('artifacts', {
      userId,
      slug: pageSlugOf(key),
      title: '',
      lastVersion: 0,
      bytes: 0,
      createdAt: now,
      updatedAt: now,
      machineId: machine._id,
      session: { harness: UNBOUND, id: key },
      agent: args.harness,
      tour: null,
    })
    const workspaceId = await ctx.db.insert('workspaces', {
      userId,
      key,
      machineId: machine._id,
      harness: args.harness,
      ...(args.via ? { via: args.via } : {}),
      folder,
      ...(mode !== undefined ? { mode } : {}),
      ...(args.model !== undefined ? { model: args.model } : {}),
      ...(args.effort !== undefined ? { effort: args.effort } : {}),
      title: titleOf(prompt),
      page: pageId,
      clientId: args.clientId,
      ...(display ? { startedOn: display._id } : {}),
      ...(args.showOn !== undefined ? { showOn: args.showOn } : {}),
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(pageId, { workspace: workspaceId })
    const page = (await ctx.db.get(pageId))!
    if (sent) {
      // Its files are recorded on its own record under the start's id, as a page's click's are,
      // and held to every rule of them; the start waits for them, and nobody sees it meanwhile
      await rateLimit(ctx, 'attachAsk', userId)
      const taken = await takeFiles(ctx, page, args.clientId, sent)
      await ctx.db.patch(workspaceId, { held: { attachment: taken.id, prompt } })
      log('workspace.held', { userId, workspaceId, machineId: machine._id, files: sent.length })
      return { key, attachment: taken.id }
    }
    await begin(ctx, (await ctx.db.get(workspaceId))!, page, prompt, null)
    return { key }
  },
})

/**
 * Makes a workspace's start: the action its machine's connector takes and begins, with the files
 * sent with it where there were any, and the person's prompt as the first of its messages. The
 * folder is the first its machine offers from then on, until its connector next says which it has.
 */
async function begin(ctx: MutationCtx, ws: Doc<'workspaces'>, page: Doc<'artifacts'>, prompt: string, files: Doc<'attachments'> | null): Promise<void> {
  const payload: StartPayload = {
    workspace: ws.key,
    harness: ws.harness as StartPayload['harness'],
    ...(ws.via ? { via: ws.via } : {}),
    folder: ws.folder,
    ...(ws.mode !== undefined ? { mode: ws.mode } : {}),
    ...(ws.model !== undefined ? { model: ws.model } : {}),
    ...(ws.effort !== undefined ? { effort: ws.effort } : {}),
    prompt,
  }
  const display = ws.startedOn ? await ctx.db.get(ws.startedOn) : null
  const { actionId } = await record(ctx, page, {
    ...(display ? { displayId: display._id } : {}),
    clientActionId: ws.clientId,
    name: START,
    payload: JSON.stringify(payload),
    contentVersion: 0,
    title: '',
    attended: true,
    workspace: ws._id,
    ...(files ? { attachment: files._id } : {}),
  })
  const now = Date.now()
  await ctx.db.patch(ws._id, { start: actionId, held: undefined, updatedAt: now })
  await addMessage(ctx, ws, 'person', prompt, actionId, undefined, files?.files)
  // Written only where another folder heads the list: every report of the machine's writes the same
  // record, and starts and reports that write it in one moment are in each other's way
  const machine = await ctx.db.get(ws.machineId)
  if (machine && machine.folders?.[0]?.path !== ws.folder)
    await ctx.db.patch(machine._id, {
      folders: [{ path: ws.folder, name: nameOfFolder(ws.folder), at: now }, ...(machine.folders ?? []).filter((f) => f.path !== ws.folder)].slice(
        0,
        LIMITS.machineFolders,
      ),
    })
  log('workspace.started', {
    userId: ws.userId,
    workspaceId: ws._id,
    machineId: ws.machineId,
    harness: ws.harness,
    via: ws.via ?? null,
    mode: ws.mode ?? null,
    // Whether a model or an effort was chosen, and never which
    model: ws.model !== undefined,
    effort: ws.effort !== undefined,
    files: files?.files.length ?? 0,
  })
  // Counted: that a start was accepted, and in which agent app. Never what was asked, the folder, the mode or the model
  await counted(ctx, 'workspace.started', { agent: agentWord(ws.harness) })
}

/**
 * Makes room for one more workspace where the person has as many as they may: the one archived
 * longest ago goes, with everything of its own. Where none is archived, the start is refused.
 */
async function makeRoom(ctx: MutationCtx, userId: Id<'users'>): Promise<void> {
  const all = await ctx.db
    .query('workspaces')
    .withIndex('by_user_archived', (q) => q.eq('userId', userId))
    .take(LIMITS.workspaces)
  if (all.length < LIMITS.workspaces) return
  const oldest = await ctx.db
    .query('workspaces')
    .withIndex('by_user_archived', (q) => q.eq('userId', userId).gt('archivedAt', 0))
    .first()
  if (!oldest) {
    log('quota.reached', { what: 'workspaces', who: userId, max: LIMITS.workspaces }, 'warn')
    fail('limit', `It has ${LIMITS.workspaces} workspaces, the most it keeps, and none is archived. Archive one to make room for another.`)
  }
  await removeWorkspace(ctx, oldest)
  log('workspace.removed', { userId, workspaceId: oldest._id, why: 'room' })
}

/**
 * Has what waits on each page of a conversation on a machine offered again under the workspace
 * the conversation now belongs to, or under none (`readdress`), as where a workspace is bound to
 * it or goes. A workspace's own record is not among them.
 */
async function readdressPages(ctx: MutationCtx, userId: Id<'users'>, machineId: Id<'machines'>, harness: string, conversation: string): Promise<void> {
  const pages = await ctx.db
    .query('artifacts')
    .withIndex('by_user_conversation', (q) => q.eq('userId', userId).eq('session.harness', harness).eq('session.id', conversation))
    .take(QUOTA.artifacts)
  for (const p of pages)
    if (p.machineId === machineId && p.workspace === undefined && (p.waiting ?? 0) > 0)
      await ctx.scheduler.runAfter(0, internal.actions.readdress, { artifactId: p._id })
}

/** Removes a workspace and everything of its own: its record of actions with what hangs off it, what its agent said, and its messages, the rest of them a batch at a time. */
async function removeWorkspace(ctx: MutationCtx, ws: Doc<'workspaces'>): Promise<void> {
  const page = await ctx.db.get(ws.page)
  if (page) {
    // What waited on it stops counting against the person the moment it is gone, as with a page
    if (page.waiting) await bump(ctx, ws.userId, { waiting: -page.waiting })
    // Files sent with what the workspace was sent, and the small page of a call made for it, are
    // the only bytes the content service keeps of it, since it was never published: they go with
    // it, an upload still under way among them.
    // Their records go with the rest of what hangs off it. No receipt of its deletion is kept for the person
    const files = await ctx.db
      .query('attachments')
      .withIndex('by_artifact', (q) => q.eq('artifactId', page._id))
      .first()
    // And so is the small page of a call its agent made for the workspace itself, one still on its way among them
    const called = await ctx.db
      .query('calls')
      .withIndex('by_artifact', (q) => q.eq('artifactId', page._id))
      .first()
    await ctx.db.delete(page._id)
    await ctx.scheduler.runAfter(0, internal.retention.purgeArtifact, { artifactId: page._id })
    if (files || called) await removeLater(ctx, prefixOf(ws.userId, page._id), { grantMayBeLive: true })
  }
  const now = await nowOf(ctx, ws._id)
  if (now) await ctx.db.delete(now._id)
  await forgetCounts(ctx, ws._id)
  await ctx.db.delete(ws._id)
  await ctx.scheduler.runAfter(0, internal.workspaces.forgetMessages, { workspaceId: ws._id })
  // Its conversation is no workspace's any more, and what waits on its pages waits as on any page
  if (ws.conversation !== undefined) await readdressPages(ctx, ws.userId, ws.machineId, ws.harness, ws.conversation)
}

/** A workspace whose start waited for files that will never arrive now, which goes with everything of its own. Nobody had seen it. */
export const forgetHeld = internalMutation({
  args: { workspaceId: v.id('workspaces') },
  handler: async (ctx, { workspaceId }) => {
    const ws = await ctx.db.get(workspaceId)
    if (!ws?.held || (await ctx.db.get(ws.held.attachment))) return null
    await removeWorkspace(ctx, ws)
    log('workspace.removed', { userId: ws.userId, workspaceId: ws._id, why: 'files' })
    return null
  },
})

/** The messages of a workspace that has gone, a batch at a time. */
export const forgetMessages = internalMutation({
  args: { workspaceId: v.id('workspaces') },
  handler: async (ctx, { workspaceId }) => {
    const rows = await ctx.db
      .query('workspaceMessages')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
      .take(BATCH)
    for (const r of rows) await ctx.db.delete(r._id)
    if (rows.length === BATCH) await ctx.scheduler.runAfter(0, internal.workspaces.forgetMessages, { workspaceId })
    return null
  },
})

/** Workspaces as a list has them, in the order given: what several of them share, their machines and the calls that are open, is read once. */
async function listed(ctx: QueryCtx, userId: Id<'users'>, all: Doc<'workspaces'>[]) {
  if (!all.length) return []
  const machines = new Map<string, Doc<'machines'> | null>()
  const [open] = await Promise.all([
    ctx.db
      .query('calls')
      .withIndex('by_user_open', (q) => q.eq('userId', userId).eq('open', true))
      .take(MOST_OPEN),
    ...[...new Set(all.map((ws) => ws.machineId))].map(async (id) => machines.set(id, await ctx.db.get(id))),
  ])
  const calls = new Map<string, Doc<'calls'>>(open.map((c) => [c.artifactId, c]))
  const running: Running = new Map()
  return Promise.all(all.map((ws) => summary(ctx, ws, machines.get(ws.machineId) ?? null, 2, { calls, running })))
}

/** Every workspace of the person's that is not archived, the one most lately active first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const { user } = await requireBrowser(ctx)
    const all = await ctx.db
      .query('workspaces')
      .withIndex('by_user_archived', (q) => q.eq('userId', user._id).eq('archivedAt', undefined))
      .order('desc')
      .take(LIMITS.workspaces)
    // One whose start waits for the files sent with it is nobody's to see yet
    const shown = all.filter((ws) => !ws.held)
    const out = await listed(ctx, user._id, shown)
    return out.sort((a, b) => b.updatedAt - a.updatedAt)
  },
})

/** How many archived workspaces one asking gives, unless it says how many, and the most it may ask for. */
const ARCHIVED_PAGE = 20
const ARCHIVED_MOST = 50
/** Where a page of archived workspaces ends, and the next begins after: when the last was archived, and its id. */
const archivedCursor = (ws: Doc<'workspaces'>) => `${ws.archivedAt}.${ws.key}`

/**
 * The person's archived workspaces, the one archived most lately first, a page at a time, each as
 * `list` gives a workspace; and how many there are. `numItems` of 0 gives the count alone, which
 * is all Pages needs until the list is opened. `next` carries on from where a page
 * ended, and is null after the last: a workspace archived or brought back meanwhile shifts what
 * is left, and nothing is given twice.
 */
export const archived = query({
  args: { cursor: v.optional(v.union(v.string(), v.null())), numItems: v.optional(v.number()) },
  handler: async (ctx, { cursor, numItems }) => {
    const { user } = await requireBrowser(ctx)
    const n = numItems ?? ARCHIVED_PAGE
    if (!Number.isInteger(n) || n < 0 || n > ARCHIVED_MOST) fail('invalid', `Ask for 0 to ${ARCHIVED_MOST} archived workspaces at a time.`)
    // As many as there may be: the count is read with the list, and costs one reading of them
    const all = await ctx.db
      .query('workspaces')
      .withIndex('by_user_archived', (q) => q.eq('userId', user._id).gt('archivedAt', 0))
      .take(LIMITS.workspaces)
    const order = (a: Doc<'workspaces'>, b: Doc<'workspaces'>) => b.archivedAt! - a.archivedAt! || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0)
    const sorted = all.sort(order)
    let from = 0
    if (cursor) {
      const [at, key] = [Number(cursor.slice(0, cursor.indexOf('.'))), cursor.slice(cursor.indexOf('.') + 1)]
      if (!cursor.includes('.') || !Number.isFinite(at)) fail('invalid', 'That is not where a page of archived workspaces ended.')
      // The first that comes after where the last page ended, in the same order
      const after = sorted.findIndex((w) => w.archivedAt! < at || (w.archivedAt === at && w.key < key))
      from = after === -1 ? sorted.length : after
    }
    const shown = sorted.slice(from, from + n)
    const workspaces = await listed(ctx, user._id, shown)
    const last = shown.at(-1)
    return { count: all.length, workspaces, next: n > 0 && last && from + n < sorted.length ? archivedCursor(last) : null }
  },
})

/**
 * What the person asked when they started a workspace, whole, as its start carried it, for
 * starting it again; and the names of the files they sent with it, which a new start does not
 * carry and the person sends again. It is read from the start while It keeps its record, a week
 * after its machine took it, and otherwise from the first of the workspace's messages while that
 * is kept, among its newest. Where neither is kept any more, `prompt` is null.
 */
export const prompt = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const { user } = await requireOwner(ctx)
    const ws = await ownWorkspace(ctx, user._id, key)
    const start = ws.start ? await ctx.db.get(ws.start) : null
    const first = await ctx.db
      .query('workspaceMessages')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', ws._id))
      .first()
    const itsOwn = first && ws.start !== undefined && first.actionId === ws.start ? first : null
    const said = start ? startPayloadOf(start.payload)?.prompt : undefined
    const files = start?.files ?? itsOwn?.files ?? []
    return {
      prompt: said ?? itsOwn?.text ?? null,
      files: files.map((f) => ({ name: f.name, type: f.type, size: f.size })),
      // The model and the effort chosen for it, for a start again to be made with them
      model: ws.model ?? null,
      effort: ws.effort ?? null,
    }
  },
})

/**
 * The person chooses the display a workspace is to appear on. Where its agent has opened a page,
 * that display is asked to show it now, as `displays.showOn` does, and refused as that refuses;
 * where it has none yet, the choice is kept in place of any made before, and the display is
 * asked once the page is opened. A `displayId` of null takes back a choice that waits.
 */
export const showOn = mutation({
  args: { key: v.string(), displayId: v.union(v.id('displays'), v.null()), expectedSession: v.optional(v.string()) },
  handler: async (ctx, { key, displayId, expectedSession }) => {
    const { user } = await requireOwner(ctx, expectedSession)
    const ws = await ownWorkspace(ctx, user._id, key)
    await rateLimit(ctx, 'show', user._id)
    if (displayId === null) {
      if (ws.showOn !== undefined) await ctx.db.patch(ws._id, { showOn: undefined })
      return { shown: false, waiting: false }
    }
    const d = await ownDisplay(ctx, user._id, displayId)
    const face = await faceOf(ctx, ws)
    if (face) {
      const came = await showOnDisplay(ctx, d, face)
      if (came === 'notPaired') fail('unavailable', 'That screen is not paired now. Pair it again to show pages there.', { notPaired: true })
      if (came === 'locked') fail('conflict', 'That screen is locked to another page. Unlock it under Displays.', { locked: true })
      if (ws.showOn !== undefined) await ctx.db.patch(ws._id, { showOn: undefined })
      log('display.shown_by_person', { userId: user._id, displayId: d._id })
      return { shown: true, waiting: false }
    }
    if (!(await stillPaired(ctx, d))) fail('unavailable', 'That screen is not paired now. Pair it again to show pages there.', { notPaired: true })
    if (d.lockedTo) fail('conflict', 'That screen is locked to another page. Unlock it under Displays.', { locked: true })
    if (ws.showOn !== d._id) await ctx.db.patch(ws._id, { showOn: d._id })
    return { shown: false, waiting: true }
  },
})

/** Which run this is among all there are of any conversation, as the site is told it and names it in a stop. */
const runIdentity = (machineId: Id<'machines'>, r: { harness: string; sessionId: string; run?: string; since: number }): string =>
  JSON.stringify([machineId, r.harness, r.sessionId, r.run ?? r.since])

/** A workspace's conversation as the site shows it, the oldest first. `actions` are the newest things sent to it. */
async function messagesOf(ctx: QueryCtx, ws: Doc<'workspaces'>, actions: Doc<'actions'>[]) {
  const messages = (
    await ctx.db
      .query('workspaceMessages')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', ws._id))
      .order('desc')
      .take(LIMITS.workspaceMessages)
  ).reverse()
  // The action each of the person's messages went as: among the newest read above, or else by
  // itself. One whose record has gone was handed over more than a week ago, or never taken in a month
  const sent = new Map<string, Doc<'actions'> | null>(actions.map((x) => [x._id, x]))
  for (const m of messages) if (m.actionId && !sent.has(m.actionId)) sent.set(m.actionId, await ctx.db.get(m.actionId))
  return messages.map((m) => {
    const x = m.actionId ? (sent.get(m.actionId) ?? null) : null
    return {
      id: m._id,
      who: m.who,
      text: m.text,
      at: m.at,
      actionId: m.actionId ?? null,
      // Where it has got to, for one of the person's that It still keeps the record of
      fate: x ? fateOf(x) : null,
      handedAt: x?.delivery === 'handed_off' && x.route !== 'stopped' ? (x.handedAt ?? null) : null,
      // The call it answers, where it is what the small page of a call sent when the person answered there
      answers: answeredOf(m.answers),
      // The files sent with it, by their names, kinds and sizes, numbered from 1 in this order
      files: m.files ?? null,
    }
  })
}
/** The newest things sent to a workspace. */
const actionsOf = (ctx: QueryCtx, ws: Doc<'workspaces'>) =>
  ctx.db
    .query('actions')
    .withIndex('by_artifact', (q) => q.eq('artifactId', ws.page))
    .order('desc')
    .take(ACTIONS_SHOWN)

/** A workspace's conversation by itself: read again, and sent again, only where something in it changes. */
export const messages = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const { user } = await requireBrowser(ctx)
    const ws = await ownWorkspace(ctx, user._id, key)
    return messagesOf(ctx, ws, await actionsOf(ctx, ws))
  },
})

/** A workspace but for its conversation: its pages, the one it shows, and how its agent stands. `actions` are the newest things sent to it. */
async function standingOf(ctx: QueryCtx, user: Doc<'users'>, ws: Doc<'workspaces'>, actions: Doc<'actions'>[]) {
  const machine = await ctx.db.get(ws.machineId)
  const pages = ws.conversation
    ? (
        await ctx.db
          .query('artifacts')
          .withIndex('by_user_conversation', (q) => q.eq('userId', user._id).eq('session.harness', ws.harness).eq('session.id', ws.conversation))
          .take(QUOTA.artifacts)
      )
        .filter((a) => a.machineId === ws.machineId && a.currentVersion !== undefined && a.workspace === undefined)
        .sort((a, b) => b.updatedAt - a.updatedAt)
    : []
  const at = noted(ws)
  const run = machine && !machine.revoked ? (machine.runs ?? []).find((r) => r.harness === at.harness && r.sessionId === at.sessionId) : undefined
  return {
    ...(await summary(ctx, ws, machine, LIMITS.workspaceDoings)),
    // With the system it runs on, by which a command for its terminal is written: a screen is not given the machines, and is shown the same command
    machine: { id: ws.machineId, name: machine?.name ?? null, system: machine?.system ?? null },
    bound: ws.conversation !== undefined,
    // The agent app's own id for the conversation, as a page gives its conversation's: what resumes it in a terminal
    conversation: ws.conversation ?? null,
    machineSeenAt: machine && !machine.revoked && machine.connectorVersion !== undefined && machine.offAt === undefined ? await heardFrom(ctx, machine) : null,
    machineGone: !machine || machine.revoked,
    pages: pages.map((a) => ({ slug: a.slug, title: a.title, version: a.currentVersion!, updatedAt: a.updatedAt })),
    turn: ws.conversation ? await turnOf(ctx, machine, { harness: ws.harness, id: ws.conversation }) : null,
    run: run ? { since: run.since, stopping: run.stop === true, identity: runIdentity(ws.machineId, run) } : null,
    // Where what was sent to the workspace has got to, newest first, in the shape `actions.forArtifact` gives for a page
    actions: actions.map((x) => ({
      id: x._id,
      name: x.name,
      at: x.createdAt,
      madeAt: madeOf(x),
      delivery: x.delivery,
      route: x.route ?? null,
      outcome: x.outcome ?? null,
      handedAt: x.handedAt ?? null,
      settledAt: x.settledAt ?? null,
    })),
    startedOn: ws.startedOn ?? null,
    stoppedAt: ws.stoppedAt ?? null,
    // What it was started again as, for a browser that still has it open to lead there
    again: await startedAgainAs(ctx, user._id, ws.key),
  }
}

/**
 * One workspace without its conversation, which `messages` gives by itself. `newest` is the last
 * message of that conversation, by which whoever puts the two together sees that they belong together.
 */
export const standing = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const { user } = await requireBrowser(ctx)
    const ws = await ownWorkspace(ctx, user._id, key)
    const newest = await ctx.db
      .query('workspaceMessages')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', ws._id))
      .order('desc')
      .first()
    return { ...(await standingOf(ctx, user, ws, await actionsOf(ctx, ws))), newest: newest?._id ?? null }
  },
})

/** One workspace in full: its messages, the pages of its conversation, the one it shows, and how its agent stands. Archived ones too. */
export const get = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const { user } = await requireBrowser(ctx)
    const ws = await ownWorkspace(ctx, user._id, key)
    const actions = await actionsOf(ctx, ws)
    return { ...(await standingOf(ctx, user, ws, actions)), messages: await messagesOf(ctx, ws, actions) }
  },
})

/** Where something the person sent a workspace has got to, from its action's record (`MessageFate`). */
function fateOf(x: Doc<'actions'>): MessageFate {
  if (x.delivery === 'leased') return 'claimed'
  if (x.delivery === 'handed_off') return x.route === 'stopped' ? 'dropped' : 'handed'
  // A start is offered to its machine before It knows the conversation; what is typed waits for that
  return (x.harness === UNBOUND && x.name !== START) || x.parkedBy !== undefined || x.heldBack !== undefined ? 'held' : 'waiting'
}

/**
 * The person types to a workspace's agent. It is kept as one of the workspace's messages, and
 * goes as an action (`MESSAGE`) on the workspace's own record, which is addressed to its
 * conversation: it reaches the agent by the routes a click takes, mid-turn through its app's
 * add-on, or by its machine reopening the conversation (see `workspaces` in `delivery.inboxPage`).
 * Typed before It knows the conversation, it waits for that. A call its agent has open stays
 * open: only its own answer, its agent or a stop ends it.
 *
 * Files sent with it go as files go with a page's action (files.ts): taken first with
 * `files.prepare` for the workspace, under this message's id, and named here (`attachment`) once
 * they have all arrived. With files, nothing need be typed.
 */
export const message = mutation({
  args: {
    key: v.string(),
    text: v.string(),
    displayKey: v.string(),
    clientActionId: v.string(),
    replayUntil: v.optional(v.number()),
    expectedSession: v.optional(v.string()),
    madeAt: v.optional(v.number()),
    madeWithin: v.optional(v.number()),
    behind: behindArg,
    /** The files sent with it, taken for it beforehand under its id (`files.prepare` with `workspace`). */
    attachment: v.optional(v.id('attachments')),
  },
  handler: async (ctx, args) => {
    const c = await requireOwner(ctx, args.expectedSession)
    const ws = await ownWorkspace(ctx, c.user._id, args.key)
    const typed = args.text.trim()
    // With no deadline it is only asked whether It has it already, by a browser that has not its files any more
    if (!typed && args.attachment === undefined && args.replayUntil !== undefined) fail('invalid', 'There is nothing to send.')
    if (typed.length > LIMITS.messageText) fail('limit', `A message is at most ${LIMITS.messageText} characters.`)
    const page = (await ctx.db.get(ws.page)) ?? fail('not_found', 'No such workspace.')
    await replayAllowed(ctx, c, page._id, args.clientActionId, args.replayUntil, args.behind)
    const display = await findDisplay(ctx, c, args.displayKey)
    const { actionId, duplicate } = await record(ctx, page, {
      ...(display ? { displayId: display._id } : {}),
      clientActionId: args.clientActionId,
      name: MESSAGE,
      payload: JSON.stringify({ text: typed }),
      contentVersion: 0,
      title: '',
      attended: true,
      typed: true,
      madeAt: madeAt(c, args.madeAt, args.madeWithin),
      workspace: ws._id,
      ...(args.attachment ? { attachment: args.attachment } : {}),
    })
    if (!duplicate) {
      const files = args.attachment ? (await ctx.db.get(args.attachment))?.files : undefined
      await addMessage(ctx, ws, 'person', typed, actionId, undefined, files)
      await ctx.db.patch(ws._id, { updatedAt: Date.now() })
      // Counted: that something was sent to a workspace, and in which agent app. Never the words or the files
      await counted(ctx, 'workspace.message', { agent: agentWord(ws.harness) })
    }
    return { actionId }
  },
})

/**
 * The person stops a workspace's agent. A start its machine has not begun is dropped, and never
 * begins. A run It holds of the conversation is told to end, as Stop above a page does, and what
 * was sent to the workspace up to now goes with the stop, and a call its agent had open, for the
 * workspace or for a page of its conversation, is ended. A thread of T3 Code that T3 Code launched for it is no run of It's: the stop is noted
 * among its machine's stops (`machines.me`), under its conversation or, until It knows that, under
 * the workspace's id, and its machine's connector puts it to the thread as T3 Code's own Stop.
 * What is typed afterwards sets it going again. Answers whether there was anything to stop.
 *
 * `expectedRun` and `expectedTurn` say what was at work as Stop was pressed, by the run's name and
 * by when the turn began, each nothing where there was none. A stop pressed while It cannot be
 * reached comes once it can, and what has begun since is none of what the person stopped: it goes
 * on, and the answer is that there was nothing to stop, as of Stop above a page. The start's own
 * work is what every stop was pressed after, whatever had been said of it by then. `madeAt` says
 * when it was pressed, and what the person typed or did after that is kept, wherever they did it.
 */
export const stop = mutation({
  args: {
    key: v.string(),
    expectedRun: v.optional(v.union(v.string(), v.null())),
    expectedTurn: v.optional(v.union(v.number(), v.null())),
    madeAt: v.optional(v.number()),
    madeWithin: v.optional(v.number()),
    expectedSession: v.optional(v.string()),
  },
  handler: async (ctx, { key, expectedRun, expectedTurn, madeAt: said, madeWithin, expectedSession }) => {
    const c = await requireOwner(ctx, expectedSession)
    const { user } = c
    const pressed = pressedAt(c, said, madeWithin)
    const ws = await ownWorkspace(ctx, user._id, key)
    await rateLimit(ctx, 'workspaceEdit', user._id)
    const page = (await ctx.db.get(ws.page)) ?? fail('not_found', 'No such workspace.')
    const machine = await ctx.db.get(ws.machineId)
    const at = noted(ws)
    const run = machine && !machine.revoked ? (machine.runs ?? []).find((r) => r.harness === at.harness && r.sessionId === at.sessionId) : undefined
    const turn = ws.conversation ? await turnOf(ctx, machine, { harness: ws.harness, id: ws.conversation }) : null
    const start = ws.start ? await ctx.db.get(ws.start) : null
    const begun = !start || start.delivery === 'handed_off'
    const lastHeard = (await nowOf(ctx, ws._id))?.heardAt ?? 0
    const turning = turn !== null && turn.endedAt === null
    if (begun && expectedRun !== undefined && (run || turning)) {
      // The run its start began, and of a thread of T3 Code, whose runs It does not hold, whatever came of the start before the person sent more
      const ofStart = run ? ws.run !== undefined && ws.run.name === run.run : ws.via === 't3' && lastHeard <= (start?.createdAt ?? 0)
      if (!ofStart && (run ? runIdentity(ws.machineId, run) !== expectedRun : turn?.since !== expectedTurn)) return { stopping: false }
    }
    // A thread of T3 Code is no run of It's, and It cannot tell whether it is at work: once T3 Code
    // has launched it, a stop is always put to it, through the stops its machine is told of
    const inThread = ws.via === 't3' && begun && ws.ended !== undefined && ws.ended.outcome !== 'failed'
    const now = Date.now()
    if (begun && !run && !inThread && !turning && !(await waitsSince(ctx, ws, page, pressed))) return { stopping: false }
    // A stop asked again before anything was typed to it or ran since the last one is the same stop: it is counted once
    const stoppedBefore = ws.stoppedAt !== undefined && Math.max(turn?.since ?? 0, run?.since ?? 0, lastHeard) <= ws.stoppedAt
    if (start && !begun) await dropStopped(ctx, start)
    await ctx.db.patch(ws._id, { stoppedAt: now, updatedAt: now })
    // Counted: that the person asked a workspace that had something to stop to stop, and in which agent app
    if (!stoppedBefore) await counted(ctx, 'workspace.stop_requested', { agent: agentWord(ws.harness) })
    await ctx.db.patch(page._id, { stoppedThrough: pressed })
    // A call its agent had open is about what the stop ends, and ends unanswered: the workspace's
    // own here, and those of its conversation's pages with the conversation (`stopConversation`)
    await endCallOn(ctx, page._id, 'stopped')
    let dropped = 0
    if (machine && !machine.revoked && ws.conversation) dropped = await stopConversation(ctx, user._id, machine, page, pressed)
    else {
      // Its conversation is not known yet: the run noted under its id is told to end, and what was
      // typed meanwhile goes. A thread of T3 Code launched for it is stopped by its machine, which
      // finds the thread by the workspace's id, as the stop is noted under that
      if (machine && !machine.revoked && (run || inThread))
        await ctx.db.patch(machine._id, {
          runs: (machine.runs ?? []).map((r) => (r === run ? { ...r, stop: true } : r)),
          stops: [
            ...(machine.stops ?? []).filter((r) => r.harness !== at.harness || r.sessionId !== at.sessionId),
            { ...at, at: now, ...(pressed < now ? { pressed } : {}), ...(run?.run ? { run: run.run } : {}) },
          ].slice(-STOPS_KEPT),
        })
      dropped = await dropOwnWaiting(ctx, page._id, pressed)
      // And what was typed before the press in a browser that waited for It, which came after it
      await dropMissed(ctx, await cameSince(ctx, user._id, pressed))
    }
    log('workspace.stop_asked', { userId: user._id, workspaceId: ws._id, running: run !== undefined, dropped })
    return { stopping: true }
  },
})

/** Whether anything from before a moment waits for a workspace: on its own record, or on a page of its conversation, which would reopen it as what is typed to it does. */
async function waitsSince(ctx: QueryCtx, ws: Doc<'workspaces'>, own: Doc<'artifacts'>, before: number): Promise<boolean> {
  const pages =
    ws.conversation === undefined
      ? []
      : await ctx.db
          .query('artifacts')
          .withIndex('by_user_conversation', (q) => q.eq('userId', ws.userId).eq('session.harness', ws.harness).eq('session.id', ws.conversation))
          .take(QUOTA.artifacts)
  // By when it was made too: what a browser held while it waited for It comes after that moment, and just before the stop it held with it
  const held = (await cameSince(ctx, ws.userId, before)).filter((x) => madeOf(x) <= before)
  for (const p of [own, ...pages.filter((p) => p.machineId === ws.machineId && p.workspace === undefined)]) {
    if (!p.waiting) continue
    if (before >= Date.now() || held.some((x) => x.artifactId === p._id)) return true
    for (const delivery of ['pending', 'leased'] as const) {
      const first = await ctx.db
        .query('actions')
        .withIndex('by_artifact_delivery', (q) => q.eq('artifactId', p._id).eq('delivery', delivery).lte('createdAt', before))
        .first()
      if (first) return true
    }
  }
  return false
}

/** Drops one batch of what waits on a workspace's own record from before a stop, and asks for the next. Answers how many it dropped. */
async function dropOwnWaiting(ctx: MutationCtx, page: Id<'artifacts'>, at: number): Promise<number> {
  let dropped = 0
  for (const delivery of ['pending', 'leased'] as const) {
    const rows = await ctx.db
      .query('actions')
      .withIndex('by_artifact_delivery', (q) => q.eq('artifactId', page).eq('delivery', delivery).lte('createdAt', at))
      .take(BATCH - dropped)
    for (const x of rows) await dropStopped(ctx, x)
    dropped += rows.length
  }
  if (dropped === BATCH) await ctx.scheduler.runAfter(0, internal.workspaces.dropRest, { page, at })
  return dropped
}
export const dropRest = internalMutation({
  args: { page: v.id('artifacts'), at: v.number() },
  handler: async (ctx, { page, at }) => {
    if (await ctx.db.get(page)) await dropOwnWaiting(ctx, page, at)
    return null
  },
})

/** The person names a workspace. A name they gave is not replaced by one its agent gives. What it was last active at stays as it was: that is news of its agent, and this is none. */
export const rename = mutation({
  args: { key: v.string(), title: v.string(), over: v.optional(v.string()), expectedSession: v.optional(v.string()) },
  handler: async (ctx, { key, title, over, expectedSession }) => {
    const { user } = await requireOwner(ctx, expectedSession)
    const ws = await ownWorkspace(ctx, user._id, key)
    const named = (name: string) => name.replace(/\s+/g, ' ').trim()
    const clean = named(title)
    if (!clean || clean.length > LIMITS.workspaceTitle) fail('invalid', `A workspace's name is 1 to ${LIMITS.workspaceTitle} characters.`)
    await rateLimit(ctx, 'workspaceEdit', user._id)
    if (over !== undefined && ws.titledBy === 'person' && ws.title !== named(over) && ws.title !== clean)
      fail('conflict', `It was named “${ws.title}” on another screen meanwhile, and keeps that name and not “${clean}”.`)
    await ctx.db.patch(ws._id, { title: clean, titledBy: 'person' })
    return null
  },
})

/**
 * The person puts a workspace away from Pages, or brings it back. Nothing about its agent's run
 * changes. A call its agent had open, for the workspace or for the page it shows, is put away with
 * it, unanswered, and is not brought back with it: the person put the question away. Its agent
 * calls for it no more until it is brought back (`attention.call`). What it was last active at
 * stays as it was, put away or brought back.
 */
export const archive = mutation({
  args: { key: v.string(), expectedSession: v.optional(v.string()) },
  handler: async (ctx, { key, expectedSession }) => {
    const { user } = await requireOwner(ctx, expectedSession)
    const ws = await ownWorkspace(ctx, user._id, key)
    await rateLimit(ctx, 'workspaceEdit', user._id)
    if (ws.archivedAt !== undefined) return null
    await ctx.db.patch(ws._id, { archivedAt: Date.now() })
    await endCallOn(ctx, ws.page, 'archived')
    const face = await faceOf(ctx, ws)
    if (face) await endCallOn(ctx, face._id, 'archived')
    return null
  },
})
export const unarchive = mutation({
  args: { key: v.string(), expectedSession: v.optional(v.string()) },
  handler: async (ctx, { key, expectedSession }) => {
    const { user } = await requireOwner(ctx, expectedSession)
    const ws = await ownWorkspace(ctx, user._id, key)
    await rateLimit(ctx, 'workspaceEdit', user._id)
    if (ws.archivedAt !== undefined) await ctx.db.patch(ws._id, { archivedAt: undefined })
    return null
  },
})

/** The person pins a workspace to the top of their workspaces, or takes the pin away, as a page is pinned. What it was last active at stays as it was. */
export const pin = mutation({
  args: { key: v.string(), expectedSession: v.optional(v.string()) },
  handler: async (ctx, { key, expectedSession }) => {
    const { user } = await requireOwner(ctx, expectedSession)
    const ws = await ownWorkspace(ctx, user._id, key)
    await rateLimit(ctx, 'workspaceEdit', user._id)
    if (ws.pinned !== true) await ctx.db.patch(ws._id, { pinned: true })
    return null
  },
})
export const unpin = mutation({
  args: { key: v.string(), expectedSession: v.optional(v.string()) },
  handler: async (ctx, { key, expectedSession }) => {
    const { user } = await requireOwner(ctx, expectedSession)
    const ws = await ownWorkspace(ctx, user._id, key)
    await rateLimit(ctx, 'workspaceEdit', user._id)
    if (ws.pinned !== undefined) await ctx.db.patch(ws._id, { pinned: undefined })
    return null
  },
})

/**
 * What an It from before calls left of a workspace's questions is settled, a batch at a time. A
 * question that was open then is closed, as a stop closed one: it is taken away, and its agent,
 * which no longer has a command to ask one with, is told nothing. An answer the person chose to
 * one, kept among the workspace's messages, is written as the answer to a call is kept, with the
 * question's words as the call's sentence and the answer's own words as its text, so that the
 * conversation goes on saying what was asked and what was answered. Run once these functions are
 * loaded, and every hour: once nothing of that It's is left, it reads nothing.
 */
export const settleOld = internalMutation({
  args: {},
  handler: async (ctx) => {
    const open = await ctx.db
      .query('workspaceNow')
      .withIndex('by_ask', (q) => q.gt('ask.at', 0))
      .take(BATCH)
    for (const now of open) await ctx.db.patch(now._id, { ask: undefined })
    const answered = await ctx.db
      .query('workspaceMessages')
      .withIndex('by_answered_before', (q) => q.gt('answers.ask', ''))
      .take(BATCH)
    for (const m of answered) await ctx.db.patch(m._id, { answers: answeredOf(m.answers) ?? undefined })
    // Each batch takes what it settled out of what it reads, so the next starts afresh
    if (open.length === BATCH || answered.length === BATCH) await ctx.scheduler.runAfter(0, internal.workspaces.settleOld, {})
    if (open.length || answered.length) log('workspace.settled_old', { questions: open.length, answers: answered.length })
    return null
  },
})

/** A workspace begun on the calling machine, by its id, or nothing. Another machine's is nothing to it. */
async function machineWorkspace(ctx: QueryCtx, machine: Doc<'machines'>, key: string): Promise<Doc<'workspaces'>> {
  const ws = await byKey(ctx, machine.userId, key)
  return ws && ws.machineId === machine._id ? ws : fail('not_found', 'No such workspace on this machine.')
}

/**
 * The `it` command says which conversation carries a workspace's id (`IT_WORKSPACE`), as every
 * command does that knows its conversation, and the connector does before it starts an app whose
 * conversation's id It chooses. The workspace runs in that conversation from then on, and its own
 * record, with whatever was typed to it meanwhile, is addressed there. Said again by the same
 * conversation it changes nothing, and costs nothing. Refused for a workspace begun on another
 * machine, in another app, or bound already to another conversation, and for a conversation that
 * another workspace runs in.
 */
export const bind = mutation({
  args: { key: v.string(), harness: v.string(), conversation: v.string() },
  handler: async (ctx, { key, harness, conversation }) => {
    const { user, machine } = await requireMachine(ctx)
    if (!(HARNESSES as readonly string[]).includes(harness) || !isConversation(conversation)) fail('invalid', 'That is not a conversation.')
    const ws = await byKey(ctx, user._id, key)
    if (ws && ws.machineId === machine._id && ws.harness === harness && ws.conversation === conversation) return { bound: true, already: true }
    await rateLimit(ctx, 'bind', machine._id)
    const refuse = (reason: string, message: string): never => {
      log('workspace.bind_refused', { userId: user._id, machineId: machine._id, workspaceId: ws?._id ?? null, reason }, 'warn')
      return fail(reason === 'unknown' ? 'not_found' : 'conflict', message, { [reason]: true })
    }
    if (!ws) return refuse('unknown', 'No such workspace.')
    if (ws.machineId !== machine._id) return refuse('elsewhere', 'That workspace was started on another machine.')
    if (ws.harness !== harness) return refuse('otherApp', 'That workspace was started in another agent app.')
    if (ws.conversation !== undefined) return refuse('bound', 'That workspace runs in another conversation.')
    const other = await workspaceOf(ctx, machine._id, harness, conversation)
    if (other) return refuse('taken', 'This conversation is another workspace.')
    const now = Date.now()
    await ctx.db.patch(ws._id, { conversation, updatedAt: now, ...(ws.boundAt === undefined ? { boundAt: now } : {}) })
    // The run noted under the workspace's id, and a stop of it, are its conversation's from now on.
    // A stop of a thread of T3 Code stays where it is: its machine has put it to the thread already,
    // and would take it for a new stop under the conversation, and stop the thread again
    const was = { harness, sessionId: ws.key }
    const isWas = (r: { harness: string; sessionId: string }) => r.harness === was.harness && r.sessionId === was.sessionId
    const stopsMove = ws.via !== 't3'
    if ((machine.runs ?? []).some(isWas) || (stopsMove && (machine.stops ?? []).some(isWas)))
      await ctx.db.patch(machine._id, {
        runs: (machine.runs ?? []).map((r) => (isWas(r) ? { ...r, sessionId: conversation } : r)),
        stops: (machine.stops ?? []).map((r) => (stopsMove && isWas(r) ? { ...r, sessionId: conversation } : r)),
      })
    // Its own record is the conversation's, as a page that changes hands is, and what waits there goes with it
    await ctx.db.patch(ws.page, { session: { harness, id: conversation }, agent: harness })
    await ctx.scheduler.runAfter(0, internal.actions.readdress, { artifactId: ws.page })
    // And what the person did on a page the conversation made before It knew it, as a thread of T3
    // Code may, is offered under the workspace from now on
    await readdressPages(ctx, ws.userId, machine._id, harness, conversation)
    // And the page it opened last before It knew it, where it opened one, is the workspace's face
    await faceOnBinding(ctx, (await ctx.db.get(ws._id))!)
    log('workspace.bound', { userId: user._id, machineId: machine._id, workspaceId: ws._id, harness })
    return { bound: true, already: false }
  },
})

/** Which workspace a machine's agent speaks for: the one its conversation is bound to, or the one it names, begun on this machine. */
export async function spokenFor(ctx: QueryCtx, machine: Doc<'machines'>, said: { key?: string; conversation?: { harness: string; id: string } }) {
  if (said.conversation) {
    const ws = await workspaceOf(ctx, machine._id, said.conversation.harness, said.conversation.id)
    if (ws && said.key !== undefined && ws.key !== said.key) fail('conflict', 'This conversation is another workspace.')
    if (ws) return ws
    if (said.key === undefined) fail('not_found', 'This conversation is no workspace of It.')
  }
  const ws = await machineWorkspace(ctx, machine, said.key ?? '')
  // A workspace that runs in another conversation is not this one's to speak for
  if (said.conversation && ws.conversation !== undefined) fail('not_found', 'This conversation is no workspace of It.')
  return ws
}
const speaker = { key: v.optional(v.string()), conversation: v.optional(session) }

/** The agent's words to the person, which the workspace shows as its latest and keeps among its messages. Empty words take its latest away and keep nothing. */
export const say = mutation({
  args: { ...speaker, text: v.string() },
  handler: async (ctx, { text, ...said }) => {
    const { machine } = await requireMachine(ctx)
    const ws = await spokenFor(ctx, machine, said)
    await rateLimit(ctx, 'workspaceSay', ws._id)
    const words = text.trim()
    if (words.length > LIMITS.workspaceSaid) fail('limit', `What is said is at most ${LIMITS.workspaceSaid} characters. Put anything longer on a page.`)
    await saidIn(ctx, ws, words, Date.now())
    return { said: words !== '' }
  },
})

/**
 * The agent's line of what it is doing now. Empty words take it away. The last few lines it gave
 * are kept beside it, oldest first, in the same record: a line said again as it stands is not
 * kept twice.
 */
export const doing = mutation({
  args: { ...speaker, text: v.string() },
  handler: async (ctx, { text, ...said }) => {
    const { machine } = await requireMachine(ctx)
    const ws = await spokenFor(ctx, machine, said)
    await rateLimit(ctx, 'workspaceSay', ws._id)
    const words = text.replace(/\s+/g, ' ').trim()
    if (words.length > LIMITS.workspaceDoing) fail('limit', `What you are doing is said in at most ${LIMITS.workspaceDoing} characters.`)
    const now = await nowOf(ctx, ws._id)
    const at = Date.now()
    if (!words) {
      await setNow(ctx, ws, now, { doing: undefined })
      return { doing: false }
    }
    const kept = doingsOf(now)
    const doings = kept.at(-1)?.text === words ? kept : [...kept, { text: words, at }].slice(-LIMITS.workspaceDoings)
    await setNow(ctx, ws, now, { doing: { text: words, at }, doings, ...(now?.firstHeardAt === undefined ? { firstHeardAt: at } : {}) })
    return { doing: true }
  },
})

/** A name the agent gives its workspace, where the person has not named it. */
export const title = mutation({
  args: { ...speaker, title: v.string() },
  handler: async (ctx, { title: given, ...said }) => {
    const { machine } = await requireMachine(ctx)
    const ws = await spokenFor(ctx, machine, said)
    await rateLimit(ctx, 'workspaceSay', ws._id)
    const clean = given.replace(/\s+/g, ' ').trim()
    if (!clean || clean.length > LIMITS.workspaceTitle) fail('invalid', `A workspace's name is 1 to ${LIMITS.workspaceTitle} characters.`)
    if (ws.titledBy === 'person') return { titled: false }
    await ctx.db.patch(ws._id, { title: clean, titledBy: 'agent', updatedAt: Date.now() })
    return { titled: true }
  },
})

/**
 * The connector says it is beginning a workspace's start, as the run named `run`: noted among
 * the machine's runs as a reopened conversation is, under the workspace's conversation or its id
 * until that is known, so that Stop reaches it. Answers that it is not to begin where the person
 * stopped the workspace first, and otherwise the mode to start it in and the conversation, where
 * It knows it already.
 */
export const began = mutation({
  args: { key: v.string(), run: v.string() },
  handler: async (ctx, { key, run }) => {
    const { machine } = await requireMachine(ctx)
    const ws = await machineWorkspace(ctx, machine, key)
    await rateLimit(ctx, 'workspaceRun', machine._id)
    const start = ws.start ? await ctx.db.get(ws.start) : null
    if (!start || start.route === 'stopped' || (await stoppedSince(ctx, start))) return { stopped: true, mode: null, conversation: null }
    const now = Date.now()
    const at = noted(ws)
    const name = run.slice(0, 64)
    await ctx.db.patch(machine._id, {
      runs: [...(machine.runs ?? []).filter((r) => r.harness !== at.harness || r.sessionId !== at.sessionId), { ...at, since: now, run: name }].slice(
        -RUNS_MOST,
      ),
    })
    await ctx.db.patch(ws._id, {
      run: { name, since: now },
      note: undefined,
      ended: undefined,
      updatedAt: now,
      ...(ws.beganAt === undefined ? { beganAt: now } : {}),
    })
    log('workspace.began', { workspaceId: ws._id, machineId: machine._id })
    // Counted once for a workspace, as its machine first takes its start up: in which agent app, and how long after the start was accepted, as a band
    if (ws.beganAt === undefined) await counted(ctx, 'workspace.began', { agent: agentWord(ws.harness), after: timeBand(Math.max(0, now - start.createdAt)) })
    return { stopped: false, mode: startModeOf(ws.harness, ws.mode), conversation: ws.conversation ?? null }
  },
})

/**
 * The connector says how a start's run ended: well, badly with a code (`START_FAILURES`), or
 * ended by a stop, and with the app's exit code where it has one. The run is taken off the
 * machine's, and the start's action is settled.
 * Answers whether the person had asked for that run to stop, as `machines.runEnded` does.
 */
export const ended = mutation({
  args: {
    key: v.string(),
    run: v.string(),
    outcome: v.union(v.literal('ok'), v.literal('failed'), v.literal('stopped')),
    failure: v.optional(v.string()),
    /** The app's exit code, where it ran and ended by itself with one. */
    code: v.optional(v.number()),
  },
  handler: async (ctx, { key, run, outcome, failure, code: exit }) => {
    const { machine } = await requireMachine(ctx)
    const ws = await machineWorkspace(ctx, machine, key)
    await rateLimit(ctx, 'workspaceRun', machine._id)
    const name = run.slice(0, 64)
    const its = (r: { harness: string; sessionId: string; run?: string }) =>
      r.harness === ws.harness && (r.sessionId === ws.key || r.sessionId === ws.conversation) && r.run === name
    const runs = machine.runs ?? []
    const left = runs.filter((r) => !its(r))
    const stopped = runs.some((r) => its(r) && r.stop === true) || (machine.stops ?? []).some(its)
    // A folder its machine would not start in is offered no more among the ones it ran in, until its connector next says which it has
    const refused = outcome === 'failed' && (failure === 'invalid' || failure === 'folder_gone')
    const folders = (machine.folders ?? []).filter((f) => !refused || f.path !== ws.folder)
    if (left.length !== runs.length || folders.length !== (machine.folders ?? []).length)
      await ctx.db.patch(machine._id, { runs: left, ...(folders.length !== (machine.folders ?? []).length ? { folders } : {}) })
    // Only the ending of its latest run is its start's: one told late, of a run before it, is
    // not. A start that came to nothing before its run began, as where its folder is not there,
    // is ended so too, once
    if (ws.run ? ws.run.name !== name : ws.ended !== undefined) return { stopped }
    // A run that was stopped ended as the stop had it, however its app ended
    const as = stopped ? 'stopped' : outcome
    const code = as === 'failed' ? ((START_FAILURES as readonly string[]).includes(failure ?? '') ? failure! : 'unknown') : undefined
    const now = Date.now()
    const exited = exit !== undefined && Number.isSafeInteger(exit) ? { code: exit } : {}
    await ctx.db.patch(ws._id, { run: undefined, ended: { at: now, outcome: as, ...(code ? { failure: code } : {}), ...exited }, updatedAt: now })
    // Its start is settled, and handed over where its machine had not said so yet, so that it is never offered to be begun again
    const start = ws.start ? await ctx.db.get(ws.start) : null
    if (start && start.delivery !== 'handed_off') {
      await ctx.db.patch(start._id, {
        delivery: 'handed_off',
        leaseMachineId: undefined,
        leaseExpiresAt: undefined,
        route: 'start',
        handedAt: now,
        handedBy: machine._id,
      })
      await noLongerWaiting(ctx, start)
    }
    if (start && start.route !== 'stopped') await ctx.db.patch(start._id, { outcome: as === 'failed' ? 'failed' : 'succeeded', settledAt: now })
    log('workspace.ended', { workspaceId: ws._id, machineId: machine._id, outcome: as, failure: code ?? null })
    // Counted once for each run, as this report is of the latest: how it ended, as one of four words, and why it failed, as one of
    // the fixed codes. A thread T3 Code launched has only been launched, which says nothing of how its agent's run went
    await counted(ctx, 'workspace.ended', {
      agent: agentWord(ws.harness),
      result: as === 'ok' && ws.via === 't3' ? 'launched' : as,
      why: (code as StartFailure | undefined) ?? 'none',
    })
    return { stopped }
  },
})

/**
 * The connector's report of the models and the efforts its machine offers for a start, by the
 * route of each way of starting. It replaces what it said before (`keepOffers`). `asked` says that
 * the names are the apps' own, as they gave them when they were asked.
 */
export const models = mutation({
  args: { startModels: v.record(v.string(), startModelOffer), asked: v.optional(v.boolean()) },
  handler: async (ctx, { startModels: said, asked }) => {
    const { machine } = await requireMachine(ctx)
    await rateLimit(ctx, 'startModels', machine._id)
    return { kept: Object.keys(await keepOffers(ctx, machine, said, asked === true)).length }
  },
})

/** The connector's report of the folders its machine's conversations have run in, newest first. It replaces what it said before. */
export const folders = mutation({
  args: { folders: v.array(v.object({ path: v.string(), name: v.optional(v.string()), at: v.number() })) },
  handler: async (ctx, { folders: said }) => {
    const { machine } = await requireMachine(ctx)
    await rateLimit(ctx, 'folders', machine._id)
    const seen = new Set<string>()
    const kept = said
      .filter((f) => f.path.trim() && f.path.length <= LIMITS.folderPath && !unseen(f.path) && !seen.has(f.path) && seen.add(f.path))
      .slice(0, LIMITS.machineFolders)
      .map((f) => ({ path: f.path, name: (f.name?.trim() || nameOfFolder(f.path)).slice(0, 200), at: f.at }))
    if (!same(kept, machine.folders ?? [])) await ctx.db.patch(machine._id, { folders: kept })
    return { kept: kept.length }
  },
})
