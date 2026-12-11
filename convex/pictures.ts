// A still picture of each page, for its card on the grid. A card that showed the page itself ran
// the page, and a grid of them ran every page on the screen at once. A picture is drawn by the
// page's own script, in the showing of a person who opened the page (`it:shoot`), made into a
// file by the site, kept here, and shown by every display from then on: a card runs nothing.
//
// A screen is told of every picture there is in one small answer (`index`), is sent the first
// screen's files with it (`first`), and asks for the rest in a few answers (`files`). `missed`
// and `revisions` are what a screen may say and ask of a picture that could not be drawn, and of
// the state of the pages on its screen.
import { PICTURE, QUOTA } from '@it/protocol'
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { type MutationCtx, mutation, type QueryCtx, query } from './_generated/server'
import { type Browser, displayByKey, requireBrowser, speaksFor } from './lib/authz'
import { fail } from './lib/errors'
import { rateLimit } from './lib/limits'
import { log } from './lib/log'
import { revisionNow } from './state'

/** How long after a showing was made a picture drawn in it is still taken. */
const SHOWING_MS = 30 * 60_000
const FILES_AT_ONCE = PICTURE.filesAtOnce
const REVISIONS_AT_ONCE = PICTURE.revisionsAtOnce

/** What kind of picture the bytes begin as, of the three a browser makes. */
function typeOf(bytes: Uint8Array): Doc<'pictures'>['type'] | null {
  const at = (i: number, ...want: number[]) => want.every((b, n) => bytes[i + n] === b)
  if (bytes.length > 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  if (bytes.length > 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (bytes.length > 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  return null
}

type Scheme = 'light' | 'dark'
const scheme = v.optional(v.union(v.literal('light'), v.literal('dark')))
const schemeOf = (p: Doc<'pictures'>): Scheme => p.scheme ?? 'light'
/** The picture of a page drawn in the scheme asked for, or, with `either`, in the other where there is none in that one. */
async function pictureOf(ctx: QueryCtx, artifactId: Id<'artifacts'>, wanted: Scheme, either = false): Promise<Doc<'pictures'> | null> {
  const both = await ctx.db
    .query('pictures')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
    .take(4)
  return both.find((p) => schemeOf(p) === wanted) ?? (either ? (both[0] ?? null) : null)
}

/** The display that asks, where it may be shown pictures: a display locked to a page shows no grid, and is given none. */
async function shownOn(ctx: QueryCtx, c: Browser, displayKey: string): Promise<Doc<'displays'> | null> {
  const display = await displayByKey(ctx, c, displayKey)
  return display.lockedTo ? null : display
}

/**
 * Keeps the picture a showing drew of its page. It is taken only from the browser the showing
 * was given to, while the showing is still of the page's newest version, and it takes the place
 * of the picture kept before. One that comes too late, as after another publish, is passed over
 * and nothing is said of it.
 */
/** The showing a picture is said of, where it is the caller's on a display of theirs that may make pictures: it was opened, lately, and the display has not been signed out or locked since. */
async function showingFor(ctx: MutationCtx, c: Browser, mountId: string) {
  const m = await ctx.db
    .query('mounts')
    .withIndex('by_mount', (q) => q.eq('mountId', mountId))
    .unique()
  if (!m || m.userId !== c.user._id || !m.ticketGiven || Date.now() - m.createdAt > SHOWING_MS) fail('conflict', 'No picture is taken for that.')
  const display = await ctx.db.get(m.displayId)
  if (!display || !speaksFor(c, display) || m.epoch !== display.epoch || display.lockedTo) fail('conflict', 'No picture is taken for that.')
  await rateLimit(ctx, 'shot', display._id)
  return { m, display }
}

const missOf = (ctx: QueryCtx, artifactId: Id<'artifacts'>) =>
  ctx.db
    .query('pictureMisses')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
    .first()

export const keep = mutation({
  // `scheme`: whether the screen that drew it shows pages as light or as dark
  args: { mountId: v.string(), revision: v.number(), bytes: v.bytes(), scheme },
  handler: async (ctx, { mountId, revision, bytes, scheme: drawnIn = 'light' }) => {
    const c = await requireBrowser(ctx)
    const { user } = c
    const { m, display } = await showingFor(ctx, c, mountId)
    const type = typeOf(new Uint8Array(bytes))
    if (bytes.byteLength > PICTURE.bytes || !type) fail('invalid', 'That is no picture It keeps.')
    const artifact = await ctx.db.get(m.artifactId)
    if (!artifact || artifact.userId !== user._id || artifact.currentVersion !== m.version) return { kept: false as const }
    const before = await pictureOf(ctx, m.artifactId, drawnIn)
    const file = await ctx.db.insert('pictureFiles', { userId: user._id, bytes })
    const now = {
      userId: user._id,
      artifactId: m.artifactId,
      scheme: drawnIn,
      version: m.version,
      revision: Math.max(0, Math.floor(revision)),
      at: Date.now(),
      type,
      size: bytes.byteLength,
      file,
    }
    if (before) {
      await ctx.db.delete(before.file)
      await ctx.db.replace(before._id, now)
    } else await ctx.db.insert('pictures', now)
    const missed = await missOf(ctx, m.artifactId)
    if (missed) await ctx.db.delete(missed._id)
    log('picture.kept', { userId: user._id, displayId: display._id, artifactId: m.artifactId, bytes: bytes.byteLength })
    return { kept: true as const, file }
  },
})

/**
 * No picture could be made of the page a showing is of, at the version it is of: screens do not
 * try again until the page is published again or a day has passed. The picture kept of an earlier
 * version stays, and is shown meanwhile.
 */
export const missed = mutation({
  args: { mountId: v.string() },
  handler: async (ctx, { mountId }) => {
    const c = await requireBrowser(ctx)
    const { m } = await showingFor(ctx, c, mountId)
    const artifact = await ctx.db.get(m.artifactId)
    if (!artifact || artifact.userId !== c.user._id || artifact.currentVersion !== m.version) return
    const now = { userId: c.user._id, artifactId: m.artifactId, version: m.version, at: Date.now() }
    const before = await missOf(ctx, m.artifactId)
    if (before) await ctx.db.replace(before._id, now)
    else await ctx.db.insert('pictureMisses', now)
  },
})

/**
 * Every picture kept of the person's pages: which version and state of its page each is of, and
 * which file holds it. Null for a display that is locked, which is to show and make none.
 */
export const index = query({
  args: { displayKey: v.string() },
  handler: async (ctx, { displayKey }) => {
    const c = await requireBrowser(ctx)
    if (!(await shownOn(ctx, c, displayKey))) return null
    const all = await ctx.db
      .query('pictures')
      .withIndex('by_user', (q) => q.eq('userId', c.user._id))
      .collect()
    const misses = await ctx.db
      .query('pictureMisses')
      .withIndex('by_user', (q) => q.eq('userId', c.user._id))
      .collect()
    return {
      pictures: all.map((p) => ({
        artifactId: p.artifactId,
        scheme: schemeOf(p),
        version: p.version,
        revision: p.revision,
        at: p.at,
        type: p.type,
        file: p.file,
      })),
      misses: misses.map((m) => ({ artifactId: m.artifactId, version: m.version, at: m.at })),
    }
  },
})

/**
 * The pictures of the pages a grid shows first, files and all, in the order it shows them when
 * nothing else is chosen: pinned pages first, then the newest. Asked for once as the site opens,
 * beside the index, so that the first screen of cards has its pictures in one asking.
 */
export const first = query({
  // `scheme`: whether the screen shows pages as light or as dark, whose pictures are sent where there are any
  args: { displayKey: v.string(), scheme },
  handler: async (ctx, { displayKey, scheme: wanted = 'light' }) => {
    const c = await requireBrowser(ctx)
    if (!(await shownOn(ctx, c, displayKey))) return []
    const recent = await ctx.db
      .query('artifacts')
      .withIndex('by_user_updated', (q) => q.eq('userId', c.user._id))
      .order('desc')
      .take(QUOTA.artifacts)
    const order = recent
      .filter((a) => a.currentVersion !== undefined)
      .sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false) || b.updatedAt - a.updatedAt)
    const out: {
      artifactId: Id<'artifacts'>
      scheme: Scheme
      version: number
      revision: number
      at: number
      type: string
      file: Id<'pictureFiles'>
      bytes: ArrayBuffer
    }[] = []
    for (const a of order.slice(0, PICTURE.firstAtOnce)) {
      const p = await pictureOf(ctx, a._id, wanted, true)
      const f = p ? await ctx.db.get(p.file) : null
      if (p && f)
        out.push({ artifactId: a._id, scheme: schemeOf(p), version: p.version, revision: p.revision, at: p.at, type: p.type, file: p.file, bytes: f.bytes })
    }
    return out
  },
})

/** The files of the person's pictures that are asked for, a few at a time. A file that is not theirs, or no longer kept, is left out. */
export const files = query({
  args: { displayKey: v.string(), files: v.array(v.id('pictureFiles')) },
  handler: async (ctx, { displayKey, files }) => {
    const c = await requireBrowser(ctx)
    if (files.length > FILES_AT_ONCE) fail('invalid', `At most ${FILES_AT_ONCE} pictures are given at once.`)
    if (!(await shownOn(ctx, c, displayKey))) return []
    const out: { file: Id<'pictureFiles'>; bytes: ArrayBuffer }[] = []
    for (const id of files) {
      const f = await ctx.db.get(id)
      if (f && f.userId === c.user._id) out.push({ file: id, bytes: f.bytes })
    }
    return out
  },
})

/** Which revision the state of each page asked about is at now, for the cards on a screen. A page that is not the person's is left out. */
export const revisions = query({
  args: { displayKey: v.string(), artifactIds: v.array(v.id('artifacts')) },
  handler: async (ctx, { displayKey, artifactIds }) => {
    const c = await requireBrowser(ctx)
    if (artifactIds.length > REVISIONS_AT_ONCE) fail('invalid', `At most ${REVISIONS_AT_ONCE} pages are asked about at once.`)
    if (!(await shownOn(ctx, c, displayKey))) return []
    const out: { artifactId: Id<'artifacts'>; revision: number }[] = []
    for (const artifactId of artifactIds) {
      const a = await ctx.db.get(artifactId)
      if (a && a.userId === c.user._id) out.push({ artifactId, revision: await revisionNow(ctx, artifactId) })
    }
    return out
  },
})
