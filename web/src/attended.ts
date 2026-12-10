// Whether the person was at a document in one of the site's frames when it sent something: a
// page in its showing (mount.tsx), or the small page of a call (call.tsx). The site's word on it
// goes with every action, and is what lets a workspace's conversation be reopened whatever
// Auto-wake says, so it is held to what the site can know, and to nothing a document can make.
//
// "At the page" means the person pressed, tapped or typed in that very frame lately. Nothing the
// document says of itself counts, since the script It places in it runs beside the agent's own,
// which can say anything. What counts is what the browser itself says, and browsers say it in two
// ways.
//
// Chromium says it of the one document that sends a message: one posted with
// `includeUserActivation` carries the browser's own word on whether the person had just acted in
// the document that posted it (`MessageEvent.userActivation`), and no script can set it. A press on
// the site, in another page's frame or in another call's does not make it true of a frame: the
// browser gives the person's acting to the document acted in and to the documents around it, never
// to one beside or inside it of another origin, and every page is of an origin of its own. A
// channel can be handed from one document to another, though, and the browser speaks of whichever
// sends on it. So the site believes that word only on a message whose source it has checked to be
// the frame's own window: the in-page script posts `it:touch` there as the person presses, taps
// or types, while the browser says the person has acted in its document (as a press in a frame
// inside it makes it say), and just before it sends an action. Nothing that comes over a channel
// says anything of the person. Where the browser says it so, that is all that is gone by: an action
// sent within half a minute of such a word from the frame is the person's, one that comes before
// the word waits a moment for it, and another document in the frame starts with nothing.
//
// Firefox and Safari say it only of the whole tab (`navigator.userActivation`): the person has
// just clicked, tapped or typed somewhere in it, frames included. There the site goes by that and
// by where the keyboard is, since a press in a frame gives the frame the keyboard. A document can
// take the keyboard by itself, with no press in it, and the tab's word is true for a few seconds
// after a press anywhere: on the site itself, on the card that opened the page, on Later, or in
// another page's frame. So what the tab says within those few seconds of something elsewhere is
// not counted: a click or key on the site, a frame coming into view while the tab still says it
// of a press made before, and the mouse over another of the site's frames. A document that sends
// something in that time is asked to wait until it is over, and is counted only where the frame
// kept the keyboard all the while, still has it, and nothing else happened elsewhere meanwhile: a
// real press in the frame is still being reported by the browser then, and the one before is not.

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

/** Whether this browser says, with a message a frame sends, whether the person had just acted in the document that sent it. */
export const frameSays = (): boolean => typeof MessageEvent === 'function' && 'userActivation' in MessageEvent.prototype
/**
 * How long an action from a frame that has not yet been seen to be acted in waits for the frame's
 * own word to arrive: the in-page script says it on the window just before it sends an action, and
 * the browser does not keep the order of a window's messages and a channel's between them.
 */
export const TOLD_WAIT_MS = 250

/** What the browser itself said, with this message, of the person acting in the document that sent it. */
const saidWith = (e: MessageEvent | undefined): boolean => (e as { userActivation?: Activation | null } | undefined)?.userActivation?.isActive === true

// The mouse or a pen over one of the site's frames, as the site sees it: a press there is not seen
// by the site, but where the pointer is, and when it left each frame, is
let overFrame: HTMLIFrameElement | null = null
const leftAt = new Map<HTMLIFrameElement, number>()
window.addEventListener(
  'pointerover',
  (e) => {
    if (e.pointerType !== 'touch' && e.target instanceof HTMLIFrameElement) overFrame = e.target
  },
  true,
)
window.addEventListener(
  'pointerout',
  (e) => {
    if (e.target !== overFrame || !overFrame) return
    // Only the last few frames left are kept, which is all that is ever asked about
    if (leftAt.size > 16) leftAt.clear()
    leftAt.set(overFrame, Date.now())
    overFrame = null
  },
  true,
)
/** When the mouse or a pen was last over one of the site's frames other than `mine`: now, while it is. */
const overAnother = (mine: HTMLIFrameElement | null): number => {
  if (overFrame && overFrame !== mine) return Date.now()
  let last = 0
  for (const [f, at] of leftAt) if (f !== mine && f.isConnected && at > last) last = at
  return last
}

