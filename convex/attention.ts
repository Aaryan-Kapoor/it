// Attention: an agent calling for the person, with `it attention`.
//
// A call is a page's: one of the pages of the agent's conversation, or, where the agent names
// none in a workspace, the workspace's own, kept on the workspace's own record as what it is
// sent is. It is one sentence, and may carry a small page of the agent's own HTML. One call is
// open for a page at a time: another takes its place, `it attention --off` takes it back, a
// stop ends it, and so does the first action its small page sends. The person may also put it
// away without answering it (`putAway`). A call that was made with a small page which has not
// arrived ends in each of those ways too, and is then never opened.
//
// The small page is an agent's document, and is kept and served by what keeps and serves a page.
// The machine declares it here (`call`), with its size and checksum; it is declared to the
// content service in a folder of its own beside the page's versions, and a grant is signed to
// upload exactly that file there. The machine uploads it through the door and says so
// (`finish`), which has the content service read it back: only then is the call open, and only
// then does it take the place of the call before it. A showing of it is a mount like any other
// (`show`, then `mounts.ticket`), whose ticket names the call's folder and not a version's, so
// that it is served from the pages' port as a sandboxed document with It's script first.
//
// What the small page sends with `It.action` is recorded as an action of the call's page
// (`answer`), marked with the call it answers, and reaches the agent by the delivery every
// action takes. The first one ends the call. A call with no small page is its sentence alone, and
// ends once the person has seen it with its page open (`seen`).
//
// A machine makes a call and takes it back, and only for a workspace begun on that machine or a
// page whose conversation is on it. Any paired browser may be shown the call of a page, and
// answer it, as it may open that page and act on it; only the owner's own browsers are shown a
// workspace's own call and answer it, as only they type to a workspace. Only the owner's own
// browsers list every open call, and end one by opening its page.
import { ATTENTION, AUDIENCE, attentionFault, LIMITS, MESSAGE, PROTOCOL_VERSION, START, timeBand } from '@it/protocol'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { action, internalMutation, internalQuery, type MutationCtx, mutation, type QueryCtx, query } from './_generated/server'
import { madeAt, record } from './actions'
import { door } from './config'
import { isNoRoom } from './content'
import { aim } from './lib/aim'
import { artifactBySlug, displayByKey, findDisplay, requireBrowser, requireMachine, requireOwner } from './lib/authz'
import { callPrefix, callSaid, endCall, MOST_OPEN, openCall } from './lib/calls'
import { overClashes } from './lib/clash'
import { counted } from './lib/counted'
import { fail } from './lib/errors'
import { rateLimit, within } from './lib/limits'
import { kind, log } from './lib/log'
import { mint } from './lib/signing'
import { addMessage, keyOfPage, workspaceOf } from './lib/workspace'
import { session } from './schema'
import { spokenFor } from './workspaces'

/** The letters a call's id is made of: 32 of them, so that each of its twenty is five random bits. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => ALPHABET[b & 31]).join('')
/** How long the machine has to upload a call's small page, which is at most 64 KB. */
const UPLOAD_SECONDS = 300
/** How long after a call was made its small page may still arrive: one that has not arrived by then is let go of. */
export const UNSENT_MS = 3_600_000
/** How long after a notification is sent it is pushed again to a display that has not seen it, as for any notification. */
const LATE_PUSH_MS = 180_000

/** Who a machine's agent calls for: a page by its id, or the workspace its conversation is, or the one it names. */
const whom = { slug: v.optional(v.string()), key: v.optional(v.string()), conversation: v.optional(session) }
type Whom = { slug?: string; key?: string; conversation?: { harness: string; id: string } }

/**
 * The page a call is for, and the workspace where the call is the workspace's own. A page is
 * named by its id, and is one whose conversation is on the calling machine, in the calling
 * conversation's agent app where the caller says which that is: its answers reach the
 * conversation that has the page, so no other machine's agent, and no other app's, calls for it.
 * With no page named, the call is for the workspace the conversation is, as its words are.
 */
