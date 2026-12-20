// Where the page wants the seat of its workspace's agent.
//
// In a workspace the site draws the seat over the page: the small box where the agent is, with
// whether it is working, its latest words and a place to type to it. A page says where that goes
// by keeping an empty element with `data-it-agent` in its own layout. This script tells the site
// where that element is, in the page's own pixels from the top left of its window, whenever one
// appears, moves, changes size, is scrolled or goes, and no more often than `SEAT.everyMs`. The
// site decides where the seat is drawn: there, where there is room, and otherwise in a corner.
//
// Nothing of this runs until the site's channel says that it draws a seat (`seat: true`), which
// a page shown by itself, a card's small picture of a page and a site from before the seat do not
// say. Until a page has such an element, all that runs is a watch of the document for one. Once
// it has one, the script also hears the page scroll, the window change size, the element change
// size, and anything that changes the document, and looks once a second as well, for what moves
// the element without a word, as an animation does. What it hears asks for one look at the next
// frame the browser draws, so that however much happens the element is measured once a frame at
// most, and nothing is measured in the middle of what the page is doing. When the last such
// element goes, it goes back to watching for one.
import { cutOff, type PageToSite, SEAT, type SeatRect, type SiteToPage } from '@it/protocol'
import { shownWithin, windowEdges } from './embeds'

/** How often the page is looked at, while it has such an element, whatever it says or does not. */
const LOOK_EVERY_MS = 1000
/** What is put on the page's root while the site draws the seat over it, for the page's own styles to go by. */
const SHOWN_ATTRIBUTE = 'data-it-seat'

/**
 * The part of an element that can be seen now, in the page's own pixels: its box, cut by the
 * window and by each element that holds it and clips what it holds. Nothing where it has no box,
 * none of it can be seen, or it is hidden.
 */
function seen(el: Element): SeatRect | null {
  const shown =
    typeof el.checkVisibility === 'function'
      ? el.checkVisibility({ visibilityProperty: true })
      : el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
  if (!shown) return null
  const r = el.getBoundingClientRect()
  if (!(r.width > 0 && r.height > 0)) return null
  // A box that stays where it is on the screen is cut by the window alone
  const within = getComputedStyle(el).position === 'fixed' ? [windowEdges()] : shownWithin(el)
  const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  const cut = cutOff(box, within)
  if (!cut) return null
  const near = (n: number) => Math.round(n * 100) / 100
  const left = box.left + cut[3]
  const top = box.top + cut[0]
  return { x: near(left), y: near(top), width: near(box.right - cut[1] - left), height: near(box.bottom - cut[2] - top) }
}

/**
 * Where the seat goes: of the elements that carry the attribute, the first in the document's
 * order that is shown with room for the seat; else the first that is shown at all, as it is,
 * which the site will find too small; else nowhere.
 */
function wanted(all: NodeListOf<Element>): SeatRect | null {
  let small: SeatRect | null = null
  for (const el of all) {
    const rect = seen(el)
    if (!rect) continue
    if (rect.width >= SEAT.minWidth && rect.height >= SEAT.minHeight) return rect
    small ??= rect
  }
  return small
}

/**
 * The seat of this document. `send` hands a message to the site over the channel in use, and
 * sends nothing where there is none.
 */
