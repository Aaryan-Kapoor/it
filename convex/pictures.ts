// A still picture of each page, for its card on the grid. A card that showed the page itself ran
// the page, and a grid of them ran every page on the screen at once. A picture is drawn once, by
// the page's own script in a showing of it (`it:shoot`), made into a file by the site, kept here,
// and shown by every display from then on: a card with a picture runs nothing.
import { PICTURE } from '@it/protocol'
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, type QueryCtx, query } from './_generated/server'
import { displayByKey, ownArtifact, requireBrowser, speaksFor } from './lib/authz'
import { fail } from './lib/errors'
import { rateLimit } from './lib/limits'
import { log } from './lib/log'
import { revisionNow } from './state'

/** How long after a showing was made a picture drawn in it is still taken. */
const SHOWING_MS = 30 * 60_000

/** What kind of picture the bytes begin as, of the three a browser makes. */
function typeOf(bytes: Uint8Array): Doc<'pictures'>['type'] | null {
  const at = (i: number, ...want: number[]) => want.every((b, n) => bytes[i + n] === b)
  if (bytes.length > 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  if (bytes.length > 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (bytes.length > 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  return null
}

const pictureOf = (ctx: QueryCtx, artifactId: Id<'artifacts'>) =>
  ctx.db
    .query('pictures')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
    .first()

/**
 * Keeps the picture a showing drew of its page. It is taken only from the browser the showing
 * was given to, while the showing is still of the page's newest version, and it takes the place
 * of the picture kept before. One that comes too late, as after another publish, is passed over
 * and nothing is said of it.
 */
export const keep = mutation({
  args: { mountId: v.string(), revision: v.number(), bytes: v.bytes() },
  handler: async (ctx, { mountId, revision, bytes }) => {
    const c = await requireBrowser(ctx)
    const { user } = c
    const m = await ctx.db
      .query('mounts')
      .withIndex('by_mount', (q) => q.eq('mountId', mountId))
      .unique()
    if (!m || m.userId !== user._id || !m.ticketGiven || Date.now() - m.createdAt > SHOWING_MS) fail('conflict', 'No picture is taken for that.')
    const display = await ctx.db.get(m.displayId)
    if (!display || !speaksFor(c, display) || m.epoch !== display.epoch || display.lockedTo) fail('conflict', 'No picture is taken for that.')
    await rateLimit(ctx, 'shot', display._id)
    const type = typeOf(new Uint8Array(bytes))
    if (bytes.byteLength > PICTURE.bytes || !type) fail('invalid', 'That is no picture It keeps.')
    const artifact = await ctx.db.get(m.artifactId)
    if (!artifact || artifact.userId !== user._id || artifact.currentVersion !== m.version) return { kept: false }
    const before = await pictureOf(ctx, m.artifactId)
    const now = { userId: user._id, artifactId: m.artifactId, version: m.version, revision: Math.max(0, Math.floor(revision)), at: Date.now(), type, bytes }
    if (before) await ctx.db.replace(before._id, now)
    else await ctx.db.insert('pictures', now)
    log('picture.kept', { userId: user._id, displayId: display._id, artifactId: m.artifactId, bytes: bytes.byteLength })
    return { kept: true }
  },
})

/**
 * The picture kept of a page, for the display that asks, and whether it is of the page as it
 * stands: of its newest version, with the state it has now. None where none was kept. A display
 * locked to a page shows no grid, and is given no picture of any page.
 */
export const of = query({
  args: { artifactId: v.id('artifacts'), displayKey: v.string() },
  handler: async (ctx, { artifactId, displayKey }) => {
    const c = await requireBrowser(ctx)
    const display = await displayByKey(ctx, c, displayKey)
    if (display.lockedTo) return null
    const artifact = await ownArtifact(ctx, c.user._id, artifactId)
    const p = await pictureOf(ctx, artifactId)
    if (!p) return null
    const current = p.version === artifact.currentVersion
    return { version: p.version, at: p.at, type: p.type, bytes: p.bytes, current, stale: !current || (await revisionNow(ctx, artifactId)) > p.revision }
  },
})
