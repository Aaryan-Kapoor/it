// What the grid of pages is made of, apart from how it is drawn: one card for every workspace and
// for every page that is not a workspace's face, how each card stands (it needs the person, its
// agent is at work, or it is at rest), what it says of that, whether anything came of it since the
// person last opened it, which filter it is in, and the order of the grid, which is fixed when the
// grid is drawn for a filter, a search or an order so that no card moves under the person's eyes
// because an agent finished. Everything here is worked out from what the backend gave.
import type { AttentionCall } from '@it/protocol'
import { appChoiceName } from './appmark'
import { atWorkNow, type Work } from './pages'
import { atWork, type PageRow, type ScreenRow, standing, type WorkspaceRow } from './start-data'

/** One page as `artifacts.list` gives it, with what a card reads of its call and of its agent's work. */
export interface PageCardRow extends PageRow {
  call?: AttentionCall | null
  session?: { harness: string; id: string } | null
  /** What is known of whether its agent is at work, where the backend gives it. */
  work?: Work | null
  /** When its agent last said something above it, where the backend gives it. */
  saidAt?: number | null
}

/** How a card stands: its agent called for the person, its agent is at work, or neither. */
export type CardState = 'needs' | 'working' | 'rest'

/** One card of the grid. */
export interface GridCard {
  /** What the card is known by from one drawing to the next: `w:` and a workspace's key, or `p:` and a page's slug. */
  key: string
  /** Where it opens. */
  href: string
  title: string
  /** The agent app that made it, for its small mark, and how that app runs where it runs inside another. */
  harness: string | null
  via: string | null
  machine: string | null
  /** When it last changed, which its age counts from and the order goes by. */
  at: number
  pinned: boolean
  state: CardState
  /** The agent's own sentence at the picture's foot: its call's words, or what it is doing. */
  sentence: string | null
  /** The mark in the picture's corner, where the card has a state and no sentence to say it with. */
  mark: 'Working' | 'Stopped' | 'Could not start' | null
  /** Whether it finished, said something or opened a page since the person last opened it here. */
  unseen: boolean
  /** The page its picture is of, or nothing before it has one. */
  picture: { id: string; title: string; version: number } | null
  /** Its agent's latest words, the newest last, drawn where it has no picture. */
  words: string[]
  /** The other screen it is shown on, or is to be shown on, by that screen's name. */
  screen: string | null
  /** The call that is open for it. */
  call: AttentionCall | null
  /** What it was made from: a workspace, or a page that is no workspace's face. */
  workspace: WorkspaceRow | null
  page: PageCardRow | null
}

/** A workspace as the grid reads it: the list's own, with the screen the person chose for it to appear on. */
export type WorkspaceCardRow = WorkspaceRow & { showOn?: string | null }

/** The key of a workspace's card, and of a page's. */
export const workspaceCard = (key: string): string => `w:${key}`
export const pageCard = (slug: string): string => `p:${slug}`

// ---------- what was seen ----------

/** What a browser keeps of what the person opened: since when it has kept it, and when each card was last open. */
export interface SeenKept {
  since: number
  at: Record<string, number>
}
const SEEN = 'it.grid.seen'
/** As many cards as are remembered, so that what is kept stays small: the ones opened longest ago go first. */
const SEEN_MOST = 600

