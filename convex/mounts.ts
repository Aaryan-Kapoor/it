// Showing a page on a display. Each showing is a mount, and is given exactly one ticket. The
// site puts the ticket in the address of the frame it shows the page in, and the content
// service trades it there for a path nobody can guess, under which that showing's files are
// served. A ticket works once, so the address it was in opens nothing a second time.
import { AUDIENCE, contentType } from '@it/protocol'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { action, internalMutation, type MutationCtx, mutation, type QueryCtx, query } from './_generated/server'
import { prefixOf } from './artifacts'
import { displayByKey, ownArtifact, requireBrowser, speaksFor } from './lib/authz'
import { askingUntil, overClashes } from './lib/clash'
import { counted } from './lib/counted'
import { fail } from './lib/errors'
import { rateLimit } from './lib/limits'
import { log } from './lib/log'
import { mint, warmKey } from './lib/signing'

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

/** How long the site has to ask for a showing's ticket. */
const TICKET_MS = 120_000
/** A page a display shows within this long of an agent asking that display for it is shown at the agent's asking. */
const ASKED_MS = 60_000

const making = { artifactId: v.id('artifacts'), displayKey: v.string(), picture: v.optional(v.boolean()), ahead: v.optional(v.boolean()) }

/**
 * Makes a showing of a page on the display that asks. `picture`: it is a card's live preview on
 * the grid, and not the page opened. `ahead`: it is made while the person's pointer rests on the
 * page's card, before they have opened it, so that the page is shown the moment they do. Neither
 * is counted as a page shown, and each is held to a limit of its own on the display it is for,
 * so that neither stands in the way of a page being opened. A showing made ahead is counted as
 * shown once it is opened (`opened`), and one that never is goes with the daily cleanup.
 */
async function makeMount(
  ctx: MutationCtx,
  { artifactId, displayKey, picture, ahead }: { artifactId: Id<'artifacts'>; displayKey: string; picture?: boolean; ahead?: boolean },
) {
  const c = await requireBrowser(ctx)
  const { user } = c
  // Opening a page is counted against the person, as it always was. A preview, and a showing
  // made ahead, are counted against the display they are on, under limits of their own, so that
  // one screen's grid stands in the way of neither another screen's nor of any page being opened
  if (!picture && !ahead) await rateLimit(ctx, 'mount', user._id)
  const shownOn = picture || ahead ? await displayByKey(ctx, c, displayKey) : null
  if (shownOn) await rateLimit(ctx, picture ? 'picture' : 'ahead', shownOn._id)
  const artifact = await ownArtifact(ctx, user._id, artifactId)
  if (artifact.currentVersion === undefined) fail('not_found', 'That page has nothing published yet.')
  const display = shownOn ?? (await displayByKey(ctx, c, displayKey))
  // A display locked to a page shows that page and no other, whatever site asks. Nor does it
  // show a grid, and so it is given no preview of any page, the one it is locked to included
  if (display.lockedTo && (picture || display.lockedTo.artifactId !== artifactId)) {
    log('mount.refused', { userId: user._id, displayId: display._id, reason: picture ? 'locked_preview' : 'locked' }, 'warn')
    fail('forbidden', picture ? 'A display locked to a page shows no previews.' : 'This display is locked to another page.', { locked: true })
  }
  // An id nobody has used before, for every showing, always
  const mountId = hex(crypto.getRandomValues(new Uint8Array(16)))
  await ctx.db.insert('mounts', {
    userId: user._id,
    displayId: display._id,
    artifactId,
    version: artifact.currentVersion,
    mountId,
    createdAt: Date.now(),
    ticketGiven: false,
    epoch: display.epoch,
    ...(picture ? { picture: true as const } : {}),
    ...(ahead && !picture ? { ahead: true as const } : {}),
  })
  // Counted: that a page was shown, on what kind of screen, and whether an agent had just asked
  // this display for it or the person opened it. A card's preview on the grid is no page shown,
  // and a showing made ahead is counted when it is opened
  if (!picture && !ahead) await countShown(ctx, display, artifactId)
  return { mountId, version: artifact.currentVersion }
}

const countShown = async (ctx: MutationCtx, display: Doc<'displays'>, artifactId: Id<'artifacts'>) => {
  const asked = display.showing?.artifactId === artifactId && Date.now() - display.showing.at < ASKED_MS
  await counted(ctx, 'page.shown', { screen: display.screen ?? 'computer', by: asked ? 'agent' : 'person' })
}

