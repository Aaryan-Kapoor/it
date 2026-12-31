// Small things the whole site shares: the backend's functions, this browser's display key,
// where a page is shown, the address bar, and how a refusal from the backend reads.
import { ALIVE, BackendClock, CLOCK_TRIP_MS, type ClockReading, HARNESSES, isApple, TAKES } from '@it/protocol'
import { ConvexError } from 'convex/values'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { appName } from './appmark'
import { onceThere, takesStep, useBack } from './back'
import { hasPending, watchPending } from './pending'
import { theirs } from './theirs'

export { api } from '../../convex/_generated/api'
export type { Id } from '../../convex/_generated/dataModel'

// ---------- this display ----------

/**
 * Keeps something under a name in one of the browser's two stores, and answers whether the browser
 * took it. One whose store for the site is full does not, and what is not kept is only not there
 * the next time: nothing that is on the screen may go for it.
 */
export function keepIn(store: Storage, name: string, value: string): boolean {
  try {
    store.setItem(name, value)
    return true
  } catch {
    return false
  }
}

const DISPLAY = 'it.display'
/** The key of a browser that had no room to keep it yet, or is kept for nobody, which this tab goes by until it is kept. */
let unkept: string | null = null
const REGISTERED = 'it.display.session'
/**
 * What tells one registered browser from another. It is a selector, not a credential: every
 * request is authorized by the session this browser is paired under, and the backend checks
 * the display is the person's own.
 */
export function displayKey(): string {
  let key = localStorage.getItem(DISPLAY) ?? unkept
  if (!key || !/^[A-Za-z0-9_-]{16,128}$/.test(key)) {
    key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    unkept = key
  }
  // Only where the browser is kept for somebody, as it is from before a paired one is drawn. Where
  // everything was erased in another tab, one that has yet to hear so goes on drawing itself, as
  // while It cannot be reached, and nothing of the site's is to be left here for it
  if (key === unkept && keptFor() !== null && keepIn(localStorage, DISPLAY, key)) unkept = null
  return key
}

/**
 * Forgets which display this browser was, so that it registers afresh the next time it is
 * paired, and with it what the display allowed pages to record (media.ts), which was that
 * display's and is no new one's.
 */
export const forgetDisplayKey = () => {
  unkept = null
  localStorage.removeItem(DISPLAY)
  localStorage.removeItem(REGISTERED)
  const allowed: string[] = []
  for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)?.startsWith('it.media.')) allowed.push(localStorage.key(i)!)
  for (const name of allowed) localStorage.removeItem(name)
}

/** Notes the session under which this browser last registered as the display it is. */
export const noteRegistered = (session: string) => void keepIn(localStorage, REGISTERED, session)
/**
 * Whether this browser has been paired again since it last registered as the display it is. A
 * display the person forgot does not come back by itself, under the session it had. Pairing the
 * browser again is the person bringing it back, and it then starts afresh as a new display.
 */
export const pairedSinceRegistering = (session: string): boolean => localStorage.getItem(REGISTERED) !== session

// While a browser is on its way out (signing out, or told it was forgotten) it must not register
// itself as a display again in the moment before its session ends.
let leaving = false
export const startLeaving = () => {
  leaving = true
}
export const doneLeaving = () => {
  leaving = false
}
export const isLeaving = () => leaving

/** Whether a name means only the machine a browser is itself on, so that no other screen could open it. */
const onlyThisMachine = (host: string): boolean => host === 'localhost' || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host) || host === '[::1]'

/**
 * The address another screen opens to pair itself with a code: the site as this browser reached
 * it, with the code after the `#`, where it is sent to nobody. Nothing, when this browser
 * reached the site by a name that only means this machine: another screen cannot open that.
 */
export function pairingAddress(code: string, at: { origin: string; hostname: string } = location): string | null {
  return onlyThisMachine(at.hostname) ? null : `${at.origin}/pair#${encodeURIComponent(code)}`
}

// ---------- letting go of what this browser keeps ----------

/** What the name of everything the site keeps in this browser begins with. */
const KEPT = 'it.'
/** Where the id of the person this browser was last paired for is kept. Everything else the site keeps here is kept for them. */
const PERSON = 'it.person'
/** What a tab that lets go of everything writes, and at once removes, so that the browser tells its other tabs for whom. */
const LET_GO = 'it.letgo'
/**
 * Where the names of sessions this browser held, and whose cookies are still to be cleared, are
 * kept (session.ts). It is the one thing of the site's that a letting go leaves: a session's
 * cookie is out of a script's reach, the backend clears one only for a browser that names its
 * session, and a cookie can be put back by an answer that was on its way when it was cleared.
 * A name is no secret, opens nothing, and says nothing of whose the session was.
 */
export const COOKIES = 'it.cookies'

