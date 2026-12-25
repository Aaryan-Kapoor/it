// What a display shows while there is nothing on it: the things It can be, played one after
// another as the launch film draws them, and beside them the sentence that gets a person
// started, to give to their agent.
import { ALIVE, listed, TOUR } from '@it/protocol'
import { useConvex, useMutation } from 'convex/react'
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { PagesHeading } from './brand'
import { Copyable, Dialog } from './dialog'
import type { Playing } from './film/play'
import { Go } from './go'
import { agentName, api, heardBy, navigate, refusal, SETUP_CONNECTS, useNow } from './lib'
import { orWaits, say as toast } from './notifications'
import { useKept } from './quietly'
import { CODEX_IN_T3, CODEX_TRUST } from './readiness'
import { appStanding, type MachineRow, type NoApp, noAppSaid } from './start-data'
import { withCode } from './update'

/** What the person gives their agent to be led through It. */
export const TOUR_PROMPT = 'Give me the It tour.'
/** Where it is said what It counts of its use, and how to turn that off. */
const PRIVACY = 'https://itcan.do/privacy'

/**
 * The things It is shown being, in the film's own order, each with what a person says to an
 * agent to get one. The name is the film's, and a thing the film does not have is not shown.
 */
const THINGS: { key: string; name: string; say: string }[] = [
  { key: 'whiteboard', name: 'whiteboard', say: 'Open a whiteboard so I can sketch what I mean' },
  { key: 'map', name: 'map', say: 'Find me somewhere for dinner and show me on a map' },
  { key: 'chess', name: 'chessboard', say: 'Let’s play chess' },
  { key: 'checklist', name: 'checklist', say: 'Make me a packing list I can tick off' },
  { key: 'quiz', name: 'quiz', say: 'Quiz me on what we just went through' },
  { key: 'plan', name: 'floor plan', say: 'Draw my floor plan and let me move the furniture' },
  { key: 'cal', name: 'calendar', say: 'Put this week on a calendar I can move things around on' },
  { key: 'drums', name: 'drum machine', say: 'Make me a drum machine' },
  { key: 'seats', name: 'seating chart', say: 'Make a seating chart for the dinner' },
  { key: 'mood', name: 'mood board', say: 'Make me a mood board for the living room' },
  { key: 'dash', name: 'dashboard', say: 'Put the numbers on a dashboard I can leave up' },
  { key: 'button', name: 'big red button', say: 'Give me one big button that ships it' },
  { key: 'late', name: 'hours later', say: 'Ask me on my screen, and wait for my answer' },
]

/**
 * Things to ask an agent for, shown to someone who has no pages and has had the tour: one for
 * each of a few ways It is used, in words a person would say. They are not the film's things,
 * which show what a page can be: these are what a day's work asks for.
 */
export const STARTERS: { use: string; say: string; look: Look }[] = [
  { use: 'To leave up', say: 'Make me a dashboard for this project that I can leave open, and keep it up to date as you work', look: 'dashboard' },
  { use: 'Before a change', say: 'Show me the plan first, and let me approve it before you touch anything', look: 'plan' },
  { use: 'While I am away', say: 'When you need a decision, ask me on my phone and wait for my answer', look: 'phone' },
  { use: 'To read', say: 'Put what you found in a report I can read and comment on', look: 'report' },
  { use: 'To decide', say: 'Lay out the options side by side and let me pick one', look: 'options' },
  { use: 'To think', say: 'Open a whiteboard so I can sketch what I mean', look: 'whiteboard' },
]

/** The kinds of page the ideas to ask for lead to, each drawn small on its card. */
type Look = 'dashboard' | 'plan' | 'phone' | 'report' | 'options' | 'whiteboard'

/**
 * A small drawing of the page an idea leads to, so that what an agent would put on the screen is
 * seen before the words are read: It is for pages, and an idea for one is best shown as one. It is
 * a picture only, and says nothing to whoever hears the screen read, since the words under it do.
 */