async function calledFor(
  ctx: QueryCtx,
  userId: Id<'users'>,
  machine: Doc<'machines'>,
  said: Whom,
): Promise<{ page: Doc<'artifacts'>; ws: Doc<'workspaces'> | null }> {
  if (said.slug !== undefined) {
    const page = (await artifactBySlug(ctx, userId, said.slug)) ?? fail('not_found', 'No such page.')
    if (page.currentVersion === undefined) fail('not_found', 'That page has nothing published yet.')
    const anothers =
      (page.machineId !== undefined && page.machineId !== machine._id) ||
      (said.conversation && page.session && page.session.harness !== said.conversation.harness)
    if (anothers)
      fail('forbidden', 'That page belongs to a conversation elsewhere, which is where its answers go. Call for a page of this conversation.', {
        anothers: true,
      })
    return { page, ws: null }
  }
  const ws = await spokenFor(ctx, machine, { key: said.key, conversation: said.conversation })
  return { page: (await ctx.db.get(ws.page)) ?? fail('not_found', 'No such workspace.'), ws }
}

/**
 * The workspace a call would be shown in, where the person has archived it: a workspace's own
 * call, or one for the page an archived workspace shows. The person put it away, and is not
 * called for it until they bring it back.
 */
async function archivedFor(ctx: QueryCtx, page: Doc<'artifacts'>, ws: Doc<'workspaces'> | null): Promise<Doc<'workspaces'> | null> {
  if (ws) return ws.archivedAt !== undefined ? ws : null
  const of = page.machineId && page.session ? await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id) : null
  return of && of.face === page._id && of.archivedAt !== undefined ? of : null
}

/** A call of the person's by its id, or nothing. */
async function byKey(ctx: QueryCtx, userId: Id<'users'>, key: string): Promise<Doc<'calls'> | null> {
  return ctx.db
    .query('calls')
    .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', key))
    .unique()
}

/**
 * Tells the person of a call that has just opened, as a notification that says its sentence: on
 * the display they are most likely using, as one sent with no display named is, and as a push
 * where that display has the site closed. It is about the call's page, or the page its workspace
 * shows, and a workspace's own call is opened in the workspace (`shownIn`). Where no display can
 * take one, nothing is sent. A call's notification is taken from the same allowance as every
 * notification an agent sends the person (`notify`), whatever page it is for: where that is used
 * up, the call is open and counted all the same, and nothing is sent or pushed for it. Answers the
 * notification.
 */
async function tell(ctx: MutationCtx, c: Doc<'calls'>, page: Doc<'artifacts'>): Promise<Id<'notifications'> | undefined> {
  let about: Doc<'artifacts'> | null = page
  if (page.workspace !== undefined) {
    const ws = await ctx.db.get(page.workspace)
    about = ws?.face ? await ctx.db.get(ws.face) : null
  }
  const aimed = await aim(ctx, c.userId, { none: true }, { pushed: true })
  const to = aimed.to[0]
  if (!to || !(await within(ctx, 'notify', c.userId))) return undefined
  const id = await ctx.db.insert('notifications', {
    userId: c.userId,
    text: c.sentence,
    ...(about ? { artifactId: about._id } : {}),
    displayId: to._id,
    sticky: false,
    createdAt: Date.now(),
  })
  await ctx.scheduler.runAfter(0, internal.push.deliver, { notificationId: id })
  await ctx.scheduler.runAfter(LATE_PUSH_MS, internal.push.deliver, { notificationId: id })
  return id
}

/** Opens a call: the person is shown it from now on, in place of the one that was open for its page, and is told of it. Says whether it took another's place. */
async function makeOpen(ctx: MutationCtx, c: Doc<'calls'>, page: Doc<'artifacts'>, ws: Doc<'workspaces'> | null): Promise<boolean> {
  const before = await openCall(ctx, page._id)
  if (before) await endCall(ctx, before, 'replaced')
  const at = Date.now()
  await ctx.db.patch(c._id, { open: true, at })
  // A call the person put away before is no news to an agent that calls again
  if (page.callAway) await ctx.db.patch(page._id, { callAway: undefined })
  const told = await tell(ctx, c, page)
  if (told) await ctx.db.patch(c._id, { notificationId: told })
  // A workspace that was last active when its agent called is listed by that, as by its words
  if (ws) await ctx.db.patch(ws._id, { updatedAt: at })
  log('attention.called', {
    userId: c.userId,
    artifactId: page._id,
    machineId: c.machineId,
    framed: c.html !== undefined,
    replaced: before !== null,
    told: told !== undefined,
  })
  // Counted: that a call opened, whether for a workspace or a page, and whether it carries a small page to answer. Never its words
  await counted(ctx, 'attention.requested', { source: page.workspace !== undefined ? 'workspace' : 'page', visual: c.html !== undefined })
  return before !== null
}