/** The person's presence at one frame, for as long as the frame shows one document's showing. */
export interface Attendance {
  /** What the browser says of the whole tab, or nothing where it says nothing. */
  readonly activation: Activation | undefined
  /** Whether the frame has the keyboard, in a tab that is showing. */
  inFrame(): boolean
  /** The last moment the browser may have begun saying "the person just acted" of something that was not in this frame. */
  lastElsewhere(): number
  /**
   * Takes what the browser said, with an `it:touch`, of the person acting in the document that
   * sent it. Only a message whose source the caller has checked is the frame's own window: a
   * channel can be handed to any document, and the browser speaks of whichever one sends on it.
   */
  told(e: MessageEvent): void
  /** The frame shows another document now: nothing known of the person acting in the one before is the new one's. */
  forget(): void
  /**
   * Whether the person was at the frame when it sent `e`, or something without a message, noted
   * at once: yes, no, or, where only the tab's word can be gone by and it is so soon after
   * something elsewhere that it cannot yet be told, a wait that then says which.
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
  const showing = () => document.visibilityState === 'visible'
  const inFrame = () => showing() && document.activeElement === frame()
  /** When the browser last said, with a message of the frame's, that the person had just acted in it. */
  let saidAt = 0
  let touchedAt = 0
  // A frame can also be shown while the browser is still reporting a click made somewhere else:
  // in the page that was showing before, say, when an agent shows another. That click was not
  // made in this frame either, and is waited out in the same way.
  let before = activation?.isActive ? Date.now() : 0
  const lastElsewhere = () => Math.max(touched, before, overAnother(frame()))
  const look = () => {
    if (inFrame() && (activation ? activation.isActive && Date.now() - lastElsewhere() > SITE_TOUCH_MS : true)) touchedAt = Date.now()
  }
  const says = frameSays()
  const looking = says ? undefined : setInterval(look, 500)
  /** Waiting for the frame's own word, each told when it comes. */
  const waiting = new Set<() => void>()
  const told = (e: MessageEvent) => {
    if (!saidWith(e)) return
    saidAt = Date.now()
    for (const fn of [...waiting]) fn()
  }
  const fresh = () => showing() && saidAt > 0 && Date.now() - saidAt < ATTENDED_MS
  return {
    activation,
    inFrame,
    lastElsewhere,
    told,
    forget: () => {
      saidAt = 0
      touchedAt = 0
    },
    // What matters is how things stood at that moment, so that is noted at once; where the person
    // goes while the answer is being waited for (back to the grid, to another tab) changes nothing.
    attended: () => {
      if (says) {
        if (fresh()) return true
        if (!showing()) return false
        // The frame's word may still be on its way, a moment behind the action
        return () =>
          new Promise<boolean>((resolve) => {
            const done = () => {
              clearTimeout(timer)
              waiting.delete(done)
              resolve(fresh())
            }
            const timer = setTimeout(done, TOLD_WAIT_MS)
            waiting.add(done)
          })
      }
      look()
      if (!inFrame()) return false
      if (Date.now() - touchedAt < ATTENDED_MS) return true
      const noted = touched
      const elsewhere = lastElsewhere()
      const unsure = elsewhere + SITE_TOUCH_MS - Date.now()
      if (!activation?.isActive || unsure <= 0) return false
      // The browser says the person has just acted, but so soon after something elsewhere that it
      // cannot yet be told which it means. Once that has worn off, a press in the frame is still
      // being reported. Another click on the site meanwhile, the mouse over another frame, or the
      // keyboard leaving the frame even for a moment, makes it impossible to tell, and then it is
      // not counted.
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
        return kept && inFrame() && touched === noted && lastElsewhere() === elsewhere && activation.isActive
      }
    },
    anew: () => {
      before = activation?.isActive ? Date.now() : 0
      touchedAt = 0
      saidAt = 0
    },
    stop: () => clearInterval(looking),
  }
}
