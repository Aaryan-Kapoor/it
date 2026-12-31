// The seat: the small box over a workspace's page where its agent is. Collapsed, a capsule that
// says what the agent is doing, with Stop while it works; open, a panel with the conversation
// and a box to type in; placed, drawn where the page asked for it. What is not the conversation is in
// the bar over the page (workspace.tsx), whose menu is here too. What is typed in the seat is sent by
// the site, never by the page.

import { isApple, LIMITS, TAKES } from '@it/protocol'
import { useMutation } from 'convex/react'
import {
  type CSSProperties,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Aloud } from './aloud'
import { AppMark, appChoiceName, appName } from './appmark'
import { handsOn, useLock } from './asked'
import {
  AttachButton,
  changeDraft,
  DropHint,
  FileChips,
  FilesSent,
  filesSaid,
  giveBack,
  lostSaid,
  NotSent,
  type Picked,
  tooLongSaid,
  useAttach,
  useDraft,
  useDropped,
} from './attach'
import { IconBin, IconSend } from './brand'
import { type Call, CallCard, type GoesOn, SeenCall } from './call'
import { FIND_PAGE } from './finder'
import { enterFullscreen, fullscreenAvailable, leaveFullscreen, useFullscreen } from './fullscreen'
import { composing } from './keys'
import { ago, api, displayKey, FIND_KEY, headed, type Id, NOT_YET_REVOKED, refusal, serverNow, useBackendTakes } from './lib'
import { RowSaid, useMenu } from './menu'
import { stillPlease } from './morph'
import { copyAndSay, copyLink, orWaits, say } from './notifications'
import { SheetHandle } from './pop'
import { useKept } from './quietly'
import { awake } from './start-data'
import { theirs } from './theirs'
import { useNameField } from './workspace-data'
import {
  type Allowed,
  beforeKept,
  clockOf,
  deliverySaid,
  doingNow,
  finishedSaid,
  foldedSteps,
  folderSaid,
  type MenuItem,
  menuFor,
  modeNote,
  modeRan,
  remedyLabel,
  resumeCommand,
  type Said,
  type SeatLine,
  shortened,
  type Tone,
  type Workspace,
} from './workspace-words'

// ══ Icons, in the stroke the site's own are drawn in ══
const stroke = (w: number, children: ReactNode) => (
  <svg
    viewBox="0 0 24 24"
    width={w}
    height={w}
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="2"
  >
    {children}
  </svg>
)
export const I = {
  back: (w = 15) => stroke(w, <path d="M15 5l-7 7 7 7" />),
  more: (w = 16) => (
    <svg viewBox="0 0 24 24" width={w} height={w} fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="19" cy="12" r="1.7" />
    </svg>
  ),
  search: (w = 16) =>
    stroke(
      w,
      <>
        <circle cx="11" cy="11" r="6.5" />
        <path d="m20 20-4.2-4.2" />
      </>,
    ),
  stop: (w = 9) => (
    <svg viewBox="0 0 24 24" width={w} height={w} aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor" />
    </svg>
  ),
  expand: (w = 14) => stroke(w, <path d="m7 14 5-5 5 5" />),
  collapse: (w = 14) => stroke(w, <path d="m7 10 5 5 5-5" />),
  check: (w = 12) => stroke(w, <path d="m5 12.5 4.5 4.5L19 7.5" />),
  x: (w = 13) => stroke(w, <path d="M18 6 6 18M6 6l12 12" />),
  chev: (w = 10) => stroke(w, <path d="m6 9 6 6 6-6" />),
  right: (w = 11) => stroke(w, <path d="m9 6 6 6-6 6" />),
  link: (w = 14) =>
    stroke(
      w,
      <>
        <path d="M10 13a5 5 0 0 0 7.1.1l2.9-2.9a5 5 0 0 0-7.1-7.1L11.3 4.7" />
        <path d="M14 11a5 5 0 0 0-7.1-.1L4 13.8a5 5 0 0 0 7.1 7.1l1.5-1.5" />
      </>,
    ),
  copy: (w = 14) =>
    stroke(
      w,
      <>
        <rect x="9" y="9" width="13" height="13" rx="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </>,
    ),
  full: (w = 14) => stroke(w, <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />),
  leave: (w = 14) => stroke(w, <path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" />),
  term: (w = 14) =>
    stroke(
      w,
      <>
        <rect x="2.5" y="4" width="19" height="16" rx="2.5" />
        <path d="m7 10 3 2.5L7 15M12.5 15.5h4.5" />
      </>,
    ),
  pencil: (w = 14) =>
    stroke(
      w,
      <>
        <path d="M4 20h4L19.5 8.5a2.8 2.8 0 0 0-4-4L4 16Z" />
        <path d="m13.5 6.5 4 4" />
      </>,
    ),
  archive: (w = 14) =>
    stroke(
      w,
      <>
        <rect x="3" y="4" width="18" height="5" rx="1.5" />
        <path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4" />
      </>,
    ),
  grid: (w = 14) =>
    stroke(
      w,
      <>
        <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
      </>,
    ),
  screen: (w = 14) =>
    stroke(
      w,
      <>
        <rect x="2.5" y="4" width="19" height="13" rx="2" />
        <path d="M9 21h6" />
      </>,
    ),
  pin: (w = 14) =>
    stroke(
      w,
      <>
        <path d="M12 17v5" />
        <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z" />
      </>,
    ),
  lock: (w = 14) =>
    stroke(
      w,
      <>
        <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
        <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
      </>,
    ),
}

/** The keys that stop the agent, as this system writes them, as the finder's are. */
export const STOP_KEY = FIND_KEY.startsWith('⌘') ? '⌘.' : 'Ctrl .'

/**
 * What Stop says to the pointer, in every look of the seat and before the page: its keys, or,
 * where the agent's machine is not answering, when it is carried out.
 */
export const stopTitle = (quiet: boolean): string => (quiet ? 'Stop when its machine is back' : `Stop (${STOP_KEY})`)

/** Opens the finder over what is shown, as ⌘K does anywhere on the site. */
export const openSearch = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: isApple(), ctrlKey: !isApple() }))

/** The app's mark with the state's dot on its corner. */
export function Who({ w, tone, size = 16 }: { w: Pick<Workspace, 'harness' | 'via'>; tone: Tone; size?: number }) {
  return (
    <span className="ws-who" title={appName(w.harness)}>
      <AppMark harness={w.harness} size={size} />
      <span className="ws-sdot" data-s={tone} />
    </span>
  )
}

/** A line of the agent's that changes in place: each new one comes in as a new element, so that it moves in. It runs its own way, and is cut at its own end. */
export function Line({ text, className }: { text: string; className?: string }) {
  return (
    <bdi key={text} className={`ws-line-in ${className ?? ''}`}>
      {text}
    </bdi>
  )
}

/** The agent's newest words, as the seat at rest on a phone shows them (`useWords`): those that are out beside its button, whether some wait behind the dot on it, and what puts them away as read. */
export interface SeatWords {
  out: string | null
  waiting: boolean
  putAway: () => void
}

/** What the seat is given. */
export interface SeatProps {
  w: Workspace
  tone: Tone
  line: SeatLine
  /** The clock of the agent's run, where one is going. */
  clock: string | null
  /** Whether there is something to stop: a run or a turn going on, or a start on its way, whatever the line says. */
  working: boolean
  allowed: Allowed
  conversation: Said[]
  doings: { text: string; at: number }[]
  open: boolean
  onOpen: (open: boolean) => void
  onSend: (text: string, files: File[]) => Promise<boolean>
  /** Told as the box of a seat that the page placed goes with the keyboard in it. */
  onBoxLeft: () => void
  /** What its box says while it is empty. */
  placeholder: string
  words: SeatWords
  /** Neither this nor `onRetry` does anything while one is on its way. Their buttons are said to be off meanwhile and not made so, which would take the keyboard from them: refused, they are pressed again. */
  onStop: () => void
  /** Whether a stop asked here is on its way to It, which has not answered, or is still being carried out: it is not asked again meanwhile. */
  stopAsked: boolean
  /** Starts a start that failed again, where that can be done. */
  onRetry: (() => void) | null
  /** What that button says, where it is not Try again: that leads to what was started again already. */
  retryLabel?: string
  /** Whether a start again is on its way, while which it is not asked for again. */
  retrying: boolean
  /** A call that was its sentence alone and ended when this view was opened, kept in sight until it is put away. */
  seenCall: Call | null
  onPutAway: () => void
  /** Where the page asked for the seat to be, where it did. */
  placement: { placed: boolean; style: CSSProperties }
  /** Whether the seat is settling after a change of where or how it is drawn, while which it is shielded. */
  settling: boolean
  /** Given the seat's own box, in whichever look, so that the view sees it move or change its size by itself, as a call's small page in it makes it. */
  box?: RefObject<HTMLElement | null>
  /** The seat has just appeared, at the end of the change. */
  appearing: boolean
  now: number
}

