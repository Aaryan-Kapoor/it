// An agent looking at a display, and moving what it shows: `it look` and `it view`.
//
// The agent's machine asks one display (`ask`), the site on that display hears of it (`mine`),
// does it, and says what came of it (`answer`), and the command that asked reads that
// (`answered`). Nothing here changes a page, its state or whose it is. A display is chosen, and
// refused, exactly as it is for `it open` (`lib/aim.ts`): one the person closed to agents is never
// asked, and one locked to a page is never asked for another, nor to leave it.
import { parseJson, SCROLLS, VIEW, VIEW_DOES } from '@it/protocol'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, mutation, query } from './_generated/server'
import { aim, nameOf, openNow, seenOf, targetOf } from './lib/aim'
import { artifactBySlug, displayByKey, findDisplay, requireBrowser, requireMachine } from './lib/authz'
import { fail } from './lib/errors'
import { rateLimit } from './lib/limits'
import { log } from './lib/log'
import { workspaceOfPage } from './lib/workspace'

const box = v.object({ x: v.number(), y: v.number(), width: v.number(), height: v.number() })
/** The furthest a place in a page may be said to be, in CSS pixels. */
const FAR = 1_000_000

/**
 * Asks one display to do something with what it shows. Where a page is named and the display does
 * not show it, the display is asked to show it first, as `it open` asks, and the page stays with
 * the conversation that has it. A display that does not have the site open in front of someone is
 * refused at once (`not_open`), since nothing there would answer.
 */
export const ask = mutation({
  args: {
    display: v.optional(v.string()),
    displayId: v.optional(v.string()),
    slug: v.optional(v.string()),
    does: v.union(...VIEW_DOES.map((d) => v.literal(d))),
    /** A thing on the page: the name a person would give it, a `ref` from a look, or a CSS selector. */
    target: v.optional(v.string()),
    area: v.optional(box),
    to: v.optional(v.union(...SCROLLS.map((s) => v.literal(s)))),
    by: v.optional(v.number()),
  },
  handler: async (ctx, { display, displayId, slug, does, target, area, to, by }) => {
    const { user, machine } = await requireMachine(ctx)
    if (target !== undefined && (!target.trim() || target.length > VIEW.target)) fail('invalid', `What to look for is 1 to ${VIEW.target} characters.`)
    if (by !== undefined && !(by > 0 && by <= VIEW.maxScale)) fail('invalid', `How far is a number above 0, and ${VIEW.maxScale} at most.`)
    if (area && !(Object.values(area).every((n) => Number.isFinite(n) && Math.abs(n) <= FAR) && area.width > 0 && area.height > 0))
      fail('invalid', 'An area is x, y, width and height in pixels, with a width and a height above 0.')
    await rateLimit(ctx, 'control', user._id)
    const page = slug === undefined ? null : ((await artifactBySlug(ctx, user._id, slug)) ?? fail('not_found', 'No such page.'))
    if (page && page.currentVersion === undefined) fail('not_found', 'That page has nothing published yet.')
    const aimed = await aim(ctx, user._id, targetOf({ display, displayId }), page ? { page: page._id } : {})
    const [d, another] = aimed.to
    if (another) fail('conflict', 'More than one display has that name. Name one by its id.', { sharedName: true })
    if (!d) {
      fail('forbidden', 'No display can be asked now.', { notSent: display || displayId ? (aimed.notShown[0]?.reason ?? 'not_paired') : 'nowhere' })
    }
    const now = Date.now()
    if (!openNow(d, await seenOf(ctx, d), now)) fail('unavailable', 'It is not open in front of anyone on that display.', { notSent: 'not_open' })
    if (does === 'home' && d.lockedTo) fail('conflict', 'That display is locked to a page, and only the person unlocks it.', { notSent: 'locked' })
    const last = await ctx.db
      .query('controls')
      .withIndex('by_display', (q) => q.eq('displayId', d._id))
      .order('desc')
      .first()
    // As with a showing, the time is what a display tells a new asking by, and it never goes back
    const at = Math.max(now, (last?.at ?? 0) + 1)
    if (page && d.showing?.artifactId !== page._id)
      await ctx.db.patch(d._id, { showing: { artifactId: page._id, at: Math.max(now, (d.showing?.at ?? 0) + 1) } })
    const id = await ctx.db.insert('controls', {
      userId: user._id,
      displayId: d._id,
      machineId: machine._id,
      ask: JSON.stringify({ does, target: target?.trim(), area, to, by }),
      artifactId: page?._id,
      at,
    })
    await ctx.scheduler.runAfter(VIEW.keepMs, internal.control._drop, { id })
    log('display.asked', { userId: user._id, displayId: d._id, machineId: machine._id, does })
    return { control: id, display: nameOf(d), displayId: d._id }
  },
})

