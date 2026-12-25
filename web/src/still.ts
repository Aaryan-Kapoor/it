// How long something has been there to be seen. What comes up or moves takes no press for a moment
// (`CALL_STILL_MS` in call.tsx), so that nobody answers what they have not had before them. That
// moment is of time in which the browser drew: a computer may stand still just as something comes, and
// a timer that ran on meanwhile would let a press through as soon as it is first in sight.

/** How long passes from one frame the browser draws to the next at most, before the site is taken to have stood still. */
export const DRAWN_MS = 100

/** Calls `done` once the site has been drawn for so long from now on. Answers what calls it off. */
export function onceDrawnFor(ms: number, done: () => void): () => void {
  /** When it was drawn last, and for how long it has been drawn until then. */
  let at = performance.now()
  let drawnFor = 0
  const since = () => Math.min(DRAWN_MS, performance.now() - at)
  let frame = requestAnimationFrame(function drawn() {
    drawnFor += since()
    at = performance.now()
    frame = requestAnimationFrame(drawn)
  })
  // Looked at again when what is missing yet may have been drawn. A tab that nobody has in front of
  // them draws nothing, so nothing is over there until somebody has
  let timer = setTimeout(function look() {
    const left = ms - drawnFor - since()
    if (left >= 1) {
      timer = setTimeout(look, left)
      return
    }
    cancelAnimationFrame(frame)
    done()
  }, ms)
  return () => {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
  }
}
