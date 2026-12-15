// Notifications: an agent speaking to the person outside any one page. They are stored, so
// they survive a reload; a new one shows as a toast; all of them wait in the tray. The site's
// own short words ("Link copied") are shown in the same place, and are kept nowhere.
import { useConvex, useMutation, useQuery } from 'convex/react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { IconBell, IconX } from './brand'
import { useStill } from './call'
import { ago, api, displayKey, type Id, navigate, refusal, useNow } from './lib'
import { answerNotification, outboxChanges, pendingAnswer, watchOutbox } from './outbox'
import { useDialogKeys } from './overlay'
import { NOT_SECURE, notSecure } from './push'

interface Note {
  id: string
  text: string
  slug: string | null
  /** The workspace it is opened in, which shows what it speaks of. An older backend says nothing of one. */
  workspace?: string | null
  sticky: boolean
  buttons: { label: string; action: string }[]
  at: number
  seen: boolean
  answer: string | null
}
const TOAST_MS = 8_000
/** Where a notification is opened: in the workspace that shows what it speaks of, and else at its page. */
const openNote = (n: Note) => navigate(n.workspace ? `/w/${n.workspace}` : `/p/${n.slug}`)
/**
 * Whether a notification leads anywhere on this display: to its page, and nowhere else on a display
 * locked to another page, which keeps to that page and is offered no way to one it cannot open.
 */