function StarterLook({ look }: { look: Look }) {
  const bars = [38, 52, 46, 64, 58, 76, 70, 88]
  return (
    <div className={`look look--${look}`} aria-hidden="true">
      {look === 'dashboard' && (
        <>
          <div className="look-row">
            <span className="look-stat">
              <i />
              <b className="look-figure">48k</b>
            </span>
            <span className="look-stat">
              <i />
              <b className="look-figure">1,284</b>
            </span>
            <span className="look-stat">
              <i />
              <b className="look-figure">37</b>
            </span>
          </div>
          <div className="look-chart">
            {bars.map((h) => (
              <span key={h} style={{ height: `${h}%` }} />
            ))}
          </div>
        </>
      )}
      {look === 'plan' && (
        <>
          <span className="look-title" />
          {[0, 1, 2].map((n) => (
            <span key={n} className="look-item">
              <i className="look-num">{n + 1}</i>
              <span className="look-line" style={{ width: `${[72, 58, 66][n]}%` }} />
            </span>
          ))}
          <span className="look-buttons">
            <span className="look-btn look-btn--go">Approve</span>
            <span className="look-btn">Change</span>
          </span>
        </>
      )}
      {look === 'phone' && (
        <span className="look-phone">
          <span className="look-ask">Ship to production?</span>
          <span className="look-buttons">
            <span className="look-btn look-btn--go">Yes</span>
            <span className="look-btn">Not yet</span>
          </span>
        </span>
      )}
      {look === 'report' && (
        <>
          <span className="look-doc">
            <span className="look-title" />
            {[92, 84, 88, 60].map((w) => (
              <span key={w} className="look-line" style={{ width: `${w}%` }} />
            ))}
            <span className="look-mark" />
          </span>
          <span className="look-comment">Why this one?</span>
        </>
      )}
      {look === 'options' && (
        <div className="look-row">
          {['A', 'B', 'C'].map((o) => (
            <span key={o} className={o === 'B' ? 'look-option look-option--on' : 'look-option'}>
              <b className="look-figure">{o}</b>
              <span className="look-line" />
              <span className="look-line" style={{ width: '60%' }} />
            </span>
          ))}
        </div>
      )}
      {look === 'whiteboard' && (
        <>
          <svg className="look-sketch" viewBox="0 0 200 100" preserveAspectRatio="none" aria-hidden="true">
            <path d="M18 70 C 40 20, 70 20, 92 58 S 140 90, 170 34" />
            <path d="M120 22 l 22 0 l 0 18 l -22 0 z" />
            <circle cx="46" cy="78" r="9" />
          </svg>
          <span className="look-sticky">idea</span>
        </>
      )}
    </div>
  )
}

/** How things stand with the tour, as the backend keeps it. Times are the backend's own. */
interface Tour {
  waitingUntil: number | null
  by: string | null
  askedAt: number | null
  takenAt: number | null
  doneAt: number | null
}
/** How long an agent that was asked has to bring the tour up before the person is given the sentence as well. */
export const TOUR_SLOW_MS = 40_000

/**
 * The tour, as the site can ask for it. An agent that is waiting to give it (`it tour --wait`,
 * which an agent that has just installed It runs) says so every few seconds, and for as long as
 * one does the person asks with a button, which the agent hears of. With none waiting there is
 * only the sentence to give an agent, as before there was a button.
 */
export function useTour() {
  const tour = useKept(api.tour.get, {}, true) as Tour | undefined
  const asking = useMutation(api.tour.ask)
  const ending = useMutation(api.tour.done)
  // Looked at often while this is on screen: whether an agent waits is a matter of seconds
  const now = useNow(2_000)
  /** When the person pressed the button here, and whether an agent was waiting to hear it. */
  const [pressed, setPressed] = useState<{ at: number; heard: boolean } | null>(null)
  /** Why the asking was refused, or that it waits, said by the button that asked: the site's own words over the screen wait behind the tour's dialog. */
  const [refused, setRefused] = useState('')
  // A reply to an older asking must not bring the tour back after the person chose Skip.
  const request = useRef(0)
  // Pressed again before It has answered, neither asks for anything more
  const going = useRef({ ask: false, skip: false })
  const waiting = tour !== undefined && tour.waitingUntil !== null && tour.waitingUntil > now
  const by = agentName(tour?.by ?? null) ?? 'Your agent'
  const ask = useCallback(() => {
    if (going.current.ask) return
    going.current.ask = true
    const mine = ++request.current
    const tell = (words: string) => {
      if (request.current === mine) setRefused(words)
    }
    tell('')
    orWaits(asking({}), { tell }).then(
      (said) => {
        going.current.ask = false
        tell('')
        if (request.current === mine) setPressed({ at: Date.now(), heard: (said as { waiting: boolean }).waiting })
      },
      (err) => {
        going.current.ask = false
        tell(refusal(err).message)
      },
    )
  }, [asking])
  const skip = useCallback(() => {
    if (going.current.skip) return
    going.current.skip = true
    const mine = request.current
    void orWaits(ending({})).then(
      () => {
        going.current.skip = false
        if (request.current !== mine) return
        request.current++
        setPressed(null)
      },
      (err) => {
        going.current.skip = false
        if (request.current === mine) toast(refusal(err).message, 'error')
      },
    )
  }, [ending])
  return {
    /** Whether the backend has said how things stand. */
    known: tour !== undefined,
    /** An agent is waiting to give the tour: the button reaches it. */
    waiting,
    /** The name of the agent app that waits, or last did. */
    by,
    /** The person asked here and an agent heard: the tour is on its way. */
    coming: pressed?.heard === true,
    /** They asked and nothing has come of it for a while, or nobody was waiting: the sentence is what is left. */
    stalled: pressed !== null && (!pressed.heard || Date.now() - pressed.at > TOUR_SLOW_MS),
    /** Why the last asking was refused, where it was. */
    refused,
    /** A tour was finished, or the person wanted none. */
    done: tour !== undefined && tour.doneAt !== null,
    ask,
    skip,
  }
}

