// What the person presses while the page is still being read, made once the page can hear it.
//
// A browser draws a page as it reads it, and runs a script when it comes to it. So a button can be
// on the screen, and be pressed, before the script further down that gives it something to do has
// run. Such a press did nothing: nothing was sent, and neither the page nor the site knew of it, so
// nobody was told. It is a moment on a short page, and longer on a long one or a slow machine.
//
// So a press made before then is held, and made again on the same element, at the same place and
// with the same keys, once the whole page has been read and its scripts have run, and what the page
// does then itself as it hears that (`DOMContentLoaded`). Whether anything hears it yet cannot be
// known: a handler may be there and call what is not. Letting it by and making it again would do it
// twice, so it is held in any case.

/** What the browser itself does something with as it is pressed, which the person sees: that is left as it is, and nothing of it waits. A link to `#` alone goes nowhere, and is a button to the person. */
const ITS_OWN =
  'a[href]:not([href="#"]), area[href], label, summary, select, option, textarea, audio, video, [popovertarget], [commandfor], input:not([type="button"], [type="submit"], [type="reset"], [type="image"])'
/** What is pressed, whichever part of it the press landed on. */
const PRESSED = 'button, input, a, [role="button"], [onclick]'
/**
 * How long a press is held at the most. A script or a style sheet from elsewhere may take long to
 * come, or never come, and the page is not read past it meanwhile: a button that has its handler
 * all the same waits no longer than this, once, and what is pressed after that is not held. It is well
 * within the five seconds a browser goes on saying that the person has just acted, which a page
 * needs to open a window, choose a file or go fullscreen.
 */
export const HELD_MOST_MS = 3000

/** Holds what is pressed in this document until it has been read and its scripts have run, or for `HELD_MOST_MS`. */
export function holdEarly(): void {
  if (document.readyState !== 'loading') return
  // One of each thing pressed: a person who sees nothing happen presses again, and means it once
  const held = new Map<EventTarget, [EventTarget, MouseEvent]>()
  const hold = (e: MouseEvent) => {
    const on = e.composedPath()[0]
    // Only the person's own: what a script presses is the script's to time
    if (!e.isTrusted || !(on instanceof Element) || on.closest(ITS_OWN)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    const pressed = on.closest(PRESSED) ?? on
    if (!held.size) setTimeout(make, HELD_MOST_MS)
    if (!held.has(pressed)) held.set(pressed, [on, e])
  }
  const make = () => {
    window.removeEventListener('click', hold, true)
    // Made of the event itself, which has everything that says where and with what it was pressed
    for (const [on, e] of held.values()) on.dispatchEvent(new (e.constructor as typeof MouseEvent)(e.type, e))
    held.clear()
  }
  window.addEventListener('click', hold, true)
  // After whatever hears that the page has been read, which may be what gives a button something to do
  document.addEventListener('DOMContentLoaded', () => setTimeout(make))
}
