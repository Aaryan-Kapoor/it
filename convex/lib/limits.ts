// Rate limits and quotas. A limit is a token bucket kept in a table, taken inside the same
// transaction as the work it guards, so two requests cannot both spend the last token.
import { LIMITS } from '@it/protocol'
import { ConvexError } from 'convex/values'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { fail } from './errors'
import { log } from './log'

/** perMinute: how fast the bucket refills. burst: how much it holds. */
const RULES = {
  // What a person does on pages. One page gets less than all the person's pages together, so a
  // page that misbehaves cannot use up what every other page needs. What a page takes at once is
  // as many as a person makes in half a minute of quick play on a game or a pad, and the browser
  // keeps what comes faster and sends it as this allows. What is taken over time stays low, since
  // each click goes into the agent's conversation and a page that sends by itself is held to it.
  submitActionPage: { perMinute: 60, burst: 120 },
  submitAction: { perMinute: 120, burst: 240 },
  /** In kilobytes of click data, so that the largest clicks cannot be sent at the fastest rate. */
  actionKilobytes: { perMinute: 512, burst: 4096 },
  /** Clicks whose files are taken, by page, and the kilobytes of those files, by person: they are kept on the disk, and the largest are sent the least often. */
  attachPage: { perMinute: 60, burst: 30 },
  /** Asking after a click's files at all, by person: each asking may have the content service read them back whole. */
  attachAsk: { perMinute: 240, burst: 120 },
  /** Two of the largest actions' files at once, and then one a minute. */
  fileKilobytes: { perMinute: LIMITS.actionFilesBytes / 1024, burst: (2 * LIMITS.actionFilesBytes) / 1024 },
  /**
   * Writes a page makes to what it keeps for itself (It.store). The script in a page sends what
   * was set within a moment as one write, and one write at a time, no oftener than twenty times a
   * second from one display: so a page drawn on from three displays at once stays within its
   * own allowance. A write costs what it changes and no more, which the kilobytes below count.
   */
  storeSetPage: { perMinute: 3600, burst: 600 },
  storeSet: { perMinute: 7200, burst: 1200 },
  mount: { perMinute: 120, burst: 60 },
  /**
   * Open showings asked how they are to come to a page's newest version, each screen once for each
   * publish. Counted apart from `mount`, so that a page published many times over never uses up
   * what opening a page needs.
   */
  advance: { perMinute: 240, burst: 120 },
  /**
   * Cards' live previews on the grid, each a showing too, kept by display and not by person: one
   * screen's grid, opened again and again, then never uses up what another screen's grid needs,
   * nor what opening a page needs, which counts under `mount`.
   */
  picture: { perMinute: 240, burst: 120 },
  /**
   * Still copies of pages drawn for their cards (pictures.ts), by display: its asking for a copy
   * and its keeping of the picture each count. A display draws a page no oftener than
   * `PICTURE.everyMs`, so this is reached only by one that asks for more than the site does.
   */
  still: { perMinute: 20, burst: 12 },
  /** The same for the cards on a display's grid, which are drawn one after another. */
  gridStill: { perMinute: 60, burst: 12 },
  publish: { perMinute: 60, burst: 30 },
  finish: { perMinute: 60, burst: 30 },
  patchState: { perMinute: 600, burst: 200 },
  /**
   * In kilobytes of what an agent's write puts in the state: its whole part, which is stored
   * again and sent whole to every display showing the page, and any value of the page's it
   * changes. One page gets less than all of them together.
   */
  stateKilobytesPage: { perMinute: 2048, burst: 8192 },
  stateKilobytes: { perMinute: 4096, burst: 16384 },
  /** In kilobytes of the values a page's write changes, which are all that is stored and sent of it. Kept apart, so that a page can use up only its own. */
  storeKilobytesPage: { perMinute: 2048, burst: 8192 },
  storeKilobytes: { perMinute: 4096, burst: 16384 },
  /** Notifications an agent sends the person, with `it notify` or by calling for them with `it attention`, by person: one allowance for all of their pages and agents. */
  notify: { perMinute: 30, burst: 15 },
  show: { perMinute: 60, burst: 30 },
  registerDisplay: { perMinute: 10, burst: 10 },
  // What each tab of a display says of itself, counted by display
  reportDisplay: { perMinute: 120, burst: 60 },
  /** A display saying one of the site's own controls was used, for the counts of how It is used, by display: the site says each word once in ten minutes at most. */
  siteUsed: { perMinute: 6, burst: 20 },
  // Asking for the network to be turned on or off, from the site
  network: { perMinute: 10, burst: 10 },
  enroll: { perMinute: 5, burst: 5 },
  /** Asking for a code to pair a browser, or enrol a machine, with. */
  invite: { perMinute: 10, burst: 10 },
  /** A browser asking for a token for its session. */
  sessionToken: { perMinute: 60, burst: 30 },
  machineToken: { perMinute: 30, burst: 20 },
  export: { perMinute: 2, burst: 2 },
  pushKey: { perMinute: 10, burst: 10 },
  signOut: { perMinute: 20, burst: 10 },
  /** Fetching the token a display keeps for signing out later. Apart from signing out itself, so that one never uses up the other. */
  signOutToken: { perMinute: 30, burst: 30 },
  remove: { perMinute: 120, burst: 60 },
  // A page changing hands because a conversation showed it: as often as pages are shown
  take: { perMinute: 120, burst: 60 },
  // A machine saying that a turn of a conversation began or ended: twice for each turn of each of the forty conversations it listens for, under up to three ids each
  turn: { perMinute: 480, burst: 240 },
  /** Starting an agent from the site, by person: each start runs an agent app on a machine. */
  start: { perMinute: 6, burst: 10 },
  /** Stopping, naming, pinning and archiving workspaces, by person. */
  workspaceEdit: { perMinute: 60, burst: 30 },
  /** A conversation binding a workspace, by machine: only a binding that changes anything counts, so an agent's every command saying it again costs nothing. */
  bind: { perMinute: 60, burst: 30 },
  /** An agent's words, its line of what it is doing and the name it gives, by workspace. */
  workspaceSay: { perMinute: 120, burst: 60 },
  /** An agent calling for the person with `it attention`, or taking the call back, by the page it is for: each one calls the person. */
  attentionCall: { perMinute: 20, burst: 10 },
  /** Showings of the small page of a call, by display, apart from opening a page and from the grid's previews. */
  attentionShow: { perMinute: 120, burst: 60 },
  /** The person answering a call, by person: what its small page sends is counted as a page's action as well. */
  attentionAnswer: { perMinute: 60, burst: 30 },
  /** A connector saying that a start's run began or ended, by machine. */
  workspaceRun: { perMinute: 120, burst: 60 },
  /** A connector's report of its machine's folders, by machine. */
  folders: { perMinute: 12, burst: 6 },
  /** A connector's report of the models and the efforts its machine offers for a start, by machine. */
  startModels: { perMinute: 12, burst: 6 },
} as const
export type Rule = keyof typeof RULES

