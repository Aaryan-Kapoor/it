// What the grid of pages is made of, apart from how it is drawn: one card for every workspace and
// for every page that is not a workspace's face, how each card stands (it needs the person, its
// agent is at work, or it is at rest), what it says of that, whether anything came of it since the
// person last opened it, which filter it is in, and the order of the grid, which is fixed when the
// grid is drawn for a filter, a search or an order so that no card moves under the person's eyes
// because an agent finished. Everything here is worked out from what the backend gave.
import { ALIVE, type AttentionCall, isWorkspaceId, type WorkspaceFacts, type WorkspaceFailure, workspaceStatus } from '@it/protocol'
import { appChoiceName } from './appmark'
import { agentName, keptFor } from './lib'
import { atWorkNow, quietAtWork, type Work } from './pages'
import { atWork, type PageRow, type ScreenRow, standing, type WorkspaceRow } from './start-data'
import { doingNow, failureOf, type Held, heldBy } from './workspace-words'

/** One page as `artifacts.list` gives it, with what a card reads of its call and of its agent's work. */
export interface PageCardRow extends PageRow {
  call?: AttentionCall | null
  session?: { harness: string; id: string } | null
  /** What is known of whether its agent is at work, where the backend gives it. */
  work?: Work | null
  /** When its agent last said something above it, where the backend gives it. */
  saidAt?: number | null
  /** Whether it is the page its workspace shows, where it is a workspace's. */
  face?: boolean
}

/** How a card stands: its agent called for the person, its agent is at work, or neither. */
export type CardState = 'needs' | 'working' | 'rest'

