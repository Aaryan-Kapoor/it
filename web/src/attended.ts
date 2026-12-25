// Whether the person was at a document in one of the site's frames when it sent something: a page
// in its showing (mount.tsx), or the small page of a call (call.tsx). The site's word on it goes
// with every action, and is what lets a workspace's conversation be reopened whatever Auto-wake
// says, so it is held to what the site can know, and to nothing a document can make.
//
// Chromium says it of the very message a frame sends. A message posted on the frame's window with
// `includeUserActivation` carries the browser's own word on whether the person had just pressed,
// tapped or typed in the document that posted it, and no script can set it. A press on the site,
// in another page's frame or in another call's is not a press in that document to the browser,
// since every page is of an origin of its own. A call's small page sends its answer so, and the
// answer is the person's where that word, on the answer itself, says so: nothing known from before
// is gone by, and nothing is waited for.
//
// Everywhere else, and for every page, "at the page" means the person did something in it lately.
// A browser tells the site when the person has just clicked, tapped or typed anywhere in the tab,
// frames included, and a script cannot make it say so. That is looked at often, and a look that
// finds it true while the frame has the keyboard is remembered for a while, since a page may send
// its action some seconds after the click that caused it. Where a browser does not tell, the frame
// having the keyboard is all there is to go on.
//
// The browser says the same for a few seconds after a click on the site itself: on the card that
// opened this page, say. That is not the person doing something in the page, and a page could take
// the keyboard for itself in that moment. So what the browser says within those few seconds of a
// click on the site is not counted. A page that sends an action in that time is asked to wait
// until they are over, and then it is looked at again: a real click in the page is still being
// reported by the browser then, and the site's own is not. In Chromium it need not wait for a click
// of the person's own: the document is asked whether they have just acted in it, and the browser's
// word is on its answer, as it is on a message by which a page asks for a link to be opened or for
// It to go fullscreen.

/** How long after the person last did something in a page an action from it still counts as theirs. */
export const ATTENDED_MS = 30_000
/**
 * How long the browser goes on saying "the person just acted" after a click on the site itself:
 * five seconds, in every browser that says it at all, and a quarter of a second more. Chromium
 * stops within 20 ms of five seconds of the site's own clock, and Firefox goes on for up to a
 * tenth of a second past them on a quiet machine, and somewhat longer on a busy one.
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

/** What the browser says of whether the person has just acted, where it says it. */
export type Activation = { isActive: boolean }

/** Whether this browser says, with a message a frame posts on its window, whether the person had just acted in the document that posted it. */
export const frameSays = (): boolean => typeof MessageEvent === 'function' && 'userActivation' in MessageEvent.prototype

/**
 * What the browser said with `e` of the person having just acted in the document that posted it,
 * where `e` came from the window of `frame` itself: false for a message from anywhere else, and
 * for one the browser said nothing with.
 */
export const actedIn = (e: MessageEvent, frame: HTMLIFrameElement | null): boolean =>
  frame !== null && e.source === frame.contentWindow && (e as { userActivation?: Activation | null }).userActivation?.isActive === true

/** How long a document is given to say whether the person has just acted in it. One that is busy, or that It's script is not in, says nothing. */
const ASKED_MS = 1000
/**
 * Asks the document in a frame whether the person has just acted in it, by the question It's script
 * in every page answers (`it:who`): `sure` is the browser's own word on the answer, which no script
 * can set, and nothing where the browser puts none there; `said` is the page's own word for whether
 * they pressed or typed in it a moment ago, and nothing where it cannot tell or did not answer.
 */