type Store = Pick<Storage, 'getItem' | 'setItem'>
function safeStore(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/**
 * What this browser keeps of what the person opened here, begun now where nothing is kept yet:
 * everything from before then counts as seen, so that a browser paired today does not mark every
 * page there is.
 */
export function seenKept(now: number, store: Store | null = safeStore()): SeenKept {
  try {
    const kept = JSON.parse(store?.getItem(SEEN) ?? 'null') as SeenKept | null
    if (kept && typeof kept.since === 'number' && kept.at && typeof kept.at === 'object') return kept
  } catch {}
  const fresh: SeenKept = { since: now, at: {} }
  try {
    store?.setItem(SEEN, JSON.stringify(fresh))
  } catch {
    // A browser that keeps nothing marks nothing as new once it is looked at again
  }
  return fresh
}

/** Notes that a card is open now, or was until now. */
export function noteSeen(key: string, now: number, store: Store | null = safeStore()): SeenKept {
  const kept = seenKept(now, store)
  kept.at[key] = Math.max(kept.at[key] ?? 0, now)
  const keys = Object.keys(kept.at)
  if (keys.length > SEEN_MOST) for (const old of keys.sort((a, b) => kept.at[a]! - kept.at[b]!).slice(0, keys.length - SEEN_MOST)) delete kept.at[old]
  try {
    store?.setItem(SEEN, JSON.stringify(kept))
  } catch {}
  return kept
}

/** When the person last had a card open here, or since when this browser has kept that. */
export const seenAt = (kept: SeenKept, key: string): number => kept.at[key] ?? kept.since

// ---------- the cards ----------

/** A workspace's agent's latest words, the newest last: the lines of what it did and what it said, as many as a picture's room holds. */
function wordsOf(w: WorkspaceRow, most = 4): string[] {
  const lines = [...(w.doings ?? (w.doing ? [w.doing] : [])), ...(w.said ? [w.said] : [])].filter((l) => l.text.trim())
  return lines
    .sort((a, b) => a.at - b.at)
    .slice(-most)
    .map((l) => l.text)
}

/** The other screen that shows a page or a workspace now, by its name, or nothing. */
function shownOn(screens: readonly ScreenRow[], slug: string | null, workspace: string | null): string | null {
  const on = screens.find((s) => !s.here && s.shows && ((slug !== null && s.shows.slug === slug) || (workspace !== null && s.shows.workspace === workspace)))
  return on?.name ?? null
}

/** The card of a workspace: its picture is the page its conversation opened last, where it still has it. */
export function cardOfWorkspace(w: WorkspaceCardRow, face: PageCardRow | null, screens: readonly ScreenRow[], now: number, seen: SeenKept): GridCard {
  const { status } = standing(w, now)
  const call = w.call ?? null
  const state: CardState = call && status !== 'failed' ? 'needs' : atWork(status) ? 'working' : 'rest'
  const doing = w.doing?.text.trim() || null
  const sentence = state === 'needs' ? (call?.sentence ?? null) : state === 'working' && face ? doing : null
  const key = workspaceCard(w.key)
  // What came of it: its agent's words, the end of its run, and its page as its agent last made or spoke over it
  const came = Math.max(w.said?.at ?? 0, w.milestones?.ended?.at ?? 0, face?.updatedAt ?? 0, face?.saidAt ?? 0)
  const shown = shownOn(screens, w.face?.slug ?? null, w.key)
  return {
    key,
    href: `/w/${w.key}`,
    title: w.title,
    harness: w.harness,
    via: w.via,
    machine: w.machine.name,
    at: Math.max(w.updatedAt, face?.updatedAt ?? 0),
    pinned: w.pinned === true,
    state,
    sentence,
    mark: status === 'failed' ? 'Could not start' : sentence ? null : state === 'working' ? 'Working' : status === 'stopped' ? 'Stopped' : null,
    unseen: state === 'rest' && came > seenAt(seen, key),
    picture: face && face.version !== null ? { id: face.id, title: face.title, version: face.version } : null,
    words: face ? [] : wordsOf(w),
    screen: shown ?? (w.showOn ? (screens.find((s) => s.id === w.showOn && !s.here)?.name ?? null) : null),
    call,
    workspace: w,
    page: null,
  }
}

/** The card of a page that is no workspace's face. Its agent says nothing to It of what it is doing, so its card says only that it is at work. */
export function cardOfPage(p: PageCardRow & { version: number }, screens: readonly ScreenRow[], now: number, seen: SeenKept): GridCard {
  const call = p.call ?? null
  const state: CardState = call ? 'needs' : atWorkNow(p.work ?? undefined, now) ? 'working' : 'rest'
  const key = pageCard(p.slug)
  return {
    key,
    href: `/p/${encodeURIComponent(p.slug)}`,
    title: p.title,
    harness: p.session?.harness ?? p.agent,
    via: null,
    machine: p.machine,
    at: p.updatedAt,
    pinned: p.pinned,
    state,
    sentence: call?.sentence ?? null,
    mark: state === 'working' ? 'Working' : null,
    unseen: state === 'rest' && Math.max(p.updatedAt, p.saidAt ?? 0) > seenAt(seen, key),
    picture: { id: p.id, title: p.title, version: p.version },
    words: [],
    screen: shownOn(screens, p.slug, null),
    call,
    workspace: null,
    page: p,
  }
}

/**
 * Every card, in no order: one for each workspace, with the page its conversation opened last as
 * its picture, and one for each page that is no workspace's face.
 */
export function cardsOf(
  pages: readonly PageCardRow[],
  workspaces: readonly WorkspaceCardRow[],
  screens: readonly ScreenRow[],
  now: number,
  seen: SeenKept,
): GridCard[] {
  const bySlug = new Map(pages.map((p) => [p.slug, p]))
  const faces = new Set<string>()
  const cards: GridCard[] = []
  for (const w of workspaces) {
    if (w.archivedAt) continue
    const face = w.face ? (bySlug.get(w.face.slug) ?? null) : null
    if (face) faces.add(face.slug)
    cards.push(cardOfWorkspace(w, face, screens, now, seen))
  }
  for (const p of pages) if (!faces.has(p.slug) && p.version !== null) cards.push(cardOfPage(p as PageCardRow & { version: number }, screens, now, seen))
  return cards
}

// ---------- filters and search ----------

export type Filter = 'all' | 'working' | 'needs' | 'finished' | 'pinned'
/** The filters over the grid, in their order, each by its name, and the dot of the three that say a state. */
export const FILTERS: readonly { id: Filter; name: string; dot?: 'working' | 'needs' | 'finished' }[] = [
  { id: 'all', name: 'All' },
  { id: 'working', name: 'Working', dot: 'working' },
  { id: 'needs', name: 'Needs you', dot: 'needs' },
  { id: 'finished', name: 'Finished', dot: 'finished' },
  { id: 'pinned', name: 'Pinned' },
]

/** Whether a card is in a filter. Finished is the cards something came of since the person last opened them. */
export const inFilter = (c: GridCard, f: Filter): boolean =>
  f === 'all' ||
  (f === 'working' && c.state === 'working') ||
  (f === 'needs' && c.state === 'needs') ||
  (f === 'finished' && c.unseen) ||
  (f === 'pinned' && c.pinned)

/** Whether a card is found by what was typed into the search: in its name, its agent app's or its machine's. */
export function found(c: GridCard, typed: string): boolean {
  const q = typed.trim().toLowerCase()
  return !q || `${c.title}\n${appChoiceName(c.harness, c.via)}\n${c.machine ?? ''}`.toLowerCase().includes(q)
}

// ---------- the order ----------

export type Sort = 'newest' | 'oldest' | 'name'
/** The orders the grid offers, each by its name. */
export const SORTS: readonly { id: Sort; name: string }[] = [
  { id: 'newest', name: 'Newest' },
  { id: 'oldest', name: 'Oldest' },
  { id: 'name', name: 'By name' },
]
const BY: Record<Sort, (a: GridCard, b: GridCard) => number> = {
  newest: (a, b) => b.at - a.at,
  oldest: (a, b) => a.at - b.at,
  name: (a, b) => a.title.localeCompare(b.title),
}

/**
 * The cards in the chosen order. With `liveFirst`, the cards that need the person come first,
 * then those at work, then the pinned, then the rest, each group in the chosen order. A card's
 * key settles what the order leaves equal, so that the same cards are always in the same order.
 */
export function sorted(cards: readonly GridCard[], sort: Sort, liveFirst: boolean): GridCard[] {
  const rank = (c: GridCard) => (!liveFirst ? 0 : c.state === 'needs' ? 0 : c.state === 'working' ? 1 : c.pinned ? 2 : 3)
  return [...cards].sort((a, b) => rank(a) - rank(b) || BY[sort](a, b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/**
 * The cards as the grid shows them, and the order to hold them to from now on. With no order held
 * yet they are sorted, and that order is held. With one held, each card stays where it is,
 * whatever has changed about it since, and a card the order does not know goes first, in the
 * chosen order among the others like it. A card that is gone keeps its place for when it is back.
 */
export function arranged(cards: readonly GridCard[], held: readonly string[] | null, sort: Sort, liveFirst: boolean): { cards: GridCard[]; order: string[] } {
  if (!held) {
    const all = sorted(cards, sort, liveFirst)
    return { cards: all, order: all.map((c) => c.key) }
  }
  const place = new Map(held.map((key, i) => [key, i]))
  const fresh = sorted(
    cards.filter((c) => !place.has(c.key)),
    sort,
    liveFirst,
  )
  const known = cards.filter((c) => place.has(c.key)).sort((a, b) => place.get(a.key)! - place.get(b.key)!)
  return { cards: [...fresh, ...known], order: fresh.length ? [...fresh.map((c) => c.key), ...held] : [...held] }
}

// ---------- what a card says of its age ----------

/** How long ago a card last changed, as few words as say it and none of them "ago": now, 6 min, 3 h, yesterday, 2 days, last week, 3 weeks, and then the day. */
export function cardAge(at: number, now: number): string {
  const s = Math.max(0, (now - at) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)} min`
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0)
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  if (days <= 0 || s < 86_400 / 2) return `${Math.floor(s / 3600)} h`
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days`
  if (days < 14) return 'last week'
  if (days < 56) return `${Math.floor(days / 7)} weeks`
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

// ---------- what the person chose for the grid ----------

/** Where the order chosen last is kept, and whether cards at work and cards that need the person come first. */
export const SORT_KEPT = 'it.grid.sort'
export const LIVE_FIRST_KEPT = 'it.grid.liveFirst'

/** The order kept in this browser, or Newest. */
export const sortKept = (said: string | null | undefined): Sort => (SORTS.some((s) => s.id === said) ? (said as Sort) : 'newest')
/** Whether cards at work and cards that need the person come first: they do unless the person switched that off here. */
export const liveFirstKept = (said: string | null | undefined): boolean => said !== 'off'
/** Whether they come first, as this browser keeps it. A browser that keeps nothing, or will not be read, says they do. */
export function liveFirstNow(store: Pick<Storage, 'getItem'> | null = safeStore()): boolean {
  try {
    return liveFirstKept(store?.getItem(LIVE_FIRST_KEPT))
  } catch {
    return true
  }
}
/** Keeps whether they come first, where this browser keeps anything. */
export function keepLiveFirst(first: boolean, store: Pick<Storage, 'setItem'> | null = safeStore()): void {
  try {
    store?.setItem(LIVE_FIRST_KEPT, first ? 'on' : 'off')
  } catch {
    // A browser that keeps nothing starts from the defaults each time
  }
}

// ---------- the keys ----------

/** Where a card is on the screen, as far as moving among the cards with the arrows goes. */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/**
 * The card the keys go to from card `at` with an arrow: the one before or after it in the grid's
 * order for left and right, and for up and down the nearest card of the row above or below, by
 * where its middle is. Nothing where there is none that way.
 */
export function stepFrom(boxes: readonly Box[], at: number, key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'): number | null {
  const here = boxes[at]
  if (!here) return null
  if (key === 'ArrowLeft') return at > 0 ? at - 1 : null
  if (key === 'ArrowRight') return at < boxes.length - 1 ? at + 1 : null
  const down = key === 'ArrowDown'
  const mid = here.left + here.width / 2
  // The rows that way, by how far they are, and in the nearest of them the card whose middle is nearest
  let best: number | null = null
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!
    const beyond = down ? b.top > here.top + 1 : b.top < here.top - 1
    if (!beyond) continue
    if (best === null) {
      best = i
      continue
    }
    const was = boxes[best]!
    const nearer = down ? b.top < was.top - 1 : b.top > was.top + 1
    const sameRow = Math.abs(b.top - was.top) <= 1
    if (nearer || (sameRow && Math.abs(b.left + b.width / 2 - mid) < Math.abs(was.left + was.width / 2 - mid))) best = i
  }
  return best
}
