// How the pill moves. It is one object that changes shape: it grows into the composer, into more
// room and into the window of the calls, and shrinks back into itself, over 360 ms. A start flies
// from the composer to the card it made, which then comes in. Only how things are drawn moves:
// what the pill holds is there from the first frame, and takes the keys and presses at once. Where
// the person's system asks for less motion, nothing moves at all.

/** How long the pill takes to change shape, and how it eases. */
export const MORPH_MS = 360
export const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)'
/** How long a start's glass flies to its card, and how long the card then takes to come in. */
const FLY_MS = 460
const BORN_MS = 500
/** How long the glass waits for its card before it fades where it is. */
const FLY_WAITS_MS = 3000

const MORPHING = 'pl-morph'

/** Whether the person's system asks for less motion. */
export const stillPlease = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** How a box is drawn now: its size and its corners, as they are part way through a change of shape too. */
export interface Look {
  width: number
  height: number
  radius: string
}
export function lookOf(el: Element): Look {
  const r = el.getBoundingClientRect()
  return { width: r.width, height: r.height, radius: getComputedStyle(el).borderRadius }
}

/**
 * Draws `el` changing from how it looked (`from`) to how it is laid out now. A change already
 * under way gives way to this one, which begins where that one had got to.
 */
export function morph(el: HTMLElement, from: Look): Animation | null {
  if (typeof el.animate !== 'function') return null
  for (const a of el.getAnimations?.() ?? []) if (a.id === MORPHING) a.cancel()
  if (stillPlease()) return null
  const to = lookOf(el)
  if (Math.abs(to.width - from.width) < 0.5 && Math.abs(to.height - from.height) < 0.5) return null
  const a = el.animate(
    [
      { width: `${from.width}px`, height: `${from.height}px`, borderRadius: from.radius },
      { width: `${to.width}px`, height: `${to.height}px`, borderRadius: to.radius },
    ],
    { duration: MORPH_MS, easing: EASE_OUT },
  )
  a.id = MORPHING
  return a
}

/** The glass a start leaves where its composer was, on its way to the card the start made. */
export interface Flight {
  /** Flies to the picture of a card, and the card, hidden until the glass is there, then comes in. */
  land(picture: HTMLElement): void
}

let flying: { flight: Flight; key: string } | null = null

/**
 * Leaves glass the size of the composer where it was (`from`), for the card of the start `key`
 * to take. It fades where it is if no card takes it soon.
 */
export function takeOff(key: string, from: DOMRect): void {
  if (stillPlease() || typeof document === 'undefined' || typeof HTMLElement.prototype.animate !== 'function') return
  const glass = document.createElement('div')
  glass.className = 'pl-fly'
  glass.setAttribute('aria-hidden', 'true')
  Object.assign(glass.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` })
  document.body.append(glass)
  let done = false
  const fade = setTimeout(() => {
    if (done) return
    done = true
    if (flying?.flight === flight) flying = null
    glass.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: 200, easing: EASE_OUT }).onfinish = () => glass.remove()
  }, FLY_WAITS_MS)
  const flight: Flight = {
    land(picture) {
      if (done) return
      done = true
      clearTimeout(fade)
      if (flying?.flight === flight) flying = null
      const card = picture.closest<HTMLElement>('.card') ?? picture
      const to = picture.getBoundingClientRect()
      // The card's own way in gives way to this one: it is hidden until the glass is there
      for (const a of card.getAnimations?.() ?? []) a.cancel()
      card.style.opacity = '0'
      glass.animate(
        [
          { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`, opacity: 0.9 },
          { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px`, borderRadius: '14px', opacity: 0.4 },
        ],
        { duration: FLY_MS, easing: EASE_OUT },
      ).onfinish = () => {
        glass.remove()
        card.style.opacity = ''
        card.animate(
          [
            { opacity: 0, transform: 'scale(0.96)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: BORN_MS, easing: EASE_OUT },
        )
      }
    },
  }
  flying = { flight, key }
}

/** The glass on its way to the card of the start `key`, which the grid lands once it has that card. */
export function flightFor(key: string): Flight | null {
  return flying?.key === key ? flying.flight : null
}