/**
 * Records a call. One that is its sentence alone is open at once. One that carries a small page
 * waits for it: it is recorded with what was declared of the page, in place of any call of that
 * page's that was still waiting for its own, and is opened by `finish`.
 */
export const _call = internalMutation({
  args: { ...whom, sentence: v.string(), html: v.optional(v.object({ size: v.number(), sha256: v.string() })) },
  handler: async (ctx, { sentence, html, ...said }) => {
    const { user, machine } = await requireMachine(ctx)
    const { page, ws } = await calledFor(ctx, user._id, machine, said)
    const fault = attentionFault(sentence, html?.size)
    if (fault) fail(html && html.size > LIMITS.attentionBytes ? 'limit' : 'invalid', fault)
    if (await archivedFor(ctx, page, ws))
      fail('conflict', 'The person archived this workspace, so It calls them for it no more. Ask in your own words, or leave it until they bring it back.', {
        archived: true,
      })
    if (html && !/^[0-9a-f]{64}$/.test(html.sha256)) fail('invalid', 'That is not a file’s checksum.')
    await rateLimit(ctx, 'attentionCall', page._id)
    // The same call made again, as a command retried does, is the call that is open: the person
    // may be typing into its small page, which a fresh copy would empty, and is not told twice
    const open = await openCall(ctx, page._id)
    if (open && open.sentence === sentence.trim() && open.html?.sha256 === html?.sha256 && open.html?.size === html?.size)
      return { key: open.key, open: true, replaced: false, prefix: '', ...(ws ? { workspace: ws.key } : { id: page.slug }) }
    // One that was made before and whose small page has not arrived is let go of: this one stands in its place
    const waiting = await ctx.db
      .query('calls')
      .withIndex('by_artifact', (q) => q.eq('artifactId', page._id).eq('open', false))
      .take(10)
    for (const c of waiting) await endCall(ctx, c, 'unsent')
    let key = newKey()
    while (await byKey(ctx, user._id, key)) key = newKey()
    const id = await ctx.db.insert('calls', {
      userId: user._id,
      artifactId: page._id,
      key,
      sentence: sentence.trim(),
      ...(html ? { html } : {}),
      open: false,
      machineId: machine._id,
      ...(page.workspace === undefined && page.session ? { session: page.session } : {}),
      createdAt: Date.now(),
    })
    const where = ws ? { workspace: ws.key } : { id: page.slug }
    if (html) return { key, open: false, replaced: false, prefix: callPrefix(user._id, page._id, key), ...where }
    const replaced = await makeOpen(ctx, (await ctx.db.get(id))!, page, ws)
    return { key, open: true, replaced, prefix: '', ...where }
  },
})

/** A call whose small page could not be declared is let go of: nothing will upload it. */
export const _abandon = internalMutation({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const { user } = await requireMachine(ctx)
    const c = await byKey(ctx, user._id, key)
    if (c && !c.open) await endCall(ctx, c, 'unsent')
    return null
  },
})

/**
 * An agent calls for the person (`it attention`): for a page of its conversation, by the page's
 * id, or with none named for the workspace its conversation is. The sentence is what a card, a
 * notification and the frame around the call say. With no small page the call is open at once,
 * in place of the one that was open for that page. With one (`html`, its size and the SHA-256 of
 * its bytes), the answer is a grant to upload that one file to the door, at `upload.url`
 * followed by `ATTENTION.file`, and the call is opened by `finish` once it has arrived.
 */
