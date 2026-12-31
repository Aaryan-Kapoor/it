// Files sent with an action, beside what it carries.
//
// A page puts a file in what an action carries, and the site takes it out and sends it on its
// own, before the action. It asks here for the action's files to be taken, under the id the
// click already has (`prepare`): the files are recorded, declared to the content service, and
// a grant is signed to upload exactly those bytes. The site uploads them through the door, and
// asks again, which finds them there whole. Only then does it send the action, which names the
// record (actions.ts), so that no agent is ever told of a file that has not arrived. Every step
// may be asked again, after a dropped connection or from another tab, and answers as it did,
// or carries on from where it stopped.
//
// The files are kept by the content service, beside the page's versions, and go with their
// action, with their page, or when everything is erased. A machine of the person's reads one
// with a grant signed here (`read`), at the door.
import { AUDIENCE, fileName, fileType, LIMITS, PUBLICATION, RETENTION, STORAGE, sizeSaid } from '@it/protocol'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { action, internalMutation, internalQuery, type MutationCtx } from './_generated/server'
import { replayAllowed } from './actions'
import { prefixOf } from './artifacts'
import { actionFilesBytes, door } from './config'
import { isNoRoom, removeLater } from './content'
import { ownArtifact, requireBrowser, requireMachine, requireOwner } from './lib/authz'
import { askingUntil, overClashes } from './lib/clash'
import { fail } from './lib/errors'
import { rateLimit } from './lib/limits'
import { kind, log } from './lib/log'
import { mint } from './lib/signing'
import { bump, tally } from './lib/tally'
import { workspaceByKey } from './lib/workspace'

/** Where the content service keeps the files sent with one action: a folder of their own, beside the page's versions. */
export const filesPrefix = (userId: Id<'users'>, artifactId: Id<'artifacts'>, attachmentId: Id<'attachments'>) =>
  `${prefixOf(userId, artifactId)}f${attachmentId}/`
/** What the content service is told of them: each under its number, with its size and checksum. */
const declared = (a: Pick<Doc<'attachments'>, 'files'>) => a.files.map((f, i) => ({ path: String(i + 1), size: f.size, sha256: f.sha256 }))

export const asked = v.object({ name: v.string(), type: v.string(), size: v.number(), sha256: v.string() })
export type Asked = { name: string; type: string; size: number; sha256: string }
const DAY = 86_400_000

/** What the files of one click were recorded as: their record, their folder, what was declared of them, whether they are all there, and whether they were recorded just now. */
export type Taken = { id: Id<'attachments'>; prefix: string; files: ReturnType<typeof declared>; stored: boolean; fresh: boolean }

/**
 * Records the files of one click on one page's record, or finds them where they were recorded
 * before: what `prepare` does for a page's action and for what is typed to a workspace, and what
 * a start does for the files sent with it. Every rule of what one action may carry, of the
 * person's pace and of what It keeps is held here, the same for each. `replay` checks that a
 * click that is new may still be sent; a start has its own way of being sent once.
 */
