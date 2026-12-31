// The still picture of each page that its card on the grid shows. A card runs nothing: it shows
// the newest picture there is of its page, and the page's cover where there is none.
//
// The machine It runs on draws every page (`_offlineWanted`). A browser draws one where the
// person has the page open, and one on its grid that the machine cannot draw (`grid`): the site
// asks for a still copy of the page (`still`), which is a fresh document of the page's newest
// version, served by the content service under a policy that keeps every request it makes on
// that service, and given the page's kept state once and nothing else. None of the page's scripts
// run in it. The site takes nothing from that copy but its picture, which it keeps here (`keep`).
// The page the person has open is never drawn, and nothing typed into it reaches the copy.
//
// A picture is said to be of one version of its page and one revision of its state. A screen is
// told of it as of the page as it is now while the page is at both (`index`), and as an older one
// after that, so that a card keeps the picture it has until a newer one is drawn. It is told of no
// picture of a page that another conversation has had since it was drawn, nor of one whose version
// was taken back (`forgetPictures`), and a page that goes takes its pictures with it. Every screen
// of the person's that shows a grid is told of the same pictures.
import { AUDIENCE, PICTURE } from '@it/protocol'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { action, internalMutation, internalQuery, type MutationCtx, mutation, type QueryCtx, query } from './_generated/server'
import { prefixOf } from './artifacts'
import { type Browser, displayByKey, findDisplay, ownArtifact, requireBrowser, speaksFor } from './lib/authz'
import { askingUntil, overClashes } from './lib/clash'
import { fail } from './lib/errors'
import { rateLimit } from './lib/limits'
import { log } from './lib/log'
import { CHANGED } from './lib/look'
import { mint } from './lib/signing'
import { faceOf, keyOfPage } from './lib/workspace'
import { revisionNow, wholeState } from './state'

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
/** How long after a page was opened its showing may still have copies drawn: as long as a showing lasts. */
const SHOWING_MS = 24 * 3_600_000
const scheme = v.union(v.literal('light'), v.literal('dark'))