/** What a settling seat swallows, before anything of its own or the page's hears it: every press, and every key that is not typing. */
const swallow = (e: { preventDefault(): void; stopPropagation(): void }) => {
  e.preventDefault()
  e.stopPropagation()
}
/**
 * A key, or what it puts in, on a text box of the seat's own that has the keyboard: the person is
 * typing there, and nothing that moved is under it. A seat grows as what is typed wraps, and
 * settles then, and what is typed is never dropped for that.
 */
const swallowKey = (e: { target: EventTarget | null; preventDefault(): void; stopPropagation(): void }) => {
  const t = e.target
  // Escape presses nothing: it goes on to the view, so that one that closes the seat and one that then goes back are both heard
  if ((e as { key?: string }).key === 'Escape') return
  if (t instanceof HTMLElement && t === document.activeElement && t.matches('textarea, input, [contenteditable=""], [contenteditable="true"]')) return
  swallow(e)
}
/**
 * What a seat's section is given to be shielded while it settles: every press on it, and on what
 * hangs from it such as its menu, is swallowed before it reaches a control, and so is every key
 * but those typed into a text box of its own that has the keyboard. The keyboard stays where it was.
 */
function shielded(settling: boolean) {
  if (!settling) return { 'data-settling': undefined }
  return {
    'data-settling': true,
    onPointerDownCapture: swallow,
    onMouseDownCapture: swallow,
    onClickCapture: swallow,
    onDoubleClickCapture: swallow,
    onContextMenuCapture: swallow,
    onKeyDownCapture: swallowKey,
    onKeyUpCapture: swallowKey,
    onBeforeInputCapture: swallowKey,
    onPasteCapture: swallowKey,
  }
}
/** The site's own cover over a settling seat, which takes every press where the seat is drawn, so that none reaches the seat or passes to the page. */
const Shield = ({ on }: { on: boolean }) => (on ? <div className="ws-shield" aria-hidden="true" /> : null)

/** The seat, in whichever look the state and the page call for. */
export function Seat(p: SeatProps) {
  const app = appName(p.w.harness)
  const button = useRestsAsButton()
  // Closed with the keyboard, the open seat gives the keyboard to the button that opens it again,
  // where it would otherwise fall to the page's foot, so that the person keeps their place
  const opener = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(p.open)
  useEffect(() => {
    if (wasOpen.current && !p.open && (document.activeElement === null || document.activeElement === document.body)) opener.current?.focus()
    wasOpen.current = p.open
  }, [p.open])
  // The words of a failure that a phone's button has beside it are put away for that failure alone: one that comes after it is said again
  const failed = p.line.kind === 'failed'
  const [failureRead, setFailureRead] = useState(false)
  useEffect(() => {
    if (!failed) setFailureRead(false)
  }, [failed])
  // What goes from the closed seat with the keyboard on it hands it to the same button: a call once
  // it is answered or put away, a sentence that was kept, and Stop and Try again, which take one
  // press. With a call gone the seat may take another look, whose button is there a moment later
  const toOpener = useCallback(() => {
    queueMicrotask(() => document.activeElement === document.body && opener.current?.focus())
    return opener.current
  }, [])
  const goesOn = useCallback((el: HTMLElement | null) => handsOn(el, toOpener), [toOpener])
  if (p.open)
    return (
      <>
        {/* The open seat on a phone is a sheet, as the composer's menus are: what is behind it is dimmed, and a press there closes it */}
        {button && <div className="pop-ground ws-ground" aria-hidden="true" onClick={() => p.onOpen(false)} />}
        <SeatPanel {...p} app={app} sheet={button} />
      </>
    )
  // A call that carries a small page is shown with it, which the page's own place for the seat has no room for
  const closed: SeatProps & Closed = {
    ...p,
    app,
    opener,
    toOpener,
    goesOn,
    onStop: () => {
      toOpener()?.focus()
      p.onStop()
    },
    onRetry:
      p.onRetry &&
      (() => {
        toOpener()?.focus()
        p.onRetry?.()
      }),
  }
  if (p.placement.placed && !p.w.call?.framed) return <SeatPlaced {...closed} />
  if (button) return <SeatButton {...closed} failure={failed && !failureRead ? p.line.text : null} onFailureRead={() => setFailureRead(true)} />
  return <SeatCapsule {...closed} />
}
/** What every look of the closed seat is given: the button that opens it, and how what goes from it hands the keyboard to that button, called for or as a `ref`. */
interface Closed {
  app: string
  opener: RefObject<HTMLButtonElement | null>
  toOpener: GoesOn
  goesOn: (el: HTMLElement | null) => () => void
}

/**
 * The sentence of a call that is kept in sight in the closed seat until it is put away: from when
 * this view has it, which is a moment before It says that the call is over, so that it is read in
 * one place and does not move as it ends.
 */
const keptCall = (p: SeatProps): Call | null => (p.seenCall && (!p.w.call || p.w.call.id === p.seenCall.id) ? p.seenCall : null)

/** Whether the workspace's box holds something that was not sent, which the closed seat says as the pill does. */
function useUnsent(p: SeatProps): boolean {
  const [draft] = useDraft(p.w.key)
  return p.allowed.type && (draft.text.trim() !== '' || draft.files.length > 0 || draft.failed !== null)
}

function SeatCapsule(p: SeatProps & Closed) {
  const { line } = p
  const kind = line.kind
  const kept = keptCall(p)
  const unsent = useUnsent(p)
  // A call's sentence is said once: in the head over its small page where it has one, where it is kept once it is seen, and here where it is neither
  // What it says while it works comes out in place of what it does, for as long as it comes out beside the button on a phone: the line is its own again after that.
  // What it had said before the person came, and has gone on from since, is not what it does now
  const saidAt = p.w.said?.at ?? 0
  const before = useRef(saidAt).current
  const comes = saidAt > before || saidAt >= (doingNow(p.w)?.at ?? 0)
  const says = p.w.call && (p.w.call.framed || kept) ? 'Needs you' : kind === 'working' && comes && p.words.out ? p.words.out : line.text
  return (
    <section
      ref={p.box}
      className={`ws-seat ws-seat--cap is-${kind}${p.appearing ? ' is-appearing' : ''}`}
      aria-label={`${p.app}, in this workspace`}
      {...shielded(p.settling)}
    >
      <Shield on={p.settling} />
      {p.w.call?.framed && <CallCard call={p.w.call} shows={p.allowed.answer} most={360} className="ws-cap-call" next={p.toOpener} />}
      {kept && <SeenCall call={kept} onPutAway={p.onPutAway} className="ws-cap-call" next={p.toOpener} />}
      <div className="ws-cap">
        <Who w={p.w} tone={p.tone} />
        {/* What is cut short here is whole in its title, as in the bar */}
        <span className="ws-cap-line one-line" title={[says, line.after ?? ''].filter(Boolean).map(theirs).join(' · ')}>
          <Line text={says} className="ws-cap-main" />
          {line.after && (
            <small className="one-line">
              {' · '}
              <bdi>{line.after}</bdi>
            </small>
          )}
        </span>
        {p.clock && <span className="ws-clock">{p.clock}</span>}
        {p.working && p.allowed.stop && (
          <button
            type="button"
            className="ws-b ws-stopx"
            title={stopTitle(kind === 'unreachable')}
            aria-label={`Stop ${p.app}`}
            aria-disabled={p.stopAsked || undefined}
            onClick={p.onStop}
          >
            {I.stop(10)}
          </button>
        )}
        {kind === 'failed' && p.allowed.retry && p.onRetry && (
          <button type="button" className="ws-retry" aria-disabled={p.retrying || undefined} onClick={p.onRetry}>
            {p.retryLabel ?? remedyLabel('retry')}
          </button>
        )}
        {unsent && <small className="ws-cap-draft">Draft</small>}
        <button
          ref={p.opener}
          type="button"
          className="ws-b"
          title="Open"
          aria-label={`Open the conversation${unsent ? ', a draft is kept' : ''}`}
          aria-expanded={false}
          onClick={() => p.onOpen(true)}
        >
          {I.expand()}
        </button>
        {kind === 'working' && <span className="ws-prog" aria-hidden="true" />}
      </div>
    </section>
  )
}

// ══ On a phone ══

/**
 * Where the seat rests as a round button rather than as the capsule, and opens as a sheet from the
 * foot of the screen rather than as a box in its corner (workspace.css has the same words): a
 * phone's window, held upright or on its side. A computer's and a tablet's have the capsule, which
 * on a phone would lie across the whole foot of the page, over what a page made for a phone keeps
 * there. A tablet held sideways is as low as a phone while its keyboard is up, and wider than one.
 */