/** The person this browser was last paired for, by their id, or nobody. */
export const keptFor = (): string | null => {
  try {
    return localStorage.getItem(PERSON)
  } catch {
    return null
  }
}

// How often this tab has let go of what the site keeps: of everything, and of what was one
// person's. Something that was under way for a person when it did, and would keep a thing here
// once it ends, notes the count when it begins and keeps nothing if the count has moved. And
// nothing is begun for a person whose things were let go of: a tab may go on taking itself for
// theirs a moment longer than the browser is.
let everything = 0
const lettings = new Map<string, number>()
const gone = new Set<string>()
const tellers = new Set<(person: string | null, whole: boolean) => void>()
/** How many times this tab has let go of what the site keeps for this person, whether theirs alone or everything. */
export const timesLetGo = (person: string): number => everything + (lettings.get(person) ?? 0)
/** Whether what was kept for this person has been let go of, so that nothing more is kept for them. */
export const letGoOf = (person: string): boolean => gone.has(person)
/**
 * Calls `fn` each time what the site keeps is let go of, for whatever holds some of it in the
 * tab's memory: with whose it was, and whether that was everything here or only what was theirs.
 */
export const whenLetGo = (fn: (person: string | null, whole: boolean) => void): void => void tellers.add(fn)

/** The browser is paired for this person, on the backend's own word: what it keeps from now on is kept for them. */
export function keepFor(person: string): void {
  gone.delete(person)
  // Whatever was erased from here before, a browser that is paired has nothing to say of it
  erased = false
  try {
    if (localStorage.getItem(PERSON) !== person) localStorage.setItem(PERSON, person)
  } catch {}
}

/** Removes what the site keeps in one of the browser's two stores: all of it, or what `only` picks. */
function emptied(store: Storage, only: (name: string) => boolean = () => true): void {
  const names: string[] = []
  for (let i = 0; i < store.length; i++) names.push(store.key(i) ?? '')
  for (const name of names) if (name.startsWith(KEPT) && name !== COOKIES && only(name)) store.removeItem(name)
}
/** What is kept under a name that has a person's id as one of its parts, which is how a thing kept for one person among others is told. */
const namedFor =
  (person: string | null) =>
  (name: string): boolean =>
    person !== null && name.split('.').includes(person)

/**
 * Whether everything the site keeps in this browser is this person's to let go of: the browser
 * is kept for them, or for nobody. Where it has been paired for somebody else since, what is
 * here is that person's, and only what is named for the one let go of is theirs. Word that a
 * person's things are to go can come late: an erasing's answer that was held up, or another
 * tab's saying so, may arrive after the browser has been set up and paired anew.
 */
const allTheirs = (person: string | null): boolean => {
  const now = keptFor()
  return now === null || now === person
}

/**
 * What each tab does for itself when something is let go of, whichever tab began it: what it
 * keeps apart from the others goes, and what it has under way for that person keeps nothing.
 * `whole` says that everything here was theirs.
 */
function letGoHere(person: string | null, whole: boolean): void {
  if (whole) everything++
  else if (person !== null) lettings.set(person, (lettings.get(person) ?? 0) + 1)
  if (person !== null) gone.add(person)
  emptied(sessionStorage, whole ? undefined : namedFor(person))
  for (const fn of tellers) fn(person, whole)
}

/**
 * Lets go of what the site keeps in this browser for a person: which display it is, what was
 * done on a page and has not been sent yet, a sign-out still owed, and what the person chose
 * here. This is done when everything It held has been erased: none of it is of use then, and
 * what was done on a page is the person's own. `person` is whose it was, or nobody when the
 * browser finds itself keeping things for nobody.
 *
 * It is everything, while the browser is kept for that person or for nobody. Once the browser
 * has been paired for somebody else, what is here is theirs, and only what is named for the
 * person let go of is removed.
 *
 * Nothing that was under way for that person writes any of it back, in this tab or in another.
 * Every other tab of the browser is told for whom, lets go of what it keeps by itself, and
 * removes again whatever it wrote before it heard. The session's cookie is not the site's to
 * remove: the backend clears it when the browser names that session, and the names of the
 * sessions whose cookies are still to be cleared are all that is left here (session.ts).
 */
export function forgetAll(person: string | null): void {
  const whole = allTheirs(person)
  letGoHere(person, whole)
  emptied(localStorage, whole ? undefined : namedFor(person))
  if (person === null) return
  try {
    localStorage.setItem(LET_GO, person)
    localStorage.removeItem(LET_GO)
  } catch {}
}

/**
 * What a tab does when the browser says that another tab changed something the site keeps. If
 * that was the other tab saying it had let go of a person's things, this one does the same for
 * itself. What the browser keeps for all its tabs went in the tab that said so, and whatever
 * this tab wrote there before it heard goes now: all of it while the browser is kept for
 * nobody, and what is named for that person where it has been paired for another since, as
 * with what the tab keeps to itself. True when that is what was said.
 */
