// How tall this document is, told to a site that frames the small page of a call.
//
// An agent calls for the person with `it attention`, and may give the call a small page of its
// own. The site shows that page in a frame as tall as the page is, within what it has room for,
// so this script tells it the document's height: once the document can be measured, and whenever
// its height changes, no more often than `CALL_FRAME.everyMs`.
//
// Nothing of this runs until the site's channel says that it frames a call (`call: true`), which
// a page shown by itself, a card's small picture of a page and a site from before calls do not
// say. What is measured is where the last of what the body holds ends, and not how tall the
// window is, so that the frame can also be made shorter: a document's own height is never less
// than its window's.
import { CALL_FRAME, type PageToSite } from '@it/protocol'

/** How often the document is looked at whatever it says or does not, for what changes its height without a word. */
const LOOK_EVERY_MS = 1000

/** Where what the body holds ends, in the document's own CSS pixels from its top, with the body's own edge under it. Nothing where there is no body yet. */
function measured(): number | null {
  const body = document.body
  if (!body) return null
  const held = document.createRange()
  held.selectNodeContents(body)
  const bottom = held.getBoundingClientRect().bottom + (window.scrollY || 0)
  const style = getComputedStyle(body)
  const edge = ['paddingBottom', 'borderBottomWidth', 'marginBottom'].reduce((n, side) => n + (Number.parseFloat(style[side as 'paddingBottom']) || 0), 0)
  const height = Math.ceil(bottom + edge)
  return Number.isFinite(height) && height > 0 ? height : null
}

/**
 * The height of this document. `send` hands a message to the site over the channel in use, and
 * sends nothing where there is none.
 */
export function tallness(send: (message: PageToSite) => void) {
  let telling = false
  /** What the site was last told over this channel, so that only a change is sent. */
  let said: number | undefined
  let saidAt = Number.NEGATIVE_INFINITY
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let looking: ReturnType<typeof setInterval> | undefined

  /** Asks for a look at the next frame the browser draws, and no sooner than `CALL_FRAME.everyMs` after the site was last told. */
  function soon(): void {
    if (!telling || frame || timer !== undefined) return
    const wait = saidAt + CALL_FRAME.everyMs - performance.now()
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
    const height = measured()
    if (height === null || height === said) return
    said = height
    saidAt = performance.now()
    send({ type: 'it:height', height })
  }

  const changes = new MutationObserver(soon)
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(soon) : null

  function stop(): void {
    telling = false
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    clearTimeout(timer)
    timer = undefined
    clearInterval(looking)
    looking = undefined
    changes.disconnect()
    sizes?.disconnect()
    removeEventListener('load', soon)
    removeEventListener('resize', soon)
    document.fonts?.removeEventListener?.('loadingdone', soon)
    said = undefined
    saidAt = Number.NEGATIVE_INFINITY
  }

  return {
    /** The site has handed over its channel, and said whether it frames the small page of a call. */
    opened(frames: boolean): void {
      stop()
      if (!frames) return
      telling = true
      changes.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
      if (document.documentElement) sizes?.observe(document.documentElement)
      addEventListener('load', soon)
      addEventListener('resize', soon)
      document.fonts?.addEventListener?.('loadingdone', soon)
      looking = setInterval(soon, LOOK_EVERY_MS)
      soon()
    },
    /** The channel to the site was lost. The height is told again over the next one. */
    lost(): void {
      stop()
    },
  }
}