const RESTS_AS_BUTTON = '(max-width: 760px), (pointer: coarse) and (max-width: 1100px) and (max-height: 500px)'
const restsAsButton = (): boolean => typeof matchMedia === 'function' && matchMedia(RESTS_AS_BUTTON).matches
export function useRestsAsButton(): boolean {
  return useSyncExternalStore((fn) => {
    if (typeof matchMedia !== 'function') return () => {}
    const q = matchMedia(RESTS_AS_BUTTON)
    q.addEventListener?.('change', fn)
    return () => q.removeEventListener?.('change', fn)
  }, restsAsButton)
}

/** A corner of the page the seat's button rests in: at the foot or the top, on the right or the left. */
export type Corner = 'br' | 'bl' | 'tr' | 'tl'
/** The corner the button was last moved to in this browser, which is that device's. */
const CORNER_KEPT = 'it.seatCorner'
function cornerKept(): Corner {
  try {
    const kept = localStorage.getItem(CORNER_KEPT)
    return kept === 'bl' || kept === 'tr' || kept === 'tl' ? kept : 'br'
  } catch {
    return 'br'
  }
}
/** The corner of a box of that size that a point is nearest. */
export const nearestCorner = (x: number, y: number, width: number, height: number): Corner =>
  `${y < height / 2 ? 't' : 'b'}${x < width / 2 ? 'l' : 'r'}` as Corner
/** How far a finger moves the button before it is taken to be moving it, and not pressing it. */
const MOVES_AFTER = 10
/** How long after a move ends a press is taken to be the one it ended with. */
const MOVE_ENDS_MS = 400

/**
 * Whether the person is typing in the page with a phone's keyboard up: the page's frame has the
 * keyboard, and what is in view of the window is a quarter shorter than it was at its tallest at
 * this width, as a keyboard makes it whether it makes the window smaller or lies over it. A page
 * drawn larger by two fingers shows less of the window with no keyboard there, so the height is
 * counted as it would be at its own size, as `keyboardOver` counts it. Turning the phone starts it afresh.
 */
function useTypingInPage(): boolean {
  const [typing, setTyping] = useState(false)
  useEffect(() => {
    const view = window.visualViewport
    let width = innerWidth
    let tallest = 0
    const look = () => {
      const height = view ? view.height * view.scale : innerHeight
      if (innerWidth !== width) {
        width = innerWidth
        tallest = 0
      }
      tallest = Math.max(tallest, height)
      setTyping(document.activeElement?.closest('.ws-face') != null && height < tallest * 0.75)
    }
    // The window is left for the page's frame before the frame has the keyboard
    const soon = () => setTimeout(look)
    look()
    view?.addEventListener('resize', look)
    window.addEventListener('resize', look)
    window.addEventListener('blur', soon)
    window.addEventListener('focus', soon)
    return () => {
      view?.removeEventListener('resize', look)
      window.removeEventListener('resize', look)
      window.removeEventListener('blur', soon)
      window.removeEventListener('focus', soon)
    }
  }, [])
  return typing
}

/**
 * The seat at rest on a phone: a round button in a corner of the page, which opens the seat when
 * it is tapped, where Stop is. It shows the agent's app with the dot of its state, and a ring that
 * turns while it works. A call or a failure is
 * never only a colour on it: a call with a small page is shown whole beside it, to be answered there,
 * one that is its sentence says it beside it, and so is a failure said until it is put away, as what
 * the agent says next is said for a while, and then is a dot on the button until it is read. It rests in the bottom right corner until it is
 * moved to another by a finger, which this browser keeps; while the person types in the page with
 * the keyboard up it steps aside, unless a call is to be answered.
 */
function SeatButton(p: SeatProps & Closed & { failure: string | null; onFailureRead: () => void }) {
  const { line, w } = p
  const typing = useTypingInPage()
  const [corner, setCorner] = useState(cornerKept)
  /** Where a finger that is on the button began, and how far it has moved it. */
  const finger = useRef<{ id: number; x: number; y: number; moving: boolean } | null>(null)
  const [moved, setMoved] = useState<{ x: number; y: number } | null>(null)
  /** When a move last ended: the press it ends with, where the browser makes one of it, opens nothing. */
  const movedAt = useRef(-Infinity)
  const framed = w.call?.framed ? w.call : null
  // A call that is its sentence alone says it beside the button, and so does one that ended as
  // the view was opened, until it is put away
  const sentence = w.call && !w.call.framed ? w.call.sentence : (p.seenCall?.sentence ?? null)
  // Then that the agent failed, before its newest words, in the order the capsule's line has them
  const failure = framed || sentence ? null : p.failure
  const words = framed || sentence || failure ? null : p.words.out
  const unsent = useUnsent(p)
  const aside = typing && !framed
  const said = [line.text, line.after ?? ''].filter(Boolean).map(theirs).join(' · ')
  const describedBy = `ws-rest-said-${w.key}`
  const state = line.kind === 'call' ? 'needs' : line.kind === 'working' ? 'working' : line.kind === 'failed' ? 'failed' : null
  return (
    <section
      ref={p.box}
      className={`ws-seat ws-seat--button${corner.startsWith('t') ? ' ws-seat--high' : ''}${corner.endsWith('r') ? ' ws-seat--right' : ''}${p.appearing ? ' is-appearing' : ''}`}
      data-corner={corner}
      aria-label={`${p.app}, in this workspace`}
      style={moved ? { translate: `${moved.x}px ${moved.y}px` } : undefined}
      {...shielded(p.settling)}
    >
      <Shield on={p.settling} />
      {framed && (
        <CallCard call={framed} shows={p.allowed.answer} most={Math.round(Math.min(360, innerHeight * 0.4))} className="ws-cap-call" next={p.toOpener} />
      )}
      {/* How it stands is what the button is described by. As it changes it is said aloud by the view, whatever the seat's look (workspace.tsx) */}
      <span className="sr-only" id={describedBy}>
        {framed ? `Needs you. ${theirs(framed.sentence)}` : said}
      </span>
      {!aside && (
        <div className="ws-rest">
          {(sentence || failure || words) && (
            <span className="ws-rest-said" data-calls={sentence ? '' : undefined}>
              <button type="button" className="ws-rest-sentence" dir="auto" onClick={() => p.onOpen(true)}>
                {sentence && <i className="call-dot" aria-hidden="true" />}
                <span>{sentence ?? failure ?? words}</span>
              </button>
              {(words || !w.call) && (
                <button
                  ref={p.goesOn}
                  type="button"
                  className="ws-rest-away"
                  aria-label="Put this away"
                  title="Put this away"
                  onClick={failure ? p.onFailureRead : words ? p.words.putAway : p.onPutAway}
                >
                  {I.x(11)}
                </button>
              )}
            </span>
          )}
          <button
            ref={p.opener}
            type="button"
            className="ws-rest-b"
            data-s={state ?? undefined}
            data-waiting={p.words.waiting || undefined}
            aria-label={`Open the conversation with ${p.app}${p.words.waiting ? ', a new line waits' : ''}${unsent ? ', a draft is kept' : ''}`}
            aria-describedby={describedBy}
            aria-expanded={false}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              finger.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moving: false }
              e.currentTarget.setPointerCapture?.(e.pointerId)
            }}
            onPointerMove={(e) => {
              const f = finger.current
              if (!f || f.id !== e.pointerId) return
              const x = e.clientX - f.x
              const y = e.clientY - f.y
              if (!f.moving && Math.hypot(x, y) < MOVES_AFTER) return
              f.moving = true
              setMoved({ x, y })
            }}
            onPointerUp={(e) => {
              const f = finger.current
              finger.current = null
              if (!f?.moving) return
              setMoved(null)
              movedAt.current = performance.now()
              // It goes to the corner of the page that the finger let go of it nearest
              const holder = e.currentTarget.closest('.ws')?.getBoundingClientRect()
              if (!holder) return
              const to = nearestCorner(e.clientX - holder.left, e.clientY - holder.top, holder.width, holder.height)
              setCorner(to)
              try {
                localStorage.setItem(CORNER_KEPT, to)
              } catch {
                // A browser that keeps nothing for the site has it there until the seat is drawn afresh
              }
            }}
            onPointerCancel={() => {
              finger.current = null
              setMoved(null)
            }}
            onClick={() => {
              if (performance.now() - movedAt.current > MOVE_ENDS_MS) p.onOpen(true)
            }}
          >
            <Who w={w} tone={p.tone} size={22} />
            {unsent && <span className="ws-rest-draft">{I.pencil(11)}</span>}
          </button>
        </div>
      )}
    </section>
  )
}