export async function takeFiles(
  ctx: MutationCtx,
  artifact: Doc<'artifacts'>,
  clientActionId: string,
  asked: Asked[],
  replay?: () => Promise<void>,
): Promise<Taken> {
  if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(clientActionId)) fail('invalid', 'That is not an action id.')
  // The same rules the site keeps, kept here as well: nothing reaches the content service that one action may not carry
  if (asked.length === 0) fail('invalid', 'There is no file to send.')
  if (asked.length > LIMITS.actionFiles) fail('limit', `An action carries at most ${LIMITS.actionFiles} files.`)
  for (const f of asked) {
    if (!Number.isInteger(f.size) || f.size < 0) fail('invalid', 'That is not a file’s size.')
    if (f.size > LIMITS.actionFileBytes) fail('limit', `A file sent with an action is at most ${sizeSaid(LIMITS.actionFileBytes)}.`)
    if (!/^[0-9a-f]{64}$/.test(f.sha256)) fail('invalid', 'That is not a file’s checksum.')
  }
  const bytes = asked.reduce((n, f) => n + f.size, 0)
  if (bytes > LIMITS.actionFilesBytes) fail('limit', `The files sent with one action come to at most ${sizeSaid(LIMITS.actionFilesBytes)}.`)
  const files = asked.map((f) => ({ name: fileName(f.name), type: fileType(f.type), size: f.size, sha256: f.sha256 }))
  // Asked before: the same click, sent again after a dropped connection, from another tab, or
  // once its files have been uploaded. It is answered with what was recorded, as long as these
  // are the same files: a click is one click, with one set of files
  const kept = await ctx.db
    .query('attachments')
    .withIndex('by_artifact_client', (q) => q.eq('artifactId', artifact._id).eq('clientActionId', clientActionId))
    .first()
  if (kept) {
    const same = kept.files.length === files.length && kept.files.every((f, i) => f.size === files[i]!.size && f.sha256 === files[i]!.sha256)
    if (!same) fail('conflict', 'Those are not the files this action was sent with.')
    return { id: kept._id, prefix: filesPrefix(kept.userId, kept.artifactId, kept._id), files: declared(kept), stored: kept.stored, fresh: false }
  }
  // A click that has been accepted already took its files with it, and one that carried none takes none now
  if (
    await ctx.db
      .query('actions')
      .withIndex('by_artifact_client', (q) => q.eq('artifactId', artifact._id).eq('clientActionId', clientActionId))
      .first()
  )
    fail('conflict', 'That action was already sent, without these files.')
  // A saved click is sent only until the deadline it was given before it was first sent, as its action is
  if (replay) await replay()
  await rateLimit(ctx, 'attachPage', artifact._id)
  await rateLimit(ctx, 'fileKilobytes', artifact.userId, Math.max(1, Math.ceil(bytes / 1024)))
  const most = actionFilesBytes()
  if ((await tally(ctx, artifact.userId)).fileBytes + bytes > most) {
    log('quota.reached', { what: 'bytes of files sent with actions', who: artifact.userId, max: most }, 'warn')
    fail(
      'limit',
      `It already holds as much of files sent from pages as it keeps, ${sizeSaid(most)}. Each goes with its action, a week after an agent was given it, and It can be let keep more with \`${STORAGE.actionFiles.setting}=<GB> it service install\`.`,
    )
  }
  const id = await ctx.db.insert('attachments', {
    userId: artifact.userId,
    artifactId: artifact._id,
    clientActionId,
    files,
    bytes,
    stored: false,
    createdAt: Date.now(),
  })
  await bump(ctx, artifact.userId, { fileBytes: bytes })
  return { id, prefix: filesPrefix(artifact.userId, artifact._id, id), files: declared({ files }), stored: false, fresh: true }
}

/**
 * Records the files of one click, or finds them where they were recorded before. Says which they
 * are, and whether each was there already. The click is on a page (`artifactId`), which any
 * paired browser may act on, or is something the person sends a workspace (`workspace`, by its
 * id), which only the owner's own browsers may: what is typed to it, or its start, whose files
 * the start recorded and which is found here by the start's id until it has them all.
 */