export const create = mutation({
  args: making,
  handler: (ctx, args) => makeMount(ctx, args),
})
export const _create = internalMutation({ args: making, handler: (ctx, args) => makeMount(ctx, args) })

/**
 * A showing and its ticket in one asking, which spares the site a round trip on every page it
 * opens. Each is made and given under exactly the rules `create` and `ticket` hold them to.
 */
export const show = action({
  args: making,
  handler: async (ctx, args): Promise<{ mountId: string; version: number; ticket: string }> => {
    const until = askingUntil()
    // The showing is made and its ticket taken in one transaction, while the key it is signed with is read
    const [made] = await Promise.all([overClashes(() => ctx.runMutation(internal.mounts._createAndTake, args), { until }), warmKey(ctx, until)])
    return { mountId: made.mountId, version: made.version, ticket: await mint(ctx, AUDIENCE.ticket, made.mountId, made.claims, 60, until) }
  },
})
export const _createAndTake = internalMutation({
  args: making,
  handler: async (ctx, args) => {
    const made = await makeMount(ctx, args)
    return { ...made, claims: await takeMount(ctx, made.mountId) }
  },
})

/** A showing made ahead has been opened: it is counted as a page shown, once. */
export const opened = mutation({
  args: { mountId: v.string() },
  handler: async (ctx, { mountId }) => {
    const c = await requireBrowser(ctx)
    const m = await ctx.db
      .query('mounts')
      .withIndex('by_mount', (q) => q.eq('mountId', mountId))
      .unique()
    if (!m || m.userId !== c.user._id || m.ahead !== true) return
    const display = await ctx.db.get(m.displayId)
    if (!display || !speaksFor(c, display)) return
    await ctx.db.patch(m._id, { ahead: undefined })
    await countShown(ctx, display, m.artifactId)
  },
})

export const _take = internalMutation({
  args: { mountId: v.string() },
  handler: (ctx, { mountId }) => takeMount(ctx, mountId),
})

/** Gives the ticket of a showing, once, to the browser it was made for, under every rule a ticket is given under. */
async function takeMount(ctx: MutationCtx, mountId: string) {
  {
    const c = await requireBrowser(ctx)
    const { user } = c
    const m = await ctx.db
      .query('mounts')
      .withIndex('by_mount', (q) => q.eq('mountId', mountId))
      .unique()
    // One ticket per mount, only for the person it was made for, and only while it is fresh
    if (!m || m.userId !== user._id || m.ticketGiven || Date.now() - m.createdAt > TICKET_MS) {
      // The site asks once, at once. A second asking, a late one, or one for a showing that is not
      // this person's is something else asking
      log(
        'ticket.not_given',
        { userId: user._id, reason: !m ? 'no_such_showing' : m.userId !== user._id ? 'not_theirs' : m.ticketGiven ? 'already_given' : 'too_late' },
        'warn',
      )
      fail('conflict', 'No ticket is available for that.')
    }
    const display = await ctx.db.get(m.displayId)
    if (!display) fail('conflict', 'That display is not registered.')
    // A screen is given the ticket only of a showing on itself
    if (!speaksFor(c, display)) {
      log('ticket.not_given', { userId: user._id, displayId: display._id, reason: 'another_display' }, 'warn')
      fail('conflict', 'No ticket is available for that.')
    }
    // The display was signed out after this mount was made: what was asked for before the
    // sign-out gets nothing after it
    if (m.epoch !== display.epoch) {
      log('ticket.not_given', { userId: user._id, displayId: display._id, reason: 'signed_out_since' }, 'warn')
      fail('conflict', 'No ticket is available for that.')
    }
    // Locked since this mount was made, to another page, or made as a preview, which a locked
    // display shows none of: what was asked for before the lock gets nothing after it
    if (display.lockedTo && (m.picture === true || display.lockedTo.artifactId !== m.artifactId)) {
      log('ticket.not_given', { userId: user._id, displayId: display._id, reason: 'locked' }, 'warn')
      fail('conflict', 'No ticket is available for that.')
    }
    const artifact = await ctx.db.get(m.artifactId)
    if (!artifact) fail('conflict', 'That page is gone.')
    await ctx.db.patch(m._id, { ticketGiven: true })
    return {
      m: mountId,
      a: m.artifactId as string,
      s: artifact.slug,
      v: String(m.version),
      u: user._id as string,
      d: display._id as string,
      e: display.epoch,
      p: prefixOf(user._id, m.artifactId, m.version),
    }
  }
}