function SeatPlaced(p: SeatProps & Closed) {
  const last = [...p.conversation].reverse().find((m) => m.who === 'agent')
  // The page gave it only so much room: a sentence that is kept stands in its head, as it did while the call was open.
  // But what went wrong since, or waits for the tab to be kept open, is said there first, and the sentence is in the open seat.
  // The agent's last words are whole under the head, which then says how it stands and not the same words cut short
  const kept = beforeKept(p.line) ? null : keptCall(p)
  const says = kept ? kept.sentence : p.line.text === last?.text ? finishedSaid(p.app) : p.line.text
  return (
    <section ref={p.box} className="ws-seat ws-seat--placed" style={p.placement.style} aria-label={`${p.app}, in this workspace`} {...shielded(p.settling)}>
      <Shield on={p.settling} />
      <div className="ws-dockbox">
        <div className="ws-dockbox-top">
          <Who w={p.w} tone={p.tone} size={14} />
          {kept && <i className="call-dot" aria-hidden="true" />}
          <b title={says}>
            <Line text={says} />
          </b>
          {kept && (
            <button ref={p.goesOn} type="button" className="ws-b ws-b--sm" title="Put this away" aria-label="Put this away" onClick={p.onPutAway}>
              {I.x()}
            </button>
          )}
          {p.clock && <span className="ws-clock">{p.clock}</span>}
          {p.working && p.allowed.stop && (
            <button
              type="button"
              className="ws-b ws-b--sm ws-stopx"
              title={stopTitle(p.line.kind === 'unreachable')}
              aria-label={`Stop ${p.app}`}
              aria-disabled={p.stopAsked || undefined}
              onClick={p.onStop}
            >
              {I.stop(9)}
            </button>
          )}
          <button ref={p.opener} type="button" className="ws-b ws-b--sm" title="Open" aria-label="Open the conversation" onClick={() => p.onOpen(true)}>
            {I.expand(13)}
          </button>
        </div>
        {last && (
          <p className="ws-dockbox-said" dir="auto">
            {last.text}
          </p>
        )}
        {p.allowed.type && (
          <TypeBox
            app={p.app}
            draftKey={p.w.key}
            onSend={p.onSend}
            onLeft={p.onBoxLeft}
            placeholder={p.placeholder}
            compact
            startsAgain={p.line.kind === 'failed'}
          />
        )}
      </div>
    </section>
  )
}

function SeatPanel(p: SeatProps & { app: string; sheet: boolean }) {
  const { w, line } = p
  // Stop goes once it is pressed, and the keys go back to the words, but on a phone, whose keyboard would come up for it
  const [stopped, setStopped] = useState(0)
  const onStop = () => {
    p.onStop()
    if (!p.sheet) setStopped((n) => n + 1)
  }
  const body = useRef<HTMLDivElement>(null)
  // It starts at the bottom, where the newest is, and stays there as more comes while the person is there
  useNewest(body, p.conversation)
  const note = modeNote(w.harness, w.note)
  const where = [w.machine.name ?? '', folderSaid(w.folder), modeRan(w) ?? ''].filter(Boolean).map(theirs).join(' · ')
  return (
    <section ref={p.box} className="ws-seat ws-seat--open" aria-label={`${p.app}, in ${theirs(w.title)}`} {...shielded(p.settling)}>
      <Shield on={p.settling} />
      <div className="ws-panel">
        {p.sheet && <SheetHandle onClose={() => p.onOpen(false)} />}
        <div className="ws-p-head">
          <span className="ws-p-mark">
            <AppMark harness={w.harness} via={w.via} size={16} />
          </span>
          <div className="ws-p-title">
            <b>{appChoiceName(w.harness, w.via)}</b>
            {/* A long machine's name pushes the folder and how it asks out of the head, and they are whole here */}
            <small title={where}>
              <span className="ws-where">{where}</span>
            </small>
          </div>
          <button type="button" className="ws-b" title="Close (esc)" aria-label="Close" onClick={() => p.onOpen(false)}>
            {I.collapse()}
          </button>
        </div>
        <StateStrip {...p} onStop={onStop} />
        <div className="ws-p-body" ref={body}>
          {note && <p className="ws-note">{note}</p>}
          <Talk conversation={p.conversation} doings={p.doings} app={p.app} now={p.now} onSend={p.allowed.type ? p.onSend : null} />
          {w.call && <CallCard call={w.call} shows={p.allowed.answer} className="ws-m-call" />}
          {!w.call && p.seenCall && <SeenCall call={p.seenCall} onPutAway={p.onPutAway} />}
          {line.kind === 'failed' && p.allowed.retry && p.onRetry && (
            <div className="ws-p-fail">
              <span dir="auto">
                {line.text}
                {line.after && ` · ${line.after}`}
              </span>
              <button type="button" className="ws-p-fail-try" aria-disabled={p.retrying || undefined} onClick={p.onRetry}>
                {p.retryLabel ?? remedyLabel('retry')}
              </button>
            </div>
          )}
        </div>
        {p.allowed.type ? (
          <div className="ws-p-foot">
            <TypeBox
              app={p.app}
              draftKey={w.key}
              onSend={p.onSend}
              placeholder={p.placeholder}
              autoFocus
              focusKey={stopped}
              startsAgain={line.kind === 'failed'}
            />
            <div className="ws-p-hint">
              <span>
                <span className="kbd">↵</span> send
              </span>
              <span>
                <span className="kbd">esc</span> close
              </span>
              <span className="ws-p-hint-far">It reaches {p.app} whenever it can listen</span>
            </div>
          </div>
        ) : (
          <p className="ws-p-screen">This screen shows the workspace. You type to {p.app} from a browser paired as yours.</p>
        )}
      </div>
    </section>
  )
}

/** The open seat's strip that says how the agent stands now. */
function StateStrip(p: SeatProps & { app: string }) {
  const { line } = p
  if (line.kind === 'working' || line.kind === 'stopping')
    return (
      <div className="ws-p-state">
        <span className="ws-sdot" data-s={line.kind === 'stopping' ? p.tone : 'working'} />
        {/* Whole in its title, as in the closed seat */}
        <span className="ws-p-state-t" title={line.text}>
          <Line text={line.text} />
        </span>
        {p.clock && <span className="ws-clock">{p.clock}</span>}
        {p.allowed.stop && (
          <button type="button" className="ws-stopb" aria-disabled={p.stopAsked || undefined} onClick={p.onStop} title={stopTitle(false)}>
            {I.stop()} {p.w.stopping ? 'Stopping…' : 'Stop'}
          </button>
        )}
        {line.kind === 'working' && <span className="ws-prog" aria-hidden="true" />}
      </div>
    )
  if (line.kind === 'call') {
    const since = p.w.call?.at ?? p.w.updatedAt
    return (
      <div className="ws-p-state">
        <span className="ws-sdot" data-s="needs" />
        <span className="ws-p-state-t">Needs you</span>
        <span className="ws-ago">{ago(since, p.now)}</span>
        {/* Its agent may work on while it waits: the run is stopped from here, as while it works */}
        {p.working && p.allowed.stop && (
          <button type="button" className="ws-stopb" aria-disabled={p.stopAsked || undefined} onClick={p.onStop} title={stopTitle(false)}>
            {I.stop()} {p.w.stopping ? 'Stopping…' : 'Stop'}
          </button>
        )}
      </div>
    )
  }
  if (line.kind === 'failed')
    return (
      <div className="ws-p-state is-failed">
        <span className="ws-sdot" data-s="failed" />
        <span className="ws-p-state-t" dir="auto" title={[line.text, line.after].filter(Boolean).join(' · ')}>
          {line.text}
          {line.after && (
            <>
              {' · '}
              <small>{line.after}</small>
            </>
          )}
        </span>
      </div>
    )
  // What It cannot know of the agent is said as the seat's line says it, with Stop where a stop is kept for its machine
  if (line.kind === 'unreachable' || line.kind === 'cut')
    return (
      <div className="ws-p-state">
        <span className="ws-sdot" data-s={p.tone} />
        <span className="ws-p-state-t" dir="auto" title={[line.text, line.after].filter(Boolean).join(' · ')}>
          {line.text} · <small>{line.after}</small>
        </span>
        {p.working && p.allowed.stop && (
          <button type="button" className="ws-stopb" aria-disabled={p.stopAsked || p.w.stopping || undefined} onClick={p.onStop} title={stopTitle(true)}>
            {I.stop()} {p.w.stopping ? 'Stopping…' : 'Stop'}
          </button>
        )}
      </div>
    )
  // When it was stopped, or its turn was over, and not when it last said something, which may be long before
  const { stoppedAt, turn, ended } = p.w.facts
  const at = line.kind === 'stopped' ? stoppedAt : Math.max(turn?.endedAt ?? 0, ended?.at ?? 0, p.w.said?.at ?? 0)
  return (
    <div className="ws-p-state">
      <span className="ws-sdot" data-s={p.tone} />
      <span className="ws-p-state-t">{line.kind === 'stopped' ? 'Stopped' : finishedSaid(p.app)}</span>
      {at ? <span className="ws-ago">{ago(at, p.now)}</span> : null}
    </div>
  )
}