/** One card of the grid. */
export interface GridCard {
  /** What the card is known by from one drawing to the next: `w:` and a workspace's key, or `p:` and a page's slug. */
  key: string
  /** Where it opens. */
  href: string
  /** Its id, which the search finds it by as it finds a page by its id: a page's slug, or a workspace's key. */
  id: string
  title: string
  /** The name of what made it, as the line under its name says it: the agent app, or for a workspace the way it runs. */
  app: string | null
  /** The agent app that made it, by its id, which the filter by agent app goes by. */
  agent: string | null
  /** The agent app that made it, for its small mark, and how that app runs where it runs inside another. */
  harness: string | null
  via: string | null
  machine: string | null
  /** When it last changed or its agent last said something (`newsOf`), which its age counts from and the order goes by. */
  at: number
  /** The workspace its page was made in, by its name, for a page that is not the one that workspace shows. */
  from: string | null
  pinned: boolean
  state: CardState
  /** The agent's own sentence at the picture's foot: its call's words, or what it is doing. */
  sentence: string | null
  /**
   * The mark in the picture's corner, where the card has a state and no sentence to say it with:
   * "Working", "Waiting to start", "Stopping", "Stopped", what It cannot know of the agent, or its
   * failure in the words the workspace's own failure has ("Could not start", "Stopped with an
   * error", "Machine removed").
   */
  mark: string | null
  /** Whether the mark is of a failure, which has the red dot a failed agent has in its workspace. */
  failed: boolean
  /** Whether it finished, said something or opened a page since the person last opened it here. Never of a card with a mark, which did not finish. */
  unseen: boolean
  /** The page its picture is of, or nothing before it has one. A page with nothing published yet is drawn as its stand-in. */
  picture: { id: string; title: string; version: number | null } | null
  /** How many things done on its page wait for its agent. */
  pending: number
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
 * Writes it, for the person whose tab it is, while the browser is kept for them. A tab closes the page
 * that is open in it, and says so here, a moment after everything was erased or the browser was paired
 * for somebody else: nothing of theirs is written back then, nor among what is another's.
 */
function keepSeen(kept: SeenKept, person: string | null, store: Store | null): void {
  if (person === null || keptFor() !== person) return
  try {
    store?.setItem(SEEN, JSON.stringify(kept))
  } catch {
    // A browser that keeps nothing marks nothing as new once it is looked at again
  }
}

/**
 * What this browser keeps of what the person opened here, begun now where nothing is kept yet:
 * everything from before then counts as seen, so that a browser paired today does not mark every
 * page there is.
 */
export function seenKept(now: number, person: string | null, store: Store | null = safeStore()): SeenKept {
  try {
    const kept = JSON.parse(store?.getItem(SEEN) ?? 'null') as SeenKept | null
    if (kept && typeof kept.since === 'number' && kept.at && typeof kept.at === 'object') return kept
  } catch {}
  const fresh: SeenKept = { since: now, at: {} }
  keepSeen(fresh, person, store)
  return fresh
}

/** Notes that a card is open now, or was until now. */
export function noteSeen(key: string, now: number, person: string | null, store: Store | null = safeStore()): SeenKept {
  const kept = seenKept(now, person, store)
  kept.at[key] = Math.max(kept.at[key] ?? 0, now)
  const keys = Object.keys(kept.at)
  if (keys.length > SEEN_MOST) for (const old of keys.sort((a, b) => kept.at[a]! - kept.at[b]!).slice(0, keys.length - SEEN_MOST)) delete kept.at[old]
  keepSeen(kept, person, store)
  return kept
}

/** What this browser keeps of it as it is written, which says whether any of it has changed. */
export function seenWritten(): string | null {
  try {
    return safeStore()?.getItem(SEEN) ?? null
  } catch {
    return null
  }
}
/** Calls `hear` as a card is opened in another tab of this browser. Answers what stops it. */
export function hearSeen(hear: () => void): () => void {
  const stored = (e: StorageEvent) => (e.key === null || e.key === SEEN) && hear()
  window.addEventListener('storage', stored)
  return () => window.removeEventListener('storage', stored)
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

/**
 * The card of a workspace: its picture is the page its conversation opened last, where it still
 * has it. A call its agent made needs the person whatever became of its run, since it can still be
 * answered. One whose machine is not answering is neither at work nor finished: that is not known.
 */
export function cardOfWorkspace(w: WorkspaceCardRow, face: PageCardRow | null, screens: readonly ScreenRow[], now: number, seen: SeenKept): GridCard {
  const { status, failure } = standing(w, now)
  const call = w.call ?? null
  // A start that waits its turn or its machine is not at work yet, nor is one that is being stopped, as its own view says of them
  const held = heldBy(w.facts, status, now)
  const state: CardState = call ? 'needs' : atWork(status) && !held ? 'working' : 'rest'
  const doing = doingNow(w)?.text.trim() || null
  const sentence = state === 'needs' ? (call?.sentence ?? null) : state === 'working' && face ? doing : null
  const mark = status !== 'failed' && sentence ? null : state === 'working' ? 'Working' : markOf(w, status, failure, held)
  const key = workspaceCard(w.key)
  // What came of it: its agent's words, the end of its run, and its page as its agent last made or spoke over it
  const came = Math.max(w.said?.at ?? 0, w.milestones?.ended?.at ?? 0, face?.updatedAt ?? 0, face?.saidAt ?? 0)
  const shown = shownOn(screens, w.face?.slug ?? null, w.key)
  return {
    key,
    href: `/w/${w.key}`,
    id: w.key,
    title: w.title,
    app: appChoiceName(w.harness, w.via),
    agent: w.harness,
    harness: w.harness,
    via: w.via,
    machine: w.machine.name,
    at: newsOf(face, w),
    from: null,
    pinned: w.pinned === true,
    state,
    sentence,
    mark,
    failed: status === 'failed',
    unseen: state === 'rest' && mark === null && came > seenAt(seen, key),
    picture: face && face.version !== null ? { id: face.id, title: face.title, version: face.version } : null,
    pending: face?.pending ?? 0,
    words: face ? [] : wordsOf(w),
    screen: shown ?? (w.showOn ? (screens.find((s) => s.id === w.showOn && !s.here)?.name ?? null) : null),
    call,
    workspace: w,
    page: null,
  }
}

/** The corner's words for a workspace that is not at work, or null where there is nothing to say of how it stands. */
const markOf = (w: Stands, status: ReturnType<typeof standing>['status'], failure: WorkspaceFailure | null, held: Held | null): string | null =>
  status === 'failed'
    ? failureOf({ ...w, failure, folderPath: w.folderPath ?? '', mode: w.mode ?? null }, failure).mark
    : held
      ? HELD[held]
      : (STILL[status] ?? null)

/** What of a workspace says how its agent stands, as its page gives it to a browser that opens the page as itself (`artifacts.get`). */
export type Stands = Pick<WorkspaceRow, 'harness' | 'via' | 'machine' | 'milestones' | 'folderPath' | 'mode'>
/**
 * What the bar over a page says of how the agent of the workspace that shows it stands, in the words
 * of that workspace's card, and whether it failed. Null while it is at work, which the bar says itself.
 */
export function standsSaidOver(w: Stands & { facts: WorkspaceFacts }, now: number): { mark: string; failed: boolean } | null {
  const { status, failure } = workspaceStatus(w.facts, now)
  const mark = markOf(w, status, failure, heldBy(w.facts, status, now))
  return mark === null ? null : { mark, failed: status === 'failed' }
}

/** The corner's words for a workspace at rest that It has something to say of. */
const STILL: Partial<Record<ReturnType<typeof standing>['status'], string>> = { stopped: 'Stopped', unreachable: 'Not answering', cut: 'Cut off' }
/** The corner's words for one that is not over and not at work. */
const HELD: Record<Held, string> = { waits: 'Waiting to start', stopping: 'Stopping' }

/**
 * When something last came of a page, and of the workspace that shows it where one does: it changed,
 * or its agent said something, above the page or in the workspace. It is the one moment its card, its
 * place on Pages, the finder and the bar over it all go by, on every screen. A page says its agent's
 * words by when they came in the list of pages (`saidAt`), and by the words themselves where it is open.
 */
export const newsOf = (
  p: { updatedAt: number; saidAt?: number | null; said?: { at: number } | null } | null | undefined,
  w?: { updatedAt: number } | null,
): number => Math.max(p?.updatedAt ?? 0, p?.saidAt ?? 0, p?.said?.at ?? 0, w?.updatedAt ?? 0)

/**
 * The card of a page that is no workspace's face. Its agent says nothing to It of what it is doing, so
 * its card says only that it is at work, or, as a workspace's does, that its machine stopped answering
 * while it was. `from` is the workspace it was made in, where that is one of those listed.
 */
export function cardOfPage(p: PageCardRow, screens: readonly ScreenRow[], now: number, seen: SeenKept, from: { title: string } | null = null): GridCard {
  const call = p.call ?? null
  const quiet = !call && quietAtWork(p.work ?? undefined, now)
  const state: CardState = call ? 'needs' : atWorkNow(p.work ?? undefined, now) ? 'working' : 'rest'
  const key = pageCard(p.slug)
  return {
    key,
    href: `/p/${encodeURIComponent(p.slug)}`,
    id: p.slug,
    title: p.title,
    app: agentName(p.agent),
    agent: p.agent,
    harness: p.session?.harness ?? p.agent,
    via: null,
    machine: p.machine,
    at: newsOf(p),
    from: from?.title ?? null,
    pinned: p.pinned,
    state,
    sentence: call?.sentence ?? null,
    mark: state === 'working' ? 'Working' : quiet ? STILL.unreachable! : null,
    failed: false,
    unseen: state === 'rest' && !quiet && newsOf(p) > seenAt(seen, key),
    picture: { id: p.id, title: p.title, version: p.version },
    pending: p.pending,
    words: [],
    screen: shownOn(screens, p.slug, null),
    call,
    workspace: null,
    page: p,
  }
}

/**
 * The cards as the person left them: one whose call they answered or put away in this tab (`ended`)
 * asks them no more, though the call is open until It has taken that, and says that it waits for It
 * where it cannot be reached to.
 */
export const asLeft = (cards: GridCard[], ended: { has(id: string): boolean }, connected: boolean): GridCard[] =>
  cards.map((c) => (c.call && ended.has(c.call.id) ? { ...c, state: 'rest', sentence: null, mark: c.mark ?? (connected ? null : 'Waiting for It') } : c))

/**
 * The cards as they are now, with every card that says what it said before the very one it was, and
 * the whole list the very one it was where nothing in it is anything else. The backend says of
 * every page and workspace anew when one of them changes, or when a machine is only heard from
 * again: the grid draws the cards that are others, and nothing for the rest.
 */
export function sameCards(before: readonly GridCard[], now: GridCard[]): GridCard[] {
  const was = new Map(before.map((c) => [c.key, c]))
  let same = before.length === now.length
  const cards = now.map((c, i) => {
    const old = was.get(c.key)
    const is = old && sameCard(old, c) ? old : c
    if (is !== before[i]) same = false
    return is
  })
  return same ? (before as GridCard[]) : cards
}
/** Whether two cards of one key say the same: all that is drawn of a card, and all that its actions and its grid go by. */
function sameCard(a: GridCard, b: GridCard): boolean {
  for (const k of SAID) if (a[k] !== b[k]) return false
  return (
    a.picture?.id === b.picture?.id &&
    a.picture?.title === b.picture?.title &&
    a.picture?.version === b.picture?.version &&
    a.call?.id === b.call?.id &&
    a.words.length === b.words.length &&
    a.words.every((w, i) => w === b.words[i]) &&
    // Of what it was made from: what it is opened, deleted and found again by, and what tells one agent from another
    a.workspace?.face?.slug === b.workspace?.face?.slug &&
    a.page?.id === b.page?.id &&
    a.page?.version === b.page?.version &&
    a.page?.face === b.page?.face &&
    a.page?.workspace === b.page?.workspace &&
    a.page?.session?.harness === b.page?.session?.harness &&
    a.page?.session?.id === b.page?.session?.id
  )
}
/** Every field of a card but those that `sameCard` looks into by itself, and the key. One that a card is given later has to be named in one of the two, or the types refuse it. */
const SAID = Object.keys({
  id: true,
  href: true,
  title: true,
  app: true,
  agent: true,
  harness: true,
  via: true,
  machine: true,
  at: true,
  from: true,
  pinned: true,
  state: true,
  sentence: true,
  mark: true,
  failed: true,
  unseen: true,
  pending: true,
  screen: true,
} satisfies Record<Exclude<keyof GridCard, 'key' | 'picture' | 'call' | 'words' | 'workspace' | 'page'>, true>) as (keyof GridCard)[]

/**
 * The moments at which a card stands otherwise, or comes to be one, though the backend says nothing
 * new, and the only ones, by the time machines are judged by: when each machine with something at
 * work or waiting on it will be taken to have gone quiet, if it is not heard from again, and when a
 * page is no longer about to be opened. Each once.
 */
export function turnsAt(pages: readonly PageCardRow[], workspaces: readonly WorkspaceCardRow[]): number[] {
  const times = new Set<number>()
  for (const p of pages) {
    if (p.work?.turn && p.work.machineSeenAt != null) times.add(p.work.machineSeenAt + ALIVE.onlineMs)
    if (justPutUp(p)) times.add(p.updatedAt + TO_OPEN_MS)
  }
  for (const { facts } of workspaces)
    if (facts && facts.machine.seenAt !== null && (facts.turn || facts.run || facts.start === 'pending')) times.add(facts.machine.seenAt + ALIVE.onlineMs)
  return [...times]
}

/** How long an agent has to open the first page it put up before the page is a card of its own. */
const TO_OPEN_MS = 10_000

/**
 * Every card, in no order: one for each workspace, with the page its conversation opened last as
 * its picture, and one for each page that is no workspace's face, but a workspace's page that has
 * nothing published yet, or that its agent is about to open. An archived workspace is put away
 * with the page it shows, which is no card of its own either.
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
    const face = w.face ? (bySlug.get(w.face.slug) ?? null) : null
    if (face) faces.add(face.slug)
    if (!w.archivedAt) cards.push(cardOfWorkspace(w, face, screens, now, seen))
  }
  const listed = new Map(workspaces.filter((w) => !w.archivedAt).map((w) => [w.key, w]))
  for (const p of pages)
    if (!faces.has(p.slug) && !staged(p) && !putAway(p, listed) && !toOpen(p, listed, now))
      cards.push(cardOfPage(p, screens, now, seen, p.workspace ? listed.get(p.workspace) : null))
  return cards
}

/**
 * How many agents are at work, of the cards: an agent is one conversation, and is counted once
 * however many pages of it have a card. A page made in a workspace is of the workspace's agent, whose
 * own card says how that stands.
 */
export function agentsAtWork(cards: readonly GridCard[]): number {
  const shown = new Set(cards.map((c) => c.workspace?.key))
  const agents = cards
    .filter((c) => c.state === 'working' && !(c.page?.workspace && shown.has(c.page.workspace)))
    .map((c) => (c.page?.session ? `${c.page.session.harness} ${c.page.session.id}` : c.key))
  return new Set(agents).size
}

/**
 * Whether a page is about to be opened: an agent puts its first page up and opens it a moment
 * later, and until then its workspace shows none. The page would be a second card for that moment,
 * and move every other card along and back. One that it does not open is a card once that moment is
 * over.
 */
function toOpen(p: PageCardRow, listed: ReadonlyMap<string, WorkspaceCardRow>, now: number): boolean {
  const w = justPutUp(p) && now - p.updatedAt < TO_OPEN_MS ? listed.get(p.workspace!) : undefined
  return w !== undefined && !w.face && atWork(standing(w, now).status)
}

/** Whether a page is a workspace's, as its agent first put it up, and is not the one that workspace shows. */
const justPutUp = (p: PageCardRow): boolean => Boolean(p.workspace) && !p.face && p.version === 1

/**
 * Whether a page is the one an archived workspace shows, as the backend says of each page: the
 * workspace's list leaves archived ones out, and its page goes with it. Backends from before that
 * say no `face`, and their pages are cards as they were.
 */
const putAway = (p: PageCardRow, listed: { has(key: string): boolean }): boolean => p.face === true && Boolean(p.workspace) && !listed.has(p.workspace!)

/**
 * Whether a page is a workspace's and has nothing published yet: its agent is still putting it up,
 * and the workspace's own card stands for it until then. Any other page with nothing published is
 * a card, drawn as its stand-in.
 */
const staged = (p: PageCardRow): boolean => p.version === null && Boolean(p.workspace)

/** The workspace a page is the face of, of those listed. */
const shownBy = <W>(p: Pick<PageCardRow, 'face' | 'workspace'>, listed: ReadonlyMap<string, W>): W | undefined =>
  p.face && p.workspace ? listed.get(p.workspace) : undefined

/** Pages by what their cards are called: the page a workspace shows by the workspace's own name, and any other by its title. */
export function byCardName<P extends Pick<PageCardRow, 'title' | 'face' | 'workspace'>>(
  pages: readonly P[],
  workspaces: readonly Pick<WorkspaceCardRow, 'key' | 'title'>[] | undefined,
): P[] {
  const listed = new Map((workspaces ?? []).map((w) => [w.key, w]))
  return pages.map((p) => ({ ...p, title: shownBy(p, listed)?.title ?? p.title }))
}

/**
 * The cards of a paired screen's grid: the owner's own, each of which opens what it opens there, and
 * the pages alone where the backend has no workspaces. A screen keeps nothing of what was opened
 * there, so no card of its is marked as unseen, and none says which screen shows it.
 */
export function screenCards(pages: readonly PageCardRow[], workspaces: readonly WorkspaceCardRow[] | undefined, now: number): GridCard[] {
  const seen: SeenKept = { since: now, at: {} }
  const cards = workspaces ? cardsOf(pages, workspaces, NO_SCREENS, now, seen) : pages.map((p) => cardOfPage(p, NO_SCREENS, now, seen))
  return cards.map((c) => ({ ...c, unseen: false }))
}
const NO_SCREENS: readonly ScreenRow[] = []

/** One thing the finder lists: a page that is no workspace's face, or a workspace, each with where it opens. */
export interface Findable extends Sought {
  slug: string
  updatedAt: number
  href: string
}

/**
 * What the grid has a card for, as the finder lists it and the bar counts it: every workspace that
 * is not archived, and every page that is not a workspace's face. Without workspaces it is the pages.
 */
export function findable(pages: readonly PageCardRow[], workspaces: readonly WorkspaceCardRow[] | undefined): Findable[] {
  const listed = (workspaces ?? []).filter((w) => !w.archivedAt)
  const faces = new Set(listed.map((w) => w.face?.slug).filter((s): s is string => Boolean(s)))
  const keys = new Set(listed.map((w) => w.key))
  const bySlug = new Map(pages.map((p) => [p.slug, p]))
  return [
    ...listed.map((w) => ({
      id: w.key,
      slug: w.key,
      title: w.title,
      app: appChoiceName(w.harness, w.via),
      machine: w.machine.name,
      updatedAt: newsOf(w.face && bySlug.get(w.face.slug), w),
      href: `/w/${w.key}`,
    })),
    ...pages
      .filter((p) => !faces.has(p.slug) && !staged(p) && !(workspaces && putAway(p, keys)))
      .map((p) => ({
        id: p.id,
        slug: p.slug,
        title: p.title,
        app: agentName(p.agent),
        machine: p.machine,
        updatedAt: newsOf(p),
        href: `/p/${encodeURIComponent(p.slug)}`,
      })),
  ]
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

/** Whether a card is in a filter. Finished is the cards something came of since the person last opened them, but for those that say they did something else than finish. */
export const inFilter = (c: GridCard, f: Filter): boolean =>
  f === 'all' ||
  (f === 'working' && c.state === 'working') ||
  (f === 'needs' && c.state === 'needs') ||
  (f === 'finished' && c.unseen) ||
  (f === 'pinned' && c.pinned)

/** What a page or a workspace is found by: its id, which is a page's slug or a workspace's key, its name, and its agent app and its machine as the line under its name says them. */
export type Sought = Pick<GridCard, 'id' | 'title' | 'app' | 'machine'>

/**
 * Whether one is found by what was typed, in the search over either grid, under Archived and in the
 * finder alike: where every word of it, in any order, is in its name or its id, as a page always
 * was found, or in its agent app's name or its machine's. A workspace's id is a key that nobody is
 * shown, whose letters say nothing, so it finds the workspace only whole.
 */
export function found(c: Sought, typed: string): boolean {
  const said = `${isWorkspaceId(c.id) ? '' : c.id}\n${c.title}\n${c.app ?? ''}\n${c.machine ?? ''}`.toLowerCase()
  return typed
    .toLowerCase()
    .split(/\s+/)
    .every((word) => said.includes(word) || word === c.id)
}

/** How near one that was found is to what was typed: 0 where that is the whole of its name or its id, 1 where its name begins with it, and 2 for any other. */
export function nearness(c: Pick<Sought, 'id' | 'title'>, typed: string): 0 | 1 | 2 {
  const words = typed.trim().toLowerCase().replace(/\s+/g, ' ')
  const title = c.title.trim().toLowerCase().replace(/\s+/g, ' ')
  return words !== '' && (title === words || c.id.toLowerCase() === words) ? 0 : title.startsWith(words) ? 1 : 2
}

// ---------- the order ----------

export type Sort = 'newest' | 'oldest' | 'az' | 'za'
/** The orders the grid offers, each by its name. The grid opens in the first. */
export const SORTS: readonly { id: Sort; name: string }[] = [
  { id: 'newest', name: 'Newest' },
  { id: 'oldest', name: 'Oldest' },
  { id: 'az', name: 'A–Z' },
  { id: 'za', name: 'Z–A' },
]
/** Names in order, with the numbers in them as numbers, as the folders of a computer have them: "Week 2" is before "Week 10". */
const byName = new Intl.Collator(undefined, { numeric: true }).compare
const BY: Record<Sort, (a: GridCard, b: GridCard) => number> = {
  newest: (a, b) => b.at - a.at,
  oldest: (a, b) => a.at - b.at,
  az: (a, b) => byName(a.title, b.title),
  za: (a, b) => byName(b.title, a.title),
}

/**
 * The cards in the chosen order. Pinned cards come first, as they always have. Among the pinned and
 * among the rest, with `liveFirst`, the cards that need the person come first, then those at work,
 * then the others, each group in the chosen order. A card's key settles what the order leaves
 * equal, so that the same cards are always in the same order.
 */
export function sorted(cards: readonly GridCard[], sort: Sort, liveFirst: boolean): GridCard[] {
  const rank = (c: GridCard) => (!liveFirst ? 0 : c.state === 'needs' ? 0 : c.state === 'working' ? 1 : 2)
  return [...cards].sort((a, b) => Number(b.pinned) - Number(a.pinned) || rank(a) - rank(b) || BY[sort](a, b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/**
 * The cards as the grid shows them, and the order to hold them to from now on. With no order held
 * yet they are sorted, and that order is held. With one held, each card stays where it is,
 * whatever has changed about it since, and a card the order does not know goes first among the
 * pinned or among the rest, whichever it is, in the chosen order among the others like it: the
 * pinned still come first. A card that is gone keeps its place for when it is back.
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
  const pinnedFirst = [...fresh.filter((c) => c.pinned), ...known.filter((c) => c.pinned), ...fresh.filter((c) => !c.pinned), ...known.filter((c) => !c.pinned)]
  return { cards: pinnedFirst, order: fresh.length ? [...fresh.map((c) => c.key), ...held] : [...held] }
}

// ---------- what the person chose for the grid ----------

/** Where this browser keeps whether cards at work and cards that need the person come first. */
export const LIVE_FIRST_KEPT = 'it.grid.liveFirst'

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

/**
 * As `stepFrom` goes, for cards that lie in rows in their own order, and measuring only the ones
 * between this card and the end of the row it goes to: a browser that is asked where something
 * lies in a card it has not drawn draws all of that card first.
 */
export function stepAmong(count: number, at: number, key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown', boxOf: (i: number) => Box): number | null {
  if (at < 0 || at >= count) return null
  if (key === 'ArrowLeft') return at > 0 ? at - 1 : null
  if (key === 'ArrowRight') return at < count - 1 ? at + 1 : null
  const by = key === 'ArrowDown' ? 1 : -1
  const here = boxOf(at)
  const boxes = [here]
  let row: number | null = null
  for (let i = at + by; i >= 0 && i < count; i += by) {
    const b = boxOf(i)
    // Past the row it goes to
    if (row !== null && Math.abs(b.top - row) > 1) break
    if (Math.abs(b.top - here.top) > 1) row = b.top
    boxes.push(b)
  }
  const to = stepFrom(boxes, 0, key)
  return to === null ? null : at + by * to
}
/** The card the keys go to with an arrow among `cards`, each by its picture, or nothing where there is none that way. Its cell is measured, which lies round its picture and stays where it is: the picture of the card that has the keys is lifted. */
export const stepOf = (cards: readonly HTMLElement[], at: number, key: string): HTMLElement | null => {
  const to = stepAmong(cards.length, at, key as 'ArrowLeft', (i) => cards[i]!.closest('.page-card')!.getBoundingClientRect())
  return to === null ? null : cards[to]!
}
