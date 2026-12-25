// Where the site's own bar ends, and how tall the pill's first-use note stands over the pill,
// measured as they are drawn and kept as properties of the document, for whatever must keep clear
// of them: the notifications, the tray, the first screen, the large composer, and the keys as they
// move through what scrolls. A fixed number was wrong somewhere: the bar over the site takes two or
// three rows on a narrower window, a notice can stand above a page's bar, and the note stands over
// the pill only until it is closed.

/** Which element writes each property: the last to be drawn, and no other once it has gone. */
const writers = new Map<string, Element>()

/**
 * A ref that keeps `prop` on the document at what `measure` gives for the element it is given,
 * for as long as that element is drawn, and takes it away once it is not, so that the stylesheet
 * falls back to its own number. It is measured again whenever the element or `also`, what holds
 * it, changes size. Made once, outside any component, so that React gives it each element once.
 */
export function measuring(prop: string, measure: (el: HTMLElement) => number, also?: (el: HTMLElement) => Element | null) {
  return (el: HTMLElement | null) => {
    if (!el) return
    const root = document.documentElement
    const write = () => {
      if (writers.get(prop) === el) root.style.setProperty(prop, `${Math.round(measure(el))}px`)
    }
    writers.set(prop, el)
    write()
    const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(write) : null
    sized?.observe(el)
    const holder = also?.(el)
    if (holder) sized?.observe(holder)
    return () => {
      sized?.disconnect()
      if (writers.get(prop) !== el) return
      writers.delete(prop)
      root.style.removeProperty(prop)
    }
  }
}

/**
 * Where a bar at the top of the screen ends, as `--bar-h`: the top of what holds it, which a notice
 * above a page's bar moves down, and the bar's own height, however many rows it has. Taken from
 * what holds it and not from where the bar is drawn, since the site's bar on a phone scrolls away
 * with the page, and is measured as it stands with the page at its top.
 */
export const barEdge = measuring(
  '--bar-h',
  (el) => (el.parentElement?.getBoundingClientRect().top ?? 0) + el.offsetHeight,
  (el) => el.parentElement,
)

/** How tall the notices under the site's bar stand, as `--notices-h`, for the first screen, which is drawn over them, to begin under them, and for a notification to come under them, clear of their buttons. */
export const noticesEdge = measuring('--notices-h', (el) => el.offsetHeight)
