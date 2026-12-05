// Where the seat of a workspace's agent is laid over its page, in a stand-in browser. What it must
// get right: what a page says is taken only as a box of plain numbers, the seat is laid in the
// site's own pixels over the page's place for it and never outside the page's frame, it floats
// in the frame's corner where the page has no place for it with room, it is laid once a frame
// however often the page speaks, it takes no pointer for a moment after its place changes, and
// the page is told whether the seat is shown.
import { SEAT, type SiteToPage } from '@it/protocol'
import { act, createElement, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { type Measured, measure, SEAT_MARGIN, SEAT_MOVES, SEAT_STILL_MS, SeatSpot, seatRectOf, seatStyle, useSeat, whereSeat } from './seat'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** A page's frame of 1000 by 700 under a bar 48 high, in a holder that is the whole window, drawn as it is laid out. */
const BARRED: Measured = { frame: { left: 0, top: 48, width: 1000, height: 700 }, scaleX: 1, scaleY: 1, holder: { width: 1000, height: 748 } }

afterEach(() => {
  vi.useRealTimers()
})

describe('what a page says of where it wants the seat', () => {
  test('is a box of plain numbers, or nothing, and anything else is passed over', () => {
    expect(seatRectOf({ x: 10, y: 20.5, width: 300, height: 100 })).toEqual({ x: 10, y: 20.5, width: 300, height: 100 })
    expect(seatRectOf({ x: 10, y: 20, width: 300, height: 100, more: 'kept out' })).toEqual({ x: 10, y: 20, width: 300, height: 100 })
    expect(seatRectOf(null)).toBeNull()
    for (const said of [
      undefined,
      'here',
      12,
      [],
      { x: 10, y: 20, width: 300 },
      { x: '10', y: 20, width: 300, height: 100 },
      { x: Number.NaN, y: 20, width: 300, height: 100 },
      { x: 10, y: Number.POSITIVE_INFINITY, width: 300, height: 100 },
      { x: 10, y: 20, width: -300, height: 100 },
      { x: 10, y: 20, width: 300, height: 1e9 },
    ])
      expect(seatRectOf(said)).toBeUndefined()
  })
})

describe('where the seat goes', () => {
  test('over the page’s place for it, in the site’s own pixels, from where the page’s frame is', () => {
    expect(whereSeat({ x: 10, y: 20, width: 300, height: 140 }, BARRED)).toEqual({ placed: true, left: 10, top: 68, width: 300, height: 140 })
  })

  test('in the frame’s bottom right corner where the page has no place for it', () => {
    expect(whereSeat(null, BARRED)).toEqual({ placed: false, right: SEAT_MARGIN, bottom: SEAT_MARGIN })
    // A frame that does not reach the holder's edges: the corner is the frame's, not the holder's
    expect(whereSeat(null, { ...BARRED, holder: { width: 1200, height: 800 } })).toEqual({ placed: false, right: 200 + SEAT_MARGIN, bottom: 52 + SEAT_MARGIN })
  })

  test(`in the corner where the page’s place is smaller than ${SEAT.minWidth} by ${SEAT.minHeight}, and over it from that size up`, () => {
    expect(whereSeat({ x: 0, y: 0, width: SEAT.minWidth - 1, height: 400 }, BARRED).placed).toBe(false)
    expect(whereSeat({ x: 0, y: 0, width: 400, height: SEAT.minHeight - 1 }, BARRED).placed).toBe(false)
    expect(whereSeat({ x: 0, y: 0, width: SEAT.minWidth, height: SEAT.minHeight }, BARRED)).toEqual({
      placed: true,
      left: 0,
      top: 48,
      width: SEAT.minWidth,
      height: SEAT.minHeight,
    })
  })

  test('never outside the page’s frame, whatever the page says: what lies outside it is cut off, and what is left must have room', () => {
    // Over the bar and past the frame's right edge, as a page that lies would say
    expect(whereSeat({ x: 800, y: -40, width: 400, height: 200 }, BARRED)).toEqual({ placed: false, right: SEAT_MARGIN, bottom: SEAT_MARGIN })
    expect(whereSeat({ x: 700, y: -40, width: 400, height: 200 }, BARRED)).toEqual({ placed: true, left: 700, top: 48, width: 300, height: 160 })
    expect(whereSeat({ x: -5000, y: -5000, width: 100_000, height: 100_000 }, BARRED)).toEqual({ placed: true, left: 0, top: 48, width: 1000, height: 700 })
    expect(whereSeat({ x: 2000, y: 2000, width: 300, height: 100 }, BARRED).placed).toBe(false)
  })

  test('in a frame drawn smaller than it is laid out, the page’s pixels are the frame’s, and room is counted in the site’s', () => {
    const half: Measured = { frame: { left: 20, top: 30, width: 500, height: 350 }, scaleX: 0.5, scaleY: 0.5, holder: { width: 600, height: 400 } }
    expect(whereSeat({ x: 100, y: 100, width: 300, height: 100 }, half).placed).toBe(false)
    expect(whereSeat({ x: 100, y: 100, width: 600, height: 280 }, half)).toEqual({ placed: true, left: 70, top: 80, width: 300, height: 140 })
  })

  test('on whole pixels of the site’s', () => {
    expect(whereSeat({ x: 10.4, y: 20.6, width: 300.3, height: 140.2 }, BARRED)).toEqual({ placed: true, left: 10, top: 69, width: 301, height: 140 })
  })
})

describe('the style the seat is laid by', () => {
  test('placed, it has the place’s position and size; floating, a position from the corner and a size of its own', () => {
    expect(seatStyle({ placed: true, left: 10, top: 68, width: 300, height: 100 })).toEqual({
      position: 'absolute',
      left: 0,
      top: 0,
      transform: 'translate(10px, 68px)',
      width: 300,
      height: 100,
    })
    expect(seatStyle({ placed: false, right: 16, bottom: 16 })).toEqual({ position: 'absolute', right: 16, bottom: 16 })
  })

  test('never lets a press through to the page: it is never laid transparent to a pointer', () => {
    expect(seatStyle({ placed: true, left: 10, top: 68, width: 300, height: 140 }).pointerEvents).toBeUndefined()
    expect(seatStyle({ placed: false, right: 16, bottom: 16 }).pointerEvents).toBeUndefined()
  })
})

describe('what the site measures', () => {
  /** Gives an element the box a browser would, in a stand-in browser that lays nothing out. */
  function laid(el: HTMLElement, box: { left: number; top: number; width: number; height: number }, own: Record<string, number>) {
    el.getBoundingClientRect = () => ({ ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON: () => box })
    for (const [name, value] of Object.entries(own)) Object.defineProperty(el, name, { configurable: true, value })
  }

  test('is where the inside of the frame is in the holder, from inside the holder’s border, and how much larger the frame is drawn than the holder', () => {
    const holder = document.body.appendChild(document.createElement('div'))
    const frame = holder.appendChild(document.createElement('iframe'))
    laid(
      holder,
      { left: 100, top: 50, width: 1002, height: 750 },
      { offsetWidth: 1002, offsetHeight: 750, clientWidth: 1000, clientHeight: 748, clientLeft: 1, clientTop: 1 },
    )
    laid(
      frame,
      { left: 101, top: 99, width: 1000, height: 700 },
      { offsetWidth: 1000, offsetHeight: 700, clientWidth: 1000, clientHeight: 700, clientLeft: 0, clientTop: 0 },
    )
    expect(measure(holder, frame)).toEqual({
      frame: { left: 0, top: 48, width: 1000, height: 700 },
      scaleX: 1,
      scaleY: 1,
      holder: { width: 1000, height: 748 },
    })
    // The whole drawn at half its size, as a transform on something that holds both draws it: nothing changes in the holder's own pixels
    laid(
      holder,
      { left: 50, top: 25, width: 501, height: 375 },
      { offsetWidth: 1002, offsetHeight: 750, clientWidth: 1000, clientHeight: 748, clientLeft: 1, clientTop: 1 },
    )
    laid(
      frame,
      { left: 50.5, top: 49.5, width: 500, height: 350 },
      { offsetWidth: 1000, offsetHeight: 700, clientWidth: 1000, clientHeight: 700, clientLeft: 0, clientTop: 0 },
    )
    expect(measure(holder, frame)).toEqual({
      frame: { left: 0, top: 48, width: 1000, height: 700 },
      scaleX: 1,
      scaleY: 1,
      holder: { width: 1000, height: 748 },
    })
    // The frame alone drawn at half its size
    laid(
      frame,
      { left: 50.5, top: 49.5, width: 250, height: 175 },
      { offsetWidth: 1000, offsetHeight: 700, clientWidth: 1000, clientHeight: 700, clientLeft: 0, clientTop: 0 },
    )
    expect(measure(holder, frame)?.scaleX).toBe(0.5)
    holder.remove()
  })

  test('is nothing where there is no frame, or it is not in the document, or has no size', () => {
    const holder = document.body.appendChild(document.createElement('div'))
    const frame = document.createElement('iframe')
    expect(measure(holder, null)).toBeNull()
    expect(measure(holder, frame)).toBeNull()
    holder.append(frame)
    expect(measure(holder, frame)).toBeNull()
    holder.remove()
  })
})

describe('the seat of one page', () => {
  /** A spot whose measuring and frames the test holds: `draw()` runs the site's next frame. */
  function spot(measured: Measured | null = BARRED) {
    const frames: (() => void)[] = []
    const now = { measured }
    const seat = new SeatSpot({
      measure: () => now.measured,
      frames: { next: (fn) => frames.push(fn), cancel: () => {} },
      now: () => Date.now(),
    })
    const draw = () => {
      for (const fn of frames.splice(0)) fn()
    }
    return { seat, frames, draw, now }
  }
  const at = (x: number, y: number) => ({ type: 'it:seat', rect: { x, y, width: 300, height: 140 } })

  test('takes what the page says of the seat and nothing else, and passes over what is not a box', () => {
    const { seat, draw } = spot()
    expect(seat.take({ type: 'it:embed-end', id: 'e' })).toBe(false)
    expect(seat.take(null)).toBe(false)
    expect(seat.take({ type: 'it:seat', rect: { x: 'left' } })).toBe(true)
    draw()
    expect(seat.place().placed).toBe(false)
    seat.take(at(10, 20))
    draw()
    expect(seat.place().placed).toBe(true)
  })

  test('is laid once on the site’s next frame however often the page speaks, where the page said last', () => {
    const { seat, frames, draw } = spot()
    for (let i = 0; i < 100; i++) seat.take(at(i, 0))
    expect(frames.length).toBe(1)
    draw()
    expect(seat.place()).toMatchObject({
      placed: true,
      style: { position: 'absolute', left: 0, top: 0, transform: 'translate(99px, 48px)', width: 300, height: 140 },
    })
  })

  test('settles for a moment once it appears or its place has changed, and is the same place where nothing changed', () => {
    vi.useFakeTimers()
    const { seat, draw } = spot()
    seat.take(at(10, 20))
    draw()
    // Appearing is a change of where it is drawn: a press aimed at the page there lands nowhere
    expect(seat.place().still).toBe(false)
    vi.advanceTimersByTime(SEAT_STILL_MS)
    expect(seat.place().still).toBe(true)
    const first = seat.place()
    seat.take(at(10, 20))
    draw()
    expect(seat.place()).toBe(first)
    seat.take(at(400, 300))
    draw()
    expect(seat.place()).toMatchObject({ placed: true, still: false })
    expect(seat.place().style.pointerEvents).toBeUndefined()
    vi.advanceTimersByTime(SEAT_STILL_MS - 1)
    expect(seat.place().still).toBe(false)
    // Moved again meanwhile: the moment begins again
    seat.take(at(401, 300))
    draw()
    vi.advanceTimersByTime(SEAT_STILL_MS - 1)
    expect(seat.place().still).toBe(false)
    vi.advanceTimersByTime(1)
    expect(seat.place().still).toBe(true)
    expect(seat.place().style.pointerEvents).toBeUndefined()
    // Floating because the page took its place away is a change of place too
    seat.take({ type: 'it:seat', rect: null })
    draw()
    expect(seat.place()).toMatchObject({ placed: false, still: false })
    vi.advanceTimersByTime(SEAT_STILL_MS)
    // Drawn otherwise by the view, as when it opens, it settles again
    seat.unsettle()
    expect(seat.place().still).toBe(false)
    vi.advanceTimersByTime(SEAT_STILL_MS)
    expect(seat.place().still).toBe(true)
    vi.useRealTimers()
  })

  test(`a page that moves it more than ${SEAT_MOVES.most} times within ${SEAT_MOVES.withinMs / 1000} seconds is followed no longer, and it floats, settled, for the rest of that showing`, () => {
    vi.useFakeTimers()
    const { seat, draw } = spot()
    seat.attach(
      () => null,
      () => {},
    )
    seat.take(at(0, 0))
    draw()
    for (let i = 1; i <= SEAT_MOVES.most; i++) {
      vi.advanceTimersByTime(100)
      seat.take(at(i * 10, 0))
      draw()
      expect(seat.place().placed).toBe(true)
    }
    // One move more within the time: it floats, and settles there
    seat.take(at(500, 0))
    draw()
    expect(seat.place()).toMatchObject({ placed: false, still: false })
    expect(seat.followsPage).toBe(false)
    vi.advanceTimersByTime(SEAT_STILL_MS)
    expect(seat.place().still).toBe(true)
    // Whatever the page says now, it stays in its corner, usable
    seat.take(at(20, 20))
    draw()
    expect(seat.place()).toMatchObject({ placed: false, still: true })
    // A new showing of the page is followed afresh
    seat.attach(
      () => null,
      () => {},
    )
    seat.take(at(30, 30))
    draw()
    expect(seat.place().placed).toBe(true)
    vi.useRealTimers()
  })

  test('moves spread over more than that time are followed, as a box that moves now and then is', () => {
    vi.useFakeTimers()
    const { seat, draw } = spot()
    seat.take(at(0, 0))
    draw()
    for (let i = 1; i <= SEAT_MOVES.most * 3; i++) {
      vi.advanceTimersByTime(SEAT_MOVES.withinMs / SEAT_MOVES.most + 10)
      seat.take(at(i, 0))
      draw()
    }
    expect(seat.place().placed).toBe(true)
    expect(seat.followsPage).toBe(true)
    vi.useRealTimers()
  })

  test('floats once the page’s document is gone, until the next says where it goes', () => {
    const { seat, draw } = spot()
    seat.take(at(10, 20))
    draw()
    seat.clear()
    draw()
    expect(seat.place().placed).toBe(false)
  })

  test('is laid again when what holds it changes, and is left where it was while nothing can be measured', () => {
    const { seat, draw, now } = spot()
    seat.take(at(10, 20))
    draw()
    now.measured = { ...BARRED, frame: { ...BARRED.frame, top: 0 } }
    seat.soon()
    draw()
    expect(seat.place().style.transform).toBe('translate(10px, 20px)')
    now.measured = null
    seat.soon()
    draw()
    expect(seat.place().style.transform).toBe('translate(10px, 20px)')
  })

  test('tells whoever hears it each change, and stops when they stop hearing', () => {
    const { seat, draw } = spot()
    const heard = vi.fn()
    const stop = seat.subscribe(heard)
    seat.take(at(10, 20))
    draw()
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
    seat.take(at(20, 20))
    draw()
    expect(heard).toHaveBeenCalledTimes(1)
  })

  test('is shown while a showing has it and the view draws it, and the page is told each change', () => {
    const { seat, draw } = spot()
    expect(seat.shown).toBe(false)
    const told: SiteToPage[] = []
    const end = seat.attach(
      () => null,
      (message) => told.push(message),
    )
    expect(seat.shown).toBe(true)
    seat.show(false)
    seat.show(false)
    seat.show(true)
    expect(told).toEqual([
      { type: 'it:seat', shown: true },
      { type: 'it:seat', shown: false },
      { type: 'it:seat', shown: true },
    ])
    seat.take(at(10, 20))
    draw()
    expect(seat.place().placed).toBe(true)
    // The showing ends: what its page said goes with it
    end()
    expect(seat.shown).toBe(false)
    draw()
    expect(seat.place().placed).toBe(false)
  })
})

describe('useSeat, for the view that draws the seat', () => {
  test('gives one spot for as long as the view is there, holding what it is given to hold the seat, and a floating seat until it has been laid', async () => {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const seen: ReturnType<typeof useSeat>[] = []
    const within = vi.spyOn(SeatSpot.prototype, 'within')
    function View() {
      const holder = useRef<HTMLDivElement>(null)
      const seat = useSeat(holder)
      seen.push(seat)
      return createElement('div', { ref: holder, className: 'holder' })
    }
    await act(async () => root.render(createElement(View)))
    await act(async () => root.render(createElement(View)))
    expect(seen.length).toBeGreaterThanOrEqual(2)
    expect(new Set(seen.map((s) => s.spot)).size).toBe(1)
    expect(within).toHaveBeenCalledWith(host.querySelector('.holder'))
    expect(seen.at(-1)).toEqual({ spot: seen[0]!.spot, placed: false, still: true, style: { position: 'absolute', right: SEAT_MARGIN, bottom: SEAT_MARGIN } })
    await act(async () => root.unmount())
    host.remove()
    within.mockRestore()
  })
})
