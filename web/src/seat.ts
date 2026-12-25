// Where the seat of a workspace's agent is drawn over the workspace's page.
//
// The seat is the site's own: the box where the agent is, with whether it is working, its latest
// words and a place to type to it. It is drawn above the page's frame, never inside it, so that
// what is typed there is the site's and never the page's. A page may say where it wants it, with
// an element that carries `data-it-agent`, and the script in the page tells the site that
// element's box in the page's own pixels (`it:seat`). This module turns that into a place over
// the frame in the site's own pixels, and decides whether the seat is placed there or floats in
// the frame's corner: it floats where the page has no such element, where none of one is to be
// seen, and where what is seen of it is smaller than `SEAT.minWidth` by `SEAT.minHeight`.
//
// Nothing the page says is believed beyond that. What it says is held to plain numbers, cut to
// the frame, so that the seat never lies over anything of the site's own, and laid out once on
// the site's next frame however often it is said.
//
// A seat is never transparent to a pointer: nothing pressed where it is drawn reaches the page.
// Each time it changes where or how it is drawn (it appears, it moves, it changes size, it goes
// between placed and floating, or the view draws it otherwise, as open or with a question), it
// settles for `SEAT_STILL_MS` after the last such change, and while it settles the view covers it
// with a shield of the site's own that swallows every press and key (`still` is false). So a page
// cannot slide the seat under a click meant for the page and have it land on the seat, nor pass a
// click through the seat to itself. A page that moves the seat more than `SEAT_MOVES.most` times
// within `SEAT_MOVES.withinMs` is followed no longer: the seat floats in the frame's corner for
// the rest of that showing of the page, settling once more as it goes there, and can be used.
//
// A showing that draws a seat is given a `SeatSpot` (mount.tsx), which says `seat: true` on the
// page's channel and tells the page whether the seat is shown. The view that draws the seat
// holds the same spot, by `useSeat`, and lays the seat's container by the style it gives.
import { SEAT, type SeatRect, type SiteToPage } from '@it/protocol'
import type { CSSProperties, RefObject } from 'react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { onceDrawnFor } from './still'

/** How far from the corner of the page's frame a seat that floats is laid. */
export const SEAT_MARGIN = 16
/** How long after the last change of where or how it is drawn a seat settles, shielded, before it takes a press or a key. */
export const SEAT_STILL_MS = 600
/** A page that moves the seat more than `most` times within `withinMs` is followed no longer, for the rest of that showing. */
export const SEAT_MOVES = { most: 12, withinMs: 10_000 } as const

/** A box, in the pixels of whatever holds the seat. */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/**
 * What the site measures to lay the seat: where the inside of the page's frame is, which is what
 * the page's pixels are counted from, how many of the seat's pixels one of the page's is across
 * and down, and the size of the inside of what holds the seat. All in the pixels of what holds
 * the seat, from the inside of its border.
 */
export interface Measured {
  frame: Box
  scaleX: number
  scaleY: number
  holder: { width: number; height: number }
}

/** Where the seat is laid: over the page's place for it, or floating in the frame's corner, so far from the holder's right and bottom edges. */
export type Where = ({ placed: true } & Box) | { placed: false; right: number; bottom: number }

/** What the view lays the seat's container by. */
export interface SeatPlace {
  /** Whether the seat is laid over the page's place for it, rather than floating in a corner. */
  placed: boolean
  /** Whether it has settled since it last changed where or how it is drawn. While it has not, the view shields it. */
  still: boolean
  /** The container's position, and its size where it is placed. Where it floats, its size is the view's own. */
  style: CSSProperties
}