export function letGoElsewhere(e: StorageEvent): boolean {
  if (e.key !== LET_GO || !e.newValue) return false
  const person = e.newValue
  const whole = allTheirs(person)
  letGoHere(person, whole)
  emptied(localStorage, whole ? undefined : namedFor(person))
  return true
}

// That everything was erased from this browser, for the screen that says how to pair to say what
// to run first: to set It up again, which `it site` alone does not do. It is in the memory of
// each tab until the browser is paired again, and in the browser's storage only for the moment in
// which the other tabs are told, as a letting go is: once everything was erased, nothing is left there.
const ERASED = 'it.erased'
let erased = false
const erasedHearers = new Set<() => void>()
const tellErased = (is: boolean): void => {
  erased = is
  try {
    localStorage.setItem(ERASED, is ? '1' : '0')
    localStorage.removeItem(ERASED)
  } catch {}
}
window.addEventListener('storage', (e: StorageEvent) => {
  if (e.key !== ERASED || e.newValue === null) return
  erased = e.newValue === '1'
  for (const fn of [...erasedHearers]) fn()
})
/** Everything was erased here. The browser's other tabs are told where the browser is still the erased person's (`shared`). */
export const noteErased = (shared = true): void => {
  if (shared) tellErased(true)
  else erased = true
}
export const wasErasedHere = (): boolean => erased
/** The browser has been paired again: what was said of an erasing is said no more, in any of its tabs. */
export const erasedNoMore = (): void => tellErased(false)
/** Tells whoever asks when another tab says that everything was erased, or no more. */
export const watchErased = (fn: () => void): (() => void) => {
  erasedHearers.add(fn)
  return () => void erasedHearers.delete(fn)
}

// ---------- starting again ----------

const reloadHearers = new Set<() => void>()
/** Tells whoever asks as the site is about to be loaded afresh with nobody having asked the browser for it, so that what would go with that is kept for the person. */
export const beforeReload = (fn: () => void): void => void reloadHearers.add(fn)
/** The site is about to be loaded afresh from here. */
export const reloadComes = (): void => {
  for (const fn of reloadHearers) fn()
}

let reloading = false
/**
 * Loads the site afresh, once whatever serves it answers. The site and the backend come from
 * the one program on the person's machine, and that program may be stopped, or starting. A
 * reload asked for while it is away leaves the browser's own error page, and a display nobody
 * is standing at would stay on it. So it is asked first, and asked again until it answers.
 */
export function reloadWhenThere(): void {
  if (reloading) return
  reloading = true
  let checking = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const attempt = () => {
    if (checking || hasPending()) return
    clearTimeout(timer)
    checking = true
    void fetch('/', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(15_000) }).then(
      (r) => {
        checking = false
        // Work may have started while the connection check was on its way.
        if (hasPending()) return
        if (r.ok) {
          unwatch()
          reloadComes()
          location.reload()
        } else timer = setTimeout(attempt, 5000)
      },
      () => {
        checking = false
        timer = setTimeout(attempt, 5000)
      },
    )
  }
  const unwatch = watchPending(attempt)
  attempt()
}

/** How the browser is told to load an address of the site, by itself so that a test can put something in its place. */
export const loads = { at: (path: string): void => location.assign(path) }
let ledAway = false
/**
 * Loads the site afresh at an address, as where the browser itself is led there: with what the
 * person had typed in the page that is open kept for them, as in any load the site makes by itself.
 */
export function loadAt(path: string): void {
  reloadComes()
  ledAway = true
  loads.at(path)
}
/**
 * Keeps the browser from asking whether to leave as the site loads itself so, where nothing the
 * person did is on its way: the client has it ask for whatever It has not answered, and that would
 * be what was asked of It to find out whether it is there. To be called before the client is made:
 * a browser tells those who listen for this in the order they came, whatever they ask for.
 */
export function leaveUnasked(): void {
  window.addEventListener('beforeunload', (e) => {
    if (ledAway && !hasPending()) e.stopImmediatePropagation()
    ledAway = false
  })
}

// ---------- signing a display out when the backend could not be told at the time ----------

const SIGN_OUT = 'it.signout'
const PENDING = 'it.signout.pending.'
/** The token that signs this display out, kept while the browser is paired, with whose it is. One that arrives for a person whose things were let go of is not kept. */
export const keepSignOutToken = (token: string, user: string, raisesTo: number, display: string) => {
  if (!letGoOf(user)) keepIn(localStorage, SIGN_OUT, JSON.stringify({ user, token, raisesTo, display }))
}
function keptSignOutToken(): { user: string; token: string; raisesTo: number; display: string } | null {
  try {
    const kept = JSON.parse(localStorage.getItem(SIGN_OUT) ?? 'null') as { user?: unknown; token?: unknown; raisesTo?: unknown; display?: unknown } | null
    return kept && typeof kept.user === 'string' && typeof kept.token === 'string' && typeof kept.raisesTo === 'number' && typeof kept.display === 'string'
      ? { user: kept.user, token: kept.token, raisesTo: kept.raisesTo, display: kept.display }
      : null
  } catch {
    return null
  }
}
/**
 * A token is kept for this person that does nothing any more for the display this browser
 * is now: the display has reached the number the token raises to, or the token is for a display
 * record that has since been replaced by another.
 */