/**
 * Keeps a conversation's newest words in view while the person is at its bottom, as it opens and
 * as more comes, however tall what comes is. Once the person scrolls up from the bottom to read
 * back, what comes leaves them where they are, until they scroll down to it again or send
 * something themselves.
 */
export function useNewest(scroller: RefObject<HTMLElement | null>, conversation: Said[], smooth = false) {
  const stuck = useRef(true)
  const drawn = useRef(false)
  /** Where it was last scrolled to, by the person or from here. */
  const last = useRef(0)
  const mine = conversation.filter((m) => m.who === 'person').length
  const sent = useRef(mine)
  useEffect(() => {
    const s = scroller.current
    if (!s) return
    const moved = () => {
      if (s.scrollHeight - s.scrollTop - s.clientHeight < 24) stuck.current = true
      else if (s.scrollTop < last.current) stuck.current = false
      last.current = s.scrollTop
    }
    s.addEventListener('scroll', moved, { passive: true })
    return () => s.removeEventListener('scroll', moved)
  }, [scroller])
  // Looked at each time the conversation is drawn, which is as anything in it changes
  useLayoutEffect(() => {
    if (mine > sent.current) stuck.current = true
    sent.current = mine
    const s = scroller.current
    if (!s || !stuck.current || s.scrollHeight - s.scrollTop - s.clientHeight < 1) return
    // Opened, it is at the bottom at once; what comes after is moved to, but where less motion is asked for, which a scroll asked for by name does not heed by itself
    if (smooth && drawn.current && !stillPlease()) s.scrollTo({ top: s.scrollHeight, behavior: 'smooth' })
    else s.scrollTop = s.scrollHeight
    last.current = s.scrollTop
    drawn.current = true
  })
}

/** A line the agent gave of what it was doing, and when It heard it. */
export type Doing = { text: string; at: number }
/** A message of the conversation, or a run of the agent's lines of what it was doing with no message between them. */
export type Told = { said: Said } | { doing: Doing[] }
/** What this browser still holds of the person's, and It has not yet: the newest of the conversation, timed by what this browser knows of It's clock. */
const HELD_HERE: ReadonlySet<string> = new Set(['sending', 'uploading', 'saved', 'notYet', 'refused'])

/**
 * The conversation with the agent's lines of what it was doing put among its messages, each
 * where It heard it, so that a step stands by what it led to; lines with no message between them
 * are a run. It timed both the messages and the lines by its own clock, and they are ordered by
 * that alone: what this browser still holds was timed by what the browser knows of that clock, which
 * may be some way off, and is the person's newest, so it stays last.
 */
export function toldInOrder(conversation: Said[], doings: Doing[]): Told[] {
  const lines = [...doings].sort((a, b) => a.at - b.at)
  const out: Told[] = []
  let next = 0
  const before = (until: number) => {
    const run: Doing[] = []
    while (next < lines.length && lines[next]!.at < until) run.push(lines[next++]!)
    if (run.length) out.push({ doing: run })
  }
  for (const m of conversation) {
    before(m.delivery && HELD_HERE.has(m.delivery.is) ? Number.POSITIVE_INFINITY : m.at)
    out.push({ said: m })
  }
  before(Number.POSITIVE_INFINITY)
  return out
}

/** Who said a message, for whoever does not see its side and colour, which say so to the eye. Kept apart from the message, which would else run the way of this name, that comes first in it. */
export const Speaker = ({ name }: { name: string }) => <bdi className="sr-only">{`${name}: `}</bdi>

/** The conversation in the open seat: the person's words with where each has got to, the agent's words, and its lines of what it was doing folded among them, each run where it came. */
function Talk({
  conversation,
  doings,
  app,
  now,
  onSend,
}: {
  conversation: Said[]
  doings: Doing[]
  app: string
  now: number
  /** Sends what a stop took again, where this browser may type to the agent. */
  onSend: SeatProps['onSend'] | null
}) {
  // The view makes what sends anew each time it is drawn: a message is given one that lasts, which calls the newest
  const newest = useRef(onSend)
  newest.current = onSend
  const send = useCallback<SeatProps['onSend']>(async (text, files) => (await newest.current?.(text, files)) ?? false, [])
  const rows: ReactNode[] = []
  for (const told of toldInOrder(conversation, doings)) {
    if ('doing' in told) {
      rows.push(<Steps key={`steps-${told.doing[0]!.at}`} lines={told.doing} />)
      continue
    }
    const m = told.said
    rows.push(
      <Message
        key={m.id}
        who={m.who}
        by={m.who === 'person' ? 'You' : app}
        text={m.text}
        files={m.files}
        time={timeOf(m.at)}
        is={m.delivery?.is}
        delivery={m.delivery && deliverySaid(m.delivery, app)}
        again={m.again}
        onSend={m.again && onSend ? send : null}
      />,
    )
  }
  void now
  return <>{rows}</>
}

/**
 * One message in the open seat. It is given what it shows, and not the message, which is made anew
 * each second with the seat's clock: so it is drawn again only where what it shows is another, and
 * a long conversation is not drawn whole every second.
 */
const Message = memo(function Message(p: {
  who: Said['who']
  by: string
  text: string
  files: Said['files']
  time: string
  is?: string
  delivery?: string
  again?: true
  onSend: SeatProps['onSend'] | null
}) {
  if (p.who === 'agent')
    return (
      <div className="ws-m-agent" dir="auto">
        <Speaker name={p.by} />
        {p.text}
        <small>
          <bdi>{p.time}</bdi>
        </small>
      </div>
    )
  return (
    <div className="ws-m-you" dir="auto">
      <Speaker name={p.by} />
      {p.text}
      <FilesSent files={p.files} className="ws-m-files" />
      {/* The site's own words in a bubble that may run from right to left keep their own way too */}
      <small>
        <bdi>
          {p.time}
          {p.is && (
            <span className={`ws-delivery is-${p.is}`}>
              {' · '}
              {p.delivery}
            </span>
          )}
        </bdi>
        <SendAgain m={p} onSend={p.onSend} />
      </small>
    </div>
  )
})

/** Sends a message that a stop took once more, from beside where it says so. The words stay there whatever becomes of that. */
export function SendAgain({ m, onSend }: { m: Pick<Said, 'text' | 'again'>; onSend: SeatProps['onSend'] | null }) {
  const [going, setGoing] = useState(false)
  if (!m.again || !onSend) return null
  const send = async () => {
    setGoing(true)
    await onSend(m.text, []).catch((err) => say(refusal(err).message, 'error'))
    setGoing(false)
  }
  return (
    <button type="button" className="ws-box-again" disabled={going} onClick={() => void send()}>
      Send again
    </button>
  )
}

/** A run of the agent's lines of what it was doing, folded into one row that opens to list them. */
function Steps({ lines }: { lines: Doing[] }) {
  return (
    <details className="ws-m-trace">
      <summary>
        {I.check(11)} {foldedSteps(lines)} {I.chev()}
      </summary>
      {lines.map((l) => (
        <div key={`${l.at}:${l.text}`}>
          {I.check(10)}
          <span dir="auto">{l.text}</span>
        </div>
      ))}
    </details>
  )
}

/** How long the formats below are used before they are made anew. */
const FORMATS_MS = 10_000
let formats: { madeAt: number; time: Intl.DateTimeFormat; weekday: Intl.DateTimeFormat; day: Intl.DateTimeFormat; dayAndYear: Intl.DateTimeFormat } | undefined
/**
 * The formats a message's time is written with. Making one takes far longer than writing a time
 * with it, and a conversation has hundreds of messages, so they are kept from one to the next, but
 * only for a moment: a format goes on writing times for the zone it was made in, and the device may
 * be taken to another.
 */
function formatsAt(now: number) {
  if (!formats || Math.abs(now - formats.madeAt) >= FORMATS_MS)
    formats = {
      madeAt: now,
      time: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }),
      weekday: new Intl.DateTimeFormat(undefined, { weekday: 'short' }),
      day: new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }),
      dayAndYear: new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }),
    }
  return formats
}

/**
 * When a message was sent, as its time of day, with the day where it was not today: yesterday,
 * the day of the week within the week, and the date before that, so that messages of different
 * days are told apart.
 */
export function timeOf(at: number, now = Date.now()): string {
  const d = new Date(at)
  const today = new Date(now)
  const as = formatsAt(now)
  const time = as.time.format(d).toLowerCase()
  if (d.toDateString() === today.toDateString()) return time
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return `yesterday, ${time}`
  const day = (now - at < 6 * 24 * 3_600_000 ? as.weekday : d.getFullYear() === today.getFullYear() ? as.day : as.dayAndYear).format(d)
  return `${day}, ${time}`
}

