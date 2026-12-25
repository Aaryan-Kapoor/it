// Fullscreen for a page that is shown. It is the site that goes fullscreen, and never the page's
// frame by itself: the whole of the site, so that It's bar stays above the page, and whatever
// the site lays over the page, a notification or a dialog among them, is still seen. A page's
// own frame cannot count on going fullscreen in every browser, since Safari holds a sandboxed
// frame to an origin that no permission names. So a page asks the site instead (mount.tsx), and
// the script It puts in the page sends the page's own requests there.
import { useSyncExternalStore } from 'react'

type Prefixed = Document & {
  webkitFullscreenElement?: Element | null
  webkitFullscreenEnabled?: boolean
  webkitExitFullscreen?: () => void
}
type PrefixedElement = HTMLElement & { webkitRequestFullscreen?: () => void }

/** What a page is told when the browser would not go fullscreen. */
export const NOT_FULLSCREEN = 'The browser did not go fullscreen. It goes fullscreen only just after a click or a key in the page.'
/** How long after fullscreen ends an Escape is still taken for the one that ended it. */
const ESCAPE_MS = 500
/** How long after fullscreen ends a page's asking for it again is refused. */
const JUST_LEFT_MS = 1000

const doc = () => document as Prefixed
/** What goes fullscreen: the whole of the site. */
const whole = () => document.documentElement as PrefixedElement
/** What the browser has fullscreen now, if anything. */
const shownWhole = () => doc().fullscreenElement ?? doc().webkitFullscreenElement ?? null

/** Whether this browser can make the site fullscreen. An iPhone cannot: it makes a film fullscreen and nothing else. */
export function fullscreenAvailable(): boolean {
  const el = whole()
  return (
    Boolean(doc().fullscreenEnabled || doc().webkitFullscreenEnabled) &&
    (typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function')
  )
}

/**
 * Whether It is fullscreen: the site went fullscreen and has not left it. Something that the
 * browser makes fullscreen above it, such as a film in the page's frame, leaves it so beneath.
 */
let on = shownWhole() === whole()
let endedAt = Number.NEGATIVE_INFINITY
const listeners = new Set<() => void>()

/**
 * What hosts players over a page (embeds.ts, through mount.tsx): asked whether a frame the
 * browser made fullscreen is one of its players, told to lay that player over the whole of the
 * page under the bar once It is fullscreen for it, and told when It's fullscreen has ended.
 */
export interface PlayerHost {
  owns(frame: Element): boolean
  fill(frame: Element): void
  unfill(): void
}
const hosts = new Set<PlayerHost>()
/** How many times It's fullscreen was asked for by the bar or by a page, or given to a player that was laid over the page in it. */
let taken = 0
/**
 * The players whose own fullscreen is being made It's, from the moment the browser shows one
 * fullscreen until it is laid over the page or given up: how many there are, what `taken` was
 * and whether It was fullscreen when the first of them began, and whether the browser has been
 * asked for the site's fullscreen for any of them.
 */
const waiting = { players: 0, taken: 0, wasOn: false, asked: false }
/** Hosts players, whose own fullscreen is made It's: see `changed`. Gives back what stops that. */
export function hostPlayers(host: PlayerHost): () => void {
  hosts.add(host)
  return () => void hosts.delete(host)
}

function changed(): void {
  const now = shownWhole()
  // Nothing here is fullscreen but the site itself. A frame that the browser made fullscreen by
  // itself, as a film's own controls can, would be drawn over It's bar, so it is left at once.
  // In the page's own frame, the script in the page asks It's fullscreen for what it wanted
  // instead. A player the site hosts over the page cannot, so It does that for it: once the
  // player's fullscreen is left, the site is made fullscreen in its place, on the same click,
  // and the player is laid over the whole of the page under the bar. Where the browser will
  // not make the site fullscreen, the player stays where the page keeps it
  if (now !== null && now !== whole()) {
    const host = [...hosts].find((h) => h.owns(now))
    const left = leaveTop()
    if (host) void handOver(host, now, left)
  }
  const was = on
  if (now === whole()) on = true
  else if (now === null) on = false
  if (was === on) return
  if (!on) {
    endedAt = performance.now()
    // A player laid over the page goes back where the page keeps it, however It left fullscreen
    for (const host of [...hosts]) host.unfill()
  }
  for (const listener of [...listeners]) listener()
}
for (const kind of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(kind, changed)

/**
 * Gives a player It's fullscreen in place of its own, which the browser is leaving: `left` says
 * when it has. The browser takes its time over leaving and again over making the site
 * fullscreen, and the player's page can be closed or replaced in either wait, which ends its
 * host, its document or the player itself. So each step asks again whether the player is still
 * hosted. The site is not made fullscreen for a player that has gone by the time its own
 * fullscreen is left. A browser that was asked already cannot be told to forget it, so a
 * fullscreen it grants once the player has gone is left again: see `settled`.
 */
async function handOver(host: PlayerHost, frame: Element, left: Promise<void>): Promise<void> {
  const hosted = () => hosts.has(host) && host.owns(frame)
  if (waiting.players === 0) Object.assign(waiting, { taken, wasOn: on || shownWhole() === whole(), asked: false })
  waiting.players += 1
  try {
    await left
    if (!hosted()) return
    waiting.asked = true
    try {
      await request()
    } catch {
      // The browser would not make the site fullscreen: the player stays where the page keeps it
      return
    }
    if (!hosted()) return
    taken += 1
    host.fill(frame)
  } finally {
    waiting.players -= 1
    settled()
  }
}

/**
 * Leaves a fullscreen that the browser granted for players alone, once the last of them has
 * been answered and none of them is there to be laid in it. It is kept where It was fullscreen
 * before the first of them began, and where the bar or a page has asked for It's fullscreen, or
 * a player was laid in it, since then.
 */
function settled(): void {
  if (waiting.players > 0 || !waiting.asked || waiting.wasOn || taken !== waiting.taken) return
  if (shownWhole() === whole()) void leaveTop()
}

/** Leaves whatever is fullscreen on top, and only that, and says when the browser has. */
function leaveTop(): Promise<void> {
  const d = doc()
  try {
    if (typeof d.exitFullscreen === 'function') return Promise.resolve(d.exitFullscreen()).catch(() => {})
    if (typeof d.webkitExitFullscreen === 'function') {
      const left = webkitChange(1000).then(() => {})
      d.webkitExitFullscreen()
      return left
    }
  } catch {
    // Left already, in the moment between looking and asking
  }
  return Promise.resolve()
}

export const fullscreenOn = (): boolean => on
/**
 * Whether It left fullscreen a moment ago. A page is not made fullscreen again then: the person
 * has just left, and a page that asks again whenever It leaves would otherwise come back at once.
 */
export const fullscreenJustLeft = (within: number = JUST_LEFT_MS): boolean => performance.now() - endedAt < within
/** Asks to be told whenever It goes fullscreen or leaves it, and gives back what stops that. */
export function onFullscreenChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
/** Whether It is fullscreen, drawn again whenever that changes. */
export const useFullscreen = (): boolean => useSyncExternalStore(onFullscreenChange, fullscreenOn)

/**
 * Makes the site fullscreen. A browser allows it only just after a click or a key, so this is
 * called in the same turn as the click on the bar, or as the message that a click in the page sent.
 */
export function enterFullscreen(): Promise<void> {
  taken += 1
  return request()
}

/** Asks the browser to make the site fullscreen, for whoever wants it: the bar, a page, or a player's own button. */
function request(): Promise<void> {
  if (on) return Promise.resolve()
  const el = whole()
  try {
    if (typeof el.requestFullscreen === 'function')
      return Promise.resolve(el.requestFullscreen()).then(undefined, () => {
        throw new Error(NOT_FULLSCREEN)
      })
    const older = el.webkitRequestFullscreen
    if (typeof older === 'function') return webkitEnter(() => older.call(el))
  } catch {
    return Promise.reject(new Error(NOT_FULLSCREEN))
  }
  return Promise.reject(new Error('This browser has no fullscreen.'))
}

/** An older Safari's way, which answers by an event and not by a promise. */
function webkitEnter(ask: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      document.removeEventListener('webkitfullscreenchange', went)
      document.removeEventListener('webkitfullscreenerror', refused)
    }
    const went = () => {
      done()
      resolve()
    }
    const refused = () => {
      done()
      reject(new Error(NOT_FULLSCREEN))
    }
    // A browser that says neither is taken to have refused, so that whoever asked is answered
    const timer = setTimeout(refused, 3000)
    document.addEventListener('webkitfullscreenchange', went)
    document.addEventListener('webkitfullscreenerror', refused)
    ask()
  })
}

