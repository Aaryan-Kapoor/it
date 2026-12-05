// The moment of starting: what the person typed leaves the home's start box and becomes their first
// words in the workspace's conversation, so that the eye is carried from one view to the other.
// The words are lifted out of the box into a copy of their own above everything, which outlives the
// home as the site goes to the workspace; the rest of the home fades meanwhile; and once the
// workspace has drawn its first words, the copy moves onto them and becomes them. A person who has
// asked their system for less motion is taken to the workspace at once, with nothing moving.

/** How long the rest of the home takes to fade before the workspace takes the window. */
export const LEAVE_MS = 240
/** How long the words take to move onto the workspace's first words. */
export const LAND_MS = 420
/** How long the lifted words wait for the workspace to show its first words before they go anyway. */
const WAIT_MS = 4000
/** The site's own `--ease-out`, which an animation made here cannot read from the stylesheet. */
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)'

interface Flight {
  key: string
  el: HTMLElement
  from: { left: number; top: number; width: number; fontSize: string }
}
let flight: Flight | null = null

const lessMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** The home fades while this is on the document: it is put there, and not on the home, since the home is drawn afresh as its list changes. */
const leaving = (on: boolean) => {
  if (on) document.documentElement.setAttribute('data-leaving', '')
  else document.documentElement.removeAttribute('data-leaving')
}

function letGo(f: Flight): void {
  if (flight === f) flight = null
  leaving(false)
  const gone = f.el.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' })
  if (gone) gone.onfinish = () => f.el.remove()
  else f.el.remove()
}

/**
 * Lifts what was typed out of the box, for the workspace `key` to take, and fades the rest of the
 * home. Answers once the home has faded, which is when the site is to go to the workspace: at once
 * where there is nothing to lift or the person asked for less motion.
 */
export function carryStart(key: string, from: HTMLElement | null, text: string): Promise<void> {
  if (!from || lessMotion() || typeof document === 'undefined' || typeof from.getBoundingClientRect !== 'function') return Promise.resolve()
  if (flight) letGo(flight)
  const r = from.getBoundingClientRect()
  if (r.width === 0) return Promise.resolve()
  const cs = getComputedStyle(from)
  const el = document.createElement('div')
  el.className = 'carry'
  el.setAttribute('aria-hidden', 'true')
  el.textContent = text
  Object.assign(el.style, {
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    fontSize: cs.fontSize,
    lineHeight: cs.lineHeight,
    letterSpacing: cs.letterSpacing,
  })
  document.body.append(el)
  const mine: Flight = { key, el, from: { left: r.left, top: r.top, width: r.width, fontSize: cs.fontSize } }
  flight = mine
  leaving(true)
  setTimeout(() => flight === mine && letGo(mine), WAIT_MS)
  return new Promise((done) => setTimeout(done, LEAVE_MS))
}

/** Whether words lifted from the start box are on their way to this workspace. */
export const carrying = (key: string): boolean => flight?.key === key

/**
 * Moves the lifted words onto the workspace's first words, `target`, which is drawn hidden until
 * they arrive, and then shown: `landed` is told when. Where nothing is on its way, it is told at once.
 */
export function landCarry(key: string, target: HTMLElement, landed: () => void): void {
  const f = flight
  if (!f || f.key !== key || typeof f.el.animate !== 'function') {
    if (f?.key === key) letGo(f)
    landed()
    return
  }
  flight = null
  leaving(false)
  const to = target.getBoundingClientRect()
  const cs = getComputedStyle(target)
  const move = f.el.animate(
    [
      {
        left: `${f.from.left}px`,
        top: `${f.from.top}px`,
        width: `${f.from.width}px`,
        fontSize: f.from.fontSize,
        padding: '0px',
        borderRadius: '0px',
        backgroundColor: 'transparent',
      },
      {
        left: `${to.left}px`,
        top: `${to.top}px`,
        width: `${to.width}px`,
        fontSize: cs.fontSize,
        padding: cs.padding,
        borderRadius: cs.borderRadius,
        backgroundColor: cs.backgroundColor,
      },
    ],
    { duration: LAND_MS, easing: EASE_OUT, fill: 'forwards' },
  )
  move.onfinish = () => {
    landed()
    requestAnimationFrame(() => f.el.remove())
  }
}