/**
 * A box to type to the agent in: one line that grows, sent with Enter, a new line with Shift and
 * Enter. Where the backend takes files with what is typed, files and pictures go with it too:
 * dropped anywhere beside the page, pasted, or chosen, shown above the line until they are sent. What is in
 * it is the workspace's draft (`useDraft`), which every box of the workspace shares, so that it
 * outlives the box. Compact, as the placed seat draws it, the files are said in a word beside the
 * line, and that some were left out, so that the box never grows past the room the page gave the seat.
 */
export function TypeBox({
  app,
  draftKey,
  onSend,
  onLeft,
  placeholder,
  compact = false,
  autoFocus = false,
  className,
  children,
  focusKey,
  startsAgain = false,
}: {
  app: string
  /** The workspace whose draft this box shows. */
  draftKey: string
  onSend: (text: string, files: File[]) => Promise<boolean>
  /** Told as the box goes with the keyboard in it. */
  onLeft?: () => void
  placeholder?: string
  compact?: boolean
  autoFocus?: boolean
  className?: string
  /** What goes between the box and its send button: Stop, before the page. */
  children?: ReactNode
  /** Changes when something outside asks for the box to have the keyboard. */
  focusKey?: number
  /** Whether what is sent starts the agent again, as after a start that never began its conversation. */
  startsAgain?: boolean
}) {
  const takesFiles = useBackendTakes(TAKES.workspaceFiles)
  const [draft, change] = useDraft(draftKey)
  const text = draft.text
  const setText = (t: string) => change((d) => ({ ...d, text: t }))
  // What was sent from here and is still on its way, and how much of it the next waits for. Words
  // alone are kept in this browser and shown as the person's the moment they are sent, and go to
  // It in the order they were sent, however long It takes to answer: the box is free for the next
  // at once. Files take a moment to be kept, and the next waits for that, so as not to go first;
  // and what starts the agent again is one start, which the next waits for too
  const [going, setGoing] = useState(0)
  const [ahead, setAhead] = useState(0)
  const [notAdded, setRefused] = useState<string | null>(null)
  /** What is said of the files of this box: that some were not added, or that a reload let go of them. */
  const refused = notAdded ?? lostSaid(draft.lost)
  const att = useAttach(setRefused, [draft.files, (fn) => change((d) => ({ ...d, files: fn(d.files) }))])
  const dropping = useDropped(takesFiles, att.add)
  const box = useRef<HTMLTextAreaElement>(null)
  // Asked as it goes, while it is still there to have the keyboard
  const left = useRef(onLeft)
  left.current = onLeft
  useLayoutEffect(() => () => void (box.current && box.current === document.activeElement && left.current?.()), [])
  useEffect(() => {
    const b = box.current
    if (!(autoFocus || focusKey) || !b) return
    b.focus()
    // At the end of what is there already, as typing goes on from it
    b.setSelectionRange(b.value.length, b.value.length)
  }, [autoFocus, focusKey])
  // It grows with what is typed, to a few lines, and to two in the placed seat's room
  useEffect(() => {
    const b = box.current
    if (!b) return
    void text
    b.style.height = 'auto'
    b.style.height = `${Math.min(b.scrollHeight, compact ? 54 : 140)}px`
  }, [text, compact])
  /** The keys go back to the words after something else of the box was pressed, which a press may take away or turn off with the keys on it. */
  const toWords = () => box.current?.focus({ preventScroll: true })
  const something = text.trim() !== '' || att.files.length > 0
  // More than a message takes is not cut to fit, and not sent until it is shortened (attach.tsx)
  const length = text.trim().length
  const tooLong = length > LIMITS.messageText
  /** Sends these words and files. Where they cannot be sent, they are put back only into an empty box, and kept beside it otherwise. */
  const sendThese = async (words: string, files: Picked[]) => {
    const step = files.length || startsAgain ? 1 : 0
    setGoing((n) => n + 1)
    setAhead((n) => n + step)
    setRefused(null)
    try {
      if (
        !(await onSend(
          words,
          files.map((p) => p.file),
        ))
      )
        giveBack(draftKey, words, files)
    } catch (err) {
      giveBack(draftKey, words, files)
      say(refusal(err).message, 'error')
    } finally {
      setGoing((n) => n - 1)
      setAhead((n) => n - step)
    }
  }
  const send = async () => {
    // Also where nothing is sent, as by the second click of two: the button took the keyboard
    toWords()
    if (!something || ahead || tooLong) return
    const words = text
    const files = att.files
    // What is beside the box, unsent, is there until it is sent again or let go of: the small box says only that something is
    change((d) => ({ ...d, text: '', files: [] }))
    await sendThese(words, files)
  }
  /** Puts pasted text that became a file back into the words, where the typing goes on. */
  const edit = async (p: Picked) => {
    await att.edit(p, (put) => change((d) => ({ ...d, text: put(d.text) })))
    box.current?.focus()
  }
  const failed = draft.failed
  return (
    <form
      className={`${className ?? `ws-p-box${compact ? ' ws-p-box--compact' : ''}`}${dropping ? ' is-drop' : ''}`}
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
    >
      {takesFiles && <DropHint shown={dropping} text={`Drop to send with what you type to ${app}`} />}
      <Aloud>{tooLong ? tooLongSaid(null) : ''}</Aloud>
      {failed && !compact && (
        <NotSent
          unsent={failed}
          busy={going > 0}
          onAgain={() => {
            changeDraft(draftKey, (d) => ({ ...d, failed: null }))
            toWords()
            void sendThese(failed.text, failed.files)
          }}
          onLetGo={() => {
            changeDraft(draftKey, (d) => ({ ...d, failed: null }))
            toWords()
          }}
        />
      )}
      {!compact && ((takesFiles && (att.files.length > 0 || refused)) || tooLong) && (
        <div className="ws-box-files">
          {takesFiles && (
            <FileChips
              files={att.files}
              onRemove={(id) => {
                att.remove(id)
                toWords()
              }}
              onEdit={edit}
              compact
            />
          )}
          {takesFiles && refused && (
            <p className="ws-box-refused" role="status">
              <span>{refused}</span>
              <button
                type="button"
                className="ws-box-again"
                onClick={() => {
                  setRefused(null)
                  change((d) => ({ ...d, lost: undefined }))
                }}
              >
                OK
              </button>
            </p>
          )}
          {tooLong && <p className="ws-box-refused">{tooLongSaid(length)}</p>}
        </div>
      )}
      {takesFiles && !compact && <AttachButton className="ws-tool" onClick={att.choose} />}
      {takesFiles && att.chooser}
      <textarea
        ref={box}
        rows={1}
        aria-label={`Type to ${app}`}
        placeholder={placeholder ?? `Type to ${app}…`}
        dir="auto"
        enterKeyHint="send"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={takesFiles ? att.onPaste : undefined}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !composing(e)) {
            e.preventDefault()
            void send()
          }
        }}
      />
      {compact && (att.files.length > 0 || failed || tooLong || refused) && (
        <span
          className={`ws-box-count${failed || tooLong ? ' is-failed' : ''}`}
          title={tooLong ? tooLongSaid(length) : failed ? 'Something was not sent. Open the conversation to send it again.' : (refused ?? undefined)}
        >
          {tooLong
            ? 'Too long'
            : failed
              ? 'Not sent'
              : notAdded
                ? att.files.length
                  ? 'Not all added'
                  : 'Not added'
                : refused
                  ? 'File not kept'
                  : filesSaid(att.files.length)}
        </span>
      )}
      {children}
      {/* Not turned off with nothing to send, which would let the press that finds it so take the keyboard to nothing */}
      <button type="submit" className="ws-send" aria-disabled={ahead > 0 || !something || tooLong || undefined} aria-label="Send" title="Send (enter)">
        <IconSend />
      </button>
    </form>
  )
}

/**
 * The workspace's name, which renames it when pressed where the person may, with the field to
 * change it in its place while it is changed. Left by a key, the field gives the keyboard back to
 * the name, so that the person keeps their place. It is the name in the bar, as a page's is.
 */
export function Title({
  w,
  allowed,
  renaming,
  setRenaming,
  onRename,
}: {
  w: Workspace
  allowed: Allowed
  renaming: boolean
  setRenaming: (on: boolean) => void
  onRename: (title: string) => void
}) {
  const name = useRef<HTMLButtonElement>(null)
  const [back, setBack] = useState(0)
  useEffect(() => {
    if (back) name.current?.focus()
  }, [back])
  if (renaming)
    return (
      <Rename
        title={w.title}
        onDone={(t, byKey) => {
          setRenaming(false)
          if (t !== null) onRename(t)
          if (byKey) setBack((n) => n + 1)
        }}
      />
    )
  // A long name is cut short in the bar, and is whole in its title
  return (
    <h1 ref={headed} className="page-title page-nav-title" dir="auto" title={allowed.rename ? undefined : w.title}>
      {allowed.rename ? (
        <button ref={name} type="button" className="ws-title-btn" title={`${theirs(w.title)}. Rename`} onClick={() => setRenaming(true)}>
          {w.title}
        </button>
      ) : (
        w.title
      )}
    </h1>
  )
}

