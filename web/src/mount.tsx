// Showing a page. Each showing gets exactly one ticket:
//
//   1. the backend makes the mount, and gives the one ticket for it
//   2. the frame is sent to the port pages are shown from, with the ticket in its address
//   3. the content service trades the ticket for a path nobody can guess, and sends the frame
//      on to the page under it
//   4. the page's own script says hello, and gets a channel for clicks and state
//
// Whatever is in the frame is generated HTML, in a sandbox: its origin is its own, and it has
// no cookies and no storage. So a message is known to be from the page by the window it came
// from, and by nothing else. Nothing a page says is believed beyond "this page wants to submit
// this action for itself, with these files", or "this page wants It to go fullscreen, or to
// leave it", and how much it may ask of the site is bounded here, before anything reaches the
// backend. The site never opens a file a page sent: it keeps
// and sends its bytes as they are.
import {
  CHANNEL_VERSION,
  FAULT,
  isStoreKey,
  jsonText,
  KEEPS_PAGES,
  LIMITS,
  MESSAGE,
  type MediaKind,
  openedForAPage,
  type PageToSite,
  SANDBOX,
  type SiteToPage,
  STORE_EVERY_MS,
  TAKES,
  WHO_MS,
} from '@it/protocol'
import { useConvex } from 'convex/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type Attendance, actedIn, attendance, frameSays, SITE_TOUCH_MS, siteTouchedAt } from './attended'
import { askTwice } from './backend'
import { EmbedLayer } from './embeds'
import {
  enterFullscreen,
  fullscreenAvailable,
  fullscreenJustLeft,
  fullscreenOn,
  hostPlayers,
  leaveFullscreen,
  NOT_FULLSCREEN,
  onFullscreenChange,
} from './fullscreen'
import './keyboard'
import { stillTyping } from './keys'
import { api, backendTakes, beforeReload, displayKey, type Id, note, refusal, whenLetGo, wordsOf } from './lib'
import { useLiveState } from './live'
import {
  allow,
  askPerson,
  browserWillAsk,
  cameraVideoOf,
  cannotOpen,
  grantFor,
  grantsOf,
  type Hearing,
  kindsSaid,
  microphoneAudioOf,
  type Opened,
  openCamera,
  openMicrophone,
  shoot,
  usedNow,
  whileTheBrowserAsks,
} from './media'
import { say, sayWithWords } from './notifications'
import { noteLost, onItsWay, outcomeOf, readyForClicks, SENDING_TOO_MUCH, type Sent, settled, submit } from './outbox'
import { reportPage } from './presence'
import { listsToo } from './quietly'
import { inFrontNow, memoryUnknown } from './resting'
import type { SeatSpot } from './seat'
import { pages, pagesPort, useStillMaker } from './stills'
import { keptInTab, tabChanged } from './tab'
import { pageOpened, pageTiming } from './used'

type Phase = { is: 'loading' } | { is: 'shown' } | { is: 'failed'; why: string; over?: boolean }
/** What the site asks of the document in a frame and is answered, before the request is named. */
type Asking =
  | Omit<Extract<SiteToPage, { type: 'it:version' }>, 'requestId'>
  | Omit<Extract<SiteToPage, { type: 'it:leaving' }>, 'requestId'>
  | Omit<Extract<SiteToPage, { type: 'it:arrive' }>, 'requestId'>
  | Omit<Extract<SiteToPage, { type: 'it:wake' }>, 'requestId'>
/** How long a document has to become a newer version where it stands: it is handed its new styles, and asks for its stylesheets again. */
const ADVANCE_MS = 6000
/** How long a document that is leaving has to say what it carries, and one that is arriving to put it back and draw itself. */
const LEAVING_MS = 400
const SETTLE_MS = 2500
const SETTLE_AGAIN_MS = 400
/** How long the backend has to say whether one showing's document may hand another's what it carries. Past that, nothing is handed. */
const HANDS_ON_MS = 3000
/** How often, and for how long at the most, the backend is asked again where it says a showing was asked about too often to be moved on. */
const ADVANCE_TRIES = 3
/** The most that is kept of what a document asks of the site while its showing is behind another. */
const HELD_BEHIND_MOST = 1000
const ADVANCE_WAIT_MS = 5000
/** The most a document may hand to the one that takes its place, written out. */
export const CARRIED_MOST = 512 * 1024
const REMOUNT_EVERY_MS = 10_000
/** How long a document that rested has to be as it is to be seen, once the person is back at it. Past that the page is shown afresh. */
const WAKE_MS = 1500
/** And one that is in sight already, since nothing of it changed: what the person presses in it waits for it to be done with what it is busy with. */
const WAKE_IN_SIGHT_MS = 10_000
/** A page that asks for more than this is told to slow down, without the backend hearing of it. */
const BURST = 20
const PER_SECOND = 5
/**
 * What it sends as actions is counted apart, and allowed more than a person clicks at their
 * fastest, so that only a page sending by itself meets it.
 */
const ACTION_BURST = 60
const ACTION_PER_SECOND = 15
/**
 * What a page keeps for itself is counted apart, and allowed more: twice what the script in a
 * page sends at its fastest, which is one write each STORE_EVERY_MS, each with whatever was set
 * in between. A page refused here is told how long to wait, and the script in it sends again then.
 */
const STORE_BURST = 40
const STORE_PER_SECOND = 2 * (1000 / STORE_EVERY_MS)
/** How long a page has to load and say hello. */
export const READY_MS = 20_000
/** How long a page may take to say hello before the person is told where pages come from, which a page usually does in a second or two. */
export const SLOW_MS = 8_000
/** How long after a document has loaded in a frame its hello may still be on its way: it was said before the load, and the two reach the site separately. */
export const HELLO_MS = 1000
/**
 * Calls `then`, once, where something has loaded in a frame and has not said hello, until it is
 * stopped with what this gives, as it is by a hello. That is no page: it is the browser's error page,
 * or a page that It's script did not come to. A page's load waits for that script, so one that is only
 * slow is never taken for it. Firefox and WebKit say nothing of an error page, and the record of
 * what was asked for has a page before its script has come: there the time says it (`READY_MS`).
 */
export function whenNothingCame(frame: HTMLIFrameElement | null, then: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const loaded = () => {
    clearTimeout(timer)
    timer = setTimeout(then, HELLO_MS)
  }
  frame?.addEventListener('load', loaded)
  return () => {
    clearTimeout(timer)
    frame?.removeEventListener('load', loaded)
  }
}
/** How close together the browser refuses to show another site in a page's frame and the frame loads what it shows instead, the browser's error page, in either order. */
const REFUSED_LOAD_MS = 2000
/**
 * Where pages come from, said to a person whose page has not come: the port after the site's own
 * is reached as the site is, and a browser that reaches the site through a port forwarded to it
 * alone, as over SSH, reaches no page and is told nothing by the frame. A connection that is
 * only slow is told the same, which is why it is said as what to do where that is so. The port
 * is said as a number, which an address leaves out where it is the protocol's own, as 443 is.
 */
export const notReached = () =>
  `Pages are shown from port ${pagesPort()} of the machine It runs on. If this browser reaches It through a forwarded port, forward port ${pagesPort()} too, under the same number.`
export const didNotLoad = () =>
  `The page did not load from port ${pagesPort()}. Check the connection, and if this browser reaches It through a forwarded port, forward port ${pagesPort()} too, under the same number.`
/** What is said in place of a page, or of the small page of a call, that has not come yet: that it is opening, and, once that has taken long, where it comes from. */
export const Opening = ({ slow }: { slow: boolean }) => (
  <div className="mount-note" role="status">
    Opening…
    {slow && <p>{notReached()}</p>}
  </div>
)
/**
 * Why It did not give a page, or the small page of a call, to be shown, for `NotShown`, which says
 * itself that it is tried again. What It refuses in a word for how pages are shown, or with "Try
 * again" in it, is said in the site's own words, and what is so of the page itself, in It's.
 */
export function whyNotShown(err: unknown): string {
  const { code, message } = refusal(err)
  if (code === 'rate_limited') return 'It is busy just now.'
  return code === 'error' || code === 'conflict' ? 'It could not open this just now.' : message
}
/** What is said in place of one that cannot be shown: why, and the way to try again now. `over` where it is no longer tried again by itself, which `why` then says. */
export const NotShown = ({ why, over = false, onAgain }: { why: string; over?: boolean; onAgain: () => void }) => (
  <div className="mount-note" role="alert">
    <p className="mount-why">{why}</p>
    {!over && <p className="muted">It will try again by itself.</p>}
    <button type="button" onClick={onAgain}>
      Try again now
    </button>
  </div>
)
/**
 * How often the document in front is asked whether it is still there, while the page is in view. A
 * browser ends the process of a page's frame, as where the page has used up its memory, and tells
 * nobody: the frame is a grey area from then on, and the site hears nothing of it.
 */
const STILL_THERE_MS = 30_000
/**
 * How many askings in a row go unanswered before the document is taken to have ended. One that is
 * only busy, as with a long script, has each of them waiting for it and answers as it is done.
 */
const SILENT_MOST = 4
/** How much later than it was due the next asking may come and still count: on a computer that slept, or has too much to do, a page has not had its time to answer either. */
const LATE_MS = 5_000
/** How often in a row a page that ends is shown again by itself, and how long it has to have been there for its ending to count as the first. */
const ENDED_MOST = 5
const LASTED_MS = 600_000
/** Said in the place of a page that ended, and where it did so each time it was shown again. */
export const ENDED = 'This page stopped working.'
export const ENDED_EACH_TIME = 'This page stopped working each time it was shown, so It does not show it again by itself until there is a new version of it.'
/**
 * A display nobody is standing at puts itself right: a showing that failed is tried again, less
 * and less often, and at once when the connection or the tab comes back. `before` is how often it
 * failed in a row after it was shown, each of which counts as one more. Gives what tries it now at
 * the person's word, after which it is tried as often as at first.
 */
export function useTriedAgain(is: 'loading' | 'shown' | 'failed' | 'over', again: () => void, before = 0): () => void {
  const failures = useRef(0)
  useEffect(() => {
    if (is === 'shown') failures.current = 0
    if (is !== 'failed') return
    failures.current += 1
    const wait = Math.min(5000 * 2 ** (Math.max(failures.current, before) - 1), 300_000)
    const timer = setTimeout(again, wait)
    const now = () => document.visibilityState === 'visible' && navigator.onLine && again()
    window.addEventListener('online', now)
    document.addEventListener('visibilitychange', now)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('online', now)
      document.removeEventListener('visibilitychange', now)
    }
  }, [is, again, before])
  return useCallback(() => {
    failures.current = 0
    again()
  }, [again])
}
/** Asks the person whether what a page asked for is to be opened, in words, with what opens it: their own press on that is what calls it. */
export type AskToOpen = (words: string, open: () => void) => void
/**
 * An address that the document in a frame asks, by `e`, to have opened in a tab of its own: a link to an
 * address only the person's system can open, which a sandboxed frame cannot hand to it, or It.open.
 * It is opened only from the person's own click or key in that document: the frame holds the
 * keyboard, which a click or a key in it gives it, and the browser says that the person has just
 * acted. It is opened while this message is being handled, which is when WebKit still counts the
 * person's gesture, and with no hold either way and no referrer: the window has no opener, and the
 * site no handle on it. Where the person is to be asked first, `ask` has the question and what opens it:
 * it is asked over the screen where that is left out.
 */