/** A page as the list of pages gives it, as far as the tour goes by it. */
type TourRow = { id: string; slug: string; version: number | null; tour?: string | null }
/**
 * The tour's first page among the person's pages, where it is up and is still the tour's own. A page
 * under the tour's id that someone published themselves, or took for their own, is not the tour's.
 * Nor is any where the backend does not say which pages are the tour's.
 */
const firstOfTour = (pages: TourRow[] | undefined) =>
  pages?.find((page) => page.slug === `${TOUR.prefix}${TOUR.start}` && page.tour === TOUR.start && page.version !== null)
/** What the tour's first page goes by in an address while it is up, to be gone back to, and nothing while it is not. */
export const tourUp = (pages: TourRow[] | undefined): string | null => firstOfTour(pages)?.slug ?? null
/** One showing of that page: each time an agent puts it up is a version of it. */
const showingOf = (page: TourRow): string => `${page.id}:${page.version}`

/** Where this browser keeps which showing of the tour's first page was last shown in it. */
const TOUR_OPENED = 'it.tour.opened'
/**
 * The tour's first page, where this browser is to be taken to it by itself: it is up and is
 * still the tour's own, no tour has been finished or declined, and this showing of it has not been
 * in this browser before. An agent that has just installed It puts that page up
 * before the person has paired a browser, when no display was there to be asked to show it, so
 * the browser goes to it as it first comes to the person's pages. Once only for each time the
 * page is put up, which is a version of it: someone who goes back to their pages is left there.
 */
export function tourPageToOpen(
  pages: TourRow[] | undefined,
  tour: { doneAt: number | null } | undefined,
  opened: string | null,
): { showing: string; slug: string } | null {
  if (!pages || !tour || tour.doneAt !== null) return null
  const first = firstOfTour(pages)
  if (!first) return null
  const showing = showingOf(first)
  return opened === showing ? null : { showing, slug: first.slug }
}
/** The showing this tab last had, for a browser that will not keep the note of it. */
let openedHere: string | null = null
/** Notes a showing as one that has been in this browser. */
function noteShowing(showing: string, store: () => Pick<Storage, 'setItem'>): void {
  if (openedHere === showing) return
  openedHere = showing
  try {
    store().setItem(TOUR_OPENED, showing)
  } catch {}
}
/**
 * The tour's first page is on this screen, whatever brought it: its agent asked this display to
 * show it, or the person opened it. It is noted as one the browser was taken to is. Without
 * that, someone it came up for over Machines or Displays was put in it again by their own way
 * back to their pages.
 */
export function noteTourShown(pages: TourRow[] | undefined, path: string, store: () => Pick<Storage, 'setItem'>): void {
  const first = firstOfTour(pages)
  if (first && path === `/p/${first.slug}`) noteShowing(showingOf(first), store)
}
/**
 * Where to take a browser that has just come to its pages, by `tourPageToOpen` and by what the
 * browser has noted, and the note made that it is taken there. A browser that refuses to keep
 * anything, as a private window may, or whose store is full, is still taken to a showing once:
 * the tab remembers by itself, until it is loaded again.
 */
export function tourOpening(
  pages: Parameters<typeof tourPageToOpen>[0],
  tour: Parameters<typeof tourPageToOpen>[1],
  store: () => Pick<Storage, 'getItem' | 'setItem'>,
): string | null {
  let opened = openedHere
  try {
    opened = store().getItem(TOUR_OPENED) ?? openedHere
  } catch {}
  const first = tourPageToOpen(pages, tour, opened)
  if (!first || first.showing === openedHere) return null
  // Noted before it is gone to
  noteShowing(first.showing, store)
  return first.slug
}
/**
 * Whether the tour's first page may be gone to by itself on this display. Putting that page up is
 * an agent showing a page, so a display the person has said agents may not use is left where it
 * is, as it is for any page an agent asks to bring up there. Nothing is gone to before the display
 * is known. A browser that has no display yet is one no agent has been kept from.
 */
