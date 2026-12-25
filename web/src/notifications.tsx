// Notifications: an agent speaking to the person outside any one page. They are stored, so
// they survive a reload; a new one shows as a toast; all of them wait in the tray. The site's
// own short words ("Link copied") are shown in the same place, and are kept nowhere.

import { isApple, TAKES, waitsForPerson } from '@it/protocol'
import { useConvex, useMutation, useQuery } from 'convex/react'
import { type FocusEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { copy, IconBell, IconX } from './brand'
import { useStill } from './call'
import { openInSight, outOfSight } from './keys'
import { ago, api, displayKey, type Id, navigate, onThatMachine, refusal, useBackendTakes, useNow, usePath } from './lib'
import { useAway } from './menu'
import { answerNotification, outboxChanges, pendingAnswer, watchOutbox, whenOtherStands } from './outbox'
import { useDialogKeys } from './overlay'
import { SheetHandle } from './pop'
import { unusedFor } from './presence'
import { answerPush, NOT_SECURE, notSecure, OVERTAKEN, pushAsksFirst, pushDeclined, pushRefused, pushSupport, turnOnPush } from './push'
import { Quietly, useKept } from './quietly'
import { useSession } from './session'
import { useVisible } from './stills'
import { theirs } from './theirs'
import { ON_ITS_WAY_MS } from './workspace-words'

interface Note {
  id: string
  text: string
  slug: string | null
  /** The workspace it is opened in, which shows what it speaks of, and may have no page yet. An older backend says nothing of one. */
  workspace?: string | null
  /** What it is from, by the name its card has. None for one about no page, and an older backend says nothing of it. */
  name?: string | null
  /** Where the call it told of is shown: under the bar of that page, and in the seat of that workspace. None for one that told of no call, and an older backend says nothing of it. */
  call?: { slug: string | null; workspace: string | null } | null
  sticky: boolean
  buttons: { label: string; action: string }[]
  at: number
  seen: boolean
  answer: string | null
}
const TOAST_MS = 8_000
/** For how long one that waits for the person stays over a paired screen that nobody uses, before it is left to the bell. */
const NOBODY_MS = 5 * 60_000
/** Where a notification is opened: in the workspace that shows what it speaks of, and else at its page. */
const openNote = (n: Note) => navigate(n.workspace ? `/w/${n.workspace}` : `/p/${n.slug}`)
/** Whether a notification told of a call that is shown at this address: where the person is there, the call is told once, by itself. */
const shownAt = ({ call }: Note, path: string): boolean =>
  call != null && ((call.slug !== null && path === `/p/${call.slug}`) || (call.workspace !== null && path === `/w/${call.workspace}`))
/**
 * Whether a notification leads anywhere on this display: to its workspace or its page, and nowhere
 * but that page on a display locked to one, which keeps to it and is offered no way to what it cannot open.
 */
function useLeads(): (n: Note) => boolean {
  const lockedTo = (useKept(api.displays.mine, { key: displayKey() }, true) as { lockedTo?: { slug: string } | null } | null | undefined)?.lockedTo?.slug
  return (n) => (lockedTo === undefined ? n.slug !== null || Boolean(n.workspace) : n.slug === lockedTo && !n.workspace)
}

// ---------- the site's own words ----------

/** One thing the person can do about what the site said, such as Undo after something was archived. */
export interface SaidAction {
  label: string
  run: () => void
}
interface Said {
  id: number
  text: string
  tone: 'info' | 'error'
  action?: SaidAction
  /** What is under it can be pressed through it, and it goes in its time wherever the mouse rests. */
  through?: true
  /** How long it is shown for, counted only while it can be seen and nobody is at it. */
  ms: number
}
let said: Said[] = []
let nextId = 1
const hearers = new Set<() => void>()
const tell = () => {
  for (const fn of hearers) fn()
}
const unsay = (id: number) => {
  said = said.filter((s) => s.id !== id)
  tell()
}
/** How long words take to be found and read to their end, at an easy pace. */
const readIn = (text: string): number => 1000 + text.length * 50
/**
 * Shows a few words over whatever is on screen, for a moment, with one thing to do about them
 * where there is one. Words with something to do stay long enough to be read and done, and a long
 * sentence long enough to be read to its end. The same words said again while they are still there
 * take their own place, with their whole time again, and do not stand there twice.
 */
export function say(text: string, tone: Said['tone'] = 'info', action?: SaidAction, through?: true): void {
  const id = nextId++
  const ms = Math.max(action ? 7000 : tone === 'error' ? 6000 : 2600, readIn(text))
  const others = said.filter((s) => s.text !== text || s.tone !== tone || s.action || action)
  said = [...others, { id, text, tone, ...(action ? { action } : {}), ...(through ? { through } : {}), ms }]
  tell()
}
/** Says that a button of a page was pressed before the page could hear it. The person will press that button again, and this may lie right over it. */
export const sayStillLoading = (): void => say('This page was still loading, so that press did nothing.', 'info', undefined, true)
/** Copies something, and says whether it was: with `what`, such as "Link copied", or as anything that did not work is said. */
export async function copyAndSay(text: string, what: string): Promise<void> {
  if (await copy(text)) say(what)
  else say('Copy failed', 'error')
}
/** Copies the link of a page, as this browser has it, and says so. One copied where the site is open at localhost opens nowhere else, which is said with it. */
export const copyLink = (path: string): Promise<void> =>
  copyAndSay(`${location.origin}${path}`, onThatMachine() ? 'Link copied. It opens on this computer only.' : 'Link copied')
/** The word on what copies those words. */
export const COPY_TYPED = 'Copy what you typed'
/** Says something that took away what the person had typed, with those words there to be copied where there were any. */
export const sayWithWords = (text: string, typed: string, tone: Said['tone'] = 'info'): void =>
  say(text, tone, typed ? { label: COPY_TYPED, run: () => void copyAndSay(typed, 'Copied') } : undefined)
// An answer given where It could not be reached was said to be sent once it could. Where another was
// given meanwhile that one stands, and the notice goes as one that was answered does: so it is said,
// as it is of a call. An older backend says only that there is an answer, which may be this very one
whenOtherStands((stands) =>
  stands
    ? say(`Your answer was not sent: “${theirs(stands.label)}” was given elsewhere first.`, 'error')
    : say('That was answered already. Its answer is under Notifications.'),
)
/** What a press that It is not there to take is said to do. The connection sends it, from this tab's memory alone, once It is back. */
export const WAITS = 'Can’t reach It. This waits, and is done when It is back. Keep this tab open.'
/** And one that It has not answered over a connection that says it is there, which may carry nothing. */
export const UNANSWERED = 'It has not answered yet. This waits, and is done once it does. Keep this tab open.'
/** And one asked for now or not at all (`askNow`), which waits for nothing: that it is still being asked, and that it is not done later. */
export const ASKED_NOW = 'It has not answered yet. This is not kept for later, and what comes of it is said here.'
/** How long something asked of It may go unanswered with no connection before it is said to wait: a connection that drops for a moment comes back sooner. */
const WAITS_AFTER_MS = 800
let connected = (): boolean => true
/** Tells what is said here how the connection to It stands. */
export const connectionBy = (is: () => boolean): void => {
  connected = is
}
/** How what waits is said to wait (`orWaits`). */
export interface Waiting {
  tell?: (words: string) => void
  asksPerson?: boolean
  now?: boolean
}
/** What was asked of It and is not answered yet. Once none is left, nothing waits, and what says that something does goes. */
const unanswered = new Set<Promise<unknown>>()
/**
 * Says that something pressed waits, where It cannot be reached to do it: nothing else would say
 * so, and it is done later. A connection can say that it is there and carry nothing, so what is
 * not answered within a few seconds is said to wait whatever the connection says of itself, as a
 * click on a page is. Said over the screen, or by `tell`, where what was pressed has a place of its
 * own to say it in. `asksPerson` is for what the browser asks the person about first, which waits
 * for their answer and not for It's, and `now` for what is asked with `askNow`. Passes on what was asked.
 */
export function orWaits<T>(asked: Promise<T>, { tell = (words) => say(words, 'error'), asksPerson = false, now = false }: Waiting = {}): Promise<T> {
  let done = false
  if (!asksPerson) unanswered.add(asked)
  const over = () => {
    done = true
    unanswered.delete(asked)
    if (!unanswered.size) for (const s of said) if ([WAITS, UNANSWERED, ASKED_NOW].includes(s.text)) unsay(s.id)
  }
  asked.then(over, over)
  setTimeout(() => {
    if (done) return
    if (!connected() && !now) return tell(WAITS)
    if (asksPerson) return
    setTimeout(() => {
      if (!done) tell(now ? ASKED_NOW : connected() ? UNANSWERED : WAITS)
    }, ON_ITS_WAY_MS - WAITS_AFTER_MS)
  }, WAITS_AFTER_MS)
  return asked
}
const watchSaid = (fn: () => void) => {
  hearers.add(fn)
  return () => void hearers.delete(fn)
}

function Body({ n, onDone, kind }: { n: Note; onDone?: () => void; kind: 'toast' | 'notif-item' }) {
  const convex = useConvex()
  useSyncExternalStore(watchOutbox, outboxChanges)
  const [error, setError] = useState('')
  // The saved answer remains visible across tray remounts. An unstored request is kept in
  // this component until its promise settles, and the recovery gate protects that interval.
  const [inFlight, setSending] = useState<string | null>(null)
  const saved = pendingAnswer(n.id)
  const sending = saved ?? inFlight
  return (
    <>
      <p className={`note-text ${kind}-text`} dir="auto">
        {n.text}
      </p>
      {/* Two agents may ask the same thing: over the screen what it is from is under its words, and in the tray beside when it came */}
      {kind === 'toast' && n.name && (
        <p className="note-from" dir="auto" title={n.name}>
          {n.name}
        </p>
      )}
      {n.buttons.length > 0 && (
        <div className="note-buttons toast-actions">
          {n.buttons.map((b, i) => (
            <button
              key={b.action}
              type="button"
              dir="auto"
              // The agent's first answer is the one it offers first, and is drawn as the one to press
              // Once answered, only the answer given stands out
              className={`toast-btn${i === 0 && n.answer === null ? ' toast-btn--first' : ''}${n.answer === b.action ? ' toast-btn--chosen' : ''}`}
              aria-pressed={n.answer === b.action}
              disabled={n.answer !== null}
              // Not disabled while it is on its way, which would take the keyboard from it: refused, it is pressed again
              aria-disabled={sending !== null || undefined}
              onClick={(e) => {
                e.stopPropagation()
                if (sending !== null) return
                setError('')
                setSending(b.action)
                answerNotification(convex, n.id, b.action).then(
                  () => {
                    setSending(null)
                    onDone?.()
                  },
                  (err) => {
                    setSending(null)
                    // One that is kept goes again by itself, as is said of it: only one refused for good is there to be pressed again
                    if (pendingAnswer(n.id) === null) setError(refusal(err).message)
                  },
                )
              }}
            >
              {b.label}
            </button>
          ))}
        </div>
      )}
      {/* What became of an answer is said aloud as well, to whoever cannot see it change. Where
          it is said is there before there is anything to say: what is put in place with its
          words already in it is not always said */}
      <span className="note-said" role="status">
        {/* Answered: said in words, since a dimmed button alone does not say that the answer went */}
        {n.answer !== null && n.buttons.length > 0 && (
          <span className="note-answered">
            Sent to your agent: <bdi>{n.buttons.find((b) => b.action === n.answer)?.label ?? n.answer}</bdi>
          </span>
        )}
        {sending !== null && n.answer === null && (
          <span className="note-answered">
            “<bdi>{n.buttons.find((b) => b.action === sending)?.label ?? sending}</bdi>” is not confirmed yet.{' '}
            {saved ? 'Saved on this browser, and sent again by itself' : 'Keep this tab open until it is sent'}
          </span>
        )}
      </span>
      {error && n.answer === null && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </>
  )
}

/** A notification's words cut to a few, to name a button that belongs to it */
const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text)

/** The word on a button that takes back what was just done, and the keys that press it, as this system writes them. */
export const UNDO = 'Undo'
const UNDO_KEY = isApple() ? '⌘Z' : 'Ctrl Z'
/** Whether a key is the one that takes back what was just done. It is known by where it is on a keyboard laid out for other letters than Latin ones, as the finder's is. */
const isUndoKey = (e: KeyboardEvent): boolean =>
  (isApple() ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key.toLowerCase() === 'z' || (e.code === 'KeyZ' && !/^[a-z]$/i.test(e.key)))

/** Puts away what is shown over the screen, by Toasts while it is there. */
let toPutAway: (() => boolean) | null = null
/** Puts away the notifications and words shown over the screen, as Escape over a page does. Says whether there were any. */
export const putAwayToasts = (): boolean => toPutAway?.() ?? false

/**
 * What the person opens over the screen, which notices wait behind: the window of calls, the
 * large composer and the composer's menus, the bar's menu and tray, a card's menu, the seat's
 * menus, the finder and the dialogs. Drawn over what was just opened, a notice took the press
 * meant for it: Settings in the bar's menu opened the notice's page instead.
 */
const OPENED = [
  '.pl[data-shape="window"]',
  '.pl[data-shape="room"]',
  '.pop',
  '.menu-list',
  '.menu-pop',
  '.ws-menu',
  '.notif-panel',
  '.finder-overlay',
  '.modal-overlay',
].join(', ')
/**
 * And where the window is a phone's, or as low as one on its side, the composer too: over its
 * keyboard it has all of the window, and a notice from the top lay across what was being typed.
 */
const FILLED_BY_COMPOSER = '(max-width: 720px), (max-height: 500px)'

/**
 * Whether something the person opened is over the screen now: looked for again as anything is
 * opened, closed or changes its shape, and as another address is gone to.
 */
function useOpened(): boolean {
  const [opened, setOpened] = useState(false)
  const path = usePath()
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is in sight is another at another address
  useEffect(() => {
    const filled = typeof matchMedia === 'function' ? matchMedia(FILLED_BY_COMPOSER) : null
    const look = () => setOpened(openInSight(filled?.matches ? `${OPENED}, .pl-dock[data-shape="composer"]` : OPENED))
    look()
    filled?.addEventListener?.('change', look)
    const watch = new MutationObserver(look)
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-shape'] })
    return () => {
      watch.disconnect()
      filled?.removeEventListener?.('change', look)
    }
  }, [path])
  return opened
}

/**
 * Calls `go` once `ms` have gone by while `running`, where `ms` is not null. The time it is held
 * does not count, and neither does the time the tab is hidden, as behind another: what goes by
 * itself is given all of its time to be read once it can be.
 */
export function useTimeToGo(ms: number | null, held: boolean, go: () => void): void {
  const running = useVisible() && !held
  const left = useRef(ms)
  const going = useRef(go)
  going.current = go
  useEffect(() => {
    const now = left.current
    if (now === null || !running) return
    const from = Date.now()
    const timer = setTimeout(() => going.current(), now)
    return () => {
      clearTimeout(timer)
      left.current = Math.max(0, now - (Date.now() - from))
    }
  }, [running])
}

/** Calls `go` once this has been shown, `on` a screen that nobody has used meanwhile, for as long as `NOBODY_MS`. */
function useNobodyThere(on: boolean, go: () => void): void {
  const going = useRef(go)
  going.current = go
  useEffect(() => {
    if (!on) return
    const from = performance.now()
    const look = setInterval(() => Math.min(unusedFor(), performance.now() - from) >= NOBODY_MS && going.current(), 5_000)
    return () => clearInterval(look)
  }, [on])
}

/** Whether the pointer or the keys are on a notice, which holds it where it is until they leave. */
export function useHeld() {
  const [pointer, setPointer] = useState(false)
  const [keys, setKeys] = useState(false)
  return {
    held: pointer || keys,
    on: {
      onPointerEnter: () => setPointer(true),
      onPointerLeave: () => setPointer(false),
      onFocus: () => setKeys(true),
      onBlur: (e: FocusEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setKeys(false)
      },
    },
  }
}

/** How many notices are shown at once; one that goes by itself and is pushed past them is left to the tray. */
const AT_ONCE = 3

/** New notifications, shown over whatever is on screen. Where It fails to give them for a moment, the site's own words are shown all the same. */
export const Toasts = () => (
  <Quietly instead={<Stack notes={undefined} />}>
    <Listed />
  </Quietly>
)
const Listed = () => <Stack notes={useQuery(api.notifications.list, { key: displayKey() }) as Note[] | undefined} />

function Stack({ notes }: { notes: Note[] | undefined }) {
  const own = useSyncExternalStore(watchSaid, () => said)
  const opened = useOpened()
  const path = usePath()
  const seen = useMutation(api.notifications.seen)
  // A toast is for what arrives while the site is open. Whatever was already there when it
  // loaded is in the tray; "already there" is the newest one at that moment, so no clock of
  // this browser's is compared with the backend's.
  const since = useRef<number | null>(null)
  if (notes !== undefined && since.current === null) since.current = notes.reduce((newest, n) => Math.max(newest, n.at), 0)
  const [gone, setGone] = useState<Set<string>>(new Set())
  // One that tells of the call the person has in front of them is not shown over it, nor once they leave
  // it. One put away in another tab or on another screen goes from here with the bell's count of it, and
  // so does one that goes by itself where the notifications were opened, here or there
  const waiting = (notes ?? []).filter((n) => since.current !== null && n.at > since.current && !gone.has(n.id) && !n.answer && !n.seen && !shownAt(n, path))
  const fresh = waiting.slice(0, AT_ONCE)
  const hide = (id: string) => setGone((g) => new Set(g).add(id))
  // Pressed, or put away with its cross or Escape, it has been seen, as in the tray: the bell no
  // longer counts it as new, and it is not pushed to a display that has been closed since. It is
  // still in the tray. One that went by itself may not have been seen by anyone
  const putAway = useCallback(
    (ids: string[]) => {
      setGone((g) => new Set([...g, ...ids]))
      void seen({ key: displayKey(), ids: ids as Id<'notifications'>[] }).catch(() => {})
    },
    [seen],
  )
  // One that goes by itself and has been pushed past those shown by newer ones is not shown once
  // they have gone: an older word coming up after the newer had gone said what was no longer so.
  // One with buttons, or marked to stay, waits for its turn
  const passed = [...waiting.slice(AT_ONCE).filter((n) => !waitsForPerson(n)), ...(notes ?? []).filter((n) => shownAt(n, path))].map((n) => n.id).join(',')
  useEffect(() => {
    if (passed) setGone((g) => new Set([...g, ...passed.split(',')]))
  }, [passed])

  const shownIds = fresh.map((n) => n.id).join(',')
  useEffect(() => {
    const away = () => {
      if (!shownIds && !own.length) return false
      if (shownIds) putAway(shownIds.split(','))
      for (const s of own) unsay(s.id)
      return true
    }
    toPutAway = away
    return () => {
      if (toPutAway === away) toPutAway = null
    }
  }, [shownIds, own, putAway])

  // Undo is there for a few seconds, and the last thing on the screen that Tab comes to: its keys
  // press it from anywhere on the site but a field, where they take back what was typed
  useEffect(() => {
    const last = opened ? undefined : own.findLast((s) => s.action?.label === UNDO)
    if (!last) return
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isUndoKey(e) || document.activeElement?.closest('input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      unsay(last.id)
      last.action?.run()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [own, opened])

  // The region is there while nothing is in it, so that what comes into it is said: one made with its words already in it is often not
  return (
    <div className="toasts toast-stack" aria-live="polite" data-waiting={opened || undefined}>
      {own.map((s) => (
        <Own key={`own-${s.id}`} s={s} waiting={opened} />
      ))}
      {fresh.map((n, i) => (
        <Toast key={n.id} n={n} place={placeOf(own.length, fresh, i)} waiting={opened} onHide={() => hide(n.id)} onPutAway={() => putAway([n.id])} />
      ))}
    </div>
  )
}

/**
 * A notice that goes with the keyboard in it hands it on: to the cross of the one after it, or before
 * it, and never to a button of theirs, which an agent wrote and a second Enter would press; or else
 * to the bell, whose tray has what was put away.
 */
function useKeysOn(box: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = box.current
    return () => {
      if (!el?.contains(document.activeElement)) return
      const beside = [el.nextElementSibling, el.previousElementSibling].map((n) => n?.querySelector<HTMLElement>('.toast-close'))
      // Once it has gone, and not as it goes: React hears of no focus meanwhile, and a notice stays only for as long as it knows that it has the keyboard
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return
        const bell = [...document.querySelectorAll<HTMLElement>('.notif-btn')].find((b) => !outOfSight(b))
        ;(beside.find((x) => x?.isConnected) ?? bell)?.focus()
      })
    }
  }, [box])
}