export function signOutTokenSpent(user: string, display: { id: string; epoch: number }): boolean {
  const kept = keptSignOutToken()
  return kept !== null && kept.user === user && (kept.display !== display.id || kept.raisesTo <= display.epoch)
}
/**
 * Whether there is a token to leave behind for this person that would still do something. One
 * fetched for someone else does not count, and neither does one that raises the display's
 * number to where it already is: the display has been signed out since by some other route,
 * and the token is spent.
 */
export function hasSignOutToken(user: string, display: { id: string; epoch: number } | null | undefined): boolean {
  const kept = keptSignOutToken()
  return kept !== null && kept.user === user && (!display || (kept.display === display.id && kept.raisesTo > display.epoch))
}

/**
 * Signing out went ahead without the backend's confirmation: the token is put where the next
 * visit will present it. Each sign-out that is owed is kept by itself, so that one person's
 * never replaces, or is cleared away with, another's on the same browser. False when there was
 * no token to leave behind, or no room for it.
 */
export function signOutLater(): boolean {
  const kept = keptSignOutToken()
  localStorage.removeItem(SIGN_OUT)
  if (!kept) return false
  // Named by random bytes and not by `randomUUID`, which a browser offers only to a site it
  // counts as secure: signing out has to work wherever the site is being shown
  const name = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
  return keepIn(localStorage, `${PENDING}${name}`, kept.token)
}
export const signOutConfirmed = () => localStorage.removeItem(SIGN_OUT)
/**
 * Presents every sign-out that is still owed. The browser need not be paired: a token says
 * which display, and does nothing else. Each is kept until the backend has taken it, and only
 * that one is removed.
 */
export async function presentPendingSignOut(): Promise<void> {
  const owed: [string, string][] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key?.startsWith(PENDING)) owed.push([key, localStorage.getItem(key) ?? ''])
  }
  for (const [key, token] of owed) {
    try {
      const r = await fetch('/display/signout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      // Taken, or refused for good (it is not a token the backend knows any more): either way
      // it is done with. Trouble on the backend's side is neither: it is presented again.
      if (r.ok || r.status === 401 || r.status === 400) localStorage.removeItem(key)
    } catch {
      // No connection yet: it is presented again the next time
    }
  }
}

// ---------- the backend's clock ----------

// What is "recent" is judged against times the backend recorded, so it is judged by the
// backend's clock: this browser's own may be minutes out. The difference is learned from each
// heartbeat's answer.
let skew = 0
/** What is told when the time that something is said or judged by has moved by itself: what is said by it may be out of date. */
const timeMoved = new Set<() => void>()
/**
 * Tells `then` each time the time has moved otherwise than on: `serverNow` by a second or more, as
 * the first heartbeat's answer moves it, or the time machines are judged by (`heardBy`), as the
 * connection is lost or is back; and as the tab wakes. Returns what stops it.
 */
export const onTimeMoved = (then: () => void): (() => void) => {
  timeMoved.add(then)
  return () => void timeMoved.delete(then)
}
const tellMoved = (): void => {
  for (const tell of [...timeMoved]) tell()
}
const setSkew = (to: number): void => {
  const moved = Math.abs(to - skew) >= 1000
  skew = to
  if (moved) tellMoved()
}
// The same clock, told closely enough to say when a click was made, and how closely: from
// heartbeats whose round trip was timed, and carried forward by a clock that only goes forward
const clock = new BackendClock(
  () => performance.now(),
  () => Date.now(),
)
/** Both of this browser's clocks now, as a heartbeat is asked and as its answer comes back, which is what `learnClock` takes. */
export const readClocks = (): ClockReading => clock.read()
/**
 * Learns the backend's clock from a heartbeat's answer. `trip` is when the heartbeat was asked
 * and when its answer came back, by both clocks (`readClocks`): the answer is then taken as said
 * halfway between the two. Without it, the answer is taken as said now, which is close enough
 * for what is shown as recent and is never used to say when a click was made.
 */