export const call = action({
  args: { ...whom, sentence: v.string(), html: v.optional(v.object({ size: v.number(), sha256: v.string() })) },
  handler: async (
    ctx,
    args,
  ): Promise<{ call: string; open: boolean; replaced: boolean; id?: string; workspace?: string; upload?: { url: string; grant: string } }> => {
    const { key, open: isOpen, replaced, prefix, ...where } = await overClashes(() => ctx.runMutation(internal.attention._call, args))
    if (isOpen || !args.html) return { call: key, open: true, replaced, ...where }
    try {
      await ctx.runAction(internal.content.stage, { prefix, files: [{ path: ATTENTION.file, ...args.html }] })
    } catch (err) {
      await overClashes(() => ctx.runMutation(internal.attention._abandon, { key }))
      // No room on the disk is the call's answer, and is not mended by making it again
      if (isNoRoom(err)) throw err
      log('attention.unavailable', { kind: kind(err) }, 'error')
      throw new ConvexError({ code: 'unavailable', message: 'The small page of the call could not be taken just now. Call again in a moment.' })
    }
    return {
      call: key,
      open: false,
      replaced: false,
      ...where,
      upload: { url: `${door()}/upload/`, grant: await mint(ctx, AUDIENCE.upload, prefix, { p: prefix }, UPLOAD_SECONDS) },
    }
  },
})

/** A call the calling machine made, for it to finish: where its small page is kept, and what was declared of it. */
export const _toFinish = internalQuery({
  args: { call: v.string() },
  handler: async (ctx, { call: key }) => {
    const { user, machine } = await requireMachine(ctx)
    const c = await byKey(ctx, user._id, key)
    if (!c || c.machineId !== machine._id) fail('not_found', 'No such call.')
    return { open: c.open, prefix: callPrefix(user._id, c.artifactId, c.key), html: c.html ?? null }
  },
})

/**
 * Whether the page of a call is still had by whoever made the call: the same machine, and for a
 * page, the same conversation, whatever moved it to another meanwhile. A workspace's own record
 * goes wherever the workspace's conversation carries on, and its call with it.
 */
const stillHas = (page: Doc<'artifacts'>, c: Doc<'calls'>): boolean =>
  page.machineId === c.machineId && (page.workspace !== undefined || (page.session?.harness === c.session?.harness && page.session?.id === c.session?.id))

/**
 * The content service holds the small page of a call whole: the call is open. A call whose page
 * another conversation has by now, on this machine or another, is ended instead, and never
 * opened: its answer would reach a conversation that did not make it. Answers which it was.
 */
export const _open = internalMutation({
  args: { call: v.string() },
  handler: async (ctx, { call: key }) => {
    const { user, machine } = await requireMachine(ctx)
    const c = await byKey(ctx, user._id, key)
    if (!c || c.machineId !== machine._id) fail('not_found', 'No such call.')
    if (c.open) return { replaced: false, handed: false }
    const page = (await ctx.db.get(c.artifactId)) ?? fail('not_found', 'No such call.')
    if (!stillHas(page, c)) {
      await endCall(ctx, c, 'handed')
      return { replaced: false, handed: true }
    }
    const ws = page.workspace !== undefined ? await ctx.db.get(page.workspace) : null
    return { replaced: await makeOpen(ctx, c, page, ws), handed: false }
  },
})

/**
 * The machine says it has uploaded the small page of a call. The content service reads it back,
 * and where it is there whole the call is open, in place of the one that was open for its page,
 * unless the page is another conversation's by now. Said again of a call that is open, it changes
 * nothing.
 */