/**
 * Changing the workspace's name in place: Enter keeps it, Escape leaves it as it was, and so does
 * a name left empty. A name the agent gives meanwhile takes the field's place while nothing has
 * been typed in it, and what the person typed is never replaced. It is done once, however it ends.
 */
export function Rename({ title, onDone }: { title: string; onDone: (title: string | null, byKey: boolean) => void }) {
  const [text, setText] = useNameField(title, () => end(true, false))
  // It opens with the name chosen, so that what is typed takes its place
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => field.current?.select(), [])
  const ended = useRef(false)
  const end = (byKey: boolean, keep: boolean) => {
    if (ended.current) return
    ended.current = true
    const t = text.trim()
    onDone(keep && t && t !== title ? t : null, byKey)
  }
  return (
    <input
      ref={field}
      className="ws-rename"
      aria-label="Page name"
      dir="auto"
      // biome-ignore lint/a11y/noAutofocus: it opens because the person asked to rename, and is where they type
      autoFocus
      value={text}
      maxLength={200}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => end(false, true)}
      onKeyDown={(e) => {
        if (composing(e)) return
        if (e.key === 'Enter') {
          e.preventDefault()
          end(true, true)
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          e.nativeEvent.stopImmediatePropagation()
          end(true, false)
        }
      }}
    />
  )
}

// ══ The menu ══

/** What the menu is given. */
export interface MenuProps {
  /** What is open: a workspace, or what a page has of the same. */
  w: Pick<Workspace, 'title' | 'face' | 'pinned' | 'harness' | 'via' | 'status' | 'folderPath'> & {
    machine: { name: string | null }
    archivedAt?: number | null
  }
  /** Its address, which Copy link copies. */
  path: string
  allowed: Allowed
  open: boolean
  onOpen: (open: boolean) => void
  onRenameAsked?: () => void
  onArchive?: () => void
  /** Brings an archived workspace back among the person's workspaces. */
  onUnarchive?: () => void
  /** Asks whether to delete it. Given for a page that an agent made from its own app, and for no workspace. */
  onDelete?: () => void
  onPin: () => void
  /** The page the workspace shows, by its id, which a screen is locked to. */
  faceId: string | null
  /** This display, where it is registered, and the page it is locked to. */
  display: { id: string; lockedTo: { id: string; slug: string } | null } | null
  system: string | null
  /** The conversation's id, where it is known here. */
  conversation: string | null
  /** What the bar says beside the name, its agent app, its machine and how long ago it changed: said at the menu's head where the bar has no room for it, as on a phone. */
  about?: readonly (string | null | undefined)[]
}

/** What is in view in the bar already, which the menu does not repeat. */
type InView = { title?: boolean; buttons?: boolean }

/** The three dots at the bar's end, and the menu that hangs from them. */
export function MoreButton({ menu, inView }: { menu: MenuProps; inView?: InView }) {
  return (
    <span className="ws-more">
      <button
        type="button"
        className="nav-action"
        title="More"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={() => menu.onOpen(!menu.open)}
      >
        {I.more()}
      </button>
      <SeatMenu {...menu} inView={inView} />
    </span>
  )
}

