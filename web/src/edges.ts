// Where the site's own bar ends, how tall the pill's first-use note stands over the pill, and how
// much of the window's foot a keyboard lies over, measured as they are drawn and kept as properties
// of the document, for whatever must keep clear of them: the notifications, the tray, the first
// screen, the composer, a workspace's box and its seat, and the keys as they move through what
// scrolls. A fixed number was wrong somewhere: the bar over the site takes two or three rows on a
// narrower window, a notice can stand above a page's bar, and the note stands over the pill only
// until it is closed.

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

/**
 * How much of the window's foot a keyboard lies over now: a phone's or a tablet's may lie over the
 * window and not make it smaller. A page drawn larger by two fingers shows less of the window with
 * no keyboard there, so the height in view is counted as it would be at its own size.
 */
export function keyboardOver(): number {
  const view = window.visualViewport
  return view ? Math.max(0, Math.round(innerHeight - view.height * view.scale - view.offsetTop)) : 0
}

/**
 * Keeps how much of the window's foot a keyboard lies over as `--kb`, until what it answers is
 * called: what is typed in at the foot, the composer, a workspace's box and its open seat, is
 * lifted over it.
 */
export function keepKeyboardEdge(): (() => void) | undefined {
  const view = window.visualViewport
  if (!view) return
  const root = document.documentElement
  const tell = () => root.style.setProperty('--kb', `${keyboardOver()}px`)
  tell()
  view.addEventListener('resize', tell)
  view.addEventListener('scroll', tell)
  return () => {
    view.removeEventListener('resize', tell)
    view.removeEventListener('scroll', tell)
    root.style.removeProperty('--kb')
  }
}

/** How tall the notices under the site's bar stand, as `--notices-h`, for the first screen, which is drawn over them, to begin under them, and for a notification to come under them, clear of their buttons. */
export const noticesEdge = measuring('--notices-h', (el) => el.offsetHeight)
