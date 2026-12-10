// Whether the person was at a document in one of the site's frames when it sent something: a
// page in its showing (mount.tsx), or the small page of a call (call.tsx). The site's word on it
// goes with every action, and is what lets a workspace's conversation be reopened whatever
// Auto-wake says, so it is held to what the site can know, and to nothing a document can make.
//
// "At the page" means the person did something in it lately. A browser tells the site when the
// person has just clicked, tapped or typed anywhere in its tab, frames included, and a script
// cannot make it say so. That is looked at often, and a look that finds it true while the frame
// has the keyboard is remembered for a while, since a page may send its action some seconds after
// the click that caused it. Where a browser does not tell, the frame having the keyboard is all
// there is to go on.
//
// A document in a frame can take the keyboard by itself, with no press in it, and every browser
// lets it. The browser says "the person just acted" for a few seconds after a click on the site
// itself too: on the card that opened the page, on Later, on anything. That is not the person
// doing something in the frame. So what the browser says within those few seconds of a click on
// the site is not counted, nor within those few seconds of the frame being shown or coming into
// view while the browser was still saying it of a press made elsewhere, such as on the call
// before it in the window. A document that sends something in that time is asked to wait until
// it is over, and then it is looked at again: a real press in the frame is still being reported
// by the browser then, and the one before is not.

/** How long after the person last did something in a frame an action from it still counts as theirs. */
export const ATTENDED_MS = 30_000
/**
 * How long the browser goes on saying "the person just acted" after a click on the site itself:
 * five seconds, in every browser that says it at all, and a quarter of a second more. Chromium
 * stops within 20 ms of five seconds of the site's own clock, and Firefox goes on for up to a
 * tenth of a second past them on a quiet machine, and somewhat longer on a busy one. Each moment
 * added is a moment after a click on the site in which a press in a frame cannot be told from it,
 * and is not counted, so no more is added than that.
 */
export const SITE_TOUCH_MS = 5250

// When the person last clicked, tapped or pressed a key on the site itself. The site sees its
// own, and never those inside a frame, which belong to another origin; a frame can cause
// neither. Noted from the moment the site loads, so that the click which opens a page counts.
let touched = 0
const siteTouched = () => {
  touched = Date.now()
}
// A touch counts from when the finger lifts, which is when the browser starts saying so, as
// well as from when it lands
for (const kind of ['pointerdown', 'pointerup', 'mouseup', 'touchend', 'click', 'keydown', 'keyup']) window.addEventListener(kind, siteTouched, true)
/** When the person last clicked, tapped or pressed a key on the site itself. */
export const siteTouchedAt = (): number => touched

/** What the browser says of whether the person has just acted in the tab, where it says it. */
export type Activation = { isActive: boolean }

/** The person's presence at one frame, for as long as the frame shows one document's showing. */
export interface Attendance {
  /** What the browser says, or nothing where it says nothing. */
  readonly activation: Activation | undefined
  /** Whether the frame has the keyboard, in a tab that is showing. */
  inFrame(): boolean
  /** The last moment the browser may have begun saying "the person just acted" of something that was not in this frame. */
  lastElsewhere(): number
  /**
   * Whether the person was at the frame when it sent something, noted at once: yes, no, or, so
   * soon after something elsewhere that it cannot yet be told, a wait that then says which.
   */
  attended(): boolean | (() => Promise<boolean>)
  /** The frame comes into view now: what the browser says of a press made before is not counted, and nothing done before in the frame is remembered. */
  anew(): void
  /** Stops looking. */
  stop(): void
}

/** Looks at the person's presence at the frame that `frame` gives, from now until `stop`. */
export function attendance(frame: () => HTMLIFrameElement | null): Attendance {
  const activation = (navigator as { userActivation?: Activation }).userActivation
  let touchedAt = 0
  // A frame can also be shown while the browser is still reporting a click made somewhere else:
  // in the page that was showing before, say, when an agent shows another. That click was not
  // made in this frame either, and is waited out in the same way.
  let before = activation?.isActive ? Date.now() : 0
  const lastElsewhere = () => Math.max(touched, before)
  const inFrame = () => document.visibilityState === 'visible' && document.activeElement === frame()
  const look = () => {
    if (inFrame() && (activation ? activation.isActive && Date.now() - lastElsewhere() > SITE_TOUCH_MS : true)) touchedAt = Date.now()
  }
  const looking = setInterval(look, 500)
  return {
    activation,
    inFrame,
    lastElsewhere,
    // What matters is how things stood at that moment, so that is noted at once; where the person
    // goes while the answer is being waited for (back to the grid, to another tab) changes nothing.
    attended: () => {
      look()
      if (!inFrame()) return false
      if (Date.now() - touchedAt < ATTENDED_MS) return true
      const noted = touched
      const unsure = lastElsewhere() + SITE_TOUCH_MS - Date.now()
      if (!activation?.isActive || unsure <= 0) return false
      // The browser says the person has just acted, but so soon after something elsewhere that it
      // cannot yet be told which it means. Once that has worn off, a press in the frame is still
      // being reported. Another click on the site meanwhile makes it impossible to tell, and then
      // it is not counted.
      return async () => {
        // A press anywhere else in the tab, in another page's frame too, is just as fresh a press
        // to the browser, and takes the keyboard there. So the frame must keep the keyboard all the
        // while, and have it still at the end, for what the browser then says to be about it
        let kept = true
        const watch = setInterval(() => {
          if (!inFrame()) kept = false
        }, 20)
        // Looked at the moment the earlier press has stopped being what the browser may be
        // reporting, and no later: a press made in the frame soon after is itself only reported
        // for so long
        await new Promise((r) => setTimeout(r, unsure))
        clearInterval(watch)
        return kept && inFrame() && touched === noted && activation.isActive
      }
    },
    anew: () => {
      before = activation?.isActive ? Date.now() : 0
      touchedAt = 0
    },
    stop: () => clearInterval(looking),
  }
}