/** The newest thing this display was asked to do, for its own site: every tab of it hears, and the ones in front of the person do it. */
export const mine = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const d = await findDisplay(ctx, await requireBrowser(ctx), key)
    if (!d || d.agentsOff) return null
    const c = await ctx.db
      .query('controls')
      .withIndex('by_display', (q) => q.eq('displayId', d._id))
      .order('desc')
      .first()
    if (!c) return null
    const page = c.artifactId ? await ctx.db.get(c.artifactId) : null
    return {
      id: c._id,
      at: c.at,
      ask: c.ask,
      page: page ? { id: page._id, slug: page.slug, workspace: await workspaceOfPage(ctx, page) } : null,
      done: c.answeredAt !== undefined,
    }
  },
})

/**
 * The display says what came of what it was asked. Only the first of its tabs to say so is
 * taken, and only from the display that was asked. What it says is the browser's word and the
 * page's, and is told to the machine that asked and to nobody else.
 */
export const answer = mutation({
  args: {
    key: v.string(),
    control: v.id('controls'),
    ok: v.boolean(),
    answer: v.string(),
    shows: v.optional(v.id('artifacts')),
    expectedSession: v.string(),
  },
  handler: async (ctx, a) => {
    const c = await requireBrowser(ctx, a.expectedSession)
    const d = await displayByKey(ctx, c, a.key)
    if (d.sessionId !== c.session._id) fail('not_found', 'This display is not registered.')
    await rateLimit(ctx, 'controlAnswer', d._id)
    if (a.answer.length > VIEW.answer || parseJson(a.answer) === undefined) fail('invalid', 'That is not what a display answers.')
    const asked = await ctx.db.get(a.control)
    if (!asked || asked.displayId !== d._id || asked.answeredAt !== undefined) return false
    const shows = a.shows ? await ctx.db.get(a.shows) : null
    await ctx.db.patch(asked._id, {
      answeredAt: Date.now(),
      ok: a.ok,
      answer: a.answer,
      ...(shows && shows.userId === c.user._id ? { shows: shows._id } : {}),
    })
    return true
  },
})

/** What became of an asking, for the machine that asked it: nothing yet (`done` false), what the display answered, or that another asking took its place. */
export const answered = query({
  args: { control: v.id('controls') },
  handler: async (ctx, { control }) => {
    const { machine } = await requireMachine(ctx)
    const c = await ctx.db.get(control)
    if (!c || c.machineId !== machine._id) return { done: true as const, gone: true as const }
    if (c.answeredAt === undefined) {
      const newest = await ctx.db
        .query('controls')
        .withIndex('by_display', (q) => q.eq('displayId', c.displayId))
        .order('desc')
        .first()
      return newest && newest._id !== c._id ? { done: true as const, gone: true as const } : { done: false as const }
    }
    const page = c.shows ? await ctx.db.get(c.shows) : null
    return { done: true as const, ok: c.ok === true, answer: c.answer ?? '{}', page: page ? { id: page.slug, title: page.title } : null }
  },
})

/** An asking and its answer go two minutes after it was asked. */
export const _drop = internalMutation({
  args: { id: v.id('controls') },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id)
    return null
  },
})