export const tourMayOpenOn = (display: { agents: boolean } | null | undefined): boolean => display !== undefined && display?.agents !== false
/**
 * Whether this browser is the one the tour's first page waits for: the first to be paired as the
 * person's own. Where another is paired, the page was put up for that one, or the tour was begun
 * there, and a phone, a TV or a second computer that is paired after it opens on its pages, with
 * the tour among them. `displays` is every display there is, and nothing until that is known.
 */
export const tourWaitsFor = (
  owner: boolean,
  display: { id: string } | null | undefined,
  displays: readonly { id: string; paired?: boolean }[] | undefined,
): boolean => owner && displays !== undefined && !displays.some((d) => d.id !== display?.id && d.paired !== false)
/** Takes a browser that is at its pages to the tour's first page, as `tourOpening` says, where it is the one the page waits for. */
export function useTourOpens(pages: TourRow[] | undefined, path: string, display: { id: string; agents: boolean } | null | undefined, owner: boolean): void {
  const tour = useKept(api.tour.get, {}, true) as Tour | undefined
  const may = owner && path === '/' && tourMayOpenOn(display) && firstOfTour(pages) !== undefined && tour?.doneAt === null
  // The list changes each time a display is heard from: asked for only while there is somewhere to go
  const waits = tourWaitsFor(owner, display, useKept(api.displays.list, may ? {} : 'skip', true) as { id: string; paired?: boolean }[] | undefined)
  useEffect(() => {
    noteTourShown(pages, path, () => localStorage)
    if (!may || !waits) return
    const slug = tourOpening(pages, tour, () => localStorage)
    if (slug) navigate(`/p/${slug}`)
  }, [pages, tour, path, may, waits])
}

/** The way into the tour: a button where an agent is waiting to give it, and the sentence to give an agent where none is. */
export function TourAsk({ tour, quiet = false }: { tour: ReturnType<typeof useTour>; quiet?: boolean }) {
  if (tour.coming && !tour.stalled)
    return (
      <p className="hello-coming" role="status">
        <span className="hello-coming-dot" />
        {tour.by} is starting the tour. It comes up here by itself.
      </p>
    )
  if (tour.waiting && !tour.stalled)
    return (
      <>
        <button type="button" className="hello-go" onClick={tour.ask}>
          Take the tour
        </button>
        {!quiet && <p className="hello-hint">{tour.by} is ready, and shows you round in a couple of minutes, on this screen.</p>}
        {tour.refused && (
          <p className="error" role="alert">
            {tour.refused}
          </p>
        )}
      </>
    )
  const stalled = tour.stalled && tour.coming
  return (
    <>
      {(!quiet || stalled) && <div className="hello-label">{stalled ? `${tour.by} has not answered. Say this in its chat` : 'Say this to your agent'}</div>}
      <Copyable text={TOUR_PROMPT} />
      {quiet && !stalled && <p className="hello-hint">Paste it into your agent’s chat. It shows you round on this screen.</p>}
    </>
  )
}

/**
 * The dialog the bar's button opens: the same way into the tour, from anywhere on the site. While
 * the tour is `up`, left in the middle, it leads back to it first. Where no agent app is
 * connected, which nothing said to an agent can change, it says how to connect one, as the first
 * screen does, and not what to say to an agent that is not there.
 */
export function TourDialog({ onClose, owner = false, up = null }: { onClose: () => void; owner?: boolean; up?: string | null }) {
  const tour = useTour()
  const apps = useApps(owner, true)
  if (!up && apps && noAgent(apps, tour))
    return (
      <Dialog title="Connect an agent app first" onClose={onClose}>
        <NoAgent apps={apps} then="ask it for the tour." lede="hello-hint" onGo={onClose} />
      </Dialog>
    )
  return (
    <Dialog title={up ? 'The tour is still open' : tour.waiting || tour.coming ? 'Your agent gives the tour' : 'Ask your agent for the tour'} onClose={onClose}>
      {/* What the tour teaches, drawn, over what to say to have it */}
      {!up && !tour.waiting && !tour.coming && <Loop />}
      <div className="hello-say hello-say--dialog">
        {up && (
          <>
            <Go className="hello-go" href={`/p/${up}`} onGo={onClose}>
              Go on with the tour
            </Go>
            <p className="hello-hint">It is among your pages, where you left it. To begin it again:</p>
          </>
        )}
        <TourAsk tour={tour} quiet />
      </div>
    </Dialog>
  )
}