export const learnClock = (serverNow: number, trip?: { sent: ClockReading; back: ClockReading }) => {
  for (const heard of [...answered]) heard()
  // It answered, so the connection carries: the machines have from now to be heard from again
  if (lostAt !== null) backAt ??= serverNow
  heardMoves()
  if (!trip) return setSkew(Date.now() - serverNow)
  // Not from an answer that took longer than a clock can be told by, as one asked as the line went
  // and answered once it was back: its middle is no time the backend said it at, and the time
  // judged by it ran ahead by half the outage
  const took = trip.back.mono - trip.sent.mono
  if (took >= 0 && took <= CLOCK_TRIP_MS) setSkew(trip.back.wall - (serverNow + took / 2))
  if (clock.learn(serverNow, trip.sent, trip.back)) for (const learned of [...clockLearned]) learned()
}
/** What is told each time a heartbeat is answered. */
const answered = new Set<() => void>()
/** Tells `then` each time It has answered a heartbeat: everything asked of It is by then as It had it when it took that. Returns what stops it. */
export const onAnswered = (then: () => void): (() => void) => {
  answered.add(then)
  return () => void answered.delete(then)
}
/** What is told each time the backend's clock is learned from a heartbeat. */
const clockLearned = new Set<() => void>()
/** Tells `then` each time the backend's clock is learned. Returns what stops it. */
export const onClockLearned = (then: () => void): (() => void) => {
  clockLearned.add(then)
  return () => clockLearned.delete(then)
}
let clockAsker: (() => void) | undefined
/** Sets what asks the backend for its clock at once, which is the display's heartbeat. Returns what unsets it. */
export const setClockAsker = (ask: () => void): (() => void) => {
  clockAsker = ask
  return () => {
    if (clockAsker === ask) clockAsker = undefined
  }
}
/** Asks the backend for its clock at once, where something asks it: after a sleep, what this browser knew of it is too uncertain. */
export const askClock = (): void => clockAsker?.()
/** How far out the backend's time may be for a tab to say by it when it said something of itself (`displays.report`), well within what the backend allows. */
export const REPORT_CLOCK_MS = 3000
/**
 * The backend's time now, where this browser knows it to within `REPORT_CLOCK_MS`. Otherwise
 * nothing: before the clock is learned, and after the machine slept, when the clock that only
 * goes forward stood still while the time went on, which shows as the time being that far out.
 */
export const reportClock = (): number | undefined => {
  const n = clock.now()
  return n && n.within <= REPORT_CLOCK_MS ? n.at : undefined
}
export const serverNow = () => Date.now() - skew
/**
 * The backend's time now, and how many milliseconds it can be out either way, where this browser
 * has learned it closely enough since the site was opened. Otherwise nothing: its own clock may be
 * minutes out, and a heartbeat that took long says little.
 */
export const backendNow = (): { at: number; within: number } | undefined => clock.now()
/** When a stop is pressed, as it says it to a backend that takes that (`TAKES.stopPressed`): it may wait in this tab for It, and what is typed after it is not stopped by it. */
export const stopMade = (): Pressed => pressedNow(TAKES.stopPressed)
/** When a switch of a display or a machine is pressed, said in the same way: one pressed after it elsewhere stands (`TAKES.changeOver`). */
export const switchMade = (): Pressed => pressedNow(TAKES.changeOver)
type Pressed = { madeAt?: number; madeWithin?: number }
const pressedNow = (form: string): Pressed => {
  const made = backendTakes(form) ? backendNow() : undefined
  return made ? { madeAt: made.at, madeWithin: made.within } : {}
}

// While It cannot be reached nothing is heard of any machine, and one that is there falls silent
// here as one that went off does. Which of the two it is is not known: so a machine is judged by
// the time as it was when the connection was lost, for as long as It is away and until the
// machines have had the time to find It again once it is back.
let lostAt: number | null = null
let backAt: number | null = null
let linked = false
let movedFor = ''
/** Tells what goes by the time machines are judged by, where the connection was lost or is back since it was last told. */
const heardMoves = (): void => {
  const is = `${lostAt} ${backAt}`
  if (is === movedFor) return
  movedFor = is
  tellMoved()
}
/** How long a machine is given to be heard from again once It is back: a little longer than it leaves between two times it says that it is there. */
const FOUND_AGAIN_MS = ALIVE.everyMs + 5_000
/** When something of the site last looked at the time, by this browser's own clock, as it does each second (`watchSleep`), and once a minute in a tab that is out of sight. */
let awakeAt: number | null = null
/**
 * How long nobody looked at the time in a tab that slept: more than the minute a browser leaves
 * between two looks of a tab out of sight, and no more than would make a machine that is there,
 * whose last word may have come some time before, seem gone.
 */
const SLEPT_MS = ALIVE.onlineMs - ALIVE.everyMs
/** What is told that the tab has woken. */
const wakers = new Set<() => void>()
/**
 * Notes that the site is awake. Where nothing of it looked at the time for that long, as in a
 * laptop with its lid closed, the tab slept, and nothing was heard meanwhile, whatever the
 * connection still says of itself: it is as of before that, until It has answered, which it is
 * asked to at once.
 */