/**
 * The limits that everything a person has open, and all their agents, count against at once. The
 * backend program begins a function again when a record it read has been written meanwhile, and
 * gives up on it when that keeps happening. Were such a count one record, a page that saves
 * without a pause would keep every other page of the person's from saving, since each save of the
 * one is written while the other's still runs. So these are kept in parts, each its share of the
 * whole. A call takes from one of them, chosen by chance, and seldom from the same as another at
 * the same moment. Only where that one runs low are all of them looked at, and evened out: what
 * may be taken in all is what one record would allow.
 */
const IN_PARTS: ReadonlySet<Rule> = new Set<Rule>(['submitAction', 'actionKilobytes', 'storeSet', 'storeKilobytes', 'patchState', 'stateKilobytes'])
const PARTS = 16

/** How far ahead of now a count's last time must be for it to have been written before the clock was set back: more than callers at once ever are apart. */
const SET_BACK_MS = 60_000

/** One count, or one part of one, as it stands now: what may be taken from it, and as of when. */
async function standing(ctx: MutationCtx, key: string, now: number, { perMinute, burst }: { perMinute: number; burst: number }) {
  const row = await ctx.db
    .query('rateLimits')
    .withIndex('by_key', (q) => q.eq('key', key))
    .unique()
  // A count that was last written at a time well ahead of now was written before this
  // machine's clock was set back. It is begun afresh: counted as it stands, the time that is
  // "yet to pass" would be taken off it, and everything refused for as long as the clock went
  // back. A few moments ahead is no clock set back: of many callers at once, one that began a
  // little earlier may come after one that began later, and for it no time has passed, which
  // gives it nothing and takes nothing away. (Begun afresh for that, the limit let everything
  // through that came out of order.)
  const ahead = row ? row.updatedAt - now : 0
  const tokens = !row || ahead > SET_BACK_MS ? burst : Math.min(burst, row.tokens + (Math.max(0, -ahead) / 60_000) * perMinute)
  // Counted from the later of the two times, so that what came out of order is not given the same moments twice.
  const counted = row && ahead > 0 && ahead <= SET_BACK_MS ? row.updatedAt : now
  // Older versions restarted the count but kept the warning's old time, leaving it beyond the
  // count's timestamp. Save its new time even when this call leaves enough tokens to write no warning.
  const warningAhead = (row?.saidAt ?? now) - now
  const saidAt = warningAhead > 0 && (ahead > SET_BACK_MS || warningAhead > ahead) ? now : row?.saidAt
  return { key, id: row?._id, tokens, counted, saidAt }
}