export function askActed(frame: HTMLIFrameElement): Promise<{ sure?: boolean; said?: boolean }> {
  const inside = frame.contentWindow
  if (!inside) return Promise.resolve({})
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
  return new Promise((resolve) => {
    const done = (answer: { sure?: boolean; said?: boolean }) => {
      clearTimeout(timer)
      window.removeEventListener('message', heard)
      resolve(answer)
    }
    const heard = (e: MessageEvent) => {
      const said = e.data as { type?: unknown; nonce?: unknown; acted?: unknown } | null
      if (e.source !== inside || said?.type !== 'it:here' || said.nonce !== nonce) return
      const stamped = frameSays() && (e as { userActivation?: Activation | null }).userActivation != null
      done({ ...(stamped ? { sure: actedIn(e, frame) } : {}), ...(typeof said.acted === 'boolean' ? { said: said.acted } : {}) })
    }
    const timer = setTimeout(() => done({}), ASKED_MS)
    window.addEventListener('message', heard)
    inside.postMessage({ type: 'it:who', nonce }, '*')
  })
}

/** The person's presence at one frame, as the site judges it for a page, from when it begins looking until `stop`. */
export interface Attendance {
  /** What the browser says of the whole tab, or nothing where it says nothing. */
  readonly activation: Activation | undefined
  /** Whether the frame has the keyboard, in a tab that is showing. */
  inFrame(): boolean
  /** The last moment the browser may have begun saying "the person just acted" of something that was not in the frame. */
  lastElsewhere(): number
  /**
   * Whether the person was at the frame when it sent something. What matters is how things stood
   * at that moment, so that is noted at once; where the person goes while the answer is being
   * waited for (back to the grid, to another tab) changes nothing.
   */
  attended(): boolean | (() => Promise<boolean>)
  /** Stops looking. */
  stop(): void
}

/**
 * Looks at the person's presence at the frame that `frame` gives, from now until `stop`. Where the
 * frame can be put in front of another of the site's in the same place, `cameInFront` gives when
 * that last happened while the browser said the person had just acted: that was of a press in the
 * other, and is counted as one elsewhere.
 */
export function attendance(frame: () => HTMLIFrameElement | null, cameInFront: () => number = () => 0): Attendance {
  let touchedAt = 0
  const activation = (navigator as { userActivation?: Activation }).userActivation
  // A frame can also be brought up while the browser is still reporting a click made somewhere
  // else: in the page that was showing before, say, when an agent shows another. That click was
  // not made in this frame either, and is waited out in the same way.
  const before = activation?.isActive ? Date.now() : 0
  // Nor was one made in the document this one has since taken the place of, in front of the person
  const lastElsewhere = () => Math.max(touched, before, cameInFront())
  const inFrame = () => document.visibilityState === 'visible' && document.activeElement === frame()
  const look = () => {
    if (inFrame() && (activation ? activation.isActive && Date.now() - lastElsewhere() > SITE_TOUCH_MS : true)) touchedAt = Date.now()
  }
  const looking = setInterval(look, 500)
  const attended = (): boolean | (() => Promise<boolean>) => {
    look()
    if (!inFrame()) return false
    if (Date.now() - touchedAt < ATTENDED_MS) return true
    const noted = touched
    const unsure = lastElsewhere() + SITE_TOUCH_MS - Date.now()
    if (!activation?.isActive || unsure <= 0) return false
    // The browser says the person has just acted, but so soon after a click on the site itself
    // that it cannot yet be told which click it means. Once the site's own has worn off, a click
    // in the frame is still being reported. Another click on the site meanwhile makes it
    // impossible to tell, and then it is not counted.
    return () =>
      new Promise<boolean>((resolve) => {
        // Where the browser says of the document itself that the person has just acted in it, it is told at once
        const at = frame()
        if (frameSays() && at)
          void askActed(at).then(({ sure }) => {
            if (!sure) return
            touchedAt = Date.now()
            resolve(true)
          })
        // Looked at the moment the earlier click has stopped being what the browser may be
        // reporting, and no later: a click made in the frame soon after is itself only reported
        // for so long
        setTimeout(() => resolve(touched === noted && activation.isActive), unsure)
      })
  }
  return { activation, inFrame, lastElsewhere, attended, stop: () => clearInterval(looking) }
}