export const finish = action({
  args: { call: v.string() },
  handler: async (ctx, { call: key }): Promise<{ call: string; open: boolean; replaced: boolean }> => {
    const c = await ctx.runQuery(internal.attention._toFinish, { call: key })
    if (c.open || !c.html) return { call: key, open: true, replaced: false }
    let found: { ok: boolean }
    try {
      found = await ctx.runAction(internal.content.verify, { prefix: c.prefix, files: [{ path: ATTENTION.file, ...c.html }] })
    } catch (err) {
      log('attention.unavailable', { kind: kind(err) }, 'error')
      throw new ConvexError({ code: 'unavailable', message: 'The small page of the call could not be checked just now. Call again in a moment.' })
    }
    if (!found.ok) throw new ConvexError({ code: 'conflict', message: 'The small page of that call has not arrived whole. Call again.' })
    const { replaced, handed } = await overClashes(() => ctx.runMutation(internal.attention._open, { call: key }))
    // Ended for being another conversation's page by now, as a hand-over ends a call: there is no such call any more
    if (handed) throw new ConvexError({ code: 'not_found', message: 'No such call: its page is another conversation’s now.' })
    return { call: key, open: true, replaced }
  },
})

/**
 * The agent takes back the call of a page, or of its workspace (`it attention --off`): the one
 * that is open, and one whose small page has not arrived, which is then never opened. Answers
 * whether there was one, and, where there was none because the person put it away unanswered and
 * the agent has not been told so yet, that too: it is told then, and not again.
 */
export const off = mutation({
  args: whom,
  handler: async (ctx, said) => {
    const { user, machine } = await requireMachine(ctx)
    const { page } = await calledFor(ctx, user._id, machine, said)
    const calls = await ctx.db
      .query('calls')
      .withIndex('by_artifact', (q) => q.eq('artifactId', page._id))
      .take(10)
    if (!calls.length && page.callAway) {
      await ctx.db.patch(page._id, { callAway: undefined })
      return { withdrawn: false, putAway: true }
    }
    if (!calls.length) return { withdrawn: false }
    await rateLimit(ctx, 'attentionCall', page._id)
    for (const c of calls) await endCall(ctx, c, 'off')
    return { withdrawn: true }
  },
})

/**
 * Every call that is open, for the owner's site, however many there are: the one that has waited longest first, each with
 * its sentence, since when, whether it carries a small page to frame, and the name and the place
 * of what it is for. A page's call names the page, and with it the workspace its conversation
 * is, where that workspace shows this very page: the workspace is then where the page is opened.
 * A page its workspace has moved on from names no workspace, and is opened as itself, since the
 * workspace shows another page and says nothing of this one's call. A workspace's own call names
 * the workspace, and the page it shows where it has one.
 */
export const open = query({
  args: {},
  handler: async (ctx) => {
    const { user } = await requireOwner(ctx)
    const calls = await ctx.db
      .query('calls')
      .withIndex('by_user_open', (q) => q.eq('userId', user._id).eq('open', true))
      .take(MOST_OPEN)
    const out = []
    // A call of a page whose machine was removed reaches no agent, and one of an archived
    // workspace was put away with it: each ends then, and one an It from before left open is not counted
    const machines = new Map<string, boolean>()
    const removed = async (machineId: Id<'machines'> | undefined): Promise<boolean> => {
      if (machineId === undefined) return false
      if (!machines.has(machineId)) machines.set(machineId, (await ctx.db.get(machineId))?.revoked !== false)
      return machines.get(machineId)!
    }
    for (const c of calls) {
      const page = await ctx.db.get(c.artifactId)
      if (!page || (await removed(page.machineId))) continue
      if (page.workspace === undefined) {
        const of = page.machineId && page.session ? await workspaceOf(ctx, page.machineId, page.session.harness, page.session.id) : null
        if (of && of.face === page._id && of.archivedAt !== undefined) continue
        out.push({ ...callSaid(c), name: page.title, page: { slug: page.slug, title: page.title }, workspace: of && of.face === page._id ? of.key : null })
        continue
      }
      const ws = await ctx.db.get(page.workspace)
      if (!ws || ws.held || ws.archivedAt !== undefined) continue
      const face = ws.face ? await ctx.db.get(ws.face) : null
      out.push({
        ...callSaid(c),
        name: ws.title,
        page: face && face.currentVersion !== undefined ? { slug: face.slug, title: face.title } : null,
        workspace: keyOfPage(page),
      })
    }
    return out
  },
})