/**
 * The agent apps on the person's machines, for the owner: those that are connected, those of
 * them on machines currently available, those that were found there and can be connected, as
 * Machines has them (`appStanding`), and what is said where none is connected. Unknown until the
 * backend has said. `without` is for what lies over the whole site, which goes on where the
 * backend fails to say (`useKept`).
 */
function useApps(
  owner: boolean,
  without = false,
): { connected: string[]; ready: string[]; approval: string[]; more: NoApp; none: NoApp; t3?: boolean } | undefined {
  const machines = useKept(api.machines.list, owner ? {} : 'skip', without) as MachineRow[] | undefined
  const now = useNow()
  if (!owner || !machines) return undefined
  const named = (ids: string[]) => [...new Set(ids)].map((id) => agentName(id) ?? id)
  const appsOn = (m: MachineRow) => m.harnesses.map((h) => appStanding(m, h))
  // An app that is connected can be started in, or once the person has approved it there
  const on = machines.flatMap((m) => appsOn(m).filter((a) => a.startable)).map((a) => a.harness)
  const there = machines.filter((m) => !m.off && !m.paused && m.connectorVersion !== null && heardBy(now) - m.lastSeenAt < ALIVE.onlineMs)
  const ready = there.flatMap((m) => appsOn(m).filter((a) => a.word === 'Connected')).map((a) => a.harness)
  const approval = there.flatMap((m) => appsOn(m).filter((a) => a.word === 'Needs your approval' && !ready.includes(a.harness))).map((a) => a.harness)
  // Codex waiting on a machine where T3 Code is too, which its words from setup say
  const t3 = there.some((m) => m.harnesses.some((h) => h.id === 'codex' && h.addon === 'needs_approval' && h.detail?.includes(CODEX_IN_T3)))
  return {
    connected: named(on),
    ready: named(ready),
    approval: named(approval),
    more: noAppSaid(machines, (m) => appsOn(m).filter((a) => !on.includes(a.harness))),
    none: noAppSaid(machines, appsOn),
    t3,
  }
}

/** A link to another part of the site, as this screen draws it. */
function To({ href, children, className = 'hello-connect', onGo }: { href: string; children: string; className?: string; onGo?: () => void }) {
  return (
    <Go className={className} href={href} onGo={onGo}>
      {children}
    </Go>
  )
}

/**
 * Whether the owner has no agent app connected and no agent at hand: none is waiting to give the
 * tour or bringing it up, as one in an app It does not connect to can be. Then nothing the screen
 * would have the person say to an agent can work, and what it says is how to connect one. Not
 * where it is not yet known which apps there are, nor to a screen that is not the owner's.
 */
const noAgent = (apps: ReturnType<typeof useApps>, tour: { waiting: boolean; coming: boolean }): boolean =>
  apps !== undefined && apps.connected.length === 0 && !tour.waiting && !tour.coming

/**
 * What the owner is told in place of what to say to an agent, where no agent app is connected
 * (`noAppSaid`): to connect those that were found on their machines, what is in the way of one that
 * was found and cannot be connected yet, or, where none was found, which apps It connects to, how
 * to connect one once it is installed, and that any other agent can use It all the same.
 * `then` says what connecting one leads to on the screen it is on, and `onGo` closes the dialog it is
 * in as it leads elsewhere, which may be where the person is already.
 */
function NoAgent({ apps, then, lede, onGo }: { apps: NonNullable<ReturnType<typeof useApps>>; then?: string; lede?: string; onGo?: () => void }) {
  const { way, names, said, setup } = apps.none
  if (way === 'connect')
    return (
      <>
        {lede && <p className={lede}>{`${said[0]} Connect ${names.length > 1 ? 'them' : 'it'}, and ${then}`}</p>}
        <div className="hello-say">
          <To href="/machines" className="hello-go" onGo={onGo}>
            {`Connect ${listed(names)}`}
          </To>
        </div>
      </>
    )
  const none = way === 'install'
  return (
    <>
      {said.map((line, i) => (
        <p key={line} className={lede ?? 'hello-step-said'}>
          {withCode(line)}
          {none && i === said.length - 1 && ` It connects to ${listed(SETUP_CONNECTS)}.`}
        </p>
      ))}
      <div className="hello-say">
        {setup ? (
          <>
            <div className="hello-label">{none ? 'Install one, then run this in a terminal' : 'Once that is done, run this in a terminal'}</div>
            <Copyable text="it setup" />
          </>
        ) : (
          <To href="/machines" className="hello-go" onGo={onGo}>
            Open Machines
          </To>
        )}
        {none && (
          <p className="hello-hint">
            Any other agent can use It too: give it what <code>it skill</code> prints.
          </p>
        )}
      </div>
    </>
  )
}