/** Who published a version, as far as it matters to a document of the version before it: another's publish is never made to it. */
const publisherOf = (by: Doc<'versions'>['by']): string => (by ? JSON.stringify([by.machineId, by.session ?? null, by.agent ?? null]) : '')
/**
 * Whether a version is not known to come from whoever published another: a publish that takes the
 * page over, or comes from another conversation, another agent, another machine or the tour. A
 * page of the tour's and a page of an agent's own are never one another's either.
 */
const apart = (before: Doc<'versions'> | null, after: Doc<'versions'> | null): boolean =>
  !before ||
  !after ||
  after.by?.take === true ||
  publisherOf(before.by) !== publisherOf(after.by) ||
  (before.tour?.identity ?? null) !== (after.tour?.identity ?? null)
const versionOf = (ctx: QueryCtx, artifactId: Id<'artifacts'>, n: number) =>
  ctx.db
    .query('versions')
    .withIndex('by_artifact_n', (q) => q.eq('artifactId', artifactId).eq('n', n))
    .unique()
const mountOf = (ctx: QueryCtx, mountId: string) =>
  ctx.db
    .query('mounts')
    .withIndex('by_mount', (q) => q.eq('mountId', mountId))
    .unique()

/**
 * Says how a showing that is open is to come to the page's newest version: by the document in it
 * being given that version's styles where it stands, for which it answers with what the content
 * service is asked (`ask`) and which of the page's files differ; or afresh (`fresh`), in a
 * document of its own, with a word for why.
 *
 * A document stays only where the version after the one it shows differs from it in stylesheets
 * and in at most one document, by the checksums each file was published with, and comes from
 * whoever published the one shown. That document is named to the content service (`h`), which
 * moves the showing on only where the two versions of it are the same but for the words of their
 * `<style>` elements. A version that adds or removes a file, changes a script, a picture or
 * anything else a script could be reading, or changes nothing at all, is shown afresh:
 * publishing a page again as it is loads it again everywhere. So is one more than a version on
 * from the one shown, and one that puts an earlier version back.
 *
 * The showing stays the one it was, held to the same person, display and sign-out number as when
 * its ticket was given: what is checked of it is what `_take` checks, of a showing whose ticket
 * has been given already. Nothing is written here.
 */
export const _advance = internalMutation({
  args: { mountId: v.string() },
  handler: async (
    ctx,
    { mountId },
  ): Promise<
    | { fresh: string }
    | {
        from: number
        version: number
        changed: string[]
        ask: { mount: string; userId: string; displayId: string; epoch: number; from: string; prefix: string; h?: string }
      }
  > => {
    const c = await requireBrowser(ctx)
    const { user } = c
    await rateLimit(ctx, 'advance', user._id)
    const m = await mountOf(ctx, mountId)
    // Answered and not thrown, so that asking is counted against how often it may be asked, and
    // with the same words whatever the reason, which is written down here alone
    const refused = (reason: string) => {
      log('advance.refused', { userId: user._id, reason })
      return { fresh: 'this showing cannot be moved on' }
    }
    if (!m || m.userId !== user._id) return refused(!m ? 'no_such_showing' : 'not_theirs')
    if (!m.ticketGiven || m.picture === true) return refused(m.picture === true ? 'picture' : 'not_opened')
    const display = await ctx.db.get(m.displayId)
    if (!display || !speaksFor(c, display)) return refused('another_display')
    if (m.epoch !== display.epoch) return refused('signed_out_since')
    if (display.lockedTo && display.lockedTo.artifactId !== m.artifactId) return refused('locked')
    const artifact = await ctx.db.get(m.artifactId)
    if (!artifact || artifact.currentVersion === undefined) return refused('page_gone')
    const [from, to] = [m.version, artifact.currentVersion]
    if (to === from) return refused('newest_already')
    const [before, after] = [await versionOf(ctx, m.artifactId, from), await versionOf(ctx, m.artifactId, to)]
    const fresh = (why: string) => {
      log('mount.fresh', { userId: user._id, displayId: display._id, from, to, why })
      return { fresh: why }
    }
    // A version that is no longer listed cannot be compared with
    if (!before || !after) return fresh('the version shown is no longer kept')
    if (apart(before, after)) return fresh('it was published by another')
    if (to < from) return fresh('an earlier version was put back')
    // Each version is compared with the one before it and no other: a version in between may have been one that is shown afresh
    if (to !== from + 1) return fresh('it was published more than once since')
    const was = new Map(before.files.map((f) => [f.path, f.sha256]))
    const now = new Set(after.files.map((f) => f.path))
    const changed = after.files.filter((f) => was.get(f.path) !== f.sha256).map((f) => f.path)
    if (changed.length === 0 && before.files.length === after.files.length) return fresh('it was published again as it is')
    const documents = changed.filter((path) => contentType(path).startsWith('text/html'))
    const styles = changed.every((path) => was.has(path) && (documents.includes(path) || /\.css$/i.test(path)))
    if (!styles || before.files.some((f) => !now.has(f.path)) || documents.length > 1) return fresh('more than the page’s styles changed')
    log('mount.advance', { userId: user._id, displayId: display._id, from, to, files: changed.length })
    return {
      from,
      version: to,
      changed,
      ask: {
        mount: mountId,
        userId: user._id as string,
        displayId: display._id as string,
        epoch: display.epoch,
        // The version the showing is moved on from, which the content service holds it to, and the one it is moved on to
        from: prefixOf(user._id, m.artifactId, from),
        prefix: prefixOf(user._id, m.artifactId, to),
        // The one document that differs, which the content service compares with the version of it before
        ...(documents[0] === undefined ? {} : { h: documents[0] }),
      },
    }
  },
})