/** What kind of picture the bytes begin as, of the three a browser makes. */
function typeOf(bytes: Uint8Array): Doc<'pictures'>['type'] | null {
  const at = (i: number, ...want: number[]) => want.every((b, n) => bytes[i + n] === b)
  if (bytes.length > 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  if (bytes.length > 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (bytes.length > 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  return null
}

/**
 * The open showing a still copy is asked for under, where a copy may be drawn there: the page was
 * opened on that display, by this caller, within a day; it is a page and not the small page of a
 * call; and the display has been neither signed out nor locked since. A display locked to a page
 * shows no grid, and draws no picture for one. Each asking is counted against the display.
 */
async function openShowing(ctx: MutationCtx, c: Browser, mountId: string): Promise<{ m: Doc<'mounts'>; display: Doc<'displays'>; artifact: Doc<'artifacts'> }> {
  const m = await ctx.db
    .query('mounts')
    .withIndex('by_mount', (q) => q.eq('mountId', mountId))
    .unique()
  const refuse = (reason: string): never => {
    log('picture.refused', { userId: c.user._id, reason }, 'warn')
    return fail('conflict', 'No picture is drawn for that.')
  }
  if (!m || m.userId !== c.user._id) return refuse(!m ? 'no_such_showing' : 'not_theirs')
  if (!m.ticketGiven || m.picture === true || m.call !== undefined) return refuse('not_a_page_opened')
  if (Date.now() - m.createdAt > SHOWING_MS) return refuse('too_late')
  const display = await ctx.db.get(m.displayId)
  if (!display || !speaksFor(c, display)) return refuse('another_display')
  if (m.epoch !== display.epoch) return refuse('signed_out_since')
  if (display.lockedTo) return refuse('locked')
  await rateLimit(ctx, 'still', display._id)
  const artifact = await ctx.db.get(m.artifactId)
  if (!artifact || artifact.userId !== c.user._id || artifact.currentVersion === undefined) return refuse('page_gone')
  return { m, display, artifact }
}

export const _still = internalMutation({
  args: { mountId: v.string() },
  handler: async (ctx, { mountId }) => {
    const c = await requireBrowser(ctx)
    const { display, artifact } = await openShowing(ctx, c, mountId)
    const version = artifact.currentVersion as number
    return { version, claims: copyOf(display, artifact, version) }
  },
})

/**
 * What a still copy's ticket says. It is a showing of its own, with an id nobody has used, and no
 * record: the content service knows it by its ticket alone, and nothing else asks for it by that id.
 */
function copyOf(display: Doc<'displays'>, artifact: Doc<'artifacts'>, version: number) {
  log('picture.copy', { userId: artifact.userId, displayId: display._id, artifactId: artifact._id, version })
  return {
    m: hex(crypto.getRandomValues(new Uint8Array(16))),
    a: artifact._id as string,
    s: keyOfPage(artifact) ?? artifact.slug,
    v: String(version),
    u: artifact.userId as string,
    d: display._id as string,
    e: display.epoch,
    p: prefixOf(artifact.userId, artifact._id, version),
    k: 'still',
  }
}

/**
 * A ticket for a still copy of the page a showing open on this display is of, at the page's
 * newest version, and that version. The site frames the copy with it out of sight and draws its
 * picture from it.
 */
export const still = action({
  args: { mountId: v.string() },
  handler: async (ctx, { mountId }): Promise<{ ticket: string; version: number }> => {
    const until = askingUntil()
    const { version, claims } = await overClashes(() => ctx.runMutation(internal.pictures._still, { mountId }), { until })
    return { ticket: await mint(ctx, AUDIENCE.ticket, claims.m, claims, 60, until), version }
  },
})

/**
 * Keeps the picture a still copy drew, in place of the one kept before in the same scheme. It is
 * taken only while the page is still at the version the copy was of and at the revision of its
 * state the copy was given: one that comes after another publish or another change is passed
 * over, as is one of a page and state that another display, or the machine, has drawn already.
 */
export const keep = mutation({
  args: { mountId: v.string(), version: v.number(), revision: v.number(), scheme, bytes: v.bytes() },
  handler: async (ctx, { mountId, version, revision, scheme: drawnIn, bytes }) => {
    const c = await requireBrowser(ctx)
    const { display, artifact } = await openShowing(ctx, c, mountId)
    const kept = await keepPicture(ctx, artifact, { version, revision, scheme: drawnIn, bytes }, 'copy')
    if (kept) log('picture.kept', { userId: c.user._id, displayId: display._id, artifactId: artifact._id, version, bytes: bytes.byteLength })
    return { kept }
  },
})

/** Whether two files are the same, byte for byte. */
function equal(a: ArrayBuffer | undefined, b: ArrayBuffer): boolean {
  if (a?.byteLength !== b.byteLength) return false
  const [one, other] = [new Uint8Array(a), new Uint8Array(b)]
  return one.every((byte, i) => byte === other[i])
}

/** Who has a page, as a picture of it notes it: the machine and the conversation. */
const ownerOf = (a: Doc<'artifacts'>): string => JSON.stringify([a.machineId ?? null, a.session?.harness ?? null, a.session?.id ?? null])

/**
 * Keeps a picture of a page in place of the one kept before in the same scheme, where the page is
 * still at the version and the revision of its state the picture is of. The machine's picture of a
 * page runs its scripts and is drawn once the page is done with moving: it takes the place of any
 * other of the page as it is now, and where it is the picture for both schemes (`both`) of the one
 * in the other scheme too. A still copy's takes the place of none of the page as it is now. The machine's
 * picture of a page whose state changed again while it was drawn is kept too, as one of the page
 * as it was, where no newer one is kept in that scheme: a page that changes as fast as it is drawn
 * has a picture all the same, and is drawn again later. Whether it was kept.
 */
async function keepPicture(
  ctx: MutationCtx,
  artifact: Doc<'artifacts'>,
  { version, revision, scheme: drawnIn, bytes, both }: { version: number; revision: number; scheme: 'light' | 'dark'; bytes: ArrayBuffer; both?: boolean },
  by: 'copy' | 'machine',
): Promise<boolean> {
  const type = typeOf(new Uint8Array(bytes))
  if (bytes.byteLength > PICTURE.bytes || !type) fail('invalid', 'That is no picture It keeps.')
  const atNow = await revisionNow(ctx, artifact._id)
  if (artifact.currentVersion !== version || revision > atNow || (revision < atNow && by === 'copy')) return false
  const all = await ctx.db
    .query('pictures')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifact._id))
    .take(4)
  const before = all.find((p) => p.scheme === drawnIn)
  const standing = by === 'copy' ? (all.find((p) => p.both && p.version === version) ?? before) : before
  if (standing?.version === version && (standing.revision > revision || (standing.revision === revision && by === 'copy'))) return false
  // Drawn the same to the last byte, as where what changed is nothing the picture shows: the file
  // kept before stays, and no screen that holds it asks for it again
  const same = before?.type === type && before.size === bytes.byteLength && equal((await ctx.db.get(before.file))?.bytes, bytes)
  const file = same ? before.file : await ctx.db.insert('pictureFiles', { userId: artifact.userId, bytes })
  const now = {
    userId: artifact.userId,
    artifactId: artifact._id,
    scheme: drawnIn,
    version,
    revision,
    at: Date.now(),
    type,
    size: bytes.byteLength,
    file,
    by,
    ...(both ? { both } : {}),
    owner: ownerOf(artifact),
  }
  if (before) {
    if (!same) await ctx.db.delete(before.file)
    await ctx.db.replace(before._id, now)
  } else await ctx.db.insert('pictures', now)
  // An earlier It's still copy may have drawn the markup of a page that its scripts change: once
  // the machine has drawn the page, such a picture in the other scheme goes too, as any does that
  // the machine's now stands for: but none of the page as it was changed since this one was drawn
  if (by === 'machine')
    for (const p of all)
      if (p !== before && (both || p.by === undefined) && (p.version !== version || p.revision <= revision)) {
        await ctx.db.delete(p.file)
        await ctx.db.delete(p._id)
      }
  return true
}

// ---------- pictures drawn on this machine ----------
//
// A page whose look its scripts make has no picture a still copy in a browser can draw. The
// service draws those on the machine It runs on, in a browser of its own with no way out to any
// network (packages/cli/src/serve/offline.ts), and asks and keeps through these, which only the service
// reaches, with the backend program's own key. What it is given of a page is what a still copy is:
// its newest version and its kept state.

const OFFLINE_PINNED = 12
const OFFLINE_RECENT = 12
const OFFLINE_SWEPT = 12
/** How many of the pages noted as changed the service is told of at once: the rest are told of as these are taken. */
const OFFLINE_NOTED = 64

/** What the service draws a page from. */
interface ToDraw {
  artifactId: Id<'artifacts'>
  version: number
  revision: number
  prefix: string
  state: string
  copied?: true
}

/** The page to be drawn, where the machine drew no picture of it as it is now, and it is not among what is passed over. */
async function toDraw(ctx: QueryCtx, a: Doc<'artifacts'>, passed?: ReadonlySet<string>): Promise<ToDraw | null> {
  if (a.currentVersion === undefined) return null
  // Its revision first, which is small to read, and the whole of its state only for a page that is given
  const revision = await revisionNow(ctx, a._id)
  if (passed?.has(`${a._id}:${a.currentVersion}:${revision}`)) return null
  const kept = await ctx.db
    .query('pictures')
    .withIndex('by_artifact', (q) => q.eq('artifactId', a._id))
    .take(4)
  // A still copy may have been drawn while the page was still fading in, and an earlier It's of the markup of a page that
  // its scripts change: what it shows is drawn here again, in either scheme
  const now = kept.filter((p) => p.version === a.currentVersion && p.revision === revision)
  const copied = now.some((p) => p.by !== 'machine')
  if (now.length && !copied) return null
  const { state } = await wholeState(ctx, a._id)
  return {
    artifactId: a._id,
    version: a.currentVersion,
    revision,
    prefix: prefixOf(a.userId, a._id, a.currentVersion),
    state: JSON.stringify(state),
    ...(copied ? { copied } : {}),
  }
}

/**
 * The pages noted as changed (`lookChanged`), the one noted last first, each with the version
 * published since it was last asked for, or 0. The service is sent this
 * again whenever it changes, and so hears of a page the moment there is something of it to draw,
 * and asks for nothing while there is not.
 */
export const _offlineChanged = internalQuery({
  args: {},
  handler: async (ctx) => {
    const noted = await ctx.db
      .query('undrawn')
      .order('desc')
      .filter((q) => q.eq(q.field('version'), CHANGED))
      .take(OFFLINE_NOTED)
    // By when each was noted as well: the answer is then another where a page was noted again since it was taken
    return noted.map((n) => ({ artifactId: n.artifactId, at: n._creationTime, version: n.revision }))
  },
})

/**
 * What the service draws these pages from, of each that the machine drew no picture of as it is
 * now. The note that it changed is taken away with it: a page that changes again from here on is
 * noted again. One the service does not come to draw, being stopped, it finds as it next starts,
 * when it looks through every page (`_offlineWanted`).
 */
export const _offlineTake = internalMutation({
  args: { artifactIds: v.array(v.id('artifacts')) },
  handler: async (ctx, { artifactIds }) => {
    const wanted: ToDraw[] = []
    for (const artifactId of artifactIds) {
      const noted = await ctx.db
        .query('undrawn')
        .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
        .unique()
      if (noted?.version === CHANGED) await ctx.db.delete(noted._id)
      const page = await ctx.db.get(artifactId)
      const one = page && (await toDraw(ctx, page))
      if (one) wanted.push(one)
    }
    return { wanted }
  },
})

/** The grid leads with pinned pages and the pages shown by pinned workspaces. Look only at a few of each, however many are pinned. */
async function pinnedPages(ctx: QueryCtx) {
  const pages = await ctx.db
    .query('artifacts')
    .withIndex('by_pinned_updated', (q) => q.eq('pinned', true))
    .order('desc')
    .take(OFFLINE_PINNED)
  const workspaces = await ctx.db
    .query('workspaces')
    .withIndex('by_pinned_archived_updated', (q) => q.eq('pinned', true).eq('archivedAt', undefined))
    .order('desc')
    .take(OFFLINE_PINNED)
  const cards = pages.map((page) => ({ page, at: page.updatedAt }))
  for (const ws of workspaces) {
    if (ws.held) continue
    const page = await faceOf(ctx, ws)
    if (page && page.userId === ws.userId) cards.push({ page, at: Math.max(ws.updatedAt, page.updatedAt) })
  }
  return cards.sort((a, b) => b.at - a.at)
}

/**
 * Pages with no picture of them as they are now that the machine drew, each with where its version's
 * files are, its newest version, and its kept state and revision. One that has a still copy's
 * picture meanwhile is among them, and is said to be (`copied`), as a card already shows it and it
 * can wait for the others. Look first at the pins and the
 * pages changed last. Also look through every page in turn, a few at a time, so that even a page
 * outside both groups comes through. The answer says where to go on from (`cursor`), or null to
 * begin again with the newest. What the service has tried it says (`skip`), and is not given again.
 */
export const _offlineWanted = internalQuery({
  args: { most: v.number(), skip: v.optional(v.array(v.string())), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { most, skip = [], cursor = null }) => {
    const passed = new Set(skip)
    const looked = new Set<string>()
    const out: ToDraw[] = []
    const consider = async (a: Doc<'artifacts'>) => {
      if (looked.has(a._id)) return
      looked.add(a._id)
      const wanted = await toDraw(ctx, a, passed)
      if (wanted) out.push(wanted)
    }
    // The pins share the service's allowance with recent changes. Leave a place for the newest change whenever there is room for both.
    const limit = Math.min(Math.max(1, most), OFFLINE_RECENT)
    for (const { page } of await pinnedPages(ctx)) {
      if (out.length >= Math.max(1, limit - 1)) break
      await consider(page)
    }
    for (const user of await ctx.db.query('users').take(8)) {
      const recent = await ctx.db
        .query('artifacts')
        .withIndex('by_user_updated', (q) => q.eq('userId', user._id))
        .order('desc')
        .take(OFFLINE_RECENT)
      for (const a of recent) if (out.length < limit) await consider(a)
    }
    // Every page, in turn: what was looked through is all given, so that none is passed by for the asking after
    const swept = await ctx.db.query('artifacts').order('desc').paginate({ cursor, numItems: OFFLINE_SWEPT })
    for (const a of swept.page) await consider(a)
    return { wanted: out, cursor: swept.isDone ? null : swept.continueCursor }
  },
})

/**
 * Keeps a picture the service drew of a page, where the page is still at the version it was drawn
 * of, and says whether its state had changed again meanwhile (`late`), for the service to draw it
 * again later.
 */
export const _keepOffline = internalMutation({
  args: { artifactId: v.id('artifacts'), version: v.number(), revision: v.number(), scheme, both: v.optional(v.boolean()), bytes: v.bytes() },
  handler: async (ctx, { artifactId, ...picture }) => {
    const artifact = await ctx.db.get(artifactId)
    if (!artifact) return { kept: false }
    const kept = await keepPicture(ctx, artifact, picture, 'machine')
    if (kept) log('picture.kept', { userId: artifact.userId, artifactId, version: picture.version, bytes: picture.bytes.byteLength, by: 'machine' })
    return { kept, late: (await revisionNow(ctx, artifactId)) !== picture.revision }
  },
})

/** The service says whether the machine has something to draw with. Only a change is written. */
export const _offlineDraws = internalMutation({
  args: { draws: v.boolean() },
  handler: async (ctx, { draws }) => {
    const row = await ctx.db.query('network').first()
    if (!row) await ctx.db.insert('network', { on: false, wanted: false, addresses: [], draws })
    else if (row.draws !== draws) await ctx.db.patch(row._id, { draws })
    return null
  },
})

/** The service tried a page at this version and this state, and could not draw it: a grid may (`leftToGrid`). */
export const _offlineCouldNot = internalMutation({
  args: { artifactId: v.id('artifacts'), version: v.number(), revision: v.number() },
  handler: async (ctx, tried) => {
    const before = await ctx.db
      .query('undrawn')
      .withIndex('by_artifact', (q) => q.eq('artifactId', tried.artifactId))
      .unique()
    const page = await ctx.db.get(tried.artifactId)
    // Noted as changed since it was tried: that is for the service to be told of, and what was tried is no longer the page
    if (before?.version === CHANGED && (page?.currentVersion !== tried.version || (await revisionNow(ctx, tried.artifactId)) !== tried.revision)) return null
    if (before) await ctx.db.replace(before._id, tried)
    else if (page) await ctx.db.insert('undrawn', tried)
    return null
  },
})

// ---------- pictures a grid draws, of pages the machine cannot ----------

const card = { displayKey: v.string(), artifactId: v.id('artifacts') }

/**
 * The version and the revision of its state a grid may draw a page at: where there is no picture
 * of the page as it is now, and the machine It runs on has nothing to draw with, or has tried that
 * version and that state and could not. Null otherwise, as while the machine has yet to come to it.
 */
async function leftToGrid(ctx: QueryCtx, artifact: Doc<'artifacts'>): Promise<{ version: number; revision: number } | null> {
  const version = artifact.currentVersion
  if (version === undefined) return null
  const revision = await revisionNow(ctx, artifact._id)
  const now = (p: { version: number; revision: number }) => p.version === version && p.revision === revision
  const tried = await ctx.db
    .query('undrawn')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifact._id))
    .unique()
  if (!(tried && now(tried)) && (await ctx.db.query('network').first())?.draws !== false) return null
  const kept = await ctx.db
    .query('pictures')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifact._id))
    .take(4)
  return kept.some(now) ? null : { version, revision }
}