export async function rateLimit(ctx: MutationCtx, rule: Rule, who: string, cost = 1): Promise<void> {
  const parts = IN_PARTS.has(rule) ? PARTS : 1
  const { perMinute, burst } = RULES[rule]
  const now = Date.now()
  const part = (n: number) => standing(ctx, n === 0 ? `${rule}:${who}` : `${rule}:${who}:${n}`, now, { perMinute: perMinute / parts, burst: burst / parts })
  let taken = [await part(Math.floor(Math.random() * parts))]
  if (parts > 1 && taken[0]!.tokens < 2 * cost) taken = await Promise.all(Array.from({ length: parts }, (_, n) => part(n)))
  const tokens = taken.reduce((sum, one) => sum + one.tokens, 0)
  if (tokens < cost) {
    // Not written down here: a caller past a limit can ask as often as it likes, and each
    // refusal would be a line. It is written down below, when the limit is reached.
    const counted = Math.max(...taken.map((one) => one.counted))
    fail('rate_limited', 'Too many requests. Try again in a moment.', { retryAfterMs: Math.ceil(counted - now + ((cost - tokens) / perMinute) * 60_000) })
  }
  // The call that leaves too little for another like it is the one that is written down: the
  // next will be refused. Once a minute at most for each limit and each caller, however hard
  // it is pressed, which is why the time of saying so is kept with the count. And only if this
  // call is itself kept: one that goes on to fail gives back what it took, and would say the
  // same again the next time, so the line is left with the scheduler, which a failed call's
  // requests never reach.
  const left = tokens - cost
  const said = taken.flatMap((one) => one.saidAt ?? [])
  const say = left < cost && now - Math.max(0, ...said) >= 60_000
  let limit: Id<'rateLimits'> | undefined
  for (const { key, id, counted, saidAt } of taken) {
    const count = { who, tokens: left / taken.length, updatedAt: counted, saidAt: say ? now : saidAt }
    if (id) await ctx.db.patch(id, count)
    const written = id ?? (await ctx.db.insert('rateLimits', { key, ...count }))
    limit ??= written
  }
  // The line is asked for by the count's own record, which says whose it is: the backend
  // program keeps what a job was started with for days after it has run, and nobody is named there
  if (say) await ctx.scheduler.runAfter(0, internal.logs.limitReached, { limit: limit! })
}

/**
 * Takes from a limit as `rateLimit` does, and says whether there was enough, for what is passed
 * over rather than refused where there is not: nothing is then taken, and nothing else is undone.
 */
export async function within(ctx: MutationCtx, rule: Rule, who: string, cost = 1): Promise<boolean> {
  try {
    await rateLimit(ctx, rule, who, cost)
    return true
  } catch (err) {
    if (err instanceof ConvexError && (err.data as { code?: unknown } | null)?.code === 'rate_limited') return false
    throw err
  }
}

/**
 * Removes what was counted against one person, browser, machine or page, under every limit.
 * When its record is erased, so is what was kept under its id here: left alone it would stay
 * until the hourly cleaning found it idle.
 */
export async function forgetCounts(ctx: MutationCtx, who: string): Promise<void> {
  const rows = await ctx.db
    .query('rateLimits')
    .withIndex('by_who', (q) => q.eq('who', who))
    .take(500)
  for (const row of rows) await ctx.db.delete(row._id)
}

/**
 * Whether something that anyone at all can cause, as often as they like, is to be written down
 * this time: once a minute for each such thing, however often it happens. Nothing is counted
 * and nobody is refused, so that it can never stand in the way of whoever is in the right.
 */
export async function saidSeldom(ctx: MutationCtx, what: string): Promise<boolean> {
  const key = `said:${what}`
  const now = Date.now()
  const row = await ctx.db
    .query('rateLimits')
    .withIndex('by_key', (q) => q.eq('key', key))
    .unique()
  if (row && now - (row.saidAt ?? 0) < 60_000) return false
  if (row) await ctx.db.patch(row._id, { updatedAt: now, saidAt: now })
  else await ctx.db.insert('rateLimits', { key, tokens: 0, updatedAt: now, saidAt: now })
  return true
}

/** Refuses when the person already has as many of something as there may be, with what to do about it where that is said. */
export function quota(have: number, max: number, what: string, who?: string, todo?: string): void {
  if (have >= max) log('quota.reached', { what, who, have, max }, 'warn')
  if (have >= max) fail('limit', `It has ${max} ${what}, the most it keeps.${todo ? ` ${todo}` : ''}`)
}