/**
 * What the tour teaches, drawn as the loop it is: the agent makes a page here, the person uses it
 * on any screen, and what they did goes back to the agent, which starts it again. A light goes
 * from one to the next, and stands still for someone who has asked their system for less motion.
 * Said in words for whoever hears the screen read.
 */
function Loop() {
  return (
    <>
      <p className="sr-only">How It works: your agent makes a page here, you use it on any screen, and your agent hears what you did.</p>
      <ol className="hello-loop" aria-hidden="true">
        {LOOP.map((part, i) => (
          <li key={part.says} className="hello-loop-part" style={{ '--i': i } as CSSProperties}>
            <span className="hello-loop-icon">
              <svg
                viewBox="0 0 24 24"
                width="22"
                height="22"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {part.draw}
              </svg>
            </span>
            {part.says}
          </li>
        ))}
      </ol>
    </>
  )
}

/** The loop's three stops, each with a small drawing of its own */
const LOOP: { says: string; draw: ReactNode }[] = [
  {
    says: 'Agent makes a page',
    draw: (
      <>
        <rect x="4" y="5" width="14" height="15.5" rx="2.5" />
        <path d="M7.5 10h7M7.5 13.5h7M7.5 17h4" />
        <path d="M19.5 1.8v4.4M17.3 4h4.4" />
      </>
    ),
  },
  {
    says: 'You use it anywhere',
    draw: (
      <>
        <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
        <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="4" opacity=".5" />
      </>
    ),
  },
  {
    says: 'Agent hears what you did',
    draw: (
      <>
        <path d="M5 4.5h14a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-8l-4.5 3.5V17H5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z" />
        <path d="M8.5 10.8l2.4 2.4 4.6-4.8" />
      </>
    ),
  },
]

/**
 * One step of how to begin: its number, or a tick once it is done, its name, and what there is to
 * do in it. The step that is `recommended` says so in a tag beside its name, and stands out of the
 * others in a card of its own once it is the one to do.
 */
function Step({
  n,
  state,
  title,
  recommended = false,
  children,
}: {
  n: number
  state: 'done' | 'now' | 'next'
  title: string
  recommended?: boolean
  children?: ReactNode
}) {
  return (
    <li className="hello-step" data-state={state} data-recommended={recommended || undefined} aria-current={state === 'now' ? 'step' : undefined}>
      <span className="hello-step-n" aria-hidden="true">
        {state === 'done' ? (
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          n
        )}
      </span>
      <div className="hello-step-body">
        <h3 className="hello-step-title">
          {title}
          {recommended && (
            <span className="hello-step-tag">
              <span className="sr-only">, </span>Recommended
            </span>
          )}
          {state === 'done' && <span className="sr-only"> (done)</span>}
        </h3>
        {children}
      </div>
    </li>
  )
}

/**
 * What a person who has no pages and has had the tour is shown: a few things to ask an agent
 * for, each to copy, and the way back into the tour. `children` is drawn under them.
 */
export function Starters({ owner, notice, children }: { owner: boolean; notice?: ReactNode; children?: ReactNode }) {
  const apps = useApps(owner)
  const [tour, setTour] = useState(false)
  // Shown only where no agent waits to give the tour or is bringing it up
  const none = noAgent(apps, { waiting: false, coming: false })
  return (
    <main className="starters">
      <PagesHeading />
      <div className="starters-in">
        {notice}
        <h2 className="starters-h">{none ? 'Connect an agent app to start' : 'Nothing here yet'}</h2>
        {none && apps ? (
          // What to do first, in a card of its own over the ideas, which wait for it
          <div className="starters-connect">
            <NoAgent apps={apps} />
          </div>
        ) : (
          <p className="starters-lede">Ask your agent for something to see or to use, in your own words. A few to start from:</p>
        )}
        {/* The way into the tour, near the top, where it is seen before the ideas. Not where no agent is there to give it */}
        {!none && (
          <p className="starters-foot">
            {apps?.connected.length === 0 && <To href="/machines">No agent app is connected yet. Connect one</To>}
            <button type="button" className="link" onClick={() => setTour(true)}>
              Take the tour
            </button>
          </p>
        )}
        {none && <h3 className="starters-label">Once one is connected, ask it for things like these</h3>}
        {/* Each idea a card: what it is for, and the words to give the agent, to copy */}
        <ul className="starters-list">
          {STARTERS.map((s) => (
            <li key={s.say} className="starter">
              <StarterLook look={s.look} />
              <span className="starter-use">{s.use}</span>
              <Copyable text={s.say} about={s.use} />
            </li>
          ))}
        </ul>
        {children}
      </div>
      {tour && <TourDialog owner={owner} onClose={() => setTour(false)} />}
    </main>
  )
}