/** What this display's grid may draw of a page now, as its version and revision, or null. A screen watches this for the cards on it that have no picture. */
export const wanted = query({
  args: card,
  handler: async (ctx, { displayKey, artifactId }) => {
    const c = await requireBrowser(ctx)
    const display = await findDisplay(ctx, c, displayKey)
    const artifact = await ctx.db.get(artifactId)
    if (!display || display.lockedTo || artifact?.userId !== c.user._id) return null
    const left = await leftToGrid(ctx, artifact)
    return left && `${left.version}:${left.revision}`
  },
})

/** The display asking and the page, where that display shows a grid. Each asking is counted against the display. */
async function onGrid(ctx: MutationCtx, key: string, id: Id<'artifacts'>) {
  const c = await requireBrowser(ctx)
  const display = await displayByKey(ctx, c, key)
  if (display.lockedTo) fail('conflict', 'This display has no grid.')
  await rateLimit(ctx, 'gridStill', display._id)
  const artifact = await ownArtifact(ctx, c.user._id, id)
  return { display, artifact, left: await leftToGrid(ctx, artifact) }
}

export const _grid = internalMutation({
  args: card,
  handler: async (ctx, { displayKey, artifactId }) => {
    const { display, artifact, left } = await onGrid(ctx, displayKey, artifactId)
    if (!left) return null
    const { state } = await wholeState(ctx, artifactId)
    return { ...left, state: JSON.stringify(state), claims: copyOf(display, artifact, left.version) }
  },
})