export function openAsked(
  e: MessageEvent,
  { activation, inFrame, lastElsewhere }: Attendance,
  allowed: () => boolean,
  ask: AskToOpen = (words, open) => say(words, 'info', { label: 'Open', run: open }),
): void {
  const url = openedForAPage((e.data as { url?: unknown }).url)
  if (!url || !inFrame() || (activation && !activation.isActive) || !allowed()) return
  const open = () => {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
  // Where the browser says with the message whether they acted in the document that sent it, that is all there is to know
  const word = frameSays() ? (e as { userActivation?: { isActive: boolean } | null }).userActivation : null
  if (word ? word.isActive : !activation || lastElsewhere() + SITE_TOUCH_MS <= Date.now()) open()
  if (word || !activation || lastElsewhere() + SITE_TOUCH_MS <= Date.now()) return
  // The browser says the person has just acted, but so soon after a click on the site itself that
  // it cannot be told which click it means, and a page could take the site's for its own. It would
  // be known in a few seconds, by when Safari opens nothing for a press that is over: so the person
  // is asked at once, and their press on that opens it
  const to = new URL(url)
  const what = { 'mailto:': 'a mail link', 'tel:': 'a phone link', 'sms:': 'a message' }[to.protocol] ?? to.host.slice(0, 80)
  ask(`This page asks to open ${what}`, open)
}
/**
 * What a document says its script failed with, as the person and its agent are told: only ever shown
 * as text, and no more of it than fits a line. Null for what is no failing of its script: what a
 * browser says of a script from elsewhere that it will not describe, and of a layout it could not
 * finish in one pass.
 */
export function faultOf(message: unknown): string | null {
  if (typeof message !== 'string') return null
  const text = message.replace(/\s+/g, ' ').slice(0, 200)
  return /^Script error\.?$/.test(text) || /ResizeObserver loop/.test(text) ? null : text
}
/** What a page is told when it asked for fullscreen other than on the person's own click or key in it. */
const NOT_FROM_THE_PAGE =
  'It goes fullscreen for a page only on a click or a key in the page itself, and not just after a click on It or just after fullscreen was left. Ask again on the next click in the page.'
/** What a page is told of It's fullscreen. */
const fullscreenSaid = (): SiteToPage => ({ type: 'it:fullscreen', on: fullscreenOn(), enabled: fullscreenAvailable() })

/** What something done for a page was begun under: the conversation that had the page, and the grant that allowed it (media.ts `grantFor`). */
interface Held {
  owner: string
  grant: string
  /** Which of the documents the frame has shown asked for it: what one asked for is not the next one's. */
  doc: number
  /**
   * How many loads of the page's frame the site had seen when it was asked for, counted from the
   * first: it may see none after that. A document's own load can reach the site before its hello or
   * after it, and also before or after what it asks for, so no load that comes after the asking can
   * be told from the next document's, and every one ends it. Nothing the page says moves it.
   */
  loads: number
}

/** Who made a page, as the person is told when it asks for the microphone or the camera, and the conversation a grant is held to. */
export interface MadeBy {
  agent: string | null
  machine: string | null
  /** The conversation that has the page now (media.ts `ownerOf`). */
  owner: string
}

/** The showing and then its ticket, each asked for by itself, as a backend takes it that cannot give both at once. */
function askInTwo(convex: ReturnType<typeof useConvex>, artifactId: Id<'artifacts'>, wanted: () => boolean) {
  let made = false
  return askTwice(
    convex,
    async (calls) => {
      made = false
      const m = await calls.mutation(api.mounts.create, { artifactId, displayKey: displayKey() })
      made = true
      if (!wanted()) return null
      const { ticket } = await calls.action(api.mounts.ticket, { mountId: m.mountId })
      // The ticket is the last part of the frame's address, and is spent the moment the frame asks for it
      return { address: `${pages()}/open/${ticket}`, mountId: m.mountId, version: m.version }
    },
    wanted,
  ).catch((err) => {
    if (made) note('no ticket was given for a page', refusal(err).code)
    throw err
  })
}

/**
 * Each showing needs its own ticket, including a retry after a document failed to load and the
 * showing of a new version. It is asked for once, showing and ticket together, where the backend
 * can give both.
 */
export function askForPage(convex: ReturnType<typeof useConvex>, artifactId: Id<'artifacts'>, wanted: () => boolean) {
  if (!backendTakes(TAKES.openPage)) return askInTwo(convex, artifactId, wanted)
  return askTwice(
    convex,
    async (calls) => {
      const { mountId, version, ticket } = await calls.action(api.mounts.openPage, { artifactId, displayKey: displayKey() })
      return wanted() ? { address: `${pages()}/open/${ticket}`, mountId, version } : null
    },
    wanted,
  )
}

/**
 * What the person typed and chose in each page that was in front, as its document last said it
 * stands there (`it:carry` unasked), in this tab alone. It is there to be copied where the page is
 * deleted under them (`typedIn`), or is shown afresh and what they typed is not in it. It is never
 * put into a page: the document that takes another's place is given what that one says itself that
 * it carries, while it is there to be asked. The last few pages only, and none of it once the
 * browser lets go of what it keeps for the person.
 */
const kept = new Map<string, string>()
export const KEPT_MOST = 16
whenLetGo(() => kept.clear())
const keptKey = (user: string, artifactId: string) => `${user} ${artifactId}`
/** The words typed in a page's fields, of what its document said it carries: those of each field by themselves. */
export function typedWords(carry: string | null | undefined): string[] {
  if (!carry) return []
  try {
    const fields = (JSON.parse(carry) as { typed?: { fields?: unknown } } | null)?.typed?.fields
    return (Array.isArray(fields) ? fields : []).map((f) => (f?.text === true && typeof f.now === 'string' ? f.now.trim() : '')).filter(Boolean)
  } catch {
    return []
  }
}
/** The words the person last typed in a page's fields in this tab, one field to a paragraph, for them to take away where the page itself is gone. */
export const typedIn = (user: string, artifactId: string): string => typedWords(kept.get(keptKey(user, artifactId))).join('\n\n')

/** Takes those words from what is kept of the page, where it goes from the screen with them in it, so that they are offered to be copied once and no more. */
export function takeTyped(user: string, artifactId: string): string {
  const typed = typedIn(user, artifactId)
  kept.delete(keptKey(user, artifactId))
  return typed
}
/** Said where a page was shown afresh with nobody asking for it, and what the person had typed in it is not in it. */
const LOADED_AGAIN = 'This page was loaded again.'
/** And where that was for a new version of it. */
const newVersionBy = (agent: string | null | undefined): string => `${agent ?? 'Another agent'} published a new version of this page.`
/** Offers those words to be copied, where the page they were typed in goes from the screen and another document of it comes with empty fields. */
function offerTyped(user: string, artifactId: string, why: string): void {
  const typed = takeTyped(user, artifactId)
  if (typed) sayWithWords(why, typed)
}

// The site loaded afresh by itself, or started again from the screen that says something went wrong,
// takes the page that is open with it. What was typed in that page is kept for just that, in the
// browser's store for this tab (tab.ts), and is offered to be copied once the site is there again
/** The page that was last in front in this tab, and the address it was there at, by which it is known to be the one that is open. */
let lastInFront: { user: string; artifactId: string; path: string } | null = null
let through: string | null = null
keptInTab('typed', {
  now: () => through,
  take: (was) => {
    through = typeof was === 'string' ? was : null
  },
  drop: () => {
    through = null
  },
})
beforeReload(() => {
  if (!lastInFront || lastInFront.path !== location.pathname) return
  through = takeTyped(lastInFront.user, lastInFront.artifactId) || through
  if (through) tabChanged()
})
/** Offers what was typed in the page that was open as the site started again by itself, once somebody can see it said. Gives what stops waiting for that. */
export function offerThrough(): () => void {
  const offer = () => {
    if (through === null || document.visibilityState !== 'visible') return
    sayWithWords('It had to start again.', through)
    through = null
    tabChanged()
  }
  offer()
  document.addEventListener('visibilitychange', offer)
  return () => document.removeEventListener('visibilitychange', offer)
}

/** What outlives a showing of a page that is shown again on this screen, so that the page cannot reset it by asking to be. */
interface Lasting {
  /** When it was last shown again. */
  shownAgain: number
  /**
   * The person said no to the page's asking for the microphone or the camera: it is not asked
   * again until it is opened again, however often it asks or has its frame shown afresh. A page
   * another conversation takes over is asked about for that one.
   */
  refused: boolean
  /** The version of the page whose agent has been told that its script failed: it is told once for a version. */
  faulted: number | null
  /** How often in a row the page ended soon after it was shown, as where its frame crashes each time. */
  ended: number
}
const nothingYet = (): Lasting => ({ shownAgain: 0, refused: false, faulted: null, ended: 0 })

export type Opening = (id: Id<'artifacts'>) => { request: ReturnType<typeof askForPage>; timing: ReturnType<typeof pageTiming> } | undefined

export function Mount({
  artifactId,
  opening,
  title,
  user,
  madeBy,
  progress,
  onFault,
  onTyped,
  seat,
  version,
  behind = false,
  leaving,
  carryFrom,
  onSettled,
  onStale,
  onLapsed,
  lapsed = false,
  lasts,
  onFailed,
  handedOver,
  keyboard,
  rests = false,
}: {
  artifactId: Id<'artifacts'>
  opening?: Opening
  title: string
  user: string
  madeBy?: MadeBy
  /**
   * The page's newest version. Where the showing is of an older one, the document in the frame is
   * asked to become the newer one where it stands (`it:version`), and `onStale` is told where it
   * could not. Left out, a showing stays of the version it was opened as.
   */
  version?: number | null
  /** The showing is being made ready behind the one on the screen, to take its place: it says nothing of itself to anyone until it is in front. */
  behind?: boolean
  /** Given how to ask the document in this showing what it is carrying, for the showing that takes its place. */
  leaving?: { current: ((to: string) => Promise<unknown>) | null }
  /** Asks the showing this one takes the place of what its document was carrying, for this showing, which is named: this one's document is given it once it has said hello. */
  carryFrom?: (to: string) => Promise<unknown>
  /** Told once the document, made ready behind another, is as it is to be seen. */
  onSettled?: () => void
  /** Told that the document could not become the newest version where it stands, so that it is shown in a showing of its own. */
  onStale?: () => void
  /** Told that the showing is over while its document is still there and in use, so that the page is shown in another that takes its place. */
  onLapsed?: () => void
  /** Whether that is what this showing is made ready behind another for, and not for a new version. */
  lapsed?: boolean
  /** What this showing keeps in common with the one it takes the place of. */
  lasts?: Lasting
  /** Told that a showing made ready behind another could not be shown: it is then put in front as it is, so that what it says of why is seen. */
  onFailed?: () => void
  /** Set by whoever takes this showing away for another that takes its place: the page is then still shown, and nothing is said of it having gone. */
  handedOver?: { current: boolean }
  /** Set by whoever put this showing in front of another whose frame held the keyboard, which this one's is then given. */
  keyboard?: { current: boolean }
  /** Whether the showing may be kept as it is, out of sight, as the person leaves the page (resting.tsx). */
  rests?: boolean
  /** Whether the page's agent is at work and where the things done on the page have got to, as the `it:progress` message for it written out. */
  progress?: string | null
  /** Told what the page's own script failed with, each time it says so. */
  /** The page's own script failed, with what it failed with; and again once its agent has been told. */
  onFault?: (message: string, agentTold: boolean) => void
  /** Told each time the person has just typed or chosen something in the page, as its script says (`it:carry` unasked). */
  onTyped?: () => void
  /**
   * Where the page is shown in its workspace, which draws the seat of its agent over it: the
   * page's channel says the site draws a seat, the page is told whether it is shown, and where
   * it wants it goes to the spot (seat.ts). The same spot for the whole of a showing. A page shown
   * by itself has none, and its channel says nothing of a seat.
   */
  seat?: SeatSpot
}) {
  const convex = useConvex()
  const frame = useRef<HTMLIFrameElement>(null)
  /** The layer over the page's frame that players and maps from the providers on It's list are hosted in. */
  const layer = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [mount, setMount] = useState<{ address: string; mountId: string; version: number } | null>(null)
  const [phase, setPhase] = useState<Phase>({ is: 'loading' })
  /** The frame has had longer than a page usually takes to say hello, and has not. */
  const [slow, setSlow] = useState(false)
  /** The one channel to whatever document the frame is showing now. */
  const port = useRef<MessagePort | null>(null)
  const lasting = useRef(lasts ?? nothingYet())
  /** Whoever is told of the page's faults now: kept apart from the channel, which is set up once for a showing. */
  const told = useRef(onFault)
  told.current = onFault
  const typedHere = useRef(onTyped)
  typedHere.current = onTyped
  /** Who made the page, as it is now: kept apart from the channel, as `told` is. */
  const maker = useRef(madeBy)
  maker.current = madeBy
  /** What the page is to be told of where its actions have got to, as it is now, for a document that has just been given its channel. */
  const progressNow = useRef(progress ?? null)
  progressNow.current = progress ?? null
  /** The showing's word that the page has another owner now: what is open or is asked for it under the one before is let go. */
  const ownerMoved = useRef<((owner: string) => void) | null>(null)
  const titled = useRef(title)
  titled.current = title
  /** The version the document in the frame shows: the one the showing was opened as, or the one it has become since. */
  const versionShown = useRef(0)
  /** Asks the document in the frame something over its channel, and gives its answer, or null where none came in time. */
  const askPage = useRef<((message: Asking, ms: number) => Promise<PageToSite | null>) | null>(null)
  const carrying = useRef(carryFrom)
  carrying.current = carryFrom
  const whenSettled = useRef(onSettled)
  whenSettled.current = onSettled
  const stale = useRef(onStale)
  stale.current = onStale
  const whenLapsed = useRef(onLapsed)
  whenLapsed.current = onLapsed
  const forLapse = useRef(lapsed)
  forLapse.current = lapsed
  const wanted = useRef(version ?? null)
  wanted.current = version ?? null
  /** Whether the document is being asked to become a newer version, and whether it has been said that it could not. */
  const advancing = useRef(false)
  const saidStale = useRef(false)
  /** Whether the document in the frame said that it can become a newer version where it stands. */
  const pageLive = useRef(false)
  /** The showing the frame is of now: what was begun for another is not finished for this one. */
  const mountNow = useRef<string | null>(null)
  /**
   * The showing as it was when the page went from the screen, where its document was asked to rest.
   * Everything done for it here has ended with that. Where the same showing is gone on with, its
   * document is given another channel, and what changed meanwhile, before it is seen.
   */
  const rested = useRef<typeof mount>(null)
  /** The revision of the state its document had then. */
  const restedAt = useRef<number | undefined>(undefined)
  /** What the showing was asked for under: it is gone on with only where none of it is otherwise. */
  const begunFor = useRef<unknown[]>([])
  /**
   * How many times a document has loaded in the frame of a showing, for as long as there is that frame. In
   * any but the first there may be words the person gave the one before it, as where a form sends them
   * in the address, and nothing in it says so.
   */
  const loadsOf = useRef({ showing: '', times: 0 })
  const mayRest = useRef(rests)
  mayRest.current = KEEPS_PAGES && rests && !behind && !seat
  /** Counted up when the asking ends with the document still behind the page, so that it is asked again. */
  const [askAgain, setAskAgain] = useState(0)
  const whenFailed = useRef(onFailed)
  whenFailed.current = onFailed
  const isBehind = useRef(behind)
  if (behind) isBehind.current = true
  /** Takes up what the document asked of the site while its showing was behind another. */
  const comeInFront = useRef<(() => void) | null>(null)
  /** When this showing came in front of another while the browser was still reporting something the person did: it was done in the other. */
  const cameInFront = useRef(0)
  const wasBehind = useRef(behind)
  useEffect(() => {
    if (behind) return
    // From here on what the document asks is taken as it comes, after what it asked while behind
    isBehind.current = false
    comeInFront.current?.()
    if (!wasBehind.current) return
    wasBehind.current = false
    if ((navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive) cameInFront.current = Date.now()
    if (!keyboard?.current) return
    keyboard.current = false
    // The document in it puts the keyboard where it was, as its window is given it
    frame.current?.focus()
  }, [behind, keyboard])
  /** The workspace's seat, where the page is shown in one: kept apart from the channel, as `told` is. */
  const seatNow = useRef(seat)
  seatNow.current = seat
  const liveState = useLiveState(artifactId)
  // The picture of the page that its card shows, drawn from a still copy of its own once it is open in front here
  useStillMaker({
    artifactId,
    version: version ?? mount?.version,
    mountId: mount?.mountId,
    pagesAt: pages(),
    live: liveState,
    active: !behind && phase.is === 'shown',
  })
  /**
   * How long this showing takes to be given to the page's script, for the counts of how It is
   * used (used.ts `pageOpened`): when it was asked for, and under which generation. Only for a
   * showing in front and in view from its asking to its first hello, on its first try: anything
   * else forgets it, and so does the hello that ends it.
   */
  const timing = useRef<ReturnType<typeof pageTiming>>(null)
  const again = useCallback(() => setAttempt((n) => n + 1), [])
  /** Whether the frame came to nothing the last time too: once is a lost connection, and nothing is said of it. */
  const cameToNothing = useRef(false)
  // What this tab shows, for what the display says of itself: this page's showing and how far it
  // has got, and nothing once the page is left
  const mountId = mount?.mountId
  useEffect(() => {
    if (!behind) reportPage(mountId === undefined ? 'none' : phase.is, mountId)
    // Opened by its link, it was asked for before the lists. Their turn comes once it has the address its frame goes
    // to, after which nothing it waits for comes over the same connection, or where it could not be shown. Any later,
    // and whoever goes on to Pages would wait for their cards longer than the page has gained
    if (mountId !== undefined || phase.is === 'failed') listsToo()
  }, [phase.is, mountId, behind])
  // What the first click on it would wait for is asked for as it comes up
  useEffect(() => {
    if (!behind && phase.is === 'shown') readyForClicks(convex)
  }, [phase.is, behind, convex])
  const inFront = useRef(!behind)
  inFront.current = !behind
  useEffect(() => {
    if (!behind) lastInFront = { user, artifactId, path: location.pathname }
  }, [behind, user, artifactId])
  const handed = useRef(handedOver)
  handed.current = handedOver
  useEffect(() => () => void (inFront.current && !handed.current?.current && reportPage('none')), [])
  // A showing made ready behind another that cannot be shown is put in front, where what it says of why is seen
  const hasFailed = phase.is === 'failed'
  useEffect(() => {
    if (behind && hasFailed) whenFailed.current?.()
  }, [behind, hasFailed])

  // 1 and 2. a fresh mount for every showing, and its one ticket
  // biome-ignore lint/correctness/useExhaustiveDependencies: `mount` is only looked at, for whether it is the one that rested
  useEffect(() => {
    const now = [convex, artifactId, attempt, opening]
    if (rested.current && rested.current === mount && now.every((each, i) => each === begunFor.current[i])) return
    begunFor.current = now
    rested.current = null
    let live = true
    setMount(null)
    setSlow(false)
    setPhase({ is: 'loading' })
    const pending = opening?.(artifactId)
    // A null clock on a card request means it was ineligible. Never restart it here.
    timing.current = attempt === 0 && inFront.current ? (pending ? pending.timing : pageTiming()) : null
    // A tab put away while the page opens is not timed: the browser holds back what it does there
    const away = () => {
      if (document.visibilityState !== 'visible') timing.current = null
    }
    document.addEventListener('visibilitychange', away)
    // A showing that met trouble on the way is begun afresh, once, before the person is told of
    // any: a mount that got no ticket is of no use to anyone, and is left behind
    const afresh = () => askForPage(convex, artifactId, () => live)
    // What was asked for as the page was gone to, and came to nothing, is asked for here as if it had not been
    const request = pending ? pending.request.then((shown) => shown ?? (live ? afresh() : null), afresh) : afresh()
    request.then(
      (shown) => live && shown && setMount(shown),
      (err) => live && setPhase({ is: 'failed', why: whyNotShown(err) }),
    )
    return () => {
      live = false
      timing.current = null
      document.removeEventListener('visibilitychange', away)
    }
  }, [convex, artifactId, attempt, opening])

  // 3 and 4
  useEffect(() => {
    if (!mount) return
    let live = true
    /** Whether the document in the frame rested until now, and is the one that was there before. */
    const back = rested.current === mount
    rested.current = null
    let waking = back
    let ready = back
    let answered = ''
    if (!back) {
      versionShown.current = mount.version
      saidStale.current = false
      pageLive.current = false
    }
    let pageRests = false
    mountNow.current = mount.mountId
    if (loadsOf.current.showing !== mount.mountId) loadsOf.current = { showing: mount.mountId, times: 0 }
    /** What the document was asked over its channel and has not answered, by the request each is. */
    const asked = new Map<string, (answer: PageToSite) => void>()
    /** What the document asked of the site while its showing was behind another, in the order it asked. */
    const heldBehind: [MessagePort, PageToSite][] = []
    comeInFront.current = () => {
      for (const [from, message] of heldBehind.splice(0)) void fromPage(from, message)
    }
    askPage.current = (message, ms) =>
      new Promise((resolve) => {
        const to = port.current
        if (!live || !to) return resolve(null)
        // Made as the frame's other names are: a browser gives `randomUUID` only to a secure site, and It is reached over plain http too
        const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
        const timer = setTimeout(() => {
          asked.delete(requestId)
          resolve(null)
        }, ms)
        asked.set(requestId, (answer) => {
          clearTimeout(timer)
          asked.delete(requestId)
          resolve(answer)
        })
        toPage(to, { ...message, requestId } as SiteToPage)
      })
    let tokens = BURST
    let filled = Date.now()
    let actionTokens = ACTION_BURST
    let actionFilled = Date.now()
    let storeTokens = STORE_BURST
    let storeFilled = Date.now()
    setSlow(false)
    const slowly = back ? undefined : setTimeout(() => live && setSlow(true), SLOW_MS)
    /** The document that rested ended while nobody looked, or is too busy to say anything. */
    const notBack = () => {
      if (live && waking) again()
    }
    let timer = back ? setTimeout(notBack, WAKE_MS) : setTimeout(() => live && setPhase({ is: 'failed', why: didNotLoad() }), READY_MS)
    const came = whenNothingCame(frame.current, () => {
      if (cameToNothing.current) return setPhase({ is: 'failed', why: didNotLoad() })
      cameToNothing.current = true
      again()
    })
    /** The framing again that a showing which ran out too soon after the last one is waiting for. */
    let later: ReturnType<typeof setTimeout> | undefined

    // Whether the person was at the page when it sent an action (attended.ts): something done in
    // it lately, as the browser reports it, and not a click on the site or before the page was
    // shown, nor one in the document this one has since taken the place of, in front of the person
    const presence = attendance(
      () => frame.current,
      () => cameInFront.current,
    )
    const { activation, inFrame, attended } = presence
    const toPage = (to: MessagePort, message: SiteToPage) => to.postMessage(message)
    // The players and maps of the document the frame shows now, which go when it does
    const embeds = layer.current
      ? new EmbedLayer(
          layer.current,
          () => frame.current,
          (message) => port.current && toPage(port.current, message),
        )
      : null
    // A player's own fullscreen button makes It fullscreen, with that player over the page under the bar (fullscreen.ts)
    const unhost = embeds ? hostPlayers(embeds) : null

    // The microphone and the camera (media.ts). The site opens them for the page when the page
    // calls for one, and only once the person at this screen has allowed it.
    // A call is the page's only if it came over the channel of the document the frame shows now.
    // What the person said no to is not asked again in this showing.
    let question: { cancel: () => void } | null = null
    let photo: { cancel: () => void } | null = null
    /**
     * What is being opened, the microphone, the camera or a photo's camera, while the person or the
     * browser is asked and nothing is open yet to say so. Each beginning is its own, so that one let
     * go of when its document went does not hold back what the next document asks for.
     */
    let beginning: object | null = null
    /** Stops the microphone or the live camera that is being made ready, before anything else holds it, and what it may see of the frame's loads. */
    let starting: { stop: () => void; loads: number } | null = null
    /** The requests for the microphone and the camera that have not been answered yet, each with its channel and the page's id for it. */
    const unanswered = new Map<object, { from: MessagePort; requestId: string }>()
    /** A question taken away because the document that asked is gone: its going is not the person's no. */
    let letGo: unknown = null
    /** Which document the frame shows now, counted from the first: one that loads in its place is another, and what the one before began or asked for is not its. */
    let docs = 0
    /** How many times a document has loaded in the frame, as the browser tells the site. */
    let loads = 0
    // Each thing done for the page is held to the conversation the page had when it was asked for:
    // what the person allowed is that one's, and no other's. Each keeps its own, so that something
    // asked for later, under another conversation, cannot stand in for what an earlier one began with.
    /** Whose the question the person is being asked about is, and whose the camera open for a photo. */
    let questionBy = ''
    let photoBy = ''
    /** The most loads of the frame the question and the camera open for a photo may see, as `Held.loads` says. */
    let questionLoads = -1
    let photoLoads = -1
    const OWNER_MOVED =
      'Another conversation took this page over, so It stopped what it was doing for it. The person is asked again for the conversation that has it now.'
    const TAKEN_BACK = 'The person took back what they had allowed this page.'
    const HIDDEN = 'The screen stopped showing the page, so It closed the camera, and took no photo.'
    /**
     * Why what is being done for the page may not go on, or nothing where it may: the page is
     * closed, the document that asked for it is no longer the one in the frame, the page has another
     * owner, or what was allowed was taken back.
     */
    const whyNot = (kinds: MediaKind[], by: Held): 'not_shown' | 'replaced' | 'taken_over' | 'taken_back' | null =>
      !live
        ? 'not_shown'
        : by.doc !== docs || loads > by.loads
          ? 'replaced'
          : (maker.current?.owner ?? '') !== by.owner
            ? 'taken_over'
            : grantFor(user, artifactId, by.owner, kinds) !== by.grant
              ? 'taken_back'
              : null
    const SAID = {
      not_shown: 'The page was closed.',
      replaced:
        'The page’s frame loaded a document after this was asked for, and It could not tell that this page was still the one in it, so It did not go on. Ask again.',
      taken_over: OWNER_MOVED,
      taken_back: TAKEN_BACK,
    } as const
    /** The same for what the document on this channel began: nothing is the page's once the channel is not the one in use. */
    const whyNotOn = (from: MessagePort, kinds: MediaKind[], by: Held) => (!live ? 'not_shown' : port.current !== from ? 'replaced' : whyNot(kinds, by))
    /** The same, in words for the page. */
    const mayNotGoOn = (kinds: MediaKind[], by: Held): string | null => {
      const why = whyNot(kinds, by)
      return why ? SAID[why] : null
    }
    /**
     * What a device being made ready (media.ts `starting`) is given to say how it can be stopped:
     * its own, and never another's that began since, with what it may see of the frame's loads.
     */
    const startingFor = (h: Held) => {
      let startedBy: (() => void) | null = null
      return (stop: (() => void) | null) => {
        if (stop) starting = { stop, loads: h.loads }
        else if (starting?.stop === startedBy) starting = null
        startedBy = stop ?? startedBy
      }
    }
    // The camera live to the page (media.ts `openCamera`): held to the conversation and the grant
    // it was opened under, and each picture, and each piece of its sound, checked as it goes
    let camera: Opened | null = null
    /** The id the page names its live camera by, what it was opened under, and whether it was opened with sound. */
    let cameraId = ''
    let cameraBy: Held = { owner: '', grant: '', doc: -1, loads: -1 }
    let cameraSound = false
    // And the microphone live to it (media.ts `openMicrophone`), held in the same way
    let microphone: Hearing | null = null
    let microphoneId = ''
    let microphoneBy: Held = { owner: '', grant: '', doc: -1, loads: -1 }
    const CAMERA_LIVE =
      'The camera is live to this page just now, so It takes no photo for it. The page can take its own picture from cam.onframe or cam.stream, or stop the camera first.'
    const NO_PHOTO_BESIDE =
      'The microphone is live to this page just now, so It takes no photo for it. Stop the microphone first, or open the camera live with It.camera() and take the picture from cam.onframe.'
    const MICROPHONE_LIVE =
      'The microphone is live to this page already, so the camera is not opened with sound beside it. Open the camera without sound and use mic.stream for the sound, or stop the microphone first.'
    const CAMERA_HAS_IT =
      'The microphone is live to this page already, with its camera, and its sound is in cam.stream. Stop the camera before the microphone is opened by itself.'
    // Another conversation took the page over: whatever is open, is asked for or is open for a
    // photo under the one before closes. The person allowed that conversation, and the new one
    // has to be allowed for itself.
    ownerMoved.current = (owner) => {
      // A no from the person was about the conversation before: the one that has the page now is asked for itself
      lasting.current.refused = false
      if (question && questionBy !== owner) question.cancel()
      if (photo && photoBy !== owner) photo.cancel()
      if (camera && cameraBy.owner !== owner) camera.end('taken_over')
      if (microphone && microphoneBy.owner !== owner) microphone.end('taken_over')
    }
    /**
     * Says to the person that what was live to the page is closed, where the page went on to another
     * document or another version of itself under it: they did nothing that ends it, and may take
     * what they are saying to be recorded still.
     */
    const sayClosed = () => {
      const kinds: MediaKind[] = [...(microphone || (camera && cameraSound) ? (['mic'] as const) : []), ...(camera ? (['camera'] as const) : [])]
      if (kinds.length) say(`This page changed, so It closed ${kindsSaid(kinds)}. What it was recording may not be kept`)
    }
    /**
     * Leaves the frame in It's own place while the microphone or the camera is asked about, is live
     * or is open for a photo: a frame that fills the screen would hide It's bar, which asks, says
     * what is live, and has the buttons that stop it and take the photo.
     */
    const inSight = () => {
      if ((beginning || photo || camera || microphone) && document.fullscreenElement && document.fullscreenElement === frame.current)
        void document.exitFullscreen().catch(() => {})
    }
    document.addEventListener('fullscreenchange', inSight)
    /**
     * Settles whether the page may use these here, asking the person where they have not said:
     * once, in It's bar, for what this call wants that the page is not allowed yet on this
     * screen, as the conversation that has it now. Nothing but the page's own call asks, and only
     * while the person can see the page. Throws, in words for the page, where it may not.
     */
    const mayUse = async (kinds: MediaKind[]): Promise<Held> => {
      const cannot = cannotOpen()
      if (cannot) throw new Error(cannot)
      const doc = docs
      const most = loads
      // While the frame is being asked which document it holds, the channel may be held by a document
      // that is no longer there, or by a window it handed the channel to. What came over it is looked
      // at once the frame has answered, and refused where the document went meanwhile.
      while (asking) await new Promise<void>((answered) => untilAnswered.push(answered))
      if (!live) throw new Error('The page was closed.')
      if (doc !== docs || loads > most) throw new Error(SAID.replaced)
      // Nothing is begun for a page the screen does not show, where It's bar, which says what is live, cannot be seen
      if (document.visibilityState === 'hidden')
        throw new Error('It uses the microphone and the camera for a page only while this screen shows it. Ask again once the page is in front.')
      const by = maker.current
      const owner = by?.owner ?? ''
      const already = grantFor(user, artifactId, owner, kinds)
      if (already) {
        usedNow(user, artifactId)
        return { owner, grant: already, doc, loads: most }
      }
      if (lasting.current.refused) throw new Error(`The person did not allow this page to use ${kindsSaid(kinds)} on this screen.`)
      // Asked only of someone who has the page in front of them: a window behind another, shown or not, is not asked from
      if (!document.hasFocus())
        throw new Error('It asks the person only while the page is in front, in the window they are using. Ask again from something they do on the page.')
      // What this call wants beyond what the page is allowed already, which stays as it is
      const had = grantsOf(user).find((g) => g.page === artifactId && g.owner === owner)
      const lacking = kinds.filter((k) => !had?.kinds.includes(k))
      const asked = askPerson({ page: artifactId, title: titled.current, agent: by?.agent ?? null, machine: by?.machine ?? null, kinds: lacking })
      question = asked
      questionBy = owner
      questionLoads = most
      const yes = await asked.answer
      if (question === asked) question = null
      if (!live) throw new Error('The page was closed.')
      if (letGo === asked) throw new Error(SAID.replaced)
      // Taken over while the person was asked: what they answered was about the conversation before
      if ((maker.current?.owner ?? '') !== owner) throw new Error(OWNER_MOVED)
      if (!yes) {
        lasting.current.refused = true
        throw new Error(`The person did not allow this page to use ${kindsSaid(kinds)} on this screen.`)
      }
      if (doc !== docs) throw new Error(SAID.replaced)
      allow(user, { page: artifactId, title: titled.current, agent: by?.agent ?? null, machine: by?.machine ?? null, owner, kinds: lacking })
      const grant = grantFor(user, artifactId, owner, kinds)
      if (!grant) throw new Error(TAKEN_BACK)
      return { owner, grant, doc, loads: most }
    }
    /**
     * Gets the device for what the page may use, through `get`. Where the browser asks about it
     * itself, the first time on this screen, It's bar says which page the browser's question is
     * for, while it is asked; It asks nothing more of its own.
     */
    const withDevice = async <T,>(kinds: MediaKind[], get: (held: Held) => Promise<T>): Promise<{ held: Held; got: T }> => {
      const held = await mayUse(kinds)
      const shown = (await browserWillAsk(kinds)).length ? whileTheBrowserAsks({ page: artifactId, title: titled.current, kinds }) : undefined
      try {
        // Asked again before the browser is asked for the device: the page may have changed while It asked what the browser would ask
        const not = whyNot(kinds, held)
        if (not) throw new Error(SAID[not])
        return { held, got: await get(held) }
      } catch (err) {
        throw deviceRefused(err)
      } finally {
        shown?.()
      }
    }
    /** What the browser said when it would not give the device, in words for the page and the person. */
    const deviceRefused = (err: unknown): Error => {
      // Let go of by the site as it opened (media.ts), for a reason said in the site's own words
      const why = (err as { why?: unknown } | null)?.why
      if (typeof why === 'string' && why in SAID) return new Error(SAID[why as keyof typeof SAID])
      const name = (err as { name?: unknown } | null)?.name
      if (name === 'NotAllowedError' || name === 'SecurityError')
        return new Error('The browser did not let It use that on this screen. Allow it for It’s site in the browser’s settings, and try again.')
      if (name === 'NotFoundError' || name === 'OverconstrainedError') return new Error('This screen has no microphone or camera that does what was asked.')
      if (name === 'NotReadableError' || name === 'AbortError') return new Error('The microphone or the camera is in use by something else on this screen.')
      return err instanceof Error ? err : new Error('It could not open the microphone or the camera.')
    }
    const onMedia = async (
      from: MessagePort,
      message: Extract<PageToSite, { type: 'it:photo' | 'it:camera' | 'it:camera-stop' | 'it:microphone' | 'it:microphone-stop' }>,
    ) => {
      if (message.type === 'it:camera-stop') {
        if (!camera || cameraId !== message.camera) throw new Error('That camera is not open.')
        camera.stop()
        camera = null
        return {}
      }
      if (message.type === 'it:microphone-stop') {
        if (!microphone || microphoneId !== message.microphone) throw new Error('That microphone is not open.')
        microphone.stop()
        microphone = null
        return {}
      }
      // The camera and the microphone are each open to a page once at most, and each is opened,
      // allowed, ended and stopped by itself. A camera opened with sound has the microphone too
      const withSound = message.type === 'it:camera' && message.audio !== undefined && message.audio !== null && message.audio !== false
      if (message.type === 'it:camera') {
        if (camera) throw new Error('The camera is live to this page already. Stop it before it is opened again.')
        if (microphone && withSound) throw new Error(MICROPHONE_LIVE)
      } else if (message.type === 'it:microphone') {
        if (microphone) throw new Error('The microphone is live to this page already. Stop it before it is opened again.')
        if (camera && cameraSound) throw new Error(CAMERA_HAS_IT)
      } else if (camera) throw new Error(CAMERA_LIVE)
      else if (microphone) throw new Error(NO_PHOTO_BESIDE)
      if (photo) throw new Error('It’s view of the camera is open for a photo for this page. Take the photo or close it first.')
      if (beginning || question) throw new Error('This page is asking for the microphone or the camera already. Wait for its answer first.')
      // Taken at once, before anything is waited for: a second asking that arrives while the
      // person or the browser is asked about the first is refused, and is not begun beside it
      const mine = {}
      beginning = mine
      // And It's bar is seen, which asks and says what is live
      inSight()
      try {
        if (message.type === 'it:camera') return await openLive(from, message)
        if (message.type === 'it:microphone') return await openSound(from, message)
        return await takePhoto(message, mine)
      } finally {
        if (beginning === mine) beginning = null
      }
    }
    const takePhoto = async (message: Extract<PageToSite, { type: 'it:photo' }>, mine: object) => {
      const facing = message.facing === 'user' || message.facing === 'environment' ? message.facing : undefined
      const { held, got: taking } = await withDevice(['camera'], (h) =>
        shoot({ page: artifactId, title: titled.current, user, owner: h.owner, grant: h.grant }, facing),
      )
      const owner = held.owner
      // The page was closed, left for another document, taken over, or what it was allowed taken
      // back while the browser was asked, or the screen stopped showing it: the camera is closed again at once
      const before = mayNotGoOn(['camera'], held) ?? (document.visibilityState === 'hidden' ? HIDDEN : null)
      if (before) {
        taking.cancel()
        throw new Error(before)
      }
      photo = taking
      photoBy = owner
      photoLoads = held.loads
      // Nothing more is being begun: what is open now is the person's to finish
      if (beginning === mine) beginning = null
      inSight()
      const made = await taking.photo
      photo = null
      // And again before the photo is handed over: one taken as the camera was being closed for any of these is not the page's
      const after = mayNotGoOn(['camera'], held)
      if (after) throw new Error(after)
      if (!made) throw new Error(document.visibilityState === 'hidden' ? HIDDEN : 'The person closed the camera without taking a photo.')
      return { file: made }
    }
    const openLive = async (from: MessagePort, message: Extract<PageToSite, { type: 'it:camera' }>) => {
      const video = cameraVideoOf(message.video)
      // With sound where the page asks for it, which is the microphone's, and is allowed with the camera
      const audio = message.audio === undefined || message.audio === null || message.audio === false ? false : microphoneAudioOf(message.audio, 'It.camera')
      const kinds: MediaKind[] = audio ? ['mic', 'camera'] : ['camera']
      // The page names the camera itself, so that a picture that comes before the answer is one it knows
      const id = typeof message.camera === 'string' ? message.camera.slice(0, 100) : ''
      if (!id) throw new Error('A live camera needs an id to be named by.')
      /** The camera this opens, once it is open: what the end it is told of is compared with. */
      let mine: Opened | null = null
      // Allowed as a photo is, and It's bar says which page the browser asks about, where it asks
      const { held, got: opened } = await withDevice(kinds, (h) =>
        openCamera(video, audio, {
          id: crypto.getRandomValues(new Uint32Array(2)).join('-'),
          user,
          page: artifactId,
          owner: h.owner,
          grant: h.grant,
          title: titled.current,
          // The camera is the page's only while the document that opened it is shown, the page has
          // the conversation the person allowed, and what it was allowed under stands: asked as each
          // picture goes, and every second besides, and not only when the camera was opened
          still: () => whyNotOn(from, kinds, h),
          starting: startingFor(h),
          picture: (frame, picture) => from.postMessage({ type: 'it:camera-frame', camera: id, frame, picture } satisfies SiteToPage, [picture]),
          sound: (chunk, sampleRate, samples) =>
            from.postMessage({ type: 'it:microphone-sound', microphone: id, chunk, sampleRate, samples } satisfies SiteToPage, [samples.buffer]),
          told: (state, why) => {
            if (state === 'ended' && camera !== null && camera === mine) camera = null
            if (live && port.current === from) toPage(from, { type: 'it:camera-state', camera: id, state, ...(why ? { why } : {}) })
          },
        }),
      )
      mine = opened
      // The page was closed, loaded another document, was taken over, or what it was allowed was
      // taken back while the browser was asked: the camera is closed again at once
      const not = whyNotOn(from, kinds, held)
      const cannot = not ? SAID[not] : null
      if (cannot) {
        opened.stop()
        throw new Error(cannot)
      }
      camera = opened
      cameraId = id
      cameraBy = held
      cameraSound = audio !== false
      // An open camera is the page using what it was allowed: noted as it opens, and every hour while it is open (media.ts)
      usedNow(user, artifactId)
      // And a frame that fills the screen is put back in its place, where It's bar says the camera is live
      inSight()
      return opened.sampleRate ? { sound: { sampleRate: opened.sampleRate } } : {}
    }
    const openSound = async (from: MessagePort, message: Extract<PageToSite, { type: 'it:microphone' }>) => {
      const audio = microphoneAudioOf(message.audio)
      // The page names the microphone itself, so that sound that comes before the answer is sound it knows
      const id = typeof message.microphone === 'string' ? message.microphone.slice(0, 100) : ''
      if (!id) throw new Error('A live microphone needs an id to be named by.')
      /** The microphone this opens, once it is open: what the end it is told of is compared with. */
      let mine: Hearing | null = null
      // Allowed as the camera is, and It's bar says which page the browser asks about, where it asks
      const { held, got: opened } = await withDevice(['mic'], (h) =>
        openMicrophone(audio, {
          id: crypto.getRandomValues(new Uint32Array(2)).join('-'),
          user,
          page: artifactId,
          owner: h.owner,
          grant: h.grant,
          title: titled.current,
          // The microphone is the page's only while the document that opened it is shown, the page
          // has the conversation the person allowed, and what it was allowed under stands: asked as
          // each piece of sound goes, and every second besides, and not only when it was opened
          still: () => whyNotOn(from, ['mic'], h),
          starting: startingFor(h),
          sound: (chunk, sampleRate, samples) =>
            from.postMessage({ type: 'it:microphone-sound', microphone: id, chunk, sampleRate, samples } satisfies SiteToPage, [samples.buffer]),
          told: (state, why) => {
            if (state === 'ended' && microphone !== null && microphone === mine) microphone = null
            if (live && port.current === from) toPage(from, { type: 'it:microphone-state', microphone: id, state, ...(why ? { why } : {}) })
          },
        }),
      )
      mine = opened
      // The page was closed, loaded another document, was taken over, or what it was allowed was
      // taken back while the browser was asked: the microphone is closed again at once
      const not = whyNotOn(from, ['mic'], held)
      const cannot = not ? SAID[not] : null
      if (cannot) {
        opened.stop()
        throw new Error(cannot)
      }
      microphone = opened
      microphoneId = id
      microphoneBy = held
      // An open microphone is the page using what it was allowed: noted as it opens, and every hour while it is open (media.ts)
      usedNow(user, artifactId)
      // And a frame that fills the screen is put back in its place, where It's bar says the microphone is live
      inSight()
      return { sound: { sampleRate: opened.sampleRate } }
    }
    const allowed = () => {
      const now = Date.now()
      // Never less than nothing: a browser's clock that was set back would otherwise take an hour's worth away, and the page would be refused for an hour
      tokens = Math.min(BURST, tokens + (Math.max(0, now - filled) / 1000) * PER_SECOND)
      filled = now
      if (tokens < 1) return false
      tokens -= 1
      return true
    }
    const actionAllowed = () => {
      const now = Date.now()
      actionTokens = Math.min(ACTION_BURST, actionTokens + (Math.max(0, now - actionFilled) / 1000) * ACTION_PER_SECOND)
      actionFilled = now
      if (actionTokens < 1) return false
      actionTokens -= 1
      return true
    }
    /** Whether the page may keep something now, or else how long until it may. */
    const storeAllowed = (): number => {
      const now = Date.now()
      storeTokens = Math.min(STORE_BURST, storeTokens + (Math.max(0, now - storeFilled) / 1000) * STORE_PER_SECOND)
      storeFilled = now
      if (storeTokens < 1) return Math.ceil(((1 - storeTokens) / STORE_PER_SECOND) * 1000)
      storeTokens -= 1
      return 0
    }
    // Every action this showing was sent, by the id the page gave it, with what became of it: on
    // its way, with the channel waiting to be told; left in the browser's outbox, to be sent from
    // there; accepted; refused; or ended with that not known here. A document that lost its channel
    // sends each action that was on its way again over its next one, as it was and marked as sent
    // again. That is never sent to It from here, under any deadline: it is the same action, and is
    // only told what became of the one already sent. It waits for one on its way, or for the outbox
    // to be done with it, and is told the action accepted or why it was refused; and where what
    // became of it is not known here, it is told so. None of it costs the page what new actions
    // cost it, since none of it is new. An action sent again that this showing does not know, as
    // one whose channel closed before it arrived, or one sent under another showing, is told that
    // It cannot tell whether it was done, and nothing is sent for it: whatever sent it first may
    // have sent it, and only the person can tell.
    type Known =
      | { is: 'going'; waiting: MessagePort; done: Promise<{ actionId: string }> }
      | { is: 'outbox' }
      | { is: 'accepted'; actionId: string }
      | { is: 'refused'; error: string }
      /** With what It said, for a refusal for now, to the page waiting on it then, and only to that page. */
      | { is: 'unsure'; now?: string }
    const ledger = new Map<string, Known>()
    /** Whether the ledger has let go of an action, having been sent more than it keeps: an action sent again that it does not know may then be one of those. */
    let forgot = false
    const LEDGER_MOST = 5000
    const UNKNOWN =
      'It cannot tell whether this was done: the page lost its channel to It while it was on its way, and what became of it is not known here. Check what your agent received before sending it again.'
    const noted = (id: string, known: Known) => {
      ledger.delete(id)
      ledger.set(id, known)
      if (ledger.size <= LEDGER_MOST) return
      const oldest = ledger.keys().next().value
      if (oldest !== undefined) ledger.delete(oldest)
      forgot = true
    }
    /** What became of an action this showing already has, for a page that sent it again. Nothing is sent to It for it. */
    const whatBecameOf = async (id: string, from: MessagePort): Promise<{ actionId: string }> => {
      for (;;) {
        const known = ledger.get(id)
        if (!known || known.is === 'unsure') throw new Error(UNKNOWN)
        if (known.is === 'accepted') return { actionId: known.actionId }
        if (known.is === 'refused') throw new Error(known.error)
        if (known.is === 'going') {
          // Told what becomes of the one on its way, over this channel now
          known.waiting = from
          try {
            return await known.done
          } catch {
            // What became of it is in the ledger by now. A refusal for now is told to this page, which
            // was waiting on it, as it would have been to the page that sent it
            const after = ledger.get(id)
            if (after === known) throw new Error(UNKNOWN)
            if (after?.is === 'unsure' && after.now) throw new Error(after.now)
            continue
          }
        }
        // Left in the outbox, which sends it under the deadline it was first given: waited for while it holds it
        while (live && onItsWay(user, artifactId, id)) await new Promise((resolve) => setTimeout(resolve, 1000))
        if (!live) throw new Error(UNKNOWN)
        if (ledger.get(id) !== known) continue
        const how = outcomeOf(user, artifactId, id)
        noted(id, how === undefined ? { is: 'unsure' } : 'actionId' in how ? { is: 'accepted', actionId: how.actionId } : { is: 'refused', error: how.refused })
      }
    }
    /** Whether the document that is shown again is gone from the frame already, and cannot be asked what it carries. */
    let isGone = false
    /**
     * Shows the page again, but not in a loop: one shown again so soon after the last time is shown
     * again when that while has passed. Where its document is still there, it stays in front and in
     * use until the one that takes its place is ready, and hands it what the person typed (Mounts).
     * Where it is not, what they typed is theirs to copy.
     */
    const showAgain = () => {
      const remount = () => {
        lasting.current.shownAgain = Date.now()
        if (!isGone && !isBehind.current && whenLapsed.current) return whenLapsed.current()
        if (!isBehind.current) offerTyped(user, artifactId, LOADED_AGAIN)
        again()
      }
      const wait = Math.min(lasting.current.shownAgain + REMOUNT_EVERY_MS - Date.now(), REMOUNT_EVERY_MS)
      if (wait < 0) remount()
      else later ??= setTimeout(remount, wait)
    }
    /** What the document on the channel last said, unasked, that the person has typed in it, or null where it has said nothing of it. */
    let stands: string | null = null
    /** When the document in the frame first said hello, and how many askings in a row whether it is there it has not answered, with when the next is due. */
    let readyAt = 0
    let silent = 0
    let nextAt = 0
    let lookTimer: ReturnType<typeof setTimeout> | undefined
    /** The page ended where it stood. It is shown again as one that did not load is, with what was typed in it to copy, and not for ever where it ends each time. */
    const pageEnded = () => {
      const { current } = lasting
      const lasted = performance.now() - readyAt > LASTED_MS + SILENT_MOST * STILL_THERE_MS
      current.ended = lasted ? 1 : current.ended + 1
      documentGone()
      offerTyped(user, artifactId, ENDED)
      const over = current.ended > ENDED_MOST
      setPhase({ is: 'failed', why: over ? ENDED_EACH_TIME : ENDED, over })
    }
    /**
     * Asks the document in front whether it is there. Not one out of view, which is not to be woken
     * for it and has nobody before it, nor one that is no document of It's, which never answers.
     */
    const lookWhetherThere = () => {
      clearTimeout(lookTimer)
      const now = performance.now()
      if (isBehind.current || document.visibilityState !== 'visible' || port.current === null || now - nextAt > LATE_MS) silent = 0
      else if (silent >= SILENT_MOST) return pageEnded()
      if (!isBehind.current && document.visibilityState === 'visible' && port.current !== null) {
        silent += 1
        frame.current?.contentWindow?.postMessage({ type: 'it:who', nonce: '' }, '*')
      }
      nextAt = now + STILL_THERE_MS
      lookTimer = setTimeout(lookWhetherThere, STILL_THERE_MS)
    }
    /** Looked at as it comes back into view, from the first asking again. */
    const comesIntoView = () => {
      if (!ready || document.visibilityState !== 'visible') return
      silent = 0
      nextAt = performance.now()
      lookWhetherThere()
    }
    document.addEventListener('visibilitychange', comesIntoView)
    const fromPage = async (from: MessagePort, message: PageToSite) => {
      // Only the channel of the document the frame shows now is heard: one whose document is gone was closed, and nothing on it is taken
      if (!message || typeof message !== 'object' || from !== port.current) return
      if (message.type === 'it:advanced' || message.type === 'it:carry' || message.type === 'it:settled' || message.type === 'it:woken') {
        if ('requestId' in message && typeof message.requestId === 'string') asked.get(message.requestId)?.(message)
        // Said unasked: kept for the person to copy where the page is deleted. The document behind the one
        // in front says it once it has what that one carried, and is the one in front a moment later
        else if (message.type === 'it:carry') {
          const carry = jsonText(message.carry ?? null, CARRIED_MOST)
          const k = keptKey(user, artifactId)
          kept.delete(k)
          if (carry !== null) kept.set(k, carry)
          stands = carry
          for (const old of kept.keys()) if (kept.size > KEPT_MOST) kept.delete(old)
          if ('still' in message || isBehind.current) return
          if (document.activeElement === frame.current) stillTyping()
          typedHere.current?.()
        }
        return
      }
      // A showing behind another is not the page yet. What its document asks of the site, as it
      // may the moment it loads, is kept until it is in front: nothing is sent to an agent, no
      // player is laid over the page and no microphone or camera is opened for a document the
      // person cannot see, while the one they can see may be doing the same
      if (isBehind.current && message.type !== 'it:lapsed') {
        if (heldBehind.length < HELD_BEHIND_MOST) heldBehind.push([from, message])
        return
      }
      if (embeds?.take(message)) return
      // Where the page wants the seat: only noted, and laid on the site's next frame (seat.ts). A
      // showing with no seat said nothing of one, and what a page says of it anyway goes nowhere
      if (message.type === 'it:seat') {
        seatNow.current?.take(message)
        return
      }
      // The finder's key, pressed in the page and not used by it: the finder opens as from anywhere on the site
      if (message.type === 'it:find') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, metaKey: true }))
        return
      }
      if (message.type === 'it:lapsed') {
        // The page's showing is over. Show it again. It is not let go by, since a document says
        // that its showing is over only once, and the page would stay as it is with nothing
        // under it to load from.
        showAgain()
        return
      }
      if (message.type === 'it:fault') {
        // A document that is being replaced by a newer version is sent state made for that version, which its script may fail on: that is no fault of the page's
        const text = faultOf(message.message)
        if (text === null || saidStale.current) return
        told.current?.(text, false)
        // And its agent is told, once for each version of the page however many times and
        // places it is opened in: the person can only carry the words over by hand, and an
        // agent that is waiting for an answer waits for one that cannot come
        if (lasting.current.faulted === versionShown.current) return
        lasting.current.faulted = versionShown.current
        try {
          const was = attended()
          await submit(
            convex,
            user,
            artifactId,
            {
              v: 1,
              clientActionId: `it-fault-v${versionShown.current}`,
              name: FAULT,
              payload: JSON.stringify({ message: text }),
              contentVersion: versionShown.current,
              attended: was === true,
            },
            () => live && port.current === from,
            typeof was === 'function' ? was : undefined,
          )
          told.current?.(text, true)
        } catch {
          // Refused, or too many at once: the bar has said it, which is what the person needs
        }
        return
      }
      if (message.type === 'it:camera-drawn') {
        // Never answered, and not counted against what the page may send: one comes for each picture
        if (camera && message.camera === cameraId && typeof message.frame === 'number') camera.drawn(message.frame)
        return
      }
      if (message.type === 'it:microphone-heard') {
        // Never answered, and not counted against what the page may send: they come as fast as the sound does.
        // Of a live microphone, or of the sound of a camera opened with it, by the name the page gave each
        if (typeof message.chunk !== 'number') return
        if (microphone && message.microphone === microphoneId) microphone.heard(message.chunk)
        else if (camera && message.microphone === cameraId) camera.heard(message.chunk)
        return
      }
      if (
        message.type === 'it:photo' ||
        message.type === 'it:camera' ||
        message.type === 'it:camera-stop' ||
        message.type === 'it:microphone' ||
        message.type === 'it:microphone-stop'
      ) {
        const requestId = typeof message.requestId === 'string' ? message.requestId.slice(0, 100) : ''
        // Answered once: here, or by `documentGone` before it closes the channel
        const asked = {}
        unanswered.set(asked, { from, requestId })
        try {
          // Stopping is never refused for asking too often: a page that cannot stop would go on with what it has open
          if (message.type !== 'it:camera-stop' && message.type !== 'it:microphone-stop' && !allowed())
            throw new Error('This page is sending too much at once. Try again in a moment.')
          const result = await onMedia(from, message)
          if (unanswered.delete(asked)) toPage(from, { type: 'it:result', requestId, ok: true, ...result })
        } catch (err) {
          if (unanswered.delete(asked))
            toPage(from, {
              type: 'it:result',
              requestId,
              ok: false,
              error: err instanceof Error ? err.message.slice(0, 500) : 'It could not open the microphone or the camera.',
            })
        }
        return
      }
      if (message.type !== 'it:action' && message.type !== 'it:store') return
      const requestId = typeof message.requestId === 'string' ? message.requestId.slice(0, 100) : ''
      if (message.type === 'it:store') {
        const wait = storeAllowed()
        if (wait > 0) {
          toPage(from, { type: 'it:result', requestId, ok: false, error: 'This page is storing too much at once. Try again in a moment.', retryAfterMs: wait })
          return
        }
      }
      /** Whether the page asks what became of an action it sent before, rather than sending a new one. */
      let askedAgain = false
      try {
        // An action the page sends again is not new, and is never refused for coming too fast
        const known =
          message.type === 'it:action' ? ledger.get(typeof message.envelope?.clientActionId === 'string' ? message.envelope.clientActionId : '') : undefined
        const again = message.type === 'it:action' && message.again === true
        askedAgain = known !== undefined || again
        if (message.type === 'it:action' && !known && !(again && forgot) && !actionAllowed()) throw new Error(SENDING_TOO_MUCH)
        if (message.type === 'it:action') {
          const e = message.envelope
          // The name of what a person types above a page is the site's own, and no page's to send under
          if (e.name === MESSAGE) throw new Error(`A page may not send an action named ${MESSAGE}.`)
          // Said by the site, not the page: whether the person was at this page when it sent this.
          // A page can send actions with nobody touching it, and its agent should know which is which.
          const was = attended()
          // The files it carries go beside it, and are said in what it carries by their numbers
          const files: Blob[] = []
          const envelope: Sent = {
            v: 1,
            clientActionId: typeof e.clientActionId === 'string' ? e.clientActionId : '',
            name: typeof e.name === 'string' ? e.name : '',
            payload: jsonText(e.payload, LIMITS.actionPayloadBytes, files),
            // The version this showing is of, as the site knows it: a showing is of one version at
            // a time, so that is what the person was looking at
            contentVersion: versionShown.current,
            ...(typeof e.baseStateRevision === 'number' ? { baseStateRevision: e.baseStateRevision } : {}),
            attended: was === true,
          }
          const id = envelope.clientActionId
          let done: { actionId: string }
          if (known || again) done = await whatBecameOf(id, from)
          else {
            const one: Known & { is: 'going' } = { is: 'going', waiting: from, done: Promise.resolve({ actionId: '' }) }
            // The document that sent it is there to be told only while the channel waiting for its answer is the one in use
            const there = () => live && port.current !== null && one.waiting === port.current
            one.done = (async () => {
              try {
                const accepted = await submit(convex, user, artifactId, envelope, there, typeof was === 'function' ? was : undefined, files)
                if (ledger.get(id) === one) noted(id, { is: 'accepted', actionId: accepted.actionId })
                return accepted
              } catch (err) {
                // Kept in the outbox, which sends it again by itself; or refused by It for good, and not to be sent
                // again by anyone; or neither, as for a refusal for now that the page was there to be told of,
                // and what became of it is not known here to anyone who asks again
                const answered = err instanceof Error && 'data' in err
                if (ledger.get(id) === one)
                  noted(
                    id,
                    onItsWay(user, artifactId, id)
                      ? { is: 'outbox' }
                      : settled(err)
                        ? { is: 'refused', error: refusal(err).message }
                        : { is: 'unsure', ...(answered ? { now: refusal(err).message } : {}) },
                  )
                throw err
              }
            })()
            noted(id, one)
            done = await one.done
          }
          toPage(from, { type: 'it:result', requestId, ok: true, actionId: done.actionId })
        } else {
          // The same rules the backend keeps, kept here so that nothing long is sent only to be refused.
          // A page's script that takes the site for one taking a value at a time sends one by itself,
          // as it is: it is written out here, as the site always wrote such a value out
          const changes =
            'changes' in message ? message.changes : 'key' in message ? [[message.key, jsonText(message.value, LIMITS.storeValueBytes)]] : undefined
          if (!Array.isArray(changes) || changes.length === 0 || changes.length > LIMITS.storeKeysAtOnce)
            throw new Error(`One write keeps 1 to ${LIMITS.storeKeysAtOnce} values.`)
          const sent: { key: string; value: string }[] = []
          let total = 0
          for (const change of changes) {
            const [key, value] = Array.isArray(change) ? change : []
            if (!isStoreKey(key)) throw new Error('A store key is 1 to 64 letters, digits, dashes or underscores.')
            if (typeof value !== 'string') throw new Error('That cannot be sent.')
            // Its length in letters first: never more than its length in bytes, and known without reading it
            const bytes = value.length > LIMITS.storeValueBytes ? value.length : new TextEncoder().encode(value).length
            if (bytes > LIMITS.storeValueBytes) throw new Error(`A stored value is at most ${LIMITS.storeValueBytes / 1024} KB.`)
            total += bytes
            if (total > LIMITS.stateBytes) throw new Error(`A page's state is at most ${LIMITS.stateBytes / 1024} KB.`)
            sent.push({ key, value })
          }
          const { revision } = await convex.mutation(api.state.store, { artifactId, changes: sent })
          toPage(from, { type: 'it:result', requestId, ok: true, revision })
        }
      } catch (err) {
        // A click refused, whatever refused it, is said in the page's bar too, once: not again
        // when the page asks what became of one it sent before, which was said then if it was lost
        if (message.type === 'it:action' && !askedAgain) noteLost(user, artifactId, err)
        const said = refusal(err) as ReturnType<typeof refusal> & { retryAfterMs?: unknown }
        toPage(from, {
          type: 'it:result',
          requestId,
          ok: false,
          error: wordsOf(err),
          ...(said.code === 'rate_limited' && typeof said.retryAfterMs === 'number' ? { retryAfterMs: said.retryAfterMs } : {}),
        })
      }
    }

    // Which document the frame shows. Neither a hello nor holding the channel says that: a page can
    // say hello for a name of its choosing, hand its channel to another window, and then take its
    // frame to a document that says nothing, as `about:blank` is. So each time a document has
    // loaded in the frame, which the site hears from the frame itself whatever the document is,
    // the frame's own window is asked whether it holds the document the channel was made for,
    // with a value made for that asking. Only that window can be answered from, and only a
    // document there can have been asked. Until it answers, no click reaches a player.
    //
    // That answer means something only for the first document to load after the hello: until then
    // the document that said hello may still be loading, and the load may be its own. Once one has
    // answered for a load that came after the hello, that document's own load is behind it, and the
    // next document to load in the frame is another one, whatever it answers. So the channel, and
    // everything begun over it, ends then without asking: a page cannot keep the camera, the
    // microphone or its players by having the next document answer with the name the first one said.
    //
    // A document says hello before it has loaded, but the two reach the site separately, and on a
    // slower machine its load can come first. So a load that no document has answered for since
    // may be the load of the next document to say hello, and that document is taken to have loaded.
    let asking: { nonce: string; timer: ReturnType<typeof setTimeout>; afterHello: boolean } | null = null
    /** The document the channel was made for has loaded, or may have: the next load is another document. */
    let onItsLoad = false
    /** A document has loaded in the frame that has not answered as the one on the channel: it may be the next one to say hello. */
    let unclaimed = false
    /** What the page asked of the microphone and the camera while the frame was being asked, waiting for the asking to end. */
    const untilAnswered: (() => void)[] = []
    /** The frame is no longer being asked, whether it answered or the document is taken to be gone. */
    const doneAsking = () => {
      clearTimeout(asking?.timer)
      asking = null
      for (const go of untilAnswered.splice(0)) go()
    }
    /**
     * The document the channel was made for is gone. Its channel is closed, so that whatever holds
     * the other end now is heard no more, and everything it began here ends with it: its players
     * and maps, and what it asked of the microphone and the camera or began with them. This is the
     * one place that ends what a document began, whether it was replaced by one that said hello or
     * by one that did not answer.
     */
    const documentGone = () => {
      const was = port.current
      sayClosed()
      // What it opened with the microphone and the camera ends first, while the channel is still
      // open to say why to whatever holds it, and closes now, and not at a picture or a piece of
      // sound that a page which stopped taking them would never be sent.
      camera?.end('replaced')
      camera = null
      microphone?.end('replaced')
      microphone = null
      starting?.stop()
      // What it asked for and was not answered yet is answered now, while the channel can still carry
      // it. No other refusal of the microphone or the camera says when to ask again: this one says
      // at once, which It's script in a page takes to mean over its next channel, since the frame
      // may hear that this one is gone after it hears this
      for (const [asked, { from, requestId }] of unanswered)
        if (from === was) {
          unanswered.delete(asked)
          toPage(from, { type: 'it:result', requestId, ok: false, error: SAID.replaced, retryAfterMs: 0 })
        }
      // And what it is beginning holds nothing back from the next document
      beginning = null
      was?.close()
      port.current = null
      onItsLoad = false
      embeds?.clear()
      // The seat floats until the next document says where it goes. A showing behind another has
      // no say in it yet: the seat is the showing's in front until this one takes its place
      if (!isBehind.current) seatNow.current?.clear()
      // And what it asked of the microphone and the camera: the next document asks for itself
      docs += 1
      if (question) {
        letGo = question
        question.cancel()
      }
      photo?.cancel()
    }
    /** Asks the frame which document it holds now. `afterHello`: asked for a load that came after the channel's document said hello. */
    const askWho = (afterHello: boolean) => {
      const inside = frame.current?.contentWindow
      if (!inside) return
      clearTimeout(asking?.timer)
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
      embeds?.hold()
      asking = {
        nonce,
        afterHello,
        timer: setTimeout(() => {
          doneAsking()
          documentGone()
          embeds?.release()
          // A document of It's that was only slow to answer asks for a channel again when it hears this
          frame.current?.contentWindow?.postMessage({ type: 'it:gone' }, '*')
        }, WHO_MS),
      }
      inside.postMessage({ type: 'it:who', nonce }, '*')
    }

    const onMessage = (e: MessageEvent) => {
      // Only this frame. What is in it has no origin to be known by: the window it came from is what tells
      if (!live || e.source !== frame.current?.contentWindow) return
      silent = 0
      const type = (e.data as { type?: unknown } | null)?.type
      if (type === 'it:open') {
        openAsked(e, presence, allowed)
        return
      }
      if (type === 'it:fullscreen') {
        // The page asks for It's fullscreen, which keeps the bar above it. Asked of the browser
        // here and now, in the turn the message arrived in: a browser goes fullscreen only just
        // after a click, and Safari counts a click in the page as the site's own only while the
        // message it caused is being handled
        const asked = e.data as { requestId?: unknown; on?: unknown }
        const to = port.current
        if (typeof asked.on !== 'boolean' || !to) return
        const requestId = typeof asked.requestId === 'string' ? asked.requestId.slice(0, 100) : ''
        // A refusal is followed by what It is, so that a page that took itself to be in or out of
        // fullscreen ahead of the answer goes by what It is
        const refuse = (error: string) => {
          toPage(to, { type: 'it:result', requestId, ok: false, error })
          toPage(to, fullscreenSaid())
        }
        // A document made ready behind the one on the screen is not the page yet: the screen is not its to take or to give back
        if (isBehind.current) return refuse(NOT_FROM_THE_PAGE)
        // Going fullscreen is counted with what else the page asks of the site, as asking again and
        // again would be. Leaving is never refused: it only ever gives the person their screen back
        if (asked.on && !allowed()) return refuse('This page is asking too much at once. Try again in a moment.')
        // Going fullscreen is for the person's own click or key in the page, and never for one of
        // the site's, which the browser counts for the page as well: a page that asked whenever
        // It left fullscreen would otherwise be let back in by the very click on Leave fullscreen.
        // So the frame must hold the keyboard, which a click or a key in it gives it, the browser
        // must say that the person has just acted, and neither a click or key on the site nor the
        // end of fullscreen may be so recent that it could be what the browser means. That is
        // timed from the click or key itself, and not from when the page was framed, which can be
        // seconds later while the browser still reports the click that opened it: a click in the
        // page after that one has worn off counts. Nor may this showing have been put in front
        // of another so recently that the click was in the document before it, which is not this
        // one's to act on. Where the browser says with the message itself that the click was in this
        // document, only the end of fullscreen is waited out. Leaving needs none of this
        const elsewhere = Math.max(siteTouchedAt(), cameInFront.current)
        const own = actedIn(e, frame.current) && !fullscreenJustLeft(SITE_TOUCH_MS)
        if (asked.on && (!inFrame() || (activation && !activation.isActive) || (!own && Date.now() - elsewhere <= SITE_TOUCH_MS) || fullscreenJustLeft()))
          return refuse(NOT_FROM_THE_PAGE)
        ;(asked.on ? enterFullscreen() : leaveFullscreen()).then(
          () => toPage(to, { type: 'it:result', requestId, ok: true }),
          (err) => refuse(err instanceof Error ? err.message : NOT_FULLSCREEN),
        )
        return
      }
      if (type === 'it:here') {
        const said = e.data as { nonce?: unknown; doc?: unknown }
        if (asking && said.nonce === asking.nonce && typeof said.doc === 'string' && said.doc === answered && port.current) {
          if (asking.afterHello) {
            onItsLoad = true
            unclaimed = false
            // The page's script holds what it asks of the microphone and the camera until the site
            // has counted its document's own load, which ends nothing it asks for from now on
            ;(e.source as Window).postMessage({ type: 'it:loaded' }, '*')
          }
          doneAsking()
          embeds?.release()
        }
        return
      }
      if (type === 'it:hello') {
        const first = !ready
        pageLive.current = (e.data as { live?: unknown }).live === true
        pageRests = (e.data as { rests?: unknown }).rests === true
        if (!ready) {
          // The page's own script is running: the page is there to be seen
          ready = true
          readyAt = performance.now()
          nextAt = readyAt + STILL_THERE_MS
          lookTimer = setTimeout(lookWhetherThere, STILL_THERE_MS)
          clearTimeout(timer)
          came()
          cameToNothing.current = false
          setPhase({ is: 'shown' })
        }
        // One channel at a time. A document says hello until it is answered, and is answered
        // once. A page that loads another of its own documents gets a new channel, and the old
        // one is closed; saying hello again and again makes nothing pile up.
        const named = (e.data as { doc?: unknown }).doc
        const doc = typeof named === 'string' ? named.slice(0, 64) : ''
        // A document names itself, in text. A hello that does not is not from the page's own script as It wrote it.
        if (!doc || doc === answered) return
        // Another document, or one that lost its channel: what the one on the channel began ends whether or not a channel is given now
        if (!allowed()) {
          if (port.current) documentGone()
          return
        }
        answered = doc
        documentGone()
        // The first document of this showing given its channel: how long that took is counted, once a tab, as a band
        const timed = timing.current
        timing.current = null
        if (timed && document.visibilityState === 'visible') pageOpened(performance.now() - timed.from, timed.since)
        const channel = new MessageChannel()
        port.current = channel.port1
        // Its load may have reached the site before its hello did
        onItsLoad = unclaimed
        unclaimed = false
        stands = null
        channel.port1.onmessage = (m) => void fromPage(channel.port1, m.data as PageToSite)
        // Sent to whatever document the page has put in its frame. The channel is for this one
        // showing, and gives a document there nothing the page did not already have.
        // With what the site does for a page beyond what every site has done: a page's script does none of these where a site does not say so, as one open since before It was updated does not
        // `loaded` says whether the site has counted this document's own load already, as `it:loaded` says later
        ;(e.source as Window).postMessage(
          {
            type: 'it:port',
            v: CHANNEL_VERSION,
            embeds: embeds !== null,
            media: true,
            sound: true,
            opens: true,
            finds: true,
            loaded: onItsLoad,
            ...(seatNow.current ? { seat: true } : {}),
          },
          '*',
          [channel.port2],
        )
        const whole = liveState.whole()
        if (whole) toPage(channel.port1, whole)
        if (progressNow.current) toPage(channel.port1, JSON.parse(progressNow.current) as SiteToPage)
        // A document that says hello while the frame is being asked is there to be asked again, as
        // the one this channel is for. Whether its own load is behind it was settled just now
        if (asking) askWho(false)
        // And whether It is fullscreen, which also tells the page that the site takes its asking for it
        toPage(channel.port1, fullscreenSaid())
        // And, in a workspace, whether the seat is drawn over the page
        if (seatNow.current) toPage(channel.port1, { type: 'it:seat', shown: seatNow.current.shown })
        // A document that rested has had everything that changed meanwhile by now, and is seen once it says so
        if (waking)
          void askPage.current?.({ type: 'it:wake' }, WAKE_IN_SIGHT_MS).then((woken) => {
            if (!live || !woken || !waking) return
            waking = false
            clearTimeout(timer)
            readyAt = performance.now()
            comesIntoView()
            if (framed) delete framed.dataset.away
          })
        // A document made ready behind the one on the screen is given what that one was carrying,
        // asked for now, at the last moment, so that nothing typed while this one loaded is left
        // behind. It says when it has put it back and drawn itself, and is then put in front
        if (first && carrying.current)
          void (async () => {
            // What one document hands the next is plain values, and no more of them than this
            const take = async (): Promise<string | null> => {
              try {
                return jsonText((await carrying.current?.(mount.mountId)) ?? null, CARRIED_MOST)
              } catch {
                return null
              }
            }
            const carry = await take()
            // What was typed in the page of one agent is never handed to the page another published in its
            // place, and is the person's to copy. Read before this document says that its own fields are empty
            const nothing = (carried: string | null) => carried === null || carried === 'null'
            const typed = nothing(carry) ? typedIn(user, artifactId) : ''
            const said = forLapse.current ? LOADED_AGAIN : newVersionBy(maker.current?.agent)
            /** Offers what this document has no field for, as where the page was changed meanwhile, once it has said what it could put back. */
            const offerRest = (given: string | null) => {
              if (!live || stands === null) return
              const here = typedWords(stands)
              const rest = typedWords(given).filter((words) => !here.includes(words))
              if (rest.length) sayWithWords(said, rest.join('\n\n'))
            }
            const arrive = (given: string | null, ms: number) =>
              askPage.current?.({ type: 'it:arrive', carry: given === null ? null : JSON.parse(given) }, ms) ?? Promise.resolve(null)
            await arrive(carry, SETTLE_MS)
            // The document in front was in use all the while this one made itself ready. What it
            // carries is asked for once more, at the very last, and this one is put in front in
            // the same breath: its document puts that back as it is seen, and nothing waits on it
            const since = live ? await take() : null
            if (live && since !== null && since !== carry) void arrive(since, SETTLE_AGAIN_MS).then((put) => put && offerRest(since))
            else offerRest(carry)
            const words = live && nothing(carry) && nothing(since) ? takeTyped(user, artifactId) || typed : ''
            if (live) whenSettled.current?.()
            if (words) sayWithWords(said, words)
          })()
      }
    }
    window.addEventListener('message', onMessage)

    /**
     * A document has loaded in the frame. What was begun or asked for is let go of where it has now
     * seen more loads than it may (`Held.loads`), whatever any document answers. Then the document is
     * another one where the channel's own has loaded already, or where the frame was being asked
     * about a load since the channel's hello and has not answered, and otherwise it is asked which.
     */
    const frameLoaded = () => {
      loads += 1
      loadsOf.current.times += 1
      unclaimed = true
      if (question && loads > questionLoads) {
        letGo = question
        question.cancel()
      }
      if (photo && loads > photoLoads) photo.cancel()
      // Not where the load may be the document's own, which then opens what it had again by itself
      if (port.current && (onItsLoad || asking?.afterHello)) sayClosed()
      if (camera && loads > cameraBy.loads) camera.end('replaced')
      if (microphone && loads > microphoneBy.loads) microphone.end('replaced')
      if (starting && loads > starting.loads) starting.stop()
      if (port.current && (onItsLoad || asking?.afterHello)) {
        doneAsking()
        embeds?.release()
        documentGone()
        // A document of It's that the site took to have loaded when it had not, and which loads only
        // now, asks for a channel again when it hears this; any other document lets it go by
        frame.current?.contentWindow?.postMessage({ type: 'it:gone' }, '*')
      } else askWho(true)
    }
    const shown = frame.current
    shown?.addEventListener('load', frameLoaded)
    // The page's frame taken to another site by a way the script in the page cannot see, such as
    // a link inside a closed shadow root that the page's own markup declares. The browser refuses
    // it, since the frame may show only the pages' port, and in Chromium leaves its error page in
    // the frame, which loads in place of the page. The browser tells the site which site it
    // refused and not the address, so what was asked for cannot be opened from here. The page is
    // shown again instead, rather than left as an error page. The browser says that it refused a
    // moment after the error page has loaded, or before, so the two are taken in either order,
    // and each goes with one of the other at most.
    let refusedAt = Number.NEGATIVE_INFINITY
    let loadedAt = Number.NEGATIVE_INFINITY
    const together = () => {
      if (!ready || Math.abs(refusedAt - loadedAt) >= REFUSED_LOAD_MS) return
      refusedAt = Number.NEGATIVE_INFINITY
      loadedAt = Number.NEGATIVE_INFINITY
      isGone = true
      showAgain()
    }
    const frameRefused = (e: Event) => {
      if ((e as SecurityPolicyViolationEvent).effectiveDirective !== 'frame-src') return
      refusedAt = Date.now()
      together()
    }
    const framed = frame.current
    const loaded = () => {
      loadedAt = Date.now()
      together()
    }
    document.addEventListener('securitypolicyviolation', frameRefused)
    framed?.addEventListener('load', loaded)
    // The document that rested is told that its channel is gone, once it is known what changed since,
    // and says hello again. Its own load is long behind it
    let deaf: (() => void) | undefined
    if (back) {
      unclaimed = true
      lasting.current.refused = false
      deaf = liveState.once(() => {
        if (!live || !framed) return
        // As it was left is as it is to be seen, where nothing changed since
        if (liveState.revision() === restedAt.current) {
          delete framed.dataset.away
          clearTimeout(timer)
          timer = setTimeout(notBack, WAKE_IN_SIGHT_MS)
        }
        framed.contentWindow?.postMessage({ type: 'it:gone' }, '*')
      })
    }
    /** Whether the document can be left as it is: all of it there, and nothing under way between it and the site. */
    const still = () =>
      mayRest.current &&
      pageRests &&
      ready &&
      !waking &&
      port.current !== null &&
      onItsLoad &&
      // The one document its frame ever had: neither loaded nor said hello by another
      loadsOf.current.times === 1 &&
      docs === 1 &&
      !asking &&
      !isGone &&
      later === undefined &&
      !saidStale.current &&
      !advancing.current &&
      !embeds?.size &&
      !(camera || microphone || photo || question || beginning || starting) &&
      unanswered.size === 0 &&
      [...ledger.values()].every((known) => known.is !== 'going') &&
      // Nor with another showing being made ready behind it
      framed?.closest('.mounts')?.childElementCount === 1
    const passed = inFrontNow({
      may: still,
      version: () => versionShown.current,
      asks: () => [liveState.asks(), [api.actions.forArtifact, { artifactId }]],
    })
    return () => {
      const rests = still()
      passed()
      deaf?.()
      live = false
      clearTimeout(slowly)
      clearTimeout(timer)
      came()
      clearTimeout(later)
      clearTimeout(lookTimer)
      document.removeEventListener('visibilitychange', comesIntoView)
      presence.stop()
      window.removeEventListener('message', onMessage)
      document.removeEventListener('securitypolicyviolation', frameRefused)
      framed?.removeEventListener('load', loaded)
      // A page that is no longer shown has nothing open, and is asked nothing
      document.removeEventListener('fullscreenchange', inSight)
      ownerMoved.current = null
      question?.cancel()
      photo?.cancel()
      if (handed.current?.current) sayClosed()
      camera?.end('not_shown')
      camera = null
      microphone?.end('not_shown')
      microphone = null
      shown?.removeEventListener('load', frameLoaded)
      doneAsking()
      unhost?.()
      embeds?.dispose()
      if (!isBehind.current) seatNow.current?.clear()
      // The last that is said to it. Where its frame is taken away as well, nobody hears it
      if (rests && port.current) {
        toPage(port.current, { type: 'it:rest', ...(memoryUnknown() ? { small: true as const } : {}) })
        rested.current = mount
        restedAt.current = liveState.revision()
        // And not seen until it is known what changed, once the person is back, and it has that
        if (framed) framed.dataset.away = ''
      }
      port.current?.close()
      port.current = null
      askPage.current = null
      comeInFront.current = null
    }
  }, [convex, artifactId, mount, user, again, liveState])

  // The showing that takes this one's place asks what its document is carrying. It is given
  // nothing unless the backend says the two are one publisher's: what a person typed into one
  // agent's page is not handed to a page another published in its place. Nor where it cannot be asked
  useEffect(() => {
    if (!leaving) return
    const ask = async (to: string) => {
      const from = mountNow.current
      if (!from || !backendTakes(TAKES.advance)) return null
      const may = await Promise.race([
        convex.query(api.mounts.handsOn, { from, to }).catch(() => false),
        new Promise<false>((done) => setTimeout(() => done(false), HANDS_ON_MS)),
      ])
      if (may !== true || mountNow.current !== from) return null
      const keyboard = frame.current !== null && document.activeElement === frame.current
      const answer = await askPage.current?.({ type: 'it:leaving', ...(keyboard ? { keyboard: true as const } : {}) }, LEAVING_MS)
      return answer?.type === 'it:carry' ? answer.carry : null
    }
    leaving.current = ask
    return () => {
      if (leaving.current === ask) leaving.current = null
    }
  }, [leaving, convex])

  // Another version of the page than the one in the frame: the document there is asked to become
  // it where it stands, so that what the person was doing in it goes on. Where it cannot, or is
  // not to, whoever shows this is told, and shows that version in a showing of its own
  const shownMount = mount?.mountId
  const isShown = phase.is === 'shown'
  // biome-ignore lint/correctness/useExhaustiveDependencies: `askAgain` is counted up to have this asked once more
  useEffect(() => {
    if (!shownMount || !isShown || behind || version === undefined || version === null) return
    if (advancing.current || saidStale.current || version === versionShown.current) return
    advancing.current = true
    const still = () => mountNow.current === shownMount && askPage.current !== null
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
    const askAdvance = () => convex.action(api.mounts.advance, { mountId: shownMount })
    /**
     * Has the document become the newest version, and answers null, or says why it is to be shown
     * afresh. It is the backend that moves the showing on, and says with what styles: the page
     * is only handed them, and whatever it answers, nothing it says moves anything.
     */
    const moveOn = async (): Promise<string | null> => {
      if (!backendTakes(TAKES.advance)) return 'this It moves no showing on'
      if (!pageLive.current) return 'the page’s script takes no change where it stands'
      let moved: Awaited<ReturnType<typeof askAdvance>> | undefined
      for (let tries = 0; moved === undefined; tries++) {
        try {
          moved = await askAdvance()
        } catch (err) {
          const refused = refusal(err) as ReturnType<typeof refusal> & { retryAfterMs?: unknown }
          // Asked too often, as when a page is published many times over: asked again in a moment, and not shown afresh for that
          if (refused.code !== 'rate_limited' || tries >= ADVANCE_TRIES || !still()) return refused.code
          const ms = typeof refused.retryAfterMs === 'number' && refused.retryAfterMs > 0 ? refused.retryAfterMs : 1000
          // Not all at once, where many screens were told the same
          await wait(Math.min(ms, ADVANCE_WAIT_MS) + Math.random() * 500)
        }
      }
      if ('fresh' in moved) return String(moved.fresh).slice(0, 120)
      if (!still()) return null
      const answer = await askPage.current?.({ type: 'it:version', version: moved.version, styles: moved.styles, changed: moved.changed }, ADVANCE_MS)
      if (!still()) return null
      if (answer?.type === 'it:advanced' && answer.ok === true) {
        versionShown.current = moved.version
        return null
      }
      return answer?.type === 'it:advanced' && typeof answer.why === 'string' ? answer.why.slice(0, 120) : 'nothing answered'
    }
    void (async () => {
      try {
        while (still() && wanted.current !== null && wanted.current !== versionShown.current) {
          const fresh = await moveOn()
          if (fresh === null) continue
          if (!still()) return
          // Said where a person who wonders why the page was loaded again can read it, and nowhere else
          console.info(`[It] the page is shown afresh: ${fresh}`)
          saidStale.current = true
          stale.current?.()
          return
        }
      } catch {
      } finally {
        advancing.current = false
        // A showing that took this one's place in the frame meanwhile is asked in its own right
        if (mountNow.current !== shownMount) setAskAgain((n) => n + 1)
      }
    })()
  }, [convex, shownMount, isShown, behind, version, askAgain])

  // State flows down: what changed goes to whatever the frame is showing now
  useEffect(() => liveState.listen((message) => port.current?.postMessage(message)), [liveState])
  // And so does whether the agent is at work and where what was done on the page has got to, each time that changes
  useEffect(() => {
    if (progress) port.current?.postMessage(JSON.parse(progress) as SiteToPage)
  }, [progress])
  // And so does It going fullscreen or leaving it, however that came about
  useEffect(() => onFullscreenChange(() => port.current?.postMessage(fullscreenSaid())), [])
  // And so does whether the seat is drawn over the page, in a workspace: by the showing in front
  // alone, which a showing made ready behind it becomes as it takes its place, with what its
  // document said of the seat meanwhile taken up just before
  useEffect(
    () =>
      behind
        ? undefined
        : seat?.attach(
            () => frame.current,
            (message) => port.current?.postMessage(message),
          ),
    [seat, behind],
  )

  // The page has another owner: what is done for it under the one before is let go
  const owner = madeBy?.owner ?? ''
  useEffect(() => ownerMoved.current?.(owner), [owner])

  const isOver = phase.is === 'failed' && phase.over === true
  const tryAgain = useTriedAgain(isOver ? 'over' : phase.is, again, lasting.current.ended)
  const tryNow = useCallback(() => {
    lasting.current.ended = 0
    tryAgain()
  }, [tryAgain])
  // One that is no longer shown again by itself is, once its agent has published it anew
  const overAt = useRef<number | null>(null)
  useEffect(() => {
    if (!isOver) overAt.current = null
    else if (overAt.current === null) overAt.current = version ?? 0
    else if (overAt.current !== (version ?? 0)) tryNow()
  }, [isOver, version, tryNow])

  return (
    // A showing behind another is not the page yet: nothing in it is reached by the keyboard or read out
    <div className="mount" data-behind={behind || undefined} inert={behind} aria-hidden={behind || undefined}>
      {mount && phase.is !== 'failed' && (
        <iframe
          ref={frame}
          key={mount.mountId}
          title={title}
          src={mount.address}
          // The same words the content service says on everything it sends: a page never has the
          // origin of its address and can never move this tab, and a window it opens is an
          // ordinary tab, which the script in the page opens with no hold either way
          sandbox={SANDBOX}
          // A page may not take the keyboard by itself, where the browser lets that be said (and keyboard.ts, where it does not)
          allow="fullscreen; clipboard-write; autoplay; focus-without-user-activation 'none'"
          referrerPolicy="no-referrer"
          data-shown={phase.is === 'shown'}
        />
      )}
      <div className="embeds" ref={layer} />
      {phase.is === 'loading' && !behind && <Opening slow={mount !== null && slow} />}
      {phase.is === 'failed' && !behind && <NotShown why={phase.why} over={phase.over} onAgain={tryNow} />}
    </div>
  )
}