export function seat(send: (message: PageToSite) => void) {
  /** Whether the site on the channel in use draws a seat, and so is told where it goes. */
  let telling = false
  /** Whether the site draws the seat over this page now, as it last said. */
  let shown = false
  const hearers: ((shown: boolean) => void)[] = []
  /** What the site was last told over this channel, as text, so that only a change is sent. */
  let said: string | undefined
  /** When it was told that, by this document's clock. */
  let saidAt = Number.NEGATIVE_INFINITY
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Whether the page has such an element, and so is followed rather than only watched for one. */
  let following = false
  let looking: ReturnType<typeof setInterval> | undefined
  /** The elements whose size is watched, which are those that carry the attribute. */
  let sized: Element[] = []

  /** Asks for a look at the next frame the browser draws, and no sooner than `SEAT.everyMs` after the site was last told. */
  function soon(): void {
    if (!telling || frame || timer !== undefined) return
    const wait = saidAt + SEAT.everyMs - performance.now()
    if (wait > 0)
      timer = setTimeout(() => {
        timer = undefined
        if (telling && !frame) frame = requestAnimationFrame(look)
      }, wait)
    else frame = requestAnimationFrame(look)
  }

  function look(): void {
    frame = 0
    if (!telling) return
    const all = document.querySelectorAll(SEAT.selector)
    follow(all)
    const rect = wanted(all)
    const text = JSON.stringify(rect)
    if (text === said) return
    said = text
    saidAt = performance.now()
    send({ type: 'it:seat', rect })
  }

  // What is heard while the page has such an element. Each only asks for a look.
  const changes = new MutationObserver(soon)
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(soon) : null
  const HEARD = ['scroll', 'load', 'transitionend', 'animationend'] as const
  function onVisible(): void {
    if (document.visibilityState === 'visible') soon()
  }

  /** Watches the document for an element that carries the attribute, and for nothing else. */
  function watchForOne(): void {
    changes.disconnect()
    changes.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: [SEAT.attribute] })
  }
  /** Hears whatever could move or resize such an element, while the page has one. */
  function hearAll(on: boolean): void {
    for (const kind of HEARD) {
      if (on) document.addEventListener(kind, soon, { capture: true, passive: true })
      else document.removeEventListener(kind, soon, { capture: true })
    }
    if (on) {
      changes.disconnect()
      changes.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
      addEventListener('resize', soon)
      document.addEventListener('visibilitychange', onVisible)
      document.fonts?.addEventListener?.('loadingdone', soon)
      looking = setInterval(soon, LOOK_EVERY_MS)
    } else {
      removeEventListener('resize', soon)
      document.removeEventListener('visibilitychange', onVisible)
      document.fonts?.removeEventListener?.('loadingdone', soon)
      clearInterval(looking)
      looking = undefined
    }
  }
  /** Follows the page closely while it has such an element, and only watches for one while it has none. */
  function follow(all: NodeListOf<Element>): void {
    if (sizes && (all.length !== sized.length || [...all].some((el, i) => el !== sized[i]))) {
      sizes.disconnect()
      sized = [...all]
      for (const el of sized) sizes.observe(el)
    }
    const has = all.length > 0
    if (has === following) return
    following = has
    hearAll(has)
    if (!has) watchForOne()
  }

  /** Stops everything: nothing is watched, heard or looked for. */
  function stop(): void {
    telling = false
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    clearTimeout(timer)
    timer = undefined
    changes.disconnect()
    sizes?.disconnect()
    sized = []
    if (following) hearAll(false)
    following = false
    said = undefined
    saidAt = Number.NEGATIVE_INFINITY
  }

  function shownSaid(now: boolean): void {
    if (now === shown) return
    shown = now
    const root = document.documentElement
    if (now) root?.setAttribute(SHOWN_ATTRIBUTE, '')
    else root?.removeAttribute(SHOWN_ATTRIBUTE)
    for (const hear of [...hearers]) tell(hear)
  }
  function tell(hear: (shown: boolean) => void): void {
    try {
      hear(shown)
    } catch {
      console.error('[It] an onSeat handler threw')
    }
  }

  return {
    /** The site has handed over its channel, and said whether it draws a seat. */
    opened(draws: boolean): void {
      stop()
      if (!draws) {
        shownSaid(false)
        return
      }
      telling = true
      watchForOne()
      // The first look tells the site where the seat goes, or that it goes nowhere yet
      soon()
    },
    /** The channel to the site was lost. Where the seat goes is told again over the next one. */
    lost(): void {
      stop()
    },
    /** A message from the site, where it is about the seat. Says whether it was. */
    received(message: SiteToPage): boolean {
      if (message.type !== 'it:seat') return false
      shownSaid(message.shown === true)
      return true
    },
    /** Whether the site draws the seat over this page now. */
    get shown(): boolean {
      return shown
    },
    /**
     * `It.onSeat(fn)`: calls `fn(shown)` whenever whether the site draws the seat over this page
     * changes, and at once where the site has said it does. Returns how to stop hearing.
     */
    onSeat(fn: (shown: boolean) => void): () => void {
      if (typeof fn !== 'function') throw new TypeError('It.onSeat(fn): give it a function, which is told whether the seat is shown.')
      hearers.push(fn)
      if (shown) queueMicrotask(() => hearers.includes(fn) && tell(fn))
      return () => {
        const i = hearers.indexOf(fn)
        if (i !== -1) hearers.splice(i, 1)
      }
    },
  }
}