/** What a browser is asked, to learn that the person's system asks for less motion. */
const LESS_MOTION = '(prefers-reduced-motion: reduce)'
const lessMotion = () => typeof matchMedia === 'function' && matchMedia(LESS_MOTION)?.matches === true

/**
 * The first screen. How things stand with the tour is given to it by whoever chose to show it:
 * that the person asked for the tour here is known in this tab alone, and what chooses between
 * this screen and the one for when a tour is over has to know it too. `children` is drawn under its words.
 */
export function Welcome({ owner, tour, children }: { owner: boolean; tour: ReturnType<typeof useTour>; children?: ReactNode }) {
  const apps = useApps(owner)
  const panel = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const first = useRef<HTMLSpanElement>(null)
  const second = useRef<HTMLSpanElement>(null)
  const you = useRef<HTMLParagraphElement>(null)
  const did = useRef<HTMLParagraphElement>(null)
  const playing = useRef<Playing | null>(null)
  /** The things the film has, once it is playing, and which of them is up. Until then the screen stands still. */
  const [things, setThings] = useState<typeof THINGS>([])
  const [at, setAt] = useState(-1)
  // Whether the film stands still. It does from the start for someone who has asked their
  // system for less motion, where a thing is shown whole and nothing moves: the stylesheet
  // stills what it animates, and cannot still what is drawn here. And it does when the person
  // stops it, with the button under it, which is the one way to stop it from the keyboard
  const [still, setStill] = useState(lessMotion)
  const stillNow = useRef(still)
  stillNow.current = still
  useEffect(() => playing.current?.still(still), [still])

  useEffect(() => {
    // Where there is nothing to draw with, the screen says what it has to say in words and shows no picture
    if (typeof FontFace === 'undefined' || typeof ResizeObserver === 'undefined' || !panel.current || !stage.current) return
    let over = false
    const say = (line: HTMLParagraphElement | null, text: string | null, who?: string) => {
      if (!line) return
      if (who) line.firstElementChild!.textContent = who
      if (text === null) return line.classList.remove('in')
      line.lastElementChild!.textContent = text
      line.classList.remove('in')
      void line.offsetWidth
      line.classList.add('in')
    }
    // What the person's system asks is followed as it changes while this screen is up
    const less = typeof matchMedia === 'function' ? matchMedia(LESS_MOTION) : null
    const changed = (e: { matches: boolean }) => setStill(e.matches)
    less?.addEventListener?.('change', changed)
    const begunStill = stillNow.current
    void import('./film/play')
      .then(({ play }) =>
        play(
          panel.current!,
          stage.current!,
          {
            headline(text) {
              const [a, b = ''] = text.split('\n')
              if (first.current) first.current.textContent = a ?? ''
              if (second.current) second.current.textContent = b
            },
            thing: (index) => setAt(index),
            you: (text) => say(you.current, text),
            did: (text, by) => say(did.current, text, by),
          },
          begunStill,
        ),
      )
      .then((started) => {
        if (over) return started.stop()
        playing.current = started
        // It may have changed while the film's typefaces were being fetched
        if (stillNow.current !== begunStill) started.still(stillNow.current)
        // Only what the film has is offered, in its order, under the names given here
        setThings(started.cards.flatMap((card) => THINGS.filter((t) => t.key === card.key)))
      })
      // A browser that cannot draw it shows the words alone
      .catch(() => {})
    return () => {
      over = true
      less?.removeEventListener?.('change', changed)
      playing.current?.stop()
      playing.current = null
    }
  }, [])

  const hold = useCallback((on: boolean) => playing.current?.hold(on), [])

  const none = noAgent(apps, tour)
  // Whether It can be reached, which the bar's dot says too: while it cannot, nothing is ready to show pages
  const convex = useConvex()
  const live = useSyncExternalStore(
    useCallback((fn: () => void) => convex.subscribeToConnectionState(fn), [convex]),
    () => convex.connectionState().isWebSocketConnected,
  )
  return (
    // Stilled, the film stands still and so does everything else on the screen that moves
    <main className="hello" data-playing={things.length ? '' : undefined} data-still={still || undefined}>
      <PagesHeading />
      <div className="hello-text">
        <div className={!live ? 'hello-eyebrow hello-eyebrow--down' : none ? 'hello-eyebrow hello-eyebrow--off' : 'hello-eyebrow'}>
          {!live ? 'Can’t reach It' : none ? 'No agent app is connected yet' : 'It is ready to show pages'}
        </div>
        {/* What is typed here is read out once, whole: letter by letter it would be read as noise */}
        <h2 className="hello-h" aria-label="It can be anything your agent needs">
          <span aria-hidden="true">
            <span ref={first}>It can be</span>
            <br />
            <span ref={second}>anything</span>
            <i className="hello-dot" />
          </span>
        </h2>
        {/* How to begin, as steps that each say how they stand: done, the one to do now, or one still to come */}
        <ol className="hello-steps">
          {owner && apps && (
            <Step n={1} state={apps.connected.length > 0 ? 'done' : none ? 'now' : 'next'} title="Connect an agent app">
              {apps.connected.length > 0 ? (
                <>
                  <p className="hello-step-said">{`${listed(apps.connected)} ${apps.connected.length > 1 ? 'are' : 'is'} connected.`}</p>
                  {apps.more.way === 'connect' && <To href="/machines">{`${apps.more.said[0]} Connect ${apps.more.names.length > 1 ? 'them' : 'it'}`}</To>}
                </>
              ) : none ? (
                <NoAgent apps={apps} />
              ) : (
                <To href="/machines">No agent app is connected yet. Connect one</To>
              )}
              {apps.connected.length > 0 && apps.ready.length === 0 && apps.approval.length === 0 && (
                <p className="hello-hint hello-warn">Your agent’s machine is off or paused. Check Machines before starting.</p>
              )}
              {apps.approval.length > 0 && (
                <p className="hello-hint hello-warn">
                  {`${listed(apps.approval)} needs add-on approval. ${apps.approval.includes('Codex') ? CODEX_TRUST : 'Open the app to review it'}.`}
                  {apps.approval.includes('Codex') && ' Codex can still receive queued clicks in an open conversation.'}
                  {apps.approval.includes('Codex') && apps.t3 && ` ${CODEX_IN_T3}.`}
                </p>
              )}
            </Step>
          )}
          {/* The loop the tour teaches is drawn whether or not an agent is there to give the tour yet: it is what It is */}
          <Step n={owner && apps ? 2 : 1} state={none ? 'next' : 'now'} title="Ask your agent for the tour" recommended>
            {!none && <p className="hello-tour-why">A new way to work with your agent. Learn it first: it takes a couple of minutes.</p>}
            <Loop />
            {!none && (
              <div className="hello-say">
                <TourAsk tour={tour} />
              </div>
            )}
          </Step>
          <Step n={owner && apps ? 3 : 2} state="next" title="Use the pages your agent makes">
            {!none && <p className="hello-step-said">After the tour, open your agent and ask it for anything.</p>}
          </Step>
        </ol>
        {/* What a setup at a terminal asks and an agent's does not: the other screens, and leaving the tour for later */}
        {owner && apps && (
          <ul className="hello-setup">
            <li>
              <To href="/displays">Add your phone or another screen</To>
            </li>
            <li>
              <button type="button" className="link hello-skip" onClick={tour.skip}>
                Skip the tour
              </button>
            </li>
          </ul>
        )}
        <p className="hello-counts">
          It collects usage data to help improve it, under a random id and never what is on a page. To read how it is used and how to opt out, see the{' '}
          <a href={PRIVACY} target="_blank" rel="noreferrer noopener">
            privacy policy
          </a>
          .
        </p>
        {children}
      </div>
      <div className="hello-show" aria-hidden={things.length ? undefined : 'true'}>
        {/* It stays on what it shows for as long as it is pointed at */}
        <div className="hello-panel" ref={panel} onPointerEnter={() => hold(true)} onPointerLeave={() => hold(false)}>
          <div className="hello-stage" ref={stage} />
          <div className="hello-log" aria-hidden="true">
            <p className="hello-you" ref={you}>
              <span>← you</span>
              <b />
            </p>
            <p className="hello-did" ref={did}>
              <span>agent</span>
              <b />
            </p>
          </div>
        </div>
        <fieldset className="hello-things">
          <legend className="sr-only">Things It can be</legend>
          {things.map((thing, i) => (
            <button
              type="button"
              key={thing.key}
              className={i === at ? 'hello-thing on' : 'hello-thing'}
              aria-pressed={i === at}
              onClick={() => playing.current?.show(i)}
            >
              {thing.name}
            </button>
          ))}
          {things.length > 0 && (
            <button
              type="button"
              className="hello-thing hello-pause"
              aria-label={still ? 'Play the film and the moving lights' : 'Pause the film and the moving lights'}
              onClick={() => setStill(!still)}
            >
              {still ? 'Play' : 'Pause'}
            </button>
          )}
        </fieldset>
      </div>
    </main>
  )
}