function useLeads(): (n: Note) => boolean {
  const lockedTo = (useQuery(api.displays.mine, { key: displayKey() }) as { lockedTo?: { slug: string } | null } | null | undefined)?.lockedTo?.slug
  return (n) => n.slug !== null && (lockedTo === undefined || (n.slug === lockedTo && !n.workspace))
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
/**
 * Shows a few words over whatever is on screen, for a moment, with one thing to do about them
 * where there is one. Words with something to do stay long enough to be read and done.
 */
export function say(text: string, tone: Said['tone'] = 'info', action?: SaidAction): void {
  const id = nextId++
  said = [...said, { id, text, tone, ...(action ? { action } : {}) }]
  tell()
  setTimeout(() => unsay(id), action ? 7000 : tone === 'error' ? 6000 : 2600)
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
      <p className={`note-text ${kind}-text`}>{n.text}</p>
      {n.buttons.length > 0 && (
        <div className="note-buttons toast-actions">
          {n.buttons.map((b, i) => (
            <button
              key={b.action}
              type="button"
              // The agent's first answer is the one it offers first, and is drawn as the one to press
              // Once answered, only the answer given stands out
              className={`toast-btn${i === 0 && n.answer === null ? ' toast-btn--first' : ''}${n.answer === b.action ? ' toast-btn--chosen' : ''}`}
              aria-pressed={n.answer === b.action}
              disabled={n.answer !== null || sending !== null}
              onClick={(e) => {
                e.stopPropagation()
                setError('')
                setSending(b.action)
                answerNotification(convex, n.id, b.action).then(
                  () => {
                    setSending(null)
                    onDone?.()
                  },
                  (err) => {
                    setSending(null)
                    setError(refusal(err).message)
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
          <span className="note-answered">Sent to your agent: {n.buttons.find((b) => b.action === n.answer)?.label ?? n.answer}</span>
        )}
        {sending !== null && n.answer === null && (
          <span className="note-answered">
            “{n.buttons.find((b) => b.action === sending)?.label ?? sending}” is not confirmed yet.{' '}
            {saved ? 'Saved on this browser and retried when It is back' : 'Keep this tab open until it is sent'}
          </span>
        )}
      </span>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </>
  )
}

/** A notification's words cut to a few, to name a button that belongs to it */
const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text)

/** Puts away what is shown over the screen, by Toasts while it is there. */
let toPutAway: (() => boolean) | null = null
/** Puts away the notifications and words shown over the screen, as Escape over a page does. Says whether there were any. */
export const putAwayToasts = (): boolean => toPutAway?.() ?? false

/** New notifications, shown over whatever is on screen. */
export function Toasts() {
  const notes = useQuery(api.notifications.list, { key: displayKey() }) as Note[] | undefined
  const own = useSyncExternalStore(watchSaid, () => said)
  // A toast is for what arrives while the site is open. Whatever was already there when it
  // loaded is in the tray; "already there" is the newest one at that moment, so no clock of
  // this browser's is compared with the backend's.
  const since = useRef<number | null>(null)
  if (notes !== undefined && since.current === null) since.current = notes.reduce((newest, n) => Math.max(newest, n.at), 0)
  const [gone, setGone] = useState<Set<string>>(new Set())
  const fresh = (notes ?? []).filter((n) => since.current !== null && n.at > since.current && !gone.has(n.id) && !n.answer).slice(0, 3)
  const hide = (id: string) => setGone((g) => new Set(g).add(id))

  // One that asks nothing goes away by itself; one with buttons, or marked to stay, waits
  const passing = fresh
    .filter((n) => !n.sticky && n.buttons.length === 0)
    .map((n) => n.id)
    .join(',')
  useEffect(() => {
    if (!passing) return
    const timers = passing.split(',').map((id) => setTimeout(() => setGone((g) => new Set(g).add(id)), TOAST_MS))
    return () => timers.forEach(clearTimeout)
  }, [passing])

  const shownIds = fresh.map((n) => n.id).join(',')
  useEffect(() => {
    const away = () => {
      if (!shownIds && !own.length) return false
      if (shownIds) setGone((g) => new Set([...g, ...shownIds.split(',')]))
      for (const s of own) unsay(s.id)
      return true
    }
    toPutAway = away
    return () => {
      if (toPutAway === away) toPutAway = null
    }
  }, [shownIds, own])

  // The region is there while nothing is in it, so that what comes into it is said: one made with its words already in it is often not
  return (
    <div className="toasts toast-stack" aria-live="polite">
      {own.map((s) => (
        <div
          key={`own-${s.id}`}
          className={`toast toast--own${s.tone === 'error' ? ' toast--error' : ''}${s.action ? ' toast--act' : ''}`}
          role={s.tone === 'error' ? 'alert' : 'status'}
        >
          <p className="toast-text">{s.text}</p>
          {s.action && (
            <button
              type="button"
              className="toast-btn toast-own-act"
              onClick={() => {
                unsay(s.id)
                s.action?.run()
              }}
            >
              {s.action.label}
            </button>
          )}
        </div>
      ))}
      {fresh.map((n, i) => (
        <Toast key={n.id} n={n} place={placeOf(own.length, fresh, i)} onHide={() => hide(n.id)} />
      ))}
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
 */
function Settling({ on }: { on: boolean }) {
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

/** A new notification, over whatever is on screen: pressed, it opens its page where it has one. */
function Toast({ n, place, onHide }: { n: Note; place: string; onHide: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const settling = !useStill(box, `${n.id} ${place}`)
  const leads = useLeads()(n)
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the same notification is reachable from the tray
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    <div
      ref={box}
      className="toast"
      data-link={leads}
      onClick={() => {
        if (leads) openNote(n)
        onHide()
      }}
    >
      <Settling on={settling} />
      <Body n={n} kind="toast" onDone={onHide} />
      <button
        type="button"
        className="icon x toast-close"
        aria-label="Dismiss"
        onClick={(e) => {
          e.stopPropagation()
          onHide()
        }}
      >
        ×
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
        <span className="notif-item-meta">{ago(n.at, now)}</span>
        {leads && (
          <button type="button" className="link notif-open" onClick={onOpen}>
            Open page<span className="sr-only">{`: ${short(n.text)}`}</span>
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
          <span className="sr-only">{`Dismiss: ${short(n.text)}`}</span>
        </button>
      </div>
    </li>
  )
}

/** The bell and its tray, with a count of what has not been seen on this display. `compact` is the bell of the bar over a page. */
export function Bell({ compact = false }: { compact?: boolean }) {
  const notes = useQuery(api.notifications.list, { key: displayKey() }) as Note[] | undefined
  const seen = useMutation(api.notifications.seen)
  const dismiss = useMutation(api.notifications.dismiss)
  const [open, setOpen] = useState(false)
  const now = useNow()
  const unseen = (notes ?? []).filter((n) => !n.seen).length
  // Exactly what the tray is showing, and nothing the person has not been shown
  const unseenIds = (notes ?? [])
    .filter((n) => !n.seen)
    .map((n) => n.id)
    .join(',')
  useEffect(() => {
    if (open && unseenIds) void seen({ key: displayKey(), ids: unseenIds.split(',') as Id<'notifications'>[] }).catch(() => {})
  }, [open, unseenIds, seen])
  // A click anywhere else closes it, and so does Escape. Closed with the keyboard in it, the
  // keyboard goes to the bell: what it was on is gone, and it would otherwise be left nowhere
  const box = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useDialogKeys(panel, () => setOpen(false), open, opener)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', away)
    return () => {
      document.removeEventListener('mousedown', away)
    }
  }, [open])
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
          <div className="tray-head notif-head">
            <span className="notif-head-title">Notifications</span>
            {(notes?.length ?? 0) > 0 && (
              <button
                type="button"
                className="link notif-clear"
                onClick={() => {
                  // What the keyboard was on goes, and the tray it was in stays
                  panel.current?.focus()
                  void dismiss({ key: displayKey(), ids: (notes ?? []).map((n) => n.id as Id<'notifications'>) })
                }}
              >
                Clear all
              </button>
            )}
            {/* On a phone the tray is a sheet over the screen, and is closed from its own head as well */}
            <button type="button" className="notif-close" aria-label="Close" title="Close" onClick={() => setOpen(false)}>
              <IconX />
            </button>
          </div>
          {(notes ?? []).length === 0 && <p className="notif-empty">Nothing new.</p>}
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
                onDismiss={() => void dismiss({ key: displayKey(), ids: [n.id as Id<'notifications'>] })}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
