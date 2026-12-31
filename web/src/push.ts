// Web push: how a notification reaches this display when the site is not open. It is part of
// the notification system, not a second channel: the same notification, delivered by the
// device instead of the page.
import type { ConvexReactClient } from 'convex/react'
import { askTwice } from './backend'
import { api, displayKey, keepIn, keptFor, note, refusal, userAgent, whenLetGo } from './lib'

export type PushSupport = 'ready' | 'granted' | 'denied' | 'needs-install' | 'unsupported'

/**
 * Whether this browser reached the site at an address it does not count as secure: over plain
 * http, by anything but the name of the machine the browser is itself on. That is how a screen
 * on the home network reaches It. A browser switches a good deal off there, and of what the site
 * uses, one thing: a notification once the site is closed, which needs a service worker. The
 * site says so where notifications are read, and offers nothing that could not work.
 */
export const notSecure = (): boolean => window.isSecureContext === false

/** What is said on a screen that cannot be notified once the site is closed, and why. */
export const NOT_SECURE =
  'On this screen, notifications show while the site is open. A browser allows one after the site is closed only at a secure address, and this screen reached It over plain http.'

export function pushSupport(): PushSupport {
  // Nothing is offered where it cannot work, and adding the site to a Home Screen would not make it work
  if (notSecure()) return 'unsupported'
  const ios = /iPhone|iPad|iPod/.test(userAgent())
  const standalone =
    (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches) || (navigator as { standalone?: boolean }).standalone === true
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return ios && !standalone ? 'needs-install' : 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  return Notification.permission === 'granted' ? 'granted' : 'ready'
}

/** Why notifications could not be turned on, from the short word `turnOnPush` gives for it: a sentence that says what stands in the way, and what to do, wherever they are turned on. */
export const pushRefused = (why: string): string =>
  ({
    'Blocked in this browser’s settings': 'Notifications are blocked for It in this browser’s settings. Allow them there, then turn this on again.',
    'Not allowed': 'The browser was not allowed to show notifications. Allow them for It when it asks, or in its settings, then turn this on again.',
    'Could not turn on notifications': 'Notifications could not be turned on. Try again in a moment.',
  })[why] ?? `${why}.`

/**
 * What the person last said to notifications on this display, wherever they said it: at the ask in
 * the bar or the tray, or at the switch in Settings and on Displays. A no is not asked past until
 * the browser is paired anew, or a subscription they had said yes to stops working.
 */
const PUSH_ASKED = 'it.pushAsked'
export const answerPush = (yes: boolean): void => void keepIn(localStorage, PUSH_ASKED, yes ? 'yes' : 'no')
export const pushDeclined = (): boolean => localStorage.getItem(PUSH_ASKED) === 'no'