/** A ticket for a still copy of a page that the machine cannot draw, with the kept state the copy is given. No page is opened by it. */
export const grid = action({
  args: card,
  handler: async (ctx, args): Promise<{ ticket: string; version: number; revision: number; state: string } | null> => {
    const until = askingUntil()
    const copy = await overClashes(() => ctx.runMutation(internal.pictures._grid, args), { until })
    if (!copy) return null
    const { claims, ...page } = copy
    return { ...page, ticket: await mint(ctx, AUDIENCE.ticket, claims.m, claims, 60, until) }
  },
})

/** Keeps the picture a grid drew, while the page is still as it was drawn and still left to a grid. */
export const keepGrid = mutation({
  args: { ...card, version: v.number(), revision: v.number(), scheme, bytes: v.bytes() },
  handler: async (ctx, { displayKey, artifactId, ...picture }) => {
    const { display, artifact, left } = await onGrid(ctx, displayKey, artifactId)
    const kept = left !== null && (await keepPicture(ctx, artifact, picture, 'copy'))
    if (kept) log('picture.kept', { userId: artifact.userId, displayId: display._id, artifactId, version: picture.version, bytes: picture.bytes.byteLength })
    return { kept }
  },
})

// ---------- what a screen shows ----------

/**
 * The pictures of the person's pages, each with the scheme it was drawn in, the file that holds it,
 * and whether it is of the page as it is now (`current`): still at the version it was drawn of and
 * the revision of state it was given. With `older`, which a site sends where the backend names
 * `TAKES.stillsOlder`, a picture of a page published or changed since is given too, and a card
 * shows it until a newer one is drawn; but never one of a page that another conversation has
 * now, nor one an earlier It kept, which says neither who drew it nor whose the page was. Null for
 * a display that is locked, which shows no grid.
 */