/** How long a new version made ready behind another has to be ready, before it is put in front as it is. */
const BEHIND_MS = 12_000

type ShowingsProps = Omit<
  Parameters<typeof Mount>[0],
  'behind' | 'leaving' | 'carryFrom' | 'onSettled' | 'onStale' | 'onLapsed' | 'lapsed' | 'lasts' | 'onFailed' | 'handedOver' | 'keyboard'
>
/**
 * A page on this screen, under the sign-out number this display has now, where that is known. A
 * lock to another page ends what this display showed, as a sign-out does, and raises that number:
 * the page it is locked to is then shown afresh. Nothing of a page shown before is handed on past
 * that, and what was typed in it is offered to be copied.
 */
export function Mounts({ epoch, ...props }: ShowingsProps & { epoch?: number }) {
  const { user, artifactId } = props
  const was = useRef(epoch)
  useEffect(() => {
    const before = was.current
    was.current = epoch
    if (before !== undefined && epoch !== undefined && before !== epoch) offerTyped(user, artifactId, LOADED_AGAIN)
  }, [epoch, user, artifactId])
  return <Showings key={epoch ?? 0} {...props} />
}

/**
 * A page's showings on this screen. There is one, in front. When the page is published again
 * with nothing but its styles changed, the document in it is given them where it stands, and
 * nothing else happens. Otherwise a second showing of the new version is made ready behind the
 * first, which stays on the screen and in use meanwhile. Once the second has loaded, been given
 * what the first was carrying and drawn itself, the first is taken away from in front of it: the
 * person never sees the page go and come back.
 *
 * A second showing that cannot be shown, or is not ready in time, is put in front as it is. The
 * person then sees what a page that will not load has always shown them, with why, and its agent
 * hears of it: an old version is never left on the screen in place of one that failed.
 *
 * The same is done where a showing is over with nobody having asked for it: It was updated or
 * started again, or the tab slept for longer than a showing lasts. The page is shown afresh behind
 * the first, which hands it what the person typed. The first is the same page then and still in
 * use, and stays for as long as the second takes to come, tried again and again where it fails.
 */