export const _prepare = internalMutation({
  args: {
    artifactId: v.optional(v.id('artifacts')),
    workspace: v.optional(v.string()),
    clientActionId: v.string(),
    files: v.array(asked),
    replayUntil: v.optional(v.number()),
    expectedSession: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<Taken> => {
    if ((args.artifactId === undefined) === (args.workspace === undefined)) fail('invalid', 'Name a page or a workspace, and not both.')
    const c = args.workspace === undefined ? await requireBrowser(ctx, args.expectedSession) : await requireOwner(ctx, args.expectedSession)
    let artifact: Doc<'artifacts'>
    if (args.artifactId !== undefined) artifact = await ownArtifact(ctx, c.user._id, args.artifactId)
    else {
      const ws = (await workspaceByKey(ctx, c.user._id, args.workspace!)) ?? fail('not_found', 'No such workspace.')
      // A workspace whose start waits for its files is nobody's to send anything else to
      if (ws.held && args.clientActionId !== ws.clientId) fail('not_found', 'No such workspace.')
      // And its start takes the files it recorded, or none: where those are gone, it goes too
      if (ws.held && !(await ctx.db.get(ws.held.attachment)))
        fail('conflict', 'The files sent with this start are not kept any more. Start it again.', { filesGone: true })
      artifact = (await ctx.db.get(ws.page)) ?? fail('not_found', 'No such workspace.')
    }
    // Each asking, the first or a later one, is counted: a later one has the content service read the files back
    await rateLimit(ctx, 'attachAsk', c.user._id)
    return takeFiles(ctx, artifact, args.clientActionId, args.files, () => replayAllowed(ctx, c, artifact._id, args.clientActionId, args.replayUntil))
  },
})

/** Lets go of the files of a click that the disk had no room for, which no action names and nothing will send again. */
export const _noRoom = internalMutation({
  args: { id: v.id('attachments') },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(id)
    if (a && !a.stored && a.actionId === undefined) await letGoOfFiles(ctx, a._id)
    return null
  },
})

/** The content service has said that it holds every file of these whole. */
export const _stored = internalMutation({
  args: { id: v.id('attachments') },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(id)
    if (a && !a.stored) await ctx.db.patch(id, { stored: true })
    return null
  },
})

/**
 * Takes the files of one click, before the click is sent. Answers whether they are all kept
 * whole already, and where they are not, which of them are still to come, by their numbers, and
 * a grant to upload those to the door's `/upload/<number>` at the address the site was reached at.
 */
export const prepare = action({
  args: {
    artifactId: v.optional(v.id('artifacts')),
    /** In place of `artifactId`: the workspace, by its id, that the click is sent to. */
    workspace: v.optional(v.string()),
    clientActionId: v.string(),
    files: v.array(asked),
    replayUntil: v.optional(v.number()),
    expectedSession: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ id: Id<'attachments'>; stored: boolean; missing?: number[]; grant?: string }> => {
    // A click may be kept in a browser before its files' checksums are made. A tab of a site from
    // before that, open there beside the one that kept it, asks with none: it is told to try
    // later, and not that they are wrong, for which it would let go of the click and its files
    if (args.files.some((f) => f.sha256 === ''))
      throw new ConvexError({ code: 'unavailable', message: 'The file could not be sent just now. It is kept, and sent again in a moment.' })
    const until = askingUntil()
    const r = await overClashes(() => ctx.runMutation(internal.files._prepare, args), { until })
    if (r.stored) return { id: r.id, stored: true }
    let missing = r.files.map((_, i) => i + 1)
    try {
      // Recorded before, and not yet known to be whole: they may have arrived since they were last
      // asked about, all of them or some, and only what has not is to be sent again
      if (!r.fresh) {
        const found = await ctx.runAction(internal.content.verify, { prefix: r.prefix, files: r.files })
        if (found.ok) {
          await overClashes(() => ctx.runMutation(internal.files._stored, { id: r.id }), { until })
          return { id: r.id, stored: true }
        }
        const named = new Set(found.missing)
        const still = missing.filter((n) => named.has(String(n)))
        // What the content service says is there that was not declared is no file of these: all of them are sent again
        if (still.length > 0 && still.length === found.missing.length) missing = still
      }
      // Declared again each time it is asked, which declares the same files: a declaration that was lost on its way is made good
      await ctx.runAction(internal.content.stage, { prefix: r.prefix, files: r.files })
    } catch (err) {
      // No room on the disk is the click's answer, and is not mended by sending it again
      if (isNoRoom(err)) {
        await overClashes(() => ctx.runMutation(internal.files._noRoom, { id: r.id }), { until })
        throw err
      }
      log('files.unavailable', { attachment: r.id, kind: kind(err) }, 'error')
      throw new ConvexError({ code: 'unavailable', message: 'The file could not be sent just now. It is kept, and sent again in a moment.' })
    }
    return { id: r.id, stored: false, missing, grant: await mint(ctx, AUDIENCE.upload, r.prefix, { p: r.prefix }, PUBLICATION.grantSeconds, until) }
  },
})