export const stillAwake = (): void => {
  const at = Date.now()
  const slept = awakeAt === null ? 0 : at - awakeAt
  awakeAt = at
  if (slept < SLEPT_MS) return
  const before = serverNow() - slept
  if (lostAt === null || (backAt !== null && before - backAt >= FOUND_AGAIN_MS)) lostAt = before
  backAt = null
  askClock()
  for (const woken of [...wakers]) woken()
  tellMoved()
}
/** Looks at the time every second, so that a sleep is noticed as the tab wakes, whatever is open in it. Returns what stops that. */
export const watchSleep = (): (() => void) => {
  stillAwake()
  const t = setInterval(stillAwake, 1000)
  return () => clearInterval(t)
}
/** Tells `then` as the site comes into view after nobody could see it for `awayMs` or longer: its tab was behind another, or the screen it is on slept. Returns what stops it. */
export const onShownAgain = (awayMs: number, then: () => void): (() => void) => {
  let seenAt = Date.now()
  const look = () => {
    if (document.visibilityState === 'hidden') return
    const at = Date.now()
    const away = at - seenAt
    seenAt = at
    if (away >= awayMs) then()
  }
  // Not every browser says that the screen slept, and then the seconds nobody looked at the time do
  const t = setInterval(look, 1000)
  document.addEventListener('visibilitychange', look)
  return () => {
    clearInterval(t)
    document.removeEventListener('visibilitychange', look)
  }
}
/** Tells the site that the connection to It is there, or that it is lost, each time something of the connection changes. */
export const connectionIs = (there: boolean, now = serverNow()): void => {
  stillAwake()
  if (there) {
    if (lostAt !== null && !linked) backAt ??= now
    linked = true
    heardMoves()
    return
  }
  linked = false
  // Lost again before the machines were heard from: they are judged as of the first time still
  if (lostAt === null || (backAt !== null && now - backAt >= FOUND_AGAIN_MS)) lostAt = now
  backAt = null
  heardMoves()
}
/** When the time machines are judged by goes on again, where it stands still at `now`: never, as far as is known, while It is away. Null where it goes on with the time. */
export const heardAgainAt = (now: number): number | null =>
  lostAt === null || (backAt !== null && now - backAt >= FOUND_AGAIN_MS) ? null : backAt === null ? Number.POSITIVE_INFINITY : backAt + FOUND_AGAIN_MS
/** The time a machine is judged by, where the time is `now`: whether it is there is known only up to when It was last heard from. */
export const heardBy = (now: number): number => (heardAgainAt(now) === null ? now : Math.min(now, lostAt ?? now))

// The later forms of a call the backend takes (`TAKES`), as it last named them in answer to
// this display's registering or heartbeat. A backend whose functions are older than this site,
// as when loading new ones failed, names fewer or none, and refuses a call in a form it does not
// take: the site sends such a form only where the backend has named it since the site was opened.
// What depends on it is told when that changes, both ways: a form named later is used from then
// on, and one no longer named, as when It went back to older functions, is no longer sent.
let takes: readonly string[] = []
const takesWatchers = new Set<() => void>()
/** Learns what the backend takes from an answer that names it. One that names nothing, as an older backend's does, takes nothing. */
export const learnTakes = (said: unknown) => {
  const now = Array.isArray(said) ? said.filter((t): t is string => typeof t === 'string') : []
  const changed = now.length !== takes.length || now.some((t) => !takes.includes(t))
  takes = now
  if (changed) for (const fn of takesWatchers) fn()
}
/** Whether the backend has named that form of a call as one it takes. */
export const backendTakes = (form: string): boolean => takes.includes(form)
/** Calls `fn` each time what the backend takes changes. Gives back what stops that. */
export const watchTakes = (fn: () => void): (() => void) => {
  takesWatchers.add(fn)
  return () => void takesWatchers.delete(fn)
}
/** Whether the backend takes that form of a call, as a component sees it: drawn again when that changes. */
export const useBackendTakes = (form: string): boolean => useSyncExternalStore(watchTakes, () => backendTakes(form))

// ---------- the address bar ----------

const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  window.addEventListener('popstate', fn)
  return () => {
    listeners.delete(fn)
    window.removeEventListener('popstate', fn)
  }
}
/**
 * Calls `gone` as another address of the site is gone to, by the site or by the browser's own way
 * back, and not where the address stays what it was. Answers what stops it.
 */
export function hearLeft(gone: () => void): () => void {
  let at = location.pathname
  return subscribe(() => {
    if (location.pathname === at) return
    at = location.pathname
    gone()
  })
}
/**
 * The address of the page a display is locked to, while it is locked, or null. The site then
 * goes to no other address but the display's settings, where it is unlocked and a screen signs
 * itself out: what would take it elsewhere, a link, a key, a notification or the browser's own way
 * back, keeps it on that page. From the page itself nothing moves, so the page is not shown afresh,
 * and loses nothing that was done on it and not yet saved.
 */
