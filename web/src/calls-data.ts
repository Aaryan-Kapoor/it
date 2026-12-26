// The calls that are open, as the pill counts them and its window goes through them: their order,
// which of them were put off, how tall the window is while it is open, and what the bar of an
// opened page says of the others. Nothing here draws anything.
import { type AttentionCall, CALL_FRAME } from '@it/protocol'

/** A call that is open, as `attention.open` gives it: with the name and the place of what it is for. */
export interface OpenCall extends AttentionCall {
  /** The page's title, or the workspace's for a workspace's own call. */
  name: string
  /** The call's page, or the page its workspace shows. Nothing before the workspace has one. */
  page: { slug: string; title: string } | null
  /** The workspace the call is for, or the one that shows the call's page. Nothing for a page no workspace shows, one its workspace has moved on from among them. */
  workspace: string | null
}

/** Where a call's page is opened: the workspace that is the call's or shows its page, and else the page itself. */
export const hrefOf = (c: Pick<OpenCall, 'workspace' | 'page'>): string => (c.workspace ? `/w/${c.workspace}` : `/p/${c.page?.slug ?? ''}`)

/**
 * The queue: the call that has waited longest first, and the ones the person put off with Later
 * last, in the order they were put off.
 */
export function queued(open: readonly OpenCall[], later: readonly string[]): OpenCall[] {
  const byWait = [...open].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const place = (c: OpenCall) => later.indexOf(c.id)
  return [...byWait.filter((c) => place(c) < 0), ...byWait.filter((c) => place(c) >= 0).sort((a, b) => place(a) - place(b))]
}

/** What was put off, once `id` is put off too: it goes last, and what is no longer open is forgotten. */
export function putOff(later: readonly string[], id: string, open: readonly Pick<OpenCall, 'id'>[]): string[] {
  const still = new Set(open.map((c) => c.id))
  return [...later.filter((x) => x !== id && still.has(x)), id]
}

/**
 * The call that takes the place of `gone`, which was answered, put off or ended: the next one after
 * it that was not put off, and from the end of the queue the first, so that nobody is taken back to
 * the calls they had passed over. None where every other call was put off.
 */
export function nextUp(queue: readonly OpenCall[], later: readonly string[], gone: Pick<OpenCall, 'id' | 'at'>): OpenCall | null {
  const left = queue.filter((c) => c.id !== gone.id && !later.includes(c.id))
  // Those lie by how long they have waited (`queued`), and one that was put off before lies after them all
  const after = later.includes(gone.id) ? undefined : left.find((c) => c.at > gone.at || (c.at === gone.at && c.id > gone.id))
  return after ?? left[0] ?? null
}

/** The call one step from the one in view, or none at either end of the queue. */
export function stepped(queue: readonly OpenCall[], at: string, by: 1 | -1): OpenCall | null {
  const i = queue.findIndex((c) => c.id === at)
  return i < 0 ? null : (queue[i + by] ?? null)
}

/** What this browser keeps of the calls that were put off, under this name. */
export const LATER_KEPT = 'it.calls.later'
/** The calls that were put off in this browser, as it keeps them. */
export function laterKept(): string[] {
  try {
    const said: unknown = JSON.parse(localStorage.getItem(LATER_KEPT) ?? '[]')
    return Array.isArray(said) ? said.filter((x): x is string => typeof x === 'string').slice(-200) : []
  } catch {
    return []
  }
}
export function keepLater(later: readonly string[]): void {
  try {
    if (later.length) localStorage.setItem(LATER_KEPT, JSON.stringify(later))
    else localStorage.removeItem(LATER_KEPT)
  } catch {
    // A browser that keeps nothing puts a call off for as long as the tab is open
  }
}

/** The share of the view's height the small page of a call is given at most. */
export const MOST_OF_VIEW = 0.62
/** What is left of the view for the bar above, the window's own head and the room under it. */
const AROUND = 190
/** How tall a call that is its sentence alone is drawn, where the browser has not measured it. */
export const SENTENCE_ROOM = 132

/** The most room the window gives a small page, in a view so tall. */
export const mostRoom = (viewHeight: number): number =>
  Math.max(CALL_FRAME.minHeight, Math.min(CALL_FRAME.maxHeight, Math.floor(Math.min(viewHeight * MOST_OF_VIEW, viewHeight - AROUND))))

/**
 * How tall the tallest call the window has measured is, and never less than it was before
 * (`held`): the window only grows while its queue is open, so that its head never moves down
 * under the pointer as the person goes from one call to the next.
 */
export function tallestOf(heights: Iterable<number>, held = 0): number {
  let tallest = Math.max(held, CALL_FRAME.minHeight)
  for (const h of heights) if (Number.isFinite(h) && h > tallest) tallest = h
  return Math.ceil(tallest)
}

/** The room the window gives the call in view: that of its tallest call, up to `mostRoom`. */
export const roomFor = (tallest: number, viewHeight: number): number => Math.max(CALL_FRAME.minHeight, Math.min(Math.ceil(tallest), mostRoom(viewHeight)))

/** How many small pages the window frames at once, to know the tallest before the person goes through them. A call after these is measured when it is first in view. */
export const FRAMED_AT_ONCE = 8

/**
 * The calls whose small pages the window frames, `FRAMED_AT_ONCE` at most: the one in view, the
 * one just answered (`keep`) while Sent is said, the ones framed already for as long as they are
 * open, and then the first of the queue. Where the one in view is new and there is no room, the
 * one framed longest ago that is out of sight goes first, since a small page out of sight answers
 * nothing and its height is already known. In the order they were first framed, since a frame
 * that is moved in the document is loaded again.
 */
export function framedOf(queue: readonly OpenCall[], at: string | null, before: readonly string[], keep: string | null = null): string[] {
  const open = new Map(queue.map((c) => [c.id, c]))
  const framed = before.filter((id) => open.get(id)?.framed || id === keep)
  const add = (id: string) => {
    if (open.get(id)?.framed && !framed.includes(id)) framed.push(id)
  }
  if (at) add(at)
  while (framed.length > FRAMED_AT_ONCE) {
    const out = framed.findIndex((id) => id !== at && id !== keep)
    if (out < 0) break
    framed.splice(out, 1)
  }
  for (const c of queue) {
    if (framed.length >= FRAMED_AT_ONCE) break
    add(c.id)
  }
  return framed
}

/** What the count says: how many pages need the person. */
export const needSaid = (n: number): string => `${n} ${n === 1 ? 'needs' : 'need'} you`

/**
 * What the bar of an opened page says of the other pages that need the person, and the first of
 * them, which it leads to. `mine` picks the calls of the page that is open. Nothing where no
 * other page needs the person.
 */
export function othersNeed(
  open: readonly OpenCall[],
  mine: (c: OpenCall) => boolean,
  later: readonly string[] = [],
): { said: string; n: number; first: OpenCall } | null {
  const others = queued(
    open.filter((c) => !mine(c)),
    later,
  )
  const first = others[0]
  if (!first) return null
  const n = others.length
  return { n, first, said: open.some(mine) ? `${n} more ${n === 1 ? 'needs' : 'need'} you` : needSaid(n) }
}