/** The site's own few words, which go by themselves once they have been there to be read. */
function Own({ s, waiting }: { s: Said; waiting: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  useKeysOn(box)
  const { held, on } = useHeld()
  useTimeToGo(s.ms, waiting || held, () => unsay(s.id))
  return (
    <div
      ref={box}
      className={`toast toast--own${s.tone === 'error' ? ' toast--error' : ''}${s.action ? ' toast--act' : ''}`}
      // The stack is said aloud as it is: a status in it would have the same words said twice
      role={s.tone === 'error' ? 'alert' : undefined}
      data-through={s.through}
      {...on}
    >
      <p className="toast-text">{s.text}</p>
      {s.action && (
        <button
          type="button"
          className="toast-btn toast-own-act"
          {...(s.action.label === UNDO && { title: `${UNDO} (${UNDO_KEY})`, 'aria-keyshortcuts': isApple() ? 'Meta+Z' : 'Control+Z' })}
          onClick={() => {
            unsay(s.id)
            s.action?.run()
          }}
        >
          {s.action.label}
        </button>
      )}
    </div>
  )
}

/**
 * Where a notification is among the others, as what comes before it: when that changes it has
 * moved, and its cover is put on as the move is drawn, and not a frame after.
 */
const placeOf = (before: number, notes: readonly Note[], i: number): string =>
  `${before} ${notes
    .slice(0, i)
    .map((n) => n.id)
    .join(' ')}`

/**
 * The site's own cover over a notification that has only just come, or has just moved, as one
 * does when another comes above it: a press aimed at what was there a moment before lands
 * nowhere, and never on one of its buttons, which an agent wrote and whose press reaches the
 * agent as the person's own. It goes once the notification has stayed where it is for a moment.
 * What an agent says over a page has the same: on a phone it comes under the thumb. What the person's
 * own press brings up is kept from their next one wherever it comes (`guardPresses` in press.ts).
 */
export function Settling({ on }: { on: boolean }) {
  if (!on) return null
  return (
    <div
      className="note-shield"
      aria-hidden="true"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
    />
  )
}

/** A new notification, over whatever is on screen: pressed, it opens its page where it has one. It goes by itself (`onHide`), or is put away by the person. */
function Toast({ n, place, waiting, onHide, onPutAway }: { n: Note; place: string; waiting: boolean; onHide: () => void; onPutAway: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useKeysOn(box)
  const settling = !useStill(box, `${n.id} ${place}`)
  const leads = useLeads()(n)
  // One that asks nothing goes away by itself, its time its own; one with buttons, or marked to
  // stay, waits for whoever is there. On a paired screen that may be nobody, as on a television,
  // where it lay over every page after it: there it goes to the bell once nobody has used the screen for a while
  const { held, on } = useHeld()
  const { role } = useSession()
  const stays = waitsForPerson(n)
  useTimeToGo(stays ? null : TOAST_MS, waiting || held, onHide)
  useNobodyThere(stays && !waiting && role === 'screen', onHide)
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the same notification is reachable from the tray
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    <div
      ref={box}
      className="toast"
      data-link={leads}
      {...on}
      onClick={() => {
        if (leads) openNote(n)
        onPutAway()
      }}
    >
      <Settling on={settling} />
      <Body n={n} kind="toast" onDone={onHide} />
      <button
        type="button"
        className="icon x toast-close"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={(e) => {
          e.stopPropagation()
          onPutAway()
        }}
      >
        <IconX />
      </button>
    </div>
  )
}

/** One notification in the tray, with its buttons, when it came, and the ways to its page and to dismiss it. */
function TrayItem({ n, place, now, onOpen, onDismiss }: { n: Note; place: string; now: number; onOpen: () => void; onDismiss: () => void }) {
  const box = useRef<HTMLLIElement>(null)
  const settling = !useStill(box, `${n.id} ${place}`)
  const leads = useLeads()(n)
  return (
    <li ref={box} className={`note notif-item${n.answer !== null ? ' notif-item--done' : ''}`}>
      <Settling on={settling} />
      <Body n={n} kind="notif-item" />
      <div className="note-foot">
        <span className="notif-item-meta" title={n.name ?? undefined}>
          {n.name && (
            <span className="note-name" dir="auto">
              {n.name}
            </span>
          )}
          <span>{`${n.name ? '\u00a0· ' : ''}${ago(n.at, now)}`}</span>
        </span>
        {leads && (
          <button type="button" className="link notif-open" onClick={onOpen}>
            Open page<span className="sr-only">{`: ${theirs(short(n.text))}`}</span>
          </button>
        )}
        {/* An x to put it away, named for what it puts away */}
        <button
          type="button"
          className="notif-x"
          title="Dismiss"
          onClick={(e) => {
            // The keyboard goes on to the next one's x, or the one before's, or the tray, and is not left nowhere as this one goes
            const item = e.currentTarget.closest('li')
            const next = (item?.nextElementSibling ?? item?.previousElementSibling)?.querySelector<HTMLButtonElement>('.notif-x')
            ;(next ?? item?.closest<HTMLElement>('.notif-panel'))?.focus()
            onDismiss()
          }}
        >
          <IconX />
          <span className="sr-only">{`Dismiss: ${theirs(short(n.text))}`}</span>
        </button>
      </div>
    </li>
  )
}

/**
 * The ask to turn notifications on here, and beside it the way to say no, which is for good. It is
 * offered whenever they are off and the person has not said no: also after the backend had to drop
 * a subscription that stopped working. The bar has it, and the tray on a screen as narrow as a
 * phone, whose bar has no room for it and which is the screen a notification is for. Refused, it
 * says why under itself and keeps its name, until it is put away.
 */
export function AskForPush({ on, className = 'chip-pair' }: { on: boolean; className?: string }) {
  const convex = useConvex()
  const [refused, setRefused] = useState('')
  /** Whether they are being turned on, which the button says from the press on. */
  const [turningOn, setTurningOn] = useState(false)
  const support = pushSupport()
  // What was said is read anew each time, since it may have been said at a switch meanwhile
  const [, answered] = useState(0)
  const answer = (yes: boolean) => {
    answerPush(yes)
    setRefused('')
    answered((n) => n + 1)
  }
  if (on || pushDeclined() || (!refused && (support === 'unsupported' || support === 'denied'))) return null
  return (
    <span className={className}>
      <button
        type="button"
        className="chip ask"
        title={support === 'needs-install' ? 'On an iPhone or iPad, add this site to the Home Screen first' : 'Get a notification here when the site is closed'}
        aria-disabled={turningOn || undefined}
        onClick={async () => {
          if (turningOn) return
          setTurningOn(true)
          const result = await orWaits(turnOnPush(convex), { asksPerson: pushAsksFirst() }).finally(() => setTurningOn(false))
          if (result === 'on') answer(true)
          // Pressed again meanwhile, or turned off in another place: that press says what became of it
          else if (result !== OVERTAKEN) setRefused(pushRefused(result))
        }}
      >
        {turningOn ? 'Turning on…' : 'Turn on notifications'}
      </button>
      <button type="button" className="chip x" aria-label="No thanks, do not ask again" title="Do not ask again" onClick={() => answer(false)}>
        <IconX />
      </button>
      {refused && (
        <span className="error name-refused" role="alert">
          {refused}
        </span>
      )}
    </span>
  )
}

/** The bell and its tray, with a count of what has not been seen on this display. `compact` is the bell of the bar over a page. It is left out while It fails to give the notifications. */
export const Bell = (look: { compact?: boolean }) => (
  <Quietly>
    <BellAndTray {...look} />
  </Quietly>
)

function BellAndTray({ compact = false }: { compact?: boolean }) {
  const notes = useQuery(api.notifications.list, { key: displayKey() }) as Note[] | undefined
  const seen = useMutation(api.notifications.seen)
  const dismiss = useMutation(api.notifications.dismiss)
  const [open, setOpen] = useState(false)
  const display = useKept(api.displays.mine, open ? { key: displayKey() } : 'skip', true) as { push: boolean } | null | undefined
  const now = useNow()
  const path = usePath()
  // What told of the call that is in front of the person is not counted as something new beside it
  const unseen = (notes ?? []).filter((n) => !n.seen && !shownAt(n, path)).length
  // Exactly what the tray is showing, and nothing the person has not been shown. One that waits for the
  // person is still new once they have read it here: a backend that cannot tell opening the tray from
  // putting one away is not told of it
  const takesOpened = useBackendTakes(TAKES.notificationsOpened)
  const unseenIds = (notes ?? [])
    .filter((n) => !n.seen && (takesOpened || !waitsForPerson(n)))
    .map((n) => n.id)
    .join(',')
  useEffect(() => {
    if (!open || !unseenIds) return
    const ids = unseenIds.split(',') as Id<'notifications'>[]
    void seen({ key: displayKey(), ids, ...(takesOpened ? { opened: true } : {}) }).catch(() => {})
  }, [open, unseenIds, takesOpened, seen])
  /**
   * Why what was last put away here is still there, said at the head of the tray for as long as it
   * is open: the site's own words over the screen wait behind the tray, and would say it too late.
   * With the tray closed, or gone with the page it was over, it is said over the screen.
   */
  const [failed, setFailed] = useState('')
  const openNow = useRef(false)
  useEffect(() => {
    openNow.current = open
    if (!open) setFailed('')
    return () => {
      openNow.current = false
    }
  }, [open])
  const putAway = useCallback(
    (ids: string[]) => {
      setFailed('')
      const tell = (words: string) => (openNow.current ? setFailed(words) : say(words, 'error'))
      void orWaits(dismiss({ key: displayKey(), ids: ids as Id<'notifications'>[] }), { tell }).then(
        () => setFailed(''),
        (err) => tell(refusal(err).message),
      )
    },
    [dismiss],
  )
  // Clear all is all there was when it was pressed: the tray holds the newest few dozen, and what
  // was older comes up into it as those go, to be put away in its turn. Each is asked for once
  const cleared = useRef<{ upTo: number; asked: Set<string> } | null>(null)
  const older = (notes ?? [])
    .filter((n) => cleared.current !== null && n.at <= cleared.current.upTo && !cleared.current.asked.has(n.id))
    .map((n) => n.id)
    .join(',')
  useEffect(() => {
    if (!older || !cleared.current) return
    const ids = older.split(',')
    for (const id of ids) cleared.current.asked.add(id)
    putAway(ids)
  }, [older, putAway])
  // A press anywhere else closes it, on the page under it too, and so does Escape. Closed with the
  // keyboard in it, the keyboard goes to the bell: what it was on is gone, and it would otherwise be
  // left nowhere
  const box = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useDialogKeys(panel, () => setOpen(false), open, opener)
  useAway(
    open,
    (at) => box.current?.contains(at) === true,
    () => setOpen(false),
  )
  return (
    <div className="menu" ref={box}>
      <button
        ref={opener}
        type="button"
        className={`icon bell notif-btn ${compact ? 'nav-action' : 'grid-icon-btn'}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Notifications"
        aria-label={unseen ? `Notifications, ${unseen} new` : 'Notifications'}
        onClick={() => setOpen(!open)}
      >
        <IconBell />
        {unseen > 0 && <span className="count notif-badge">{unseen > 9 ? '9+' : unseen}</span>}
      </button>
      {/* On a phone, where the tray is a sheet, the dimmed screen round it takes the tap that closes it, which goes no further */}
      {open && <div className="notif-scrim" aria-hidden="true" onClick={() => setOpen(false)} />}
      {open && (
        <div
          ref={panel}
          tabIndex={-1}
          className={`tray-panel notif-panel${compact ? ' notif-panel--low' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label="Notifications"
        >
          {/* Drawn where the tray is a sheet (styles.css), as every sheet has it */}
          <SheetHandle onClose={() => setOpen(false)} />
          <div className="tray-head notif-head">
            <span className="notif-head-title">Notifications</span>
            {(notes?.length ?? 0) > 0 && (
              <button
                type="button"
                className="link notif-clear"
                onClick={() => {
                  // What the keyboard was on goes, and the tray it was in stays
                  panel.current?.focus()
                  const all = notes ?? []
                  cleared.current = { upTo: Math.max(...all.map((n) => n.at)), asked: new Set(all.map((n) => n.id)) }
                  putAway(all.map((n) => n.id))
                }}
              >
                Clear all
              </button>
            )}
            {/* On a phone the tray is a sheet over the screen, and is closed from its own head as well */}
            <button type="button" className="notif-close" aria-label="Close" title="Close (esc)" onClick={() => setOpen(false)}>
              <IconX />
            </button>
          </div>
          {failed && (
            <p className="error notif-failed" role="alert">
              {failed}
            </p>
          )}
          {display && <AskForPush on={display.push} className="notif-ask" />}
          {/* Not until it is known: before the list has come, nothing is said of it */}
          {notes?.length === 0 && <p className="notif-empty">Nothing new.</p>}
          {/* Said where notifications are read, on a screen that cannot be told of one once the site is closed */}
          {notSecure() && <p className="tray-note notif-note">{NOT_SECURE}</p>}
          <ul>
            {(notes ?? []).map((n, i, all) => (
              <TrayItem
                place={placeOf(0, all, i)}
                key={n.id}
                n={n}
                now={now}
                onOpen={() => {
                  setOpen(false)
                  openNote(n)
                }}
                onDismiss={() => putAway([n.id])}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