let keptTo: string | null = null
/** Whether going to `path` would leave the page this display is locked to. */
const leaves = (path: string): boolean => keptTo !== null && path !== keptTo && path !== '/settings'
/**
 * Says which page the site keeps to, or null for none. Said as the display is drawn, and not
 * after, so that whatever the same drawing does already goes by it.
 */
export function keepTo(path: string | null): void {
  keptTo = path
}
// The browser's own way back is kept to the page as well. This is heard before anything the
// site draws hears of it, so the site is never drawn at another address while it is locked.
window.addEventListener('popstate', () => {
  if (leaves(location.pathname)) history.replaceState(null, '', keptTo)
})
/**
 * Goes to another address of the site. `state` goes with the address in the browser's history,
 * for the view there to read, as the composer reads what it is to be opened filled in with. From
 * something open over the view it takes the place of the step made for that (back.ts), so that Back
 * from there is the view that was left.
 */
export function navigate(path: string, replace = false, state: unknown = null): void {
  const to = leaves(path) ? keptTo! : path
  if (to === location.pathname) return
  onceThere(() => {
    history[replace || takesStep() ? 'replaceState' : 'pushState'](to === path ? state : null, '', to)
    for (const fn of listeners) fn()
  })
}
export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname)
/**
 * Names the browser's tab for what is open in it, as "Machines · It", for as long as it is open.
 * Without a name the tab is left as it is, which is "It" where nothing else names it.
 */
export function useTitle(name: string | null | undefined): void {
  useEffect(() => {
    if (!name) return
    document.title = `${theirs(name)} · It`
    return () => {
      document.title = 'It'
    }
  }, [name])
}
/** The same, for a view that is drawn by no function of its own. */
export function Titled({ name }: { name: string }): null {
  useTitle(name)
  return null
}

/** The keys that open the finder, as this system writes them. Named here, where nothing is waited for: menus work out their own keys from it as they are loaded. */
export const FIND_KEY = isApple() ? '⌘K' : 'Ctrl K'

// ---------- refusals ----------

export interface Refusal {
  code: string
  message: string
  /** Set when a display's key is refused because the person removed that display. */
  forgotten?: boolean
  /** Set when a display or a machine is given a name that another one already has. */
  nameTaken?: boolean
  /** Set when a change of a display or a machine was let go of, since it was changed elsewhere after it was made here, and of a lock, whether another stands there now. */
  meanwhile?: boolean
  locked?: boolean
}
/**
 * Something went wrong that the person is told little or nothing about, and that someone
 * helping them would need to know. Said in the browser's console and nowhere else: a name for
 * what happened and a code, never what a page sent or anything that identifies a person.
 */
export function note(what: string, code?: string | number): void {
  console.warn('[It]', what, code ?? '')
}

export function refusal(err: unknown): Refusal {
  if (err instanceof ConvexError) {
    let data: unknown = err.data
    for (let i = 0; i < 3 && typeof data === 'string'; i++) {
      try {
        data = JSON.parse(data)
      } catch {
        break
      }
    }
    if (data && typeof data === 'object' && 'code' in data) return data as Refusal
  }
  return { code: 'error', message: 'Something went wrong. Try again.' }
}

/**
 * The words of what went wrong, for the person: a refusal's own, or those of an error that the site
 * itself made, which are plain sentences. The backend's client puts the name of the function and a
 * number for the request before what it says of trouble, which is said as any trouble is.
 */
export const wordsOf = (err: unknown): string =>
  err instanceof Error && !('data' in err) && !err.message.startsWith('[CONVEX') ? err.message : refusal(err).message

/**
 * Renaming a display or a machine, refused with the name in the person's own words where another
 * already has it. The backend says that without the name, since a refusal is kept in its own
 * record of what failed, and the name is the person's.
 */
export function renaming<T>(asked: Promise<T>, name: string, what: 'display' | 'machine' = 'display'): Promise<T> {
  return asked.catch((err) => {
    if (refusal(err).nameTaken)
      throw new ConvexError({ code: 'conflict', message: `Another ${what} is already called ${theirs(name.trim())}. Pick another name.` })
    throw err
  })
}

/** Said where a display was locked and what it had open elsewhere could not be stopped just yet. */
export const NOT_YET_REVOKED = 'Locked. A page this display had open elsewhere stops working as soon as It can reach the part of It that shows pages.'

// ---------- time ----------

/**
 * How long ago something was: just now, 6 min ago, 3 h ago, 2 d ago, and after a month the day it
 * was, with its year where that is not this one. Every place that says it says it with this, by
 * itself or in a sentence, so that one moment is one time wherever it is read.
 */