/** Whether something is a number that a place on the screen can be. */
const sane = (n: unknown, low: number, high: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= low && n <= high

/**
 * What a page said of where it wants the seat: a box of plain numbers, or nothing. `undefined`
 * where what it said is not one or the other, which is passed over.
 */
export function seatRectOf(said: unknown): SeatRect | null | undefined {
  if (said === null) return null
  if (typeof said !== 'object') return undefined
  const { x, y, width, height } = said as Record<string, unknown>
  if (!sane(x, -1_000_000, 1_000_000) || !sane(y, -1_000_000, 1_000_000) || !sane(width, 0, 1_000_000) || !sane(height, 0, 1_000_000)) return undefined
  return { x, y, width, height }
}

/**
 * Where the seat goes, from the box the page gave in its own pixels and what the site measured:
 * that box in the holder's pixels, cut to the frame, where what is left has room for the seat;
 * and otherwise floating in the frame's bottom right corner.
 */
export function whereSeat(rect: SeatRect | null, m: Measured): Where {
  const floating: Where = {
    placed: false,
    right: Math.round(m.holder.width - (m.frame.left + m.frame.width) + SEAT_MARGIN),
    bottom: Math.round(m.holder.height - (m.frame.top + m.frame.height) + SEAT_MARGIN),
  }
  if (!rect) return floating
  // Never outside the frame: the page says where in its own window, and nowhere else
  const left = Math.max(m.frame.left + rect.x * m.scaleX, m.frame.left)
  const top = Math.max(m.frame.top + rect.y * m.scaleY, m.frame.top)
  const right = Math.min(m.frame.left + (rect.x + rect.width) * m.scaleX, m.frame.left + m.frame.width)
  const bottom = Math.min(m.frame.top + (rect.y + rect.height) * m.scaleY, m.frame.top + m.frame.height)
  if (!(right - left >= SEAT.minWidth && bottom - top >= SEAT.minHeight)) return floating
  const at = { left: Math.round(left), top: Math.round(top) }
  return { placed: true, ...at, width: Math.round(right) - at.left, height: Math.round(bottom) - at.top }
}

/**
 * The style the seat's container is laid by, there. It always takes a pointer, settled or not:
 * what keeps a settling seat from being pressed is the view's shield over it, and nothing pressed
 * where the seat is drawn passes through to the page.
 */
export function seatStyle(where: Where): CSSProperties {
  return where.placed
    ? { position: 'absolute', left: 0, top: 0, transform: `translate(${where.left}px, ${where.top}px)`, width: where.width, height: where.height }
    : { position: 'absolute', right: where.right, bottom: where.bottom }
}

const same = (a: Where, b: Where): boolean =>
  a.placed && b.placed
    ? a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height
    : !a.placed && !b.placed && a.right === b.right && a.bottom === b.bottom

/** What a holder and a frame measure on the screen now, or nothing where either is missing or has no size. */
export function measure(holder: HTMLElement | null, frame: HTMLIFrameElement | null): Measured | null {
  if (!holder || !frame || !holder.isConnected || !frame.isConnected) return null
  const h = holder.getBoundingClientRect()
  const f = frame.getBoundingClientRect()
  if (!(f.width > 0 && f.height > 0)) return null
  // How much larger or smaller each is drawn than it is laid out, as a transform draws it
  const hx = holder.offsetWidth > 0 ? h.width / holder.offsetWidth : 1
  const hy = holder.offsetHeight > 0 ? h.height / holder.offsetHeight : 1
  const fx = frame.offsetWidth > 0 ? f.width / frame.offsetWidth : 1
  const fy = frame.offsetHeight > 0 ? f.height / frame.offsetHeight : 1
  return {
    frame: {
      left: (f.left + frame.clientLeft * fx - h.left) / hx - holder.clientLeft,
      top: (f.top + frame.clientTop * fy - h.top) / hy - holder.clientTop,
      width: (frame.clientWidth * fx) / hx,
      height: (frame.clientHeight * fy) / hy,
    },
    scaleX: fx / hx,
    scaleY: fy / hy,
    holder: { width: holder.clientWidth, height: holder.clientHeight },
  }
}

/** Before anything is measured: floating in the corner of a frame that fills what holds it, as it usually does. */
const FLOATING: SeatPlace = { placed: false, still: true, style: { position: 'absolute', right: SEAT_MARGIN, bottom: SEAT_MARGIN } }

/**
 * The seat of one workspace's page, shared by the showing (mount.tsx), which hears where the page
 * wants it and tells the page whether it is shown, and the view that draws it (`useSeat`), which
 * says what holds it and lays it by `place()`.
 */
export class SeatSpot {
  /** Where the page last said it wants the seat, in its own pixels. */
  private rect: SeatRect | null = null
  private frame: (() => HTMLIFrameElement | null) | null = null
  private holder: HTMLElement | null = null
  /** Tells the page whether the seat is shown, over the channel in use. */
  private tellPage: ((message: SiteToPage) => void) | null = null
  private drawn = true
  private where: Where | null = null
  private still = true
  /** When the page last moved the seat, the newest last, within `SEAT_MOVES.withinMs`. */
  private moves: number[] = []
  /** The page moved the seat too often in this showing: it floats, whatever the page says. */
  private unfollowed = false
  /** What the page said when the seat was last laid, to tell a move of the page's from a change of the window's. */
  private laidFor: SeatRect | null = null
  private readonly clock: () => number
  /** Calls off the settling that goes on. */
  private settling: () => void = () => {}
  private drawing: number | null = null
  private snapshot: SeatPlace = FLOATING
  private readonly hearers = new Set<() => void>()
  private readonly measureNow: (holder: HTMLElement | null, frame: HTMLIFrameElement | null) => Measured | null
  private readonly nextFrame: (fn: () => void) => number
  private readonly cancelFrame: (handle: number) => void

  constructor(
    options: {
      measure?: (holder: HTMLElement | null, frame: HTMLIFrameElement | null) => Measured | null
      frames?: { next: (fn: () => void) => number; cancel: (handle: number) => void }
      now?: () => number
    } = {},
  ) {
    this.clock = options.now ?? (() => performance.now())
    this.measureNow = options.measure ?? measure
    this.nextFrame = options.frames?.next ?? ((fn) => requestAnimationFrame(fn))
    this.cancelFrame = options.frames?.cancel ?? ((handle) => cancelAnimationFrame(handle))
  }

  // ---------- the showing's side (mount.tsx) ----------

  /**
   * A showing of the page has begun with this spot: `frame` gives the page's frame as it is now,
   * and `tell` speaks to the page over the channel in use. Returns how to end it.
   */
  attach(frame: () => HTMLIFrameElement | null, tell: (message: SiteToPage) => void): () => void {
    const wasShown = this.shown
    this.frame = frame
    this.tellPage = tell
    // A new showing of the page is followed afresh
    this.unfollowed = false
    this.moves = []
    if (this.shown !== wasShown) tell({ type: 'it:seat', shown: this.shown })
    this.soon()
    return () => {
      if (this.frame !== frame) return
      this.frame = null
      this.tellPage = null
      this.rect = null
      this.soon()
    }
  }

  /** Whether the seat is drawn over the page now, as the page is told. */
  get shown(): boolean {
    return this.frame !== null && this.drawn
  }

  /** A message from the page. Says whether it was about the seat, and so taken here. */
  take(message: unknown): boolean {
    const said = message as { type?: unknown; rect?: unknown } | null
    if (said?.type !== 'it:seat') return false
    const rect = seatRectOf(said.rect)
    if (rect === undefined) return true
    this.rect = rect
    this.soon()
    return true
  }

  /** The page's document is gone: until the next one says, the seat floats. */
  clear(): void {
    if (this.rect === null) return
    this.rect = null
    this.soon()
  }

  // ---------- the view's side (useSeat) ----------

  /** What holds the seat and the page's frame both, which the seat is laid in. Returns how to let go of it. */
  within(holder: HTMLElement | null): () => void {
    this.holder = holder
    const resized = () => this.soon()
    const sizes = holder && typeof ResizeObserver === 'function' ? new ResizeObserver(resized) : null
    sizes?.observe(holder as HTMLElement)
    window.addEventListener('resize', resized)
    this.soon()
    return () => {
      sizes?.disconnect()
      window.removeEventListener('resize', resized)
      if (this.holder === holder) this.holder = null
    }
  }

  /** Whether the view draws the seat at all, which the page is told: it is, unless the view says otherwise. */
  show(drawn: boolean): void {
    const was = this.shown
    this.drawn = drawn
    if (this.shown !== was) this.tellPage?.({ type: 'it:seat', shown: this.shown })
  }

  /** Whether the page moved the seat too often in this showing, so that it floats whatever the page says. */
  get followsPage(): boolean {
    return !this.unfollowed
  }

  /** The view draws the seat otherwise (open, closed, with a question): it settles again, shielded, before it takes a press. */
  unsettle(): void {
    if (!this.where) return
    this.settle()
  }

  /** Where to lay the seat now. The same object until it changes. */
  readonly place = (): SeatPlace => this.snapshot

  /** Hears each change of `place()`. Returns how to stop hearing. */
  readonly subscribe = (fn: () => void): (() => void) => {
    this.hearers.add(fn)
    return () => this.hearers.delete(fn)
  }

  /** Lays the seat once more on the site's next frame. */
  soon(): void {
    if (this.drawing !== null) return
    this.drawing = this.nextFrame(() => {
      this.drawing = null
      this.draw()
    })
  }

  /** Stops everything it began. */
  dispose(): void {
    if (this.drawing !== null) this.cancelFrame(this.drawing)
    this.drawing = null
    this.settling()
  }

  private draw(): void {
    const measured = this.measureNow(this.holder, this.frame?.() ?? null)
    if (!measured) return
    const where = whereSeat(this.unfollowed ? null : this.rect, measured)
    const pageMoved = this.rect !== this.laidFor
    this.laidFor = this.rect
    if (this.where && same(this.where, where)) return
    // Counted where the page said something new: one that keeps moving the seat is followed no longer
    if (this.where && pageMoved && !this.unfollowed) {
      const now = this.clock()
      this.moves = [...this.moves.filter((at) => now - at < SEAT_MOVES.withinMs), now]
      if (this.moves.length > SEAT_MOVES.most) {
        this.unfollowed = true
        this.where = whereSeat(null, measured)
        this.settle()
        return
      }
    }
    this.where = where
    this.settle()
  }

  /** The seat settles, shielded, for `SEAT_STILL_MS` from now. */
  private settle(): void {
    this.still = false
    this.settling()
    this.settling = onceDrawnFor(SEAT_STILL_MS, () => {
      this.still = true
      this.publish()
    })
    this.publish()
  }

  private publish(): void {
    if (!this.where) return
    this.snapshot = { placed: this.where.placed, still: this.still, style: seatStyle(this.where) }
    for (const fn of [...this.hearers]) fn()
  }
}

/**
 * The seat of a workspace's page, for the view that draws it. `holder` is the element that holds
 * both the page's showing and the seat's container, which is laid in it with `position:
 * absolute`: the holder is to be positioned itself, and not to scroll. Give `spot` to the page's
 * `Mount` as its `seat`, and lay the seat's container by `style`.
 */
export function useSeat(holder: RefObject<HTMLElement | null>): SeatPlace & { spot: SeatSpot } {
  const [spot] = useState(() => new SeatSpot())
  useEffect(() => spot.within(holder.current), [spot, holder])
  useEffect(() => () => spot.dispose(), [spot])
  const place = useSyncExternalStore(spot.subscribe, spot.place)
  return { spot, ...place }
}