/** One file an action carried, for a machine of the person's: where it is kept, and what it is. */
export const _toRead = internalQuery({
  args: { id: v.string(), number: v.number() },
  handler: async (ctx, { id, number }) => {
    const { user } = await requireMachine(ctx)
    const actionId = ctx.db.normalizeId('actions', id)
    const x = actionId ? await ctx.db.get(actionId) : null
    if (!x || x.userId !== user._id) fail('not_found', 'No such action.')
    const files = x.files ?? []
    if (!x.attachment || files.length === 0) fail('not_found', 'That action carried no file.')
    const f = Number.isInteger(number) ? files[number - 1] : undefined
    if (!f)
      fail(
        'not_found',
        files.length === 1 ? 'That action carried one file, number 1.' : `That action carried ${files.length} files: give a number from 1 to ${files.length}.`,
      )
    const kept = await ctx.db.get(x.attachment)
    if (!kept?.stored) fail('not_found', 'That action’s files are not kept any more.')
    return { prefix: filesPrefix(x.userId, x.artifactId, kept._id), number, name: f.name, type: f.type, bytes: f.size, sha256: f.sha256 }
  },
})

/** A grant to read one file an action carried, for the machine that asks, with what the file is. It is read from the door at `/download/<number>`. */
export const read = action({
  args: { id: v.string(), number: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ url: string; grant: string; number: number; name: string; type: string; bytes: number; sha256: string }> => {
    const { prefix, ...file } = await ctx.runQuery(internal.files._toRead, { id: args.id, number: args.number ?? 1 })
    // Long enough for the reading to begin, which is all it is checked for
    const grant = await mint(ctx, AUDIENCE.download, prefix, { p: prefix }, 120)
    return { url: `${door()}/download/${file.number}`, grant, ...file }
  },
})

/**
 * Lets go of the files of one action, or of a click that was never accepted: their record, what
 * they counted against the person, and their bytes, which the content service is asked to
 * remove until it says it has. `bytesToo` is false where the bytes go anyway, with their page's
 * folder or with everything of the person's.
 */
export async function letGoOfFiles(ctx: MutationCtx, id: Id<'attachments'> | undefined, { bytesToo = true } = {}): Promise<void> {
  const a = id ? await ctx.db.get(id) : null
  if (!a) return
  // The files a start waits for, which will never arrive now: the start can never be made, and
  // its workspace, which nobody has seen, goes with them
  const page = await ctx.db.get(a.artifactId)
  const ws = page?.workspace ? await ctx.db.get(page.workspace) : null
  if (ws?.held?.attachment === a._id) await ctx.scheduler.runAfter(0, internal.workspaces.forgetHeld, { workspaceId: ws._id })
  await ctx.db.delete(a._id)
  if (await ctx.db.get(a.userId)) await bump(ctx, a.userId, { fileBytes: -a.bytes })
  if (bytesToo) await removeLater(ctx, filesPrefix(a.userId, a.artifactId, a._id))
}

/** Hourly: the files of clicks that were never accepted, once no browser could still send those clicks. */
export const sweepUnattached = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db
      .query('attachments')
      .withIndex('by_unattached', (q) => q.eq('actionId', undefined).lt('createdAt', Date.now() - RETENTION.unattachedFileDays * DAY))
      .take(50)
    for (const a of old) await letGoOfFiles(ctx, a._id)
    if (old.length === 50) await ctx.scheduler.runAfter(0, internal.files.sweepUnattached, {})
    if (old.length) log('sweep.files', { neverSent: old.length })
    return old.length
  },
})