/** The menu at the bar's end: all pages, show on a screen, continue in a terminal, pin and archive, and what the bar has no room for on a phone. There is no Stop in it. */
export function SeatMenu(m: MenuProps & { inView?: InView }) {
  const box = useRef<HTMLDivElement>(null)
  const aboutId = useId()
  const [sub, setSub] = useState<'show' | 'terminal' | null>(null)
  const fullscreen = useFullscreen()
  const takesLock = useBackendTakes(TAKES.displayLock)
  const takesScreenList = useBackendTakes(TAKES.screens)
  const takesShowOn = useBackendTakes(TAKES.showOn)
  const takesPins = useBackendTakes(TAKES.pins)
  const takesScreens = takesScreenList && takesShowOn
  const screens = useKept(api.displays.screens, m.open && m.allowed.send && takesScreens ? { key: displayKey() } : 'skip', true) as Screen[] | undefined
  const showOn = useMutation(api.displays.showOn)
  const lock = useLock(m.display)
  const { onOpen, open } = m
  const shut = useMenu(box, open, () => onOpen(false))
  useEffect(() => {
    if (!open) setSub(null)
  }, [open])
  // It opens the way the seat's look lays it, or the other way where the window has room for it
  // only there (`menuFit`), and is laid again as what is in it changes, or the window its size
  // biome-ignore lint/correctness/useExhaustiveDependencies: laid again as what is in it changes
  useLayoutEffect(() => {
    if (!open) return
    const lay = () => {
      const b = box.current
      const from = b?.offsetParent ?? b?.parentElement
      if (!b || !from) return
      Object.assign(b.style, { top: '', bottom: '', maxHeight: '', overflowY: '', translate: '' })
      b.removeAttribute('data-scrolls')
      if (!b.offsetWidth) return
      // Measured by its own size, which the way it pops in does not change
      const r = b.getBoundingClientRect()
      const left = (r.left + r.right - b.offsetWidth) / 2
      const fit = menuFit({ top: r.top, left, width: b.offsetWidth, height: b.offsetHeight }, from.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      })
      if (fit.flip === 'down') Object.assign(b.style, { top: `calc(100% + ${MENU_GAP}px)`, bottom: 'auto' })
      if (fit.flip === 'up') Object.assign(b.style, { top: 'auto', bottom: `calc(100% + ${MENU_GAP}px)` })
      // One that scrolls holds its list of screens within it, which beside it would be cut off
      if (fit.most !== null) {
        Object.assign(b.style, { maxHeight: `${fit.most}px`, overflowY: 'auto' })
        b.setAttribute('data-scrolls', '')
      }
      if (fit.dx) b.style.translate = `${fit.dx}px 0`
      // The list of screens beside it grows up from its foot: where that would take it past the
      // window's top, it hangs down from the menu's top instead, and scrolls where it is longer
      const list = b.querySelector<HTMLElement>('.ws-sub-screens')
      if (!list || getComputedStyle(list).position !== 'absolute') return
      Object.assign(list.style, { top: '', bottom: '', maxHeight: '', overflowY: '' })
      if (list.getBoundingClientRect().top >= MENU_GAP) return
      Object.assign(list.style, { top: '0', bottom: 'auto' })
      const at = list.getBoundingClientRect()
      if (at.bottom > window.innerHeight - MENU_GAP) Object.assign(list.style, { maxHeight: `${window.innerHeight - MENU_GAP - at.top}px`, overflowY: 'auto' })
    }
    lay()
    window.addEventListener('resize', lay)
    return () => window.removeEventListener('resize', lay)
  }, [open, sub, screens])
  if (!m.open) return null
  const others = (screens ?? []).filter((d) => d.paired && !d.here)
  const groups = menuFor(
    m.w,
    m.allowed,
    {
      fullscreen: fullscreenAvailable(),
      lock: takesLock && m.display !== null,
      screens: m.allowed.send && takesScreens ? Math.max(others.length, screens === undefined ? 1 : 0) : 0,
      pin: takesPins || m.onDelete !== undefined,
      page: m.onDelete !== undefined,
    },
    m.inView,
  )
  const command = resumeCommand(m.w.harness, m.w.via, m.conversation, m.w.folderPath, m.system)
  const app = appName(m.w.harness)
  const lockedHere = m.display?.lockedTo !== null && m.display?.lockedTo !== undefined && m.display.lockedTo.slug === m.w.face?.slug
  const done = shut
  const item = (it: MenuItem): ReactNode => {
    switch (it) {
      case 'all':
        return (
          <Row
            key={it}
            icon={I.grid()}
            keys={FIND_KEY.startsWith('⌘') ? ['⌘', 'K'] : ['Ctrl', 'K']}
            onClick={() => {
              done()
              openSearch()
            }}
          >
            {FIND_PAGE}
          </Row>
        )
      case 'show':
        return (
          <div key={it}>
            <Row icon={I.screen()} on={sub === 'show'} more onClick={() => setSub(sub === 'show' ? null : 'show')}>
              Show on a screen
            </Row>
            {/* Beside the menu where there is room, and under its row on a phone and in a menu that scrolls (workspace.css) */}
            {sub === 'show' && (
              <div className="ws-sub-screens">
                <span className="ws-eyebrow">Show it on</span>
                {screens === undefined && <p className="ws-term-note">Looking for your screens…</p>}
                {screens !== undefined && others.length === 0 && <p className="ws-term-note">You have no other screen. Add one under Displays.</p>}
                {others.map((d) => {
                  const wakes = awake(d, serverNow())
                  const shows = d.shows ?? d.asked
                  const here = shows?.slug === m.w.face?.slug
                  // One locked to this page shows it, and is refused no asking for it
                  const barred = d.lockedTo && d.lockedTo.slug !== m.w.face?.slug ? d.lockedTo : null
                  return (
                    <button
                      key={d.id}
                      type="button"
                      role="menuitem"
                      className="ws-scr"
                      disabled={barred !== null}
                      onClick={() => {
                        done()
                        if (!m.w.face) return
                        void orWaits(showOn({ displayId: d.id as Id<'displays'>, slug: m.w.face.slug })).then(
                          () =>
                            say(
                              wakes
                                ? `“${theirs(m.w.title)}” is on ${theirs(d.name)}.`
                                : `“${theirs(m.w.title)}” shows on ${theirs(d.name)} the next time it wakes.`,
                            ),
                          (err) =>
                            say(
                              refusal(err).code === 'conflict'
                                ? `${theirs(d.name)} is locked to another page. Unlock it under Displays.`
                                : refusal(err).message,
                              'error',
                            ),
                        )
                      }}
                    >
                      {/* A picture of what the line under the name says */}
                      <span className="ws-scr-mini" aria-hidden="true" data-kind={d.kind ?? 'computer'} data-awake={wakes || undefined}>
                        {shows && (
                          <span className="ws-scr-shows" dir="auto">
                            {shows.title}
                          </span>
                        )}
                      </span>
                      <span>
                        <b className="ws-scr-name" dir="auto">
                          {d.name}
                        </b>
                        <small>
                          {here
                            ? 'Showing it now'
                            : barred
                              ? `Locked to “${theirs(barred.title)}”. Unlock it under Displays.`
                              : !wakes
                                ? 'It shows the next time it wakes'
                                : d.shows
                                  ? `Showing “${theirs(d.shows.title)}”`
                                  : d.asked
                                    ? `Shows “${theirs(d.asked.title)}” when it opens It`
                                    : 'Showing nothing'}
                        </small>
                      </span>
                      {here ? null : barred ? <RowSaid>locked</RowSaid> : wakes ? null : <RowSaid>asleep</RowSaid>}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )
      case 'fullscreen':
        return (
          <Row
            key={it}
            icon={fullscreen ? I.leave() : I.full()}
            keys={['F']}
            onClick={() => {
              done()
              if (fullscreen) leaveFullscreen().catch(() => say('This browser did not leave fullscreen.', 'error'))
              else enterFullscreen().catch(() => say('This browser did not go fullscreen.', 'error'))
            }}
          >
            {fullscreen ? 'Leave fullscreen' : 'Fullscreen'}
          </Row>
        )
      case 'link':
        return (
          <Row key={it} icon={I.link()} onClick={() => void copyLink(m.path).then(done)}>
            Copy link
          </Row>
        )
      case 'terminal':
        return (
          <div key={it}>
            <Row icon={I.term()} on={sub === 'terminal'} more onClick={() => setSub(sub === 'terminal' ? null : 'terminal')}>
              Continue in a terminal
            </Row>
            {sub === 'terminal' && (
              <div className="ws-term-box">
                {command ? (
                  <>
                    <div className="ws-term">
                      <span>{m.system === 'win32' ? '>' : '$'}</span> {shortened(command)}
                    </div>
                    <button type="button" role="menuitem" className="ws-mi ws-mi--boxed" onClick={() => void copyAndSay(command, 'Command copied').then(done)}>
                      {I.copy(13)}
                      <span>Copy the command</span>
                    </button>
                    <p className="ws-term-note">
                      Run it in a terminal on <bdi>{m.w.machine.name ?? 'its machine'}</bdi>. The conversation goes on there, and this workspace keeps showing
                      what it says.
                    </p>
                  </>
                ) : (
                  <p className="ws-term-note">
                    {m.w.via === 't3'
                      ? `A T3 Code thread holds this conversation. Open the thread in T3 Code on ${theirs(m.w.machine.name ?? 'its machine')} to go on with it there.`
                      : `${app} has not begun its conversation yet, so there is nothing to continue. Once it has, its command is here.`}
                  </p>
                )}
              </div>
            )}
          </div>
        )
      case 'lock':
        return (
          <Row
            key={it}
            icon={I.lock()}
            onClick={() => {
              done()
              const display = m.display
              if (!display || !m.faceId) return
              void orWaits(lock(display.lockedTo?.id ?? null, lockedHere ? null : m.faceId)).then(
                (r) => r?.revoked === false && say(NOT_YET_REVOKED, 'error'),
                (err) => say(refusal(err).message, 'error'),
              )
            }}
          >
            {lockedHere ? 'Unlock this display' : 'Lock this display to this page'}
          </Row>
        )
      case 'rename':
        return (
          <Row
            key={it}
            icon={I.pencil()}
            onClick={() => {
              done()
              m.onRenameAsked?.()
            }}
          >
            Rename
          </Row>
        )
      case 'pin':
        return (
          <Row
            key={it}
            icon={I.pin()}
            onClick={() => {
              done()
              m.onPin()
            }}
          >
            {m.w.pinned ? 'Unpin' : 'Pin'}
          </Row>
        )
      case 'unarchive':
        return (
          <Row
            key={it}
            icon={I.archive()}
            onClick={() => {
              done()
              m.onUnarchive?.()
            }}
          >
            Bring back
          </Row>
        )
      case 'delete':
        return (
          <Row
            key={it}
            icon={<IconBin />}
            danger
            onClick={() => {
              done()
              m.onDelete?.()
            }}
          >
            Delete
          </Row>
        )
      case 'archive':
        return (
          <Row
            key={it}
            icon={I.archive()}
            onClick={() => {
              done()
              m.onArchive?.()
            }}
          >
            Archive
          </Row>
        )
    }
  }
  // Drawn where the bar has no room for it (workspace.css)
  const about = (m.about ?? []).filter(Boolean).join(' · ')
  return (
    <div className="ws-menu" role="menu" aria-label="More" aria-describedby={about ? aboutId : undefined} ref={box}>
      {about && (
        <p id={aboutId} className="ws-menu-about">
          {about}
        </p>
      )}
      {groups.map((g, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: at most two groups, in a fixed order
        <div key={i}>
          {i > 0 && <div className="ws-msep" />}
          {g.map(item)}
        </div>
      ))}
    </div>
  )
}

/** How far a menu is laid from what it hangs from, and from the window's edges. */
const MENU_GAP = 8

/**
 * Where a menu that hangs from a seat goes, given where its look laid it, what it hangs from and
 * the window: the other way up where it does not fit the way it was laid and there is more room
 * the other way, as over a seat that a page placed at its top; no taller than the room on its
 * side, scrolling where it is longer; and moved from side to side to be within the window.
 */
export function menuFit(
  menu: { top: number; left: number; width: number; height: number },
  from: { top: number; bottom: number },
  view: { width: number; height: number },
): { flip: 'up' | 'down' | null; most: number | null; dx: number } {
  const up = menu.top < from.top
  const above = from.top - 2 * MENU_GAP
  const below = view.height - from.bottom - 2 * MENU_GAP
  const [here, there] = up ? [above, below] : [below, above]
  const flip = menu.height > here && there > here
  const room = flip ? there : here
  const right = menu.left + menu.width
  return {
    flip: flip ? (up ? 'down' : 'up') : null,
    most: menu.height > room ? Math.max(room, 120) : null,
    dx: menu.left < MENU_GAP ? MENU_GAP - menu.left : right > view.width - MENU_GAP ? view.width - MENU_GAP - right : 0,
  }
}

/** One of the person's screens, as the menu shows it. */
interface Screen {
  id: string
  name: string
  here: boolean
  kind: 'phone' | 'tablet' | 'tv' | 'computer' | null
  paired: boolean
  awakeUntil: number | null
  shows: { slug: string; title: string } | null
  /** What it was asked to show and has not said it shows yet. */
  asked: { slug: string; title: string } | null
  lockedTo: { slug: string; title: string } | null
}

function Row({
  icon,
  keys,
  more,
  on,
  danger,
  onClick,
  children,
}: {
  icon: ReactNode
  keys?: string[]
  more?: boolean
  on?: boolean
  /** Whether what it does cannot be undone, which it says in red. */
  danger?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={`ws-mi${on ? ' is-on' : ''}`}
      data-danger={danger ? '' : undefined}
      onClick={onClick}
      aria-expanded={more ? Boolean(on) : undefined}
    >
      {icon}
      <span>{children}</span>
      <span className="ws-mi-k">
        {keys?.map((k) => (
          <span key={k} className="kbd">
            {k}
          </span>
        ))}
        {more && I.right()}
      </span>
    </button>
  )
}

/** The clock of a run, as the seat says it. */
export const seatClock = (since: number | null, now: number): string | null => (since === null ? null : clockOf(now - since))