export const index = query({
  args: { displayKey: v.string(), older: v.optional(v.boolean()) },
  handler: async (ctx, { displayKey, older }) => {
    const c = await requireBrowser(ctx)
    const display = await findDisplay(ctx, c, displayKey)
    if (!display || display.lockedTo) return null
    const all = await ctx.db
      .query('pictures')
      .withIndex('by_user', (q) => q.eq('userId', c.user._id))
      .collect()
    const out: { artifactId: Id<'artifacts'>; scheme: 'light' | 'dark'; file: Id<'pictureFiles'>; type: string; current: boolean }[] = []
    const kept = new Set(all.map((p) => `${p.artifactId}:${p.scheme}`))
    // Each page and its revision once, for its pictures in both schemes, and all of them asked for at
    // once: one after another, each reading waits for the one before it
    const pages = new Map(
      await Promise.all([...new Set(all.map((p) => p.artifactId))].map(async (id) => [id, await Promise.all([ctx.db.get(id), revisionNow(ctx, id)])] as const)),
    )
    for (const p of all) {
      const [artifact, revision] = pages.get(p.artifactId)!
      if (!artifact || artifact.userId !== c.user._id || artifact.currentVersion === undefined) continue
      const current = artifact.currentVersion === p.version && revision === p.revision
      if (!current && (older !== true || p.by === undefined || p.owner !== ownerOf(artifact))) continue
      out.push({ artifactId: p.artifactId, scheme: p.scheme, file: p.file, type: p.type, current })
      // The picture for both schemes is given as the one of the other too, so that no screen draws one of its own in its place
      const other = p.scheme === 'dark' ? 'light' : 'dark'
      if (p.both && !kept.has(`${p.artifactId}:${other}`)) out.push({ artifactId: p.artifactId, scheme: other, file: p.file, type: p.type, current })
    }
    return out
  },
})