/**
 * A showing of the small page of a call, on the display that asks: a mount, as a showing of a
 * page is, whose ticket (`mounts.ticket`) names the call's folder. Any paired browser may be shown
 * the call of a page, as it may open the page. Only the owner's own browsers are shown a
 * workspace's own call. A display locked to another page shows no call but that page's.
 */
export const show = mutation({
  args: { call: v.string(), displayKey: v.string() },
  handler: async (ctx, { call: key, displayKey }) => {
    const c = await requireBrowser(ctx)
    const kept = await byKey(ctx, c.user._id, key)
    if (!kept?.open) fail('conflict', 'That call is no longer open.', { closed: true })
    if (!kept.html) fail('not_found', 'That call has no small page to show.')
    const page = (await ctx.db.get(kept.artifactId)) ?? fail('conflict', 'That call is no longer open.', { closed: true })
    if (page.workspace !== undefined && c.session.role !== 'owner') fail('forbidden', 'Only a browser paired as yours is shown a workspace’s call.')
    const display = await displayByKey(ctx, c, displayKey)
    await rateLimit(ctx, 'attentionShow', display._id)
    if (display.lockedTo && display.lockedTo.artifactId !== page._id) {
      log('mount.refused', { userId: c.user._id, displayId: display._id, reason: 'locked' }, 'warn')
      fail('forbidden', 'This display is locked to another page.', { locked: true })
    }
    const mountId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
    const version = page.currentVersion ?? 0
    await ctx.db.insert('mounts', {
      userId: c.user._id,
      displayId: display._id,
      artifactId: page._id,
      version,
      mountId,
      createdAt: Date.now(),
      ticketGiven: false,
      epoch: display.epoch,
      call: kept.key,
    })
    return { mountId, version }
  },
})

/**
 * The small page of a call sent an action (`It.action`): the site sends it here for the page, as
 * the browser it is paired as. It is recorded as an action of the call's page, marked with the
 * call it answers, and reaches the agent as that page's actions do: by reopening its
 * conversation where the call is a workspace's or its page's conversation is one's and the site
 * saw someone at the small page (`offeredUnder`), and otherwise as a page's action arrives, for
 * Auto-wake. The first one ends the call, so one sent after it is refused
 * (`conflict`, with `closed`). A page's call is answered from any paired browser, as the page is
 * acted on. A workspace's own call is answered only from the owner's own browsers.
 */
export const answer = mutation({
  args: {
    call: v.string(),
    displayKey: v.string(),
    expectedSession: v.optional(v.string()),
    /** When the person made it, by the backend's clock as the browser knew it, and how far out that can be (see `madeAt` in actions.ts). */
    madeAt: v.optional(v.number()),
    madeWithin: v.optional(v.number()),
    envelope: v.object({
      v: v.number(),
      clientActionId: v.string(),
      name: v.string(),
      /** JSON text: a small page may use any keys it likes. */
      payload: v.string(),
      attended: v.optional(v.boolean()),
    }),
  },
  handler: async (ctx, { call: key, displayKey, expectedSession, madeAt: said, madeWithin, envelope }) => {
    const c = await requireBrowser(ctx, expectedSession)
    if (envelope.v !== PROTOCOL_VERSION) fail('invalid', 'This page speaks a version of the protocol the site does not.')
    const kept = await byKey(ctx, c.user._id, key)
    const page = kept?.open ? await ctx.db.get(kept.artifactId) : null
    if (!kept || !page) fail('conflict', 'That call is no longer open: its agent made another or took it back, or it was answered already.', { closed: true })
    const ws = page.workspace !== undefined ? await ctx.db.get(page.workspace) : null
    if (page.workspace !== undefined && c.session.role !== 'owner') fail('forbidden', 'Only a browser paired as yours answers a workspace’s call.')
    // The names the site's own composer and its own typing box record under are no page's to send, a call's small page included
    if (envelope.name === START || envelope.name === MESSAGE) fail('invalid', `A page may not send an action named ${envelope.name}.`)
    await rateLimit(ctx, 'attentionAnswer', c.user._id)
    const display = await findDisplay(ctx, c, displayKey)
    const { actionId, duplicate } = await record(ctx, page, {
      ...(display ? { displayId: display._id } : {}),
      clientActionId: envelope.clientActionId,
      name: envelope.name,
      payload: envelope.payload,
      contentVersion: page.currentVersion ?? 0,
      ...(page.workspace !== undefined ? { title: '', workspace: page.workspace } : {}),
      ...(envelope.attended !== undefined ? { attended: envelope.attended } : {}),
      madeAt: madeAt(c, said, madeWithin),
      call: { id: kept.key, sentence: kept.sentence },
    })
    // An id the page gave to something it sent before is that thing, and answers no call
    if (duplicate) fail('conflict', 'That id was given to something else sent from this page.')
    await endCall(ctx, kept, 'answered')
    // Counted: that a call was answered, which only its first answer does, and how long after it opened, as a band
    await counted(ctx, 'attention.answered', {
      source: page.workspace !== undefined ? 'workspace' : 'page',
      after: timeBand(Math.max(0, Date.now() - (kept.at ?? kept.createdAt))),
    })
    if (ws) {
      await addMessage(ctx, ws, 'person', envelope.name, actionId, { call: kept.key, sentence: kept.sentence })
      await ctx.db.patch(ws._id, { updatedAt: Date.now() })
    }
    // Counted: that something was sent from a page, and from what kind of screen. Never its name or what it carried
    await counted(ctx, 'answer.sent', { screen: display?.screen ?? 'computer', from: 'page' })
    return { actionId }
  },
})