/** Notes that the content service has moved a showing on, so that the showing is of that version here too. */
export const _advanced = internalMutation({
  args: { mountId: v.string(), from: v.number(), version: v.number() },
  handler: async (ctx, { mountId, from, version }) => {
    const m = await mountOf(ctx, mountId)
    if (!m || m.version !== from) return null
    await ctx.db.patch(m._id, { version })
    log('mount.advanced', { userId: m.userId, displayId: m.displayId, from, to: version })
    return null
  },
})

/**
 * Moves an open showing on to the page's newest version where its document can stay, and answers
 * with that version, the files that differ, and the styles the document is to take (each as the
 * words a `<style>` element had and the words it has now); or answers `fresh`, with why the
 * version is to be shown in a document of its own.
 *
 * It is decided here and by the content service, which this asks, and never by the page: the
 * page is told the outcome and holds nothing that moves a showing. By the time this answers
 * with a version, the showing is of that version, whatever the page then does with the styles.
 * Where the content service cannot be asked, the answer is `fresh`.
 */
export const advance = action({
  args: { mountId: v.string() },
  handler: async (ctx, { mountId }): Promise<{ fresh: string } | { version: number; changed: string[]; styles: [string, string][] }> => {
    const moved = await overClashes(() => ctx.runMutation(internal.mounts._advance, { mountId }))
    if ('fresh' in moved) return moved
    const said = await ctx.runAction(internal.content.advance, moved.ask)
    if (!said.moved) return { fresh: said.why }
    await overClashes(() => ctx.runMutation(internal.mounts._advanced, { mountId, from: moved.from, version: moved.version }))
    return { version: moved.version, changed: moved.changed, styles: said.styles }
  },
})

/**
 * Whether what a person typed into one showing's document may be handed to another's: the two
 * are this caller's showings of one page on one display, and the version in the second is the
 * first's own, or comes from whoever published the first's. What was typed into one agent's
 * page is never handed to a page another published in its place.
 */
export const handsOn = query({
  args: { from: v.string(), to: v.string() },
  handler: async (ctx, args): Promise<boolean> => {
    const c = await requireBrowser(ctx)
    const [from, to] = [await mountOf(ctx, args.from), await mountOf(ctx, args.to)]
    if (!from || !to || from.userId !== c.user._id || to.userId !== c.user._id) return false
    if (from.displayId !== to.displayId || from.artifactId !== to.artifactId || from.epoch !== to.epoch) return false
    if (from.picture === true || to.picture === true || !from.ticketGiven) return false
    const display = await ctx.db.get(from.displayId)
    if (!display || !speaksFor(c, display) || display.epoch !== from.epoch) return false
    if (from.version === to.version) return true
    return !apart(await versionOf(ctx, from.artifactId, from.version), await versionOf(ctx, to.artifactId, to.version))
  },
})

/** The one ticket for a mount. The site puts it in the address of the frame it shows the page in. */
export const ticket = action({
  args: { mountId: v.string() },
  handler: async (ctx, { mountId }): Promise<{ ticket: string }> => {
    const until = askingUntil()
    const claims = await overClashes(() => ctx.runMutation(internal.mounts._take, { mountId }), { until })
    return { ticket: await mint(ctx, AUDIENCE.ticket, mountId, claims, 60, until) }
  },
})