/**
 * The pictures kept of one page, each as the scheme it was drawn in and the version and the revision
 * of state it is of. A display that has the page open asks this in the place of `index`, and sees by
 * itself whether one is of the page as it is now, since it is told of both already. So a change to a
 * page's state is no reason to run this again, as it is to run `index`, which reads of every page
 * there is: and until that was done, a display that asked for it was sent nothing of the change
 * itself either. Null for a display that is locked.
 */
export const ofPage = query({
  args: card,
  handler: async (ctx, { displayKey, artifactId }) => {
    const c = await requireBrowser(ctx)
    const display = await findDisplay(ctx, c, displayKey)
    if (!display || display.lockedTo) return null
    const all = await ctx.db
      .query('pictures')
      .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
      .take(4)
    const kept = all.filter((p) => p.userId === c.user._id)
    const out = kept.map(({ scheme, version, revision }) => ({ scheme, version, revision }))
    // The picture for both schemes is said as the one of the other too, as `index` gives it
    for (const { both, scheme, version, revision } of kept) {
      const other = scheme === 'dark' ? 'light' : 'dark'
      if (both && !kept.some((p) => p.scheme === other)) out.push({ scheme: other, version, revision })
    }
    return out
  },
})

/**
 * The pictures of a few pages, for their cards, each just as `index` gives it to a site that asks
 * for older ones too, and with the version it is of. The cards that come to within a few screens together ask this together.
 * `index` is worked out and sent whole again at every change to any page, and once more when that
 * page is drawn after it: this reads of the few pages, and only their cards are told anything. It
 * reads nothing of the display that asks, whose record changes while it is open, which would have
 * every card told again: a site whose display is locked asks nothing. What is told is that a page
 * has a picture, of the pages any paired browser is given, and a locked display is given no
 * picture itself (`files`).
 */