const bytes = (b64u: string) => Uint8Array.from(atob(b64u.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const b64u = (buf: ArrayBuffer | null) =>
  btoa(String.fromCharCode(...new Uint8Array(buf ?? new ArrayBuffer(0))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

// Every wait can be overtaken. `generation` stops work after Off, sign-out or erasure in this
// tab; `attempt` keeps older work from touching what a later On has made; `keptFor()` keeps it
// from acting for a person the browser no longer belongs to. `PUSH_OFF` shares Off across tabs:
// its presence blocks repairs, and a changed value stops work already under way. Only a
// successful On clears it. Stopped attempts undo only what they made, unless a later On owns it.
let generation = 0
let attempt = 0
const PUSH_OFF = 'it.pushOff'
/** What an attempt to turn notifications on answers once Off, signing out or a later attempt has overtaken it: nothing went wrong, and nothing is said of it. */
export const OVERTAKEN = 'Overtaken'
/** Asks for permission, subscribes this browser, and gives the subscription to this display. Returns 'on' or a short reason. */
export async function turnOnPush(convex: ConvexReactClient, off = localStorage.getItem(PUSH_OFF)): Promise<string> {
  const started = generation
  const mine = ++attempt
  // Whose the browser is when this begins. Kept for nobody, or for somebody else by a later
  // step, it is not theirs to be notified in: everything of theirs was erased, or it was paired anew
  const person = keptFor()
  const overtaken = () => generation !== started || attempt !== mine || keptFor() !== person || localStorage.getItem(PUSH_OFF) !== off
  const support = pushSupport()
  if (notSecure()) return 'Needs a secure address'
  if (support === 'needs-install') return 'Add this site to the Home Screen first'
  if (support === 'unsupported') return 'Not available in this browser'
  if (support === 'denied') return 'Blocked in this browser’s settings'
  if (person === null) return 'Signed out'
  /** What this attempt itself put in the browser: the script, where none was registered before it, and its subscription. */
  const made: { script?: ServiceWorkerRegistration; subscription?: PushSubscription } = {}
  /** Stops an attempt that was overtaken, taking away again what it made unless a later attempt has begun. */
  const stopped = async (subscribed?: string): Promise<string> => {
    if (attempt === mine) {
      // Another tab's Off can reach the backend before our subscribe. Clear that late
      // subscription afterwards, while it still belongs to this person's attempt.
      if (subscribed && keptFor() === person && localStorage.getItem(PUSH_OFF) !== off)
        await convex.mutation(api.push.unsubscribe, { key: subscribed }).catch(() => {})
      if (attempt !== mine) return OVERTAKEN
      await made.subscription?.unsubscribe().catch(() => {})
      if (attempt === mine) await made.script?.unregister().catch(() => {})
    }
    return OVERTAKEN
  }
  try {
    // Permission that already stands is not asked for again: a browser may answer no to an
    // asking that nothing the person pressed led to, as Safari does, and a subscription that
    // is being put back by itself would be taken for one the person had refused
    if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') return 'Not allowed'
    // Asked after every wait, before the next thing is done: a wait may last as long as the person takes to answer the browser
    if (overtaken()) return stopped()
    const before = await navigator.serviceWorker.getRegistration()
    if (overtaken()) return stopped()
    const registration = await navigator.serviceWorker.register('/sw.js')
    if (!before) made.script = registration
    if (overtaken()) return stopped()
    await navigator.serviceWorker.ready
    if (overtaken()) return stopped()
    const key = await askTwice(
      convex,
      (calls) => calls.action(api.push.publicKey, {}),
      () => !overtaken(),
    )
    if (overtaken()) return stopped()
    // A subscription left by whoever used this browser before is dropped, so that this one
    // belongs to this person's display and nobody else's
    const left = await registration.pushManager.getSubscription()
    // Asked again before anything is taken away: what is there by now may be a later attempt's
    if (overtaken()) return stopped()
    await left?.unsubscribe().catch(() => {})
    if (overtaken()) return stopped()
    made.subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) })
    if (overtaken()) return stopped()
    const sub = made.subscription
    const display = displayKey()
    await convex.mutation(api.push.subscribe, { key: display, endpoint: sub.endpoint, p256dh: b64u(sub.getKey('p256dh')), auth: b64u(sub.getKey('auth')) })
    if (overtaken()) return stopped(display)
    localStorage.removeItem(PUSH_OFF)
    return 'on'
  } catch (err) {
    // Refused or failed after it was overtaken, as the backend refuses a browser whose session is over: what it made goes all the same
    if (overtaken()) return stopped()
    note('notifications could not be turned on', refusal(err).code ?? (err as Error)?.name)
    return 'Could not turn on notifications'
  }
}

/**
 * Takes this browser's subscription away and tells the backend. Each step waits on the browser
 * or the network, and `still` is asked before the next: once the browser is paired for someone
 * else or under another session, or notifications are being turned on again, what is in the
 * browser is not this pairing's, and the rest is left undone.
 */
export async function turnOffPush(convex: ConvexReactClient, still: () => boolean = () => true): Promise<void> {
  const mine = ++generation
  keepIn(localStorage, PUSH_OFF, crypto.getRandomValues(new Uint32Array(4)).join('-'))
  const turnedOnSince = attempt
  const overtaken = () => generation !== mine || attempt !== turnedOnSince || !still()
  const registration = await navigator.serviceWorker?.getRegistration()
  if (overtaken()) return
  const sub = await registration?.pushManager.getSubscription()
  if (overtaken()) return
  await sub?.unsubscribe().catch(() => {})
  if (overtaken()) return
  await convex.mutation(api.push.unsubscribe, { key: displayKey() })
}

/** Whether the browser asks the person before notifications are turned on, which takes as long as they take to answer it. */
export const pushAsksFirst = (): boolean => typeof Notification === 'undefined' || Notification.permission !== 'granted'

/** Drops this browser's own push subscription, if it has one. Nothing is asked of the backend. */
export async function dropPushHere(): Promise<void> {
  const mine = ++generation
  const turnedOnSince = attempt
  // A browser that has been paired again since, and has begun to turn notifications on, has or
  // is about to have a subscription of its new session's here, and it is not this one's to take
  // away. One that has been paired again and left notifications off has none: what is here is
  // still the last session's, and it goes
  const overtaken = () => generation !== mine || attempt !== turnedOnSince
  // The next time this browser is paired it is offered notifications again: the last answer was
  // about a subscription that is now gone
  localStorage.removeItem(PUSH_ASKED)
  try {
    const registration = await navigator.serviceWorker?.getRegistration()
    if (overtaken()) return
    const sub = await registration?.pushManager.getSubscription()
    if (overtaken()) return
    await sub?.unsubscribe()
  } catch {}
}

/**
 * Everything It held for the person this browser was paired for has been erased. Besides the
 * subscription, the notifications of It that are still showing go, since each says what an
 * agent wrote, and so does the site's script that shows them: the browser keeps it registered
 * for this address until it is told otherwise. Nothing is asked of the backend. A browser
 * that has been paired again since, and has begun to turn notifications on, keeps what is
 * there by then: it is that pairing's.
 */
export async function forgetPushHere(): Promise<void> {
  // Whatever was turning notifications on for that person undoes itself
  generation++
  const turnedOnSince = attempt
  const overtaken = () => attempt !== turnedOnSince
  try {
    for (const registration of (await navigator.serviceWorker?.getRegistrations()) ?? []) {
      // Each step is taken whatever became of the one before it: a browser that will not say
      // what it is showing, or what it is subscribed to, still has the script taken away. And
      // each is taken only once it is known that no new pairing has begun to turn notifications
      // on while the step before it was waited for: what is found by then would be that pairing's
      if (overtaken()) return
      const showing = (await registration.getNotifications?.().catch(() => [])) ?? []
      if (overtaken()) return
      for (const shown of showing) shown.close()
      const subscription = await registration.pushManager?.getSubscription().catch(() => null)
      if (overtaken()) return
      await subscription?.unsubscribe().catch(() => {})
      if (overtaken()) return
      await registration.unregister().catch(() => {})
    }
  } catch {}
}
// A person's things are let go of in this tab, or in another tab of the browser, which says so
// to this one. The script and what it shows go with them while everything here was theirs:
// once the browser has been paired for somebody else, the script is that person's
whenLetGo((person, whole) => {
  if (person !== null && whole) void forgetPushHere()
})

/**
 * The backend believes this display is subscribed. If the browser is not any more, it subscribes
 * again without asking, where the person's permission still stands; where it does not, the
 * backend is told, so that the display stops being shown as one that gets notifications and
 * the offer to turn them on comes back.
 */
export async function mendPush(convex: ConvexReactClient): Promise<void> {
  try {
    if (pushSupport() === 'unsupported' || pushSupport() === 'needs-install') return
    // What stands when this begins, before the browser is waited on at all: the person may turn
    // notifications off or on themselves, or the browser be signed out, during either wait, and
    // a count taken after them would take that for something done before this began
    const started = generation
    const begun = attempt
    const person = keptFor()
    const off = localStorage.getItem(PUSH_OFF)
    if (off !== null) return
    const overtaken = () => generation !== started || keptFor() !== person || localStorage.getItem(PUSH_OFF) !== off
    const registration = await navigator.serviceWorker?.getRegistration()
    if (overtaken() || attempt !== begun) return
    const there = await registration?.pushManager.getSubscription()
    if (there || overtaken() || attempt !== begun) return
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const mine = attempt + 1
      if ((await turnOnPush(convex, off)) === 'on') return
      // Overtaken by the person turning notifications on or off themselves, or by signing out:
      // what is there now is theirs, and nothing is cleaned up
      if (overtaken() || attempt !== mine) return
    }
    await convex.mutation(api.push.unsubscribe, { key: displayKey() })
    localStorage.removeItem(PUSH_ASKED)
  } catch {}
}