export function ago(at: number, now = serverNow()): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 45) return 'just now'
  // Each is rounded before it is compared, so that none of them says 60 min or 24 h
  const min = Math.round(s / 60)
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d < 30) return `${d} d ago`
  const day = new Date(at)
  const thisYear = day.getFullYear() === new Date(now).getFullYear()
  return day.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }) })
}
/** When `ago` says something else of `at` than it does now: a moment after `now`, or never where it says the day with its year. */
export function agoUntil(at: number, now = serverNow()): number {
  const s = Math.max(0, Math.round((now - at) / 1000))
  const min = Math.round(s / 60)
  const h = Math.round(min / 60)
  const d = Math.round(h / 24)
  if (d >= 30) {
    // A day of this year is said without its year for as long as it is this year
    const year = new Date(now).getFullYear()
    return new Date(at).getFullYear() === year ? new Date(year + 1, 0, 1).getTime() : Number.POSITIVE_INFINITY
  }
  // Each number is rounded from the one before it, and the next is come to where that one is halfway there
  const minutes = (m: number) => m * 60 - 30
  const next = s < 45 ? 45 : min < 60 ? minutes(min + 1) : h < 24 ? minutes(h * 60 + 30) : minutes((d * 24 + 12) * 60 - 30)
  // And a second is counted from the middle of the one before
  return at + next * 1000 - 500
}
/** A day to come, written as the person's own browser writes one. What it is used for is never more than a month off, so the year is left out. */
export const dayOf = (at: number): string => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
/** Re-renders now and then, so "3 min ago" stays true. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(serverNow)
  useEffect(() => {
    // The time stood still while the tab slept or was out of sight, and while what it is drawn in was
    // hidden, as Pages is under a page: that is put right at once, and not at the next tick, by which
    // what was hours ago was "just now" for up to half a minute more
    const again = () => setNow((was) => (serverNow() - was < everyMs ? was : serverNow()))
    again()
    const t = setInterval(() => {
      stillAwake()
      setNow(serverNow())
    }, everyMs)
    wakers.add(again)
    document.addEventListener('visibilitychange', again)
    return () => {
      clearInterval(t)
      wakers.delete(again)
      document.removeEventListener('visibilitychange', again)
    }
  }, [everyMs])
  return now
}

/**
 * For the button that opens something in its own place, as Rename opens the field a name is
 * changed in. The button is not drawn while that is open, and is drawn again when it closes:
 * the keyboard, which was in what closed, is then put on the button, and is not left nowhere.
 * `close` is what Escape does there, and Back on a phone does the same (back.ts).
 */
export function useOpener<T extends HTMLElement>(open: boolean, close: () => void) {
  useBack(open, close)
  const opener = useRef<T>(null)
  const was = useRef(open)
  useEffect(() => {
    if (was.current && !open) opener.current?.focus()
    was.current = open
  }, [open])
  return opener
}

/** For the field a name is changed in, as its `ref`: it opens with the name chosen, so that what is typed takes its place. */
export const opensChosen = (field: HTMLInputElement | null): void => field?.select()

/**
 * What this browser says it is. An iPad's Safari calls itself a Mac, so that sites give it the pages
 * they have for a desk, and no Mac has a screen that is touched: one with touch points is an iPad,
 * and is taken for one, for what has to be done there before It can notify it and for what its
 * display goes by.
 */
export const userAgent = (): string => {
  const said = navigator.userAgent
  return said.includes('Macintosh') && navigator.maxTouchPoints > 1 ? said.replace('Macintosh', 'iPad') : said
}

/**
 * Given as the `ref` of the name of what is opened: it takes the keyboard where nothing has it, as
 * after a card was opened, whose grid goes from under the keys. So a screen reader says what was
 * opened, and the keys go on from there. It takes it from nothing the person is in.
 */
export const headed = (name: HTMLElement | null): void => {
  if (!name || (document.activeElement && document.activeElement !== document.body)) return
  name.tabIndex = -1
  name.focus({ preventScroll: true })
}

/** The name of a page's agent app, as everything else on the site names it (appmark.tsx), or nothing where the page has none. */
export const agentName = (a: string | null) => (a ? appName(a) : null)
/**
 * The agent apps that `it setup` connects once one is installed, by the same names: every one
 * It has a name for but OpenClaw, whose add-on setup offers only to someone who asks for it.
 */
export const SETUP_CONNECTS: string[] = HARNESSES.filter((id) => id !== 'openclaw').map(appName)

/** Whether this browser reached the site at a name that only means the machine It runs on. */
export const onThatMachine = (): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)

/** What is said of a file that a person chose and that is no longer what it was, or no longer there. */
export const fileChanged = (name: string): string => `${theirs(name)} was changed, moved or deleted after it was chosen, so it cannot be sent. Choose it again.`
