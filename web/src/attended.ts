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
// sent within half a minute of such a word from the frame is the person's, and one that comes before
// the word waits a moment for it.
//
// Firefox and Safari say it only of the whole tab (`navigator.userActivation`): the person has
// just clicked, tapped or typed somewhere in it, frames included. There the site goes by that and
// by where the keyboard is, since a press in a frame gives the frame the keyboard. A document can
// take the keyboard by itself, with no press in it, and the tab's word is true for a few seconds
// after a press anywhere: on the site itself, on the card that opened the page, on Later, in
// another page's frame, or in the document that was in this frame before. So what the tab says
// within those few seconds of something elsewhere is not counted: a click or key on the site, a
// document coming into the frame or the frame coming into view while the tab still says it of a
// press made before, and the mouse over another of the site's frames. A document that sends
// something in that time is asked to wait until it is over, and is counted only where the
// keyboard was found in the frame every time the site looked meanwhile, which it does every 20
// milliseconds, is there still, and nothing else happened elsewhere meanwhile: a real press in the
// frame is still being reported by the browser then, and the one before is not.
//
// Everything the site knows of the person at a frame belongs to one document in it. The site
// cannot see a document come or go, but it sees two things the browser tells it whatever a
// document says or does not say: the frame's `load` event, each time a document has loaded in it,
// and a document's hello, which It's script in it says before anything else. Each begins another
// document here, and ends the one before with all that was known of the person at it: the times,
// what was being waited for, which is then answered no, and the tab's word on a press made before.
// A channel speaks for the document it was made for, and a judgment is for one document and is no
// once that document is gone, at the moment it is asked for and at the moment it is settled, so
// that nothing known of one document is ever lent to the next, nor taken from it for one before.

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
/** How often the site looks at where the keyboard is while it waits out a press elsewhere. */
const KEPT_EVERY_MS = 20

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

/** One document of a frame, as the site counts them. What the site knew of the person at it goes with it. */
export interface Doc {
  /** Whether another document has begun in the frame since, or the frame has gone. */
  readonly gone: boolean
}

/** What the site knows of the person at one document of a frame. */
interface Known extends Doc {
  gone: boolean
  /** When the browser last said, with a message from the frame's window, that the person had just acted in it. */
  saidAt: number
  /** When the site last saw, where only the tab's word can be gone by, that the frame had the keyboard while the tab said the person had just acted, with nothing elsewhere to account for it. */
  touchedAt: number
  /** When this document began, or came into view, while the tab was still saying the person had just acted: that was of a press made before, and so elsewhere. */
  before: number
  /** What is waiting on this document: each is told when the frame's word has come, and when the document is gone or nothing before is to count. */
  waits: Set<(why: 'told' | 'over') => void>
}

/** The person's presence at one frame, document by document, for as long as the frame shows one showing. */
export interface Attendance {
  /** What the browser says of the whole tab, or nothing where it says nothing. */
  readonly activation: Activation | undefined
  /** Whether the frame has the keyboard, in a tab that is showing. */
  inFrame(): boolean
  /** The last moment the browser may have begun saying "the person just acted" of something that was not in the document the frame shows now. */
  lastElsewhere(): number
  /** The document the frame shows now, as the site counts them. */
  now(): Doc
  /**
   * Another document is in the frame: the one before is gone, and with it everything known of the
   * person at it, and whatever was waiting on it is answered no. Called by the view where it takes
   * another document to be there, as at a hello under another name; the frame's own loads begin
   * one here, whatever the view makes of them. Gives the document that begins.
   */
  begin(): Doc
  /**
   * Takes what the browser said, with an `it:touch`, of the person acting in the document that
   * sent it, as said of the document the frame shows now. Only a message from the frame's own
   * window is taken: a channel can be handed to any document, and the browser speaks of whichever
   * one sends on it.
   */
  told(e: MessageEvent): void
  /**
   * Whether the person was at `doc` when it sent something, as things stand at the moment this is
   * asked: yes, no, or, where it cannot yet be told, a wait that then says which. No for a
   * document that is gone, or for none, now or by the time the wait is over.
   */
  attended(doc: Doc | null | undefined): boolean | (() => Promise<boolean>)
  /** The frame comes into view now: what the browser says of a press made before is not counted, nothing done before in the frame is remembered, and nothing that was waiting is answered yes. */
  anew(): void
  /** Stops looking: the frame has gone, and so has its document. */
  stop(): void
}

/**
 * Looks at the person's presence at the frame that `frame` gives, from now until `stop`. Where the
 * frame can be put in front of another of the site's in the same place, `cameInFront` gives when
 * that last happened while the tab said the person had just acted: that was of a press in the
 * other, and is counted as one elsewhere.
 */