function Showings(props: ShowingsProps) {
  /** The showings, front first, each by a number of its own: a showing changes version without becoming another. And whether the second is there because the first is over, and not for a new version. */
  const [{ layers, lapsed }, setShowings] = useState({ layers: [0], lapsed: false })
  const lasts = useRef(nothingYet())
  const made = useRef(1)
  const root = useRef<HTMLDivElement>(null)
  /** How the showing in front is asked what its document is carrying. */
  const leaving = useRef<((to: string) => Promise<unknown>) | null>(null)
  /** Set while the showing in front is taken away for the one behind it: the page is still shown. */
  const handedOver = useRef(false)
  /** Whether the showing taken away held the keyboard, which the one that takes its place is then given. */
  const keyboard = useRef(false)
  const waiting = layers.length > 1
  const isWaiting = useRef(waiting)
  isWaiting.current = waiting
  const promote = useCallback(() => {
    if (!isWaiting.current) return
    handedOver.current = true
    const held = document.activeElement
    keyboard.current = held instanceof HTMLIFrameElement && root.current?.contains(held) === true
    setShowings((now) => ({ layers: now.layers.slice(-1), lapsed: false }))
  }, [])
  const agent = useRef(props.madeBy?.agent)
  agent.current = props.madeBy?.agent
  const { user, artifactId } = props
  /** Puts a new version in front that was not ready to be given what was typed in the one before it. */
  const giveUp = useCallback(() => {
    if (!isWaiting.current) return
    promote()
    offerTyped(user, artifactId, newVersionBy(agent.current))
  }, [promote, user, artifactId])
  useEffect(() => {
    handedOver.current = false
    if (!waiting || lapsed) return
    const timer = setTimeout(giveUp, BEHIND_MS)
    return () => clearTimeout(timer)
  }, [waiting, lapsed, giveUp])
  // A page's own script can take the keyboard as it loads, and browsers let one in a frame behind
  // another do so, from under the person. It is given back to what had it, wherever that is
  useEffect(() => {
    if (!waiting) return
    let had = document.activeElement
    let next = 0
    const look = () => {
      const now = document.activeElement
      if (now instanceof HTMLElement && now.closest('.mount')?.hasAttribute('data-behind')) {
        now.blur()
        if (had instanceof HTMLElement) had.focus({ preventScroll: true })
      } else had = now
      next = requestAnimationFrame(look)
    }
    look()
    return () => cancelAnimationFrame(next)
  }, [waiting])
  const another = useCallback((lapsed: boolean) => {
    // A new version that comes while a showing that is over waits for another is what that one is then for
    setShowings((now) => (now.layers.length === 1 ? { layers: [now.layers[0] as number, made.current++], lapsed } : lapsed ? now : { ...now, lapsed }))
  }, [])
  const onStale = useCallback(() => another(false), [another])
  const onLapsed = useCallback(() => another(true), [another])
  return (
    <div className="mounts" ref={root}>
      {layers.map((layer, i) => (
        <Mount
          key={layer}
          {...props}
          behind={i > 0}
          keyboard={keyboard}
          lasts={lasts.current}
          {...(i === 0
            ? { leaving, handedOver, onStale, onLapsed }
            : {
                carryFrom: (to: string) => leaving.current?.(to) ?? Promise.resolve(null),
                onSettled: promote,
                lapsed,
                ...(lapsed ? {} : { onFailed: giveUp }),
              })}
        />
      ))}
    </div>
  )
}