/** What a page is told when the browser would not leave fullscreen. */
export const STILL_FULLSCREEN = 'The browser did not leave fullscreen.'

/** Waits until an older Safari says that fullscreen changed, or for so long, whichever comes first. */
const webkitChange = (ms: number) =>
  new Promise<boolean>((resolve) => {
    // Whether the browser said that fullscreen changed: an error, or nothing said in time, is not that
    const done = (heard: boolean) => () => {
      clearTimeout(timer)
      document.removeEventListener('webkitfullscreenchange', changed)
      document.removeEventListener('webkitfullscreenerror', failed)
      resolve(heard)
    }
    const changed = done(true)
    const failed = done(false)
    const timer = setTimeout(failed, ms)
    document.addEventListener('webkitfullscreenchange', changed)
    document.addEventListener('webkitfullscreenerror', failed)
  })

/**
 * Leaves It's fullscreen, where It is fullscreen, and does nothing where it is not. A browser
 * leaves one thing at a time, from the top: something it made fullscreen above It, such as a
 * film in the page's frame, is left first, and It's own last. Nothing made fullscreen after It's
 * own was left is left as well. This fails only where the browser leaves nothing however often
 * it is asked.
 */
export async function leaveFullscreen(): Promise<void> {
  // A browser can say by its promise that the site went fullscreen a frame before it says so by
  // the event that sets `on`, so what it has fullscreen now is asked as well
  if (!on && shownWhole() !== whole()) return
  const d = doc()
  for (let times = 0; times < 4; times++) {
    const top = shownWhole()
    if (top === null) return
    let refused = false
    try {
      if (typeof d.exitFullscreen === 'function') await d.exitFullscreen()
      else if (typeof d.webkitExitFullscreen === 'function') {
        const changed = webkitChange(1000)
        d.webkitExitFullscreen()
        // An older Safari refuses by an error, or by saying nothing at all
        if (!(await changed)) refused = true
      } else return
    } catch {
      // Left already, in the moment between looking and asking; or refused
      refused = true
    }
    if (top === whole()) {
      // Refused, with the site still fullscreen: it is asked again, and neither the page nor the bar
      // is told that It left. Otherwise It's own fullscreen is left, and whatever was made
      // fullscreen after that is not left as well
      if (refused && shownWhole() === whole()) continue
      return
    }
  }
  throw new Error(STILL_FULLSCREEN)
}

/**
 * Whether an Escape pressed now is the one that leaves fullscreen. The browser leaves
 * fullscreen on Escape, and some browsers still give the key to the site, just before or just
 * after, where it would otherwise take the person off the page as well.
 */
export const escapeLeavesFullscreen = (): boolean => on || shownWhole() !== null || performance.now() - endedAt < ESCAPE_MS