export const ofCards = query({
  args: { artifactIds: v.array(v.id('artifacts')) },
  handler: async (ctx, { artifactIds }) => {
    const c = await requireBrowser(ctx)
    if (artifactIds.length > PICTURE.cardsAtOnce) fail('invalid', `At most ${PICTURE.cardsAtOnce} cards are answered at once.`)
    const each = await Promise.all(
      artifactIds.map(async (artifactId) => {
        const artifact = await ctx.db.get(artifactId)
        if (!artifact || artifact.userId !== c.user._id || artifact.currentVersion === undefined) return []
        const revision = await revisionNow(ctx, artifactId)
        const all = await ctx.db
          .query('pictures')
          .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
          .take(4)
        const out: { artifactId: Id<'artifacts'>; scheme: 'light' | 'dark'; file: Id<'pictureFiles'>; type: string; current: boolean; version: number }[] = []
        for (const p of all) {
          const current = artifact.currentVersion === p.version && revision === p.revision
          if (!current && (p.by === undefined || p.owner !== ownerOf(artifact))) continue
          const other: 'light' | 'dark' = p.scheme === 'dark' ? 'light' : 'dark'
          const schemes = p.both && !all.some((k) => k.scheme === other) ? [p.scheme, other] : [p.scheme]
          for (const scheme of schemes) out.push({ artifactId, scheme, file: p.file, type: p.type, current, version: p.version })
        }
        return out
      }),
    )
    return each.flat()
  },
})

/** The files of the person's pictures that are asked for, a few at a time. One that is not theirs, or no longer kept, is left out. */
export const files = query({
  args: { displayKey: v.string(), files: v.array(v.id('pictureFiles')) },
  handler: async (ctx, { displayKey, files }) => {
    const c = await requireBrowser(ctx)
    if (files.length > PICTURE.filesAtOnce) fail('invalid', `At most ${PICTURE.filesAtOnce} pictures are given at once.`)
    const display = await displayByKey(ctx, c, displayKey)
    if (display.lockedTo) return []
    const out: { file: Id<'pictureFiles'>; bytes: ArrayBuffer }[] = []
    for (const id of files) {
      const f = await ctx.db.get(id)
      if (f && f.userId === c.user._id) out.push({ file: id, bytes: f.bytes })
    }
    return out
  },
})

/** Removes the pictures of a page that is going, or whose version was taken back. */
export async function forgetPictures(ctx: MutationCtx, artifactId: Id<'artifacts'>): Promise<void> {
  const kept = await ctx.db
    .query('pictures')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
    .take(4)
  for (const p of kept) {
    await ctx.db.delete(p.file)
    await ctx.db.delete(p._id)
  }
  const tried = await ctx.db
    .query('undrawn')
    .withIndex('by_artifact', (q) => q.eq('artifactId', artifactId))
    .unique()
  if (tried) await ctx.db.delete(tried._id)
}