/**
 * A notification was tapped while the site is open here: the site's worker asks this tab whether it
 * is there to go to the notification's address (public/sw.js), and tells it to. `goes` is given an
 * address of the site's own and gives what goes there, or nothing where this tab is not to be taken
 * anywhere. Until it is told, nothing here changes: another window may be the one. Gives back what
 * stops hearing.
 */
export function hearTaps(goes: (path: string) => (() => Promise<void>) | null): () => void {
  const workers = 'serviceWorker' in navigator ? navigator.serviceWorker : undefined
  const hear = (e: MessageEvent) => {
    const [port] = e.ports
    const said = e.data as { type?: unknown; to?: unknown; until?: unknown } | null
    if (!port || said?.type !== 'it:go' || typeof said.to !== 'string') return
    // Heard too late, as by a tab that was asleep: the worker has long seen to it otherwise
    if (typeof said.until !== 'number' || Date.now() > said.until) return
    let to: URL
    try {
      to = new URL(said.to, location.origin)
    } catch {
      return
    }
    // An address of the site's that is no more than its path, as every notification's is
    const go = to.origin === location.origin && !to.search && !to.hash ? goes(to.pathname) : null
    if (!go) return
    port.onmessage = ({ data }) => {
      if (data !== 'go') return
      port.onmessage = null
      const gone = go()
      port.postMessage('going')
      void gone.finally(() => port.postMessage('gone'))
    }
    port.postMessage('here')
  }
  workers?.addEventListener?.('message', hear)
  return () => workers?.removeEventListener?.('message', hear)
}