export function attendance(frame: () => HTMLIFrameElement | null, cameInFront: () => number = () => 0): Attendance {
  const activation = (navigator as { userActivation?: Activation }).userActivation
  const showing = () => document.visibilityState === 'visible'
  /** Whether the keyboard is in the frame, whether or not the tab is showing. */
  const holds = () => document.activeElement === frame()
  const inFrame = () => showing() && holds()
  // A document can come into the frame while the browser is still reporting a click made somewhere
  // else: in the page or the document that was showing before, say, when an agent shows another.
  // That click was not made in this document either, and is waited out in the same way.
  const pressedBefore = () => (activation?.isActive ? Date.now() : 0)
  const known = (): Known => ({ gone: false, saidAt: 0, touchedAt: 0, before: pressedBefore(), waits: new Set() })
  let doc = known()
  /** Everything that was waiting on `d` is answered no. */
  const over = (d: Known) => {
    for (const fn of [...d.waits]) fn('over')
    d.waits.clear()
  }
  const end = (d: Known) => {
    d.gone = true
    over(d)
  }
  const begin = (): Doc => {
    end(doc)
    doc = known()
    return doc
  }
  // Each load of the frame is a document that has loaded in it: the one the site knew, or another
  // that took its place unseen. Which, no view can be sure of in time, so what was known goes either
  // way, before the view hears of the load. Loads do not bubble, and are seen on the way down
  const loaded = (e: Event) => {
    if (e.target === frame() && e.target !== null) begin()
  }
  document.addEventListener('load', loaded, true)
  const lastElsewhere = () => Math.max(touched, doc.before, overAnother(frame()), cameInFront())
  const look = () => {
    if (inFrame() && (activation ? activation.isActive && Date.now() - lastElsewhere() > SITE_TOUCH_MS : true)) doc.touchedAt = Date.now()
  }
  const says = frameSays()
  const looking = says ? undefined : setInterval(look, 500)
  /** Whether the frame's own word on `d` is recent enough. How the tab stood was looked at when the judgment was asked for. */
  const fresh = (d: Known) => !d.gone && d.saidAt > 0 && Date.now() - d.saidAt < ATTENDED_MS
  return {
    activation,
    inFrame,
    lastElsewhere,
    now: () => doc,
    begin,
    told: (e) => {
      const f = frame()
      if (!f || e.source !== f.contentWindow || !saidWith(e)) return
      doc.saidAt = Date.now()
      for (const fn of [...doc.waits]) fn('told')
    },
    // What matters is how things stood at that moment, so that is noted at once; where the person
    // goes while the answer is being waited for (to another tab) changes nothing. Another document
    // coming into the frame meanwhile, or the frame going, makes it a no
    attended: (given) => {
      const d = given as Known | null | undefined
      if (!d || d.gone || d !== doc) return false
      if (says) {
        if (!showing()) return false
        if (fresh(d)) return true
        // The frame's word may still be on its way, a moment behind the action. Waited for from
        // the moment this is asked to be settled, and never past the document
        return () =>
          new Promise<boolean>((resolve) => {
            if (d.gone) return resolve(false)
            const done = (why: 'told' | 'over' | 'time') => {
              clearTimeout(timer)
              d.waits.delete(done)
              resolve(why !== 'over' && fresh(d))
            }
            const timer = setTimeout(() => done('time'), TOLD_WAIT_MS)
            d.waits.add(done)
          })
      }
      look()
      if (!inFrame()) return false
      if (Date.now() - d.touchedAt < ATTENDED_MS) return true
      const noted = touched
      const elsewhere = lastElsewhere()
      const unsure = elsewhere + SITE_TOUCH_MS - Date.now()
      if (!activation?.isActive || unsure <= 0) return false
      // The browser says the person has just acted, but so soon after something elsewhere that it
      // cannot yet be told which it means. Once that has worn off, a press in the frame is still
      // being reported. Another click on the site meanwhile, the mouse over another frame, the
      // keyboard found out of the frame at any look, or another document in it, makes it impossible
      // to tell, and then it is not counted.
      return async () => {
        if (d.gone) return false
        // A press anywhere else in the tab, in another page's frame too, is just as fresh a press to
        // the browser, and takes the keyboard there. So the keyboard must be found in the frame at
        // every look, and at the end, for what the browser then says to be about it
        let kept = true
        const watch = setInterval(() => {
          if (!holds()) kept = false
        }, KEPT_EVERY_MS)
        // Looked at the moment the earlier press has stopped being what the browser may be
        // reporting, and no later: a press made in the frame soon after is itself only reported
        // for so long
        const ended = await new Promise<boolean>((resolve) => {
          const done = (why: 'told' | 'over' | 'time') => {
            // A word from the frame, which this browser does not give, is no answer here
            if (why === 'told') return
            clearTimeout(timer)
            d.waits.delete(done)
            resolve(why === 'over')
          }
          const timer = setTimeout(() => done('time'), unsure)
          d.waits.add(done)
        })
        clearInterval(watch)
        return !ended && !d.gone && kept && holds() && touched === noted && lastElsewhere() === elsewhere && activation.isActive
      }
    },
    anew: () => {
      over(doc)
      doc.before = pressedBefore()
      doc.touchedAt = 0
      doc.saidAt = 0
    },
    stop: () => {
      clearInterval(looking)
      document.removeEventListener('load', loaded, true)
      end(doc)
    },
  }
}