/**
 * The person puts a call away without answering it: the call ends, as one its agent took back
 * does, and nothing is sent to the agent now, which may be closed and is not reopened for it. Its
 * agent is told that the person put it away, in its own sentence, with the first thing the person
 * does or types for it after this (`actions.record`), or when it takes the call back itself. It is
 * put away from the browsers that may answer it: a page's from any paired browser, as the page is
 * acted on, and a workspace's own only from the owner's own browsers. A call that is no longer
 * open, answered or put away in another browser meanwhile, taken back or replaced by its agent,
 * is refused (`conflict`, with `closed`), and one made in its place is left as it is.
 */
export const putAway = mutation({
  args: { call: v.string(), expectedSession: v.optional(v.string()) },
  handler: async (ctx, { call: key, expectedSession }) => {
    const c = await requireBrowser(ctx, expectedSession)
    const kept = await byKey(ctx, c.user._id, key)
    const page = kept?.open ? await ctx.db.get(kept.artifactId) : null
    if (!kept || !page)
      fail('conflict', 'That call is no longer open: its agent made another or took it back, or it was answered or put away already.', { closed: true })
    if (page.workspace !== undefined && c.session.role !== 'owner') fail('forbidden', 'Only a browser paired as yours puts away a workspace’s call.')
    await rateLimit(ctx, 'attentionAnswer', c.user._id)
    await endCall(ctx, kept, 'away')
    await ctx.db.patch(page._id, { callAway: { sentence: kept.sentence, at: Date.now() } })
    return { putAway: true }
  },
})

/**
 * The person has seen a call that is its sentence alone with its page open, in a browser of their
 * own that they were at, which that browser judges (`useSeen` in call.tsx): the call ends. One that carries a small page ends only by its answer, and is left as it is.
 */
export const seen = mutation({
  args: { call: v.string(), expectedSession: v.optional(v.string()) },
  handler: async (ctx, { call: key, expectedSession }) => {
    const { user } = await requireOwner(ctx, expectedSession)
    const kept = await byKey(ctx, user._id, key)
    if (!kept?.open || kept.html) return { ended: false }
    await endCall(ctx, kept, 'seen')
    return { ended: true }
  },
})

/** Hourly: the calls whose small page never arrived, an hour after they were made. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db
      .query('calls')
      .withIndex('by_open_created', (q) => q.eq('open', false).lt('createdAt', Date.now() - UNSENT_MS))
      .take(50)
    for (const c of old) await endCall(ctx, c, 'unsent')
    if (old.length === 50) await ctx.scheduler.runAfter(0, internal.attention.sweep, {})
    if (old.length) log('sweep.calls', { neverSent: old.length })
    return old.length
  },
})
