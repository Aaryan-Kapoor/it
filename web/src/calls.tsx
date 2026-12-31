// The calls in the pill. An agent that needs the person calls for them with `it attention`, for
// its page. The pill counts the calls that are open, at its end, and pressing the count grows the
// pill into a window that goes through them one after another: a thin head of the site's own
// with the page's name, which opens the page, the place in the queue, and Later, and under it
// the call's small page in its frame, exactly as its agent wrote it and on its own ground.
//
// The window keeps one height while it is open, that of its tallest call, so that its head never
// moves under the pointer. To know the tallest it frames the first few calls of the queue at
// once, each in the one frame the person then sees it in: a call is shown once, and one that is
// not in view takes no press and answers nothing. The window only ever grows.
//
// The pill grows into the window, and the window grows again as it learns how tall its tallest
// call is. An answer says Sent for most of a second and brings the next call, and the keys stay in
// the window as it does; one sent while It cannot be reached says so until It is. Later puts a call at the back of the queue, in this browser alone.
// Put away ends a call unanswered, for every browser, and its agent is told: it says so as Sent does.
// One that ended elsewhere with words of the person's in it stays long enough to say so, with those words to copy.
// Nothing behind the window is dimmed, and Escape closes it with every call still counted.
import { TAKES } from '@it/protocol'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { copy, IconX } from './brand'
import {
  ANSWER_SENDING,
  beingEnded,
  CALL_OVER,
  CALL_WAITS,
  CallFrame,
  endedElsewhere,
  hold,
  NOT_SENT,
  onItsWay,
  PUT_AWAY_SAYS,
  PUT_AWAY_TITLE,
  PUT_AWAY_WAITS,
  sayOver,
  sayOverIfTyped,
  useEndedHere,
  useGiven,
  usePutAway,
  useStill,
  wentFromUnder,
} from './call'
import {
  framedOf,
  hrefOf,
  keepLater,
  LATER_KEPT,
  laterKept,
  needSaid,
  nextUp,
  type OpenCall,
  othersNeed,
  putOff,
  queued,
  roomFor,
  SENTENCE_ROOM,
  stepped,
  tallestOf,
} from './calls-data'
import { Glyph } from './glyphs'
import { composing, DIALOG_OR_MENU, openInSight, stillTyping } from './keys'
import { api, navigate, useBackendTakes, whenLetGo } from './lib'
import { type Look, lookOf, morph } from './morph'
import { COPY_TYPED, useHeld, useTimeToGo } from './notifications'
import { Quietly, useKept } from './quietly'
import { useSession } from './session'
import { theirs } from './theirs'
import { used } from './used'

/** How long the head says Sent before the next call takes the place of the one that was answered. */
export const SENT_MS = 800
/** And how long it says that an answer was not sent, which takes longer to read. */
export const OVER_MS = 5000
/** And that a small page has an error in it, or asks to open something, as long as a notice of it would be there: on a phone the head has no room for the way to the other calls beside it. */
export const FAULT_MS = 7000

/** The calls that are open, the one that has waited longest first, for the owner's own browser. Nothing until they are known, or where they are not this browser's to know. */
export function useOpenCalls(on = true): OpenCall[] | undefined {
  const takes = useBackendTakes(TAKES.attention)
  return useKept(api.attention.open, on && takes ? {} : 'skip', true) as OpenCall[] | undefined
}

// ── What was put off with Later, which is this browser's alone ──────────────────────────────────

let later: string[] | null = null
const laterHearers = new Set<() => void>()
const laterNow = (): string[] => {
  later ??= laterKept()
  return later
}
function setLater(next: string[]): void {
  later = next
  keepLater(next)
  for (const fn of laterHearers) fn()
}
// What was put off is the person's own: it goes when this browser lets go of what it keeps for them
whenLetGo(() => setLater([]))
const hearLater = (fn: () => void) => {
  // Another tab of this browser put one off
  const stored = (e: StorageEvent) => {
    if (e.key !== null && e.key !== LATER_KEPT) return
    later = null
    fn()
  }
  laterHearers.add(fn)
  window.addEventListener('storage', stored)
  return () => {
    laterHearers.delete(fn)
    window.removeEventListener('storage', stored)
  }
}
/** The calls put off in this browser, and what puts one more off. */
export function useLater(): [string[], (id: string, open: readonly OpenCall[]) => void] {
  const kept = useSyncExternalStore(hearLater, laterNow)
  const put = useCallback((id: string, open: readonly OpenCall[]) => setLater(putOff(laterNow(), id, open)), [])
  return [kept, put]
}

/** The queue of the calls that are open: the one that has waited longest first, and the ones put off last. `known` is whether It has said which are open, or cannot. */
export function useQueue(on = true): { queue: OpenCall[]; known: boolean; later: string[]; putOff: (id: string) => void } {
  const open = useOpenCalls(on)
  const takes = useBackendTakes(TAKES.attention)
  const [kept, put] = useLater()
  const queue = useMemo(() => queued(open ?? [], kept), [open, kept])
  const off = useCallback((id: string) => put(id, open ?? []), [put, open])
  // One the person typed in, and left for another or closed the window on, may end from elsewhere: it is
  // said over the screen. The window says it itself of the one in view, and has said it before this is asked
  const had = useRef(open)
  useEffect(() => {
    if (!open) return
    for (const c of had.current ?? []) if (!open.some((o) => o.id === c.id)) sayOverIfTyped(c.id)
    had.current = open
  }, [open])
  return { queue, known: open !== undefined || !takes, later: kept, putOff: off }
}

// ── The count ───────────────────────────────────────────────────────────────────────────────────

/** The count at the pill's end: how many pages need the person, which opens the window. `onKeyDown` hears a key pressed on it. */
export function CallCount({
  n,
  onOpen,
  onKeyDown,
  ref,
}: {
  n: number
  onOpen: () => void
  onKeyDown?: (e: React.KeyboardEvent<HTMLButtonElement>) => void
  ref?: React.Ref<HTMLButtonElement>
}) {
  return (
    <button ref={ref} type="button" className="pl-n pl-need" aria-expanded={false} aria-label={needSaid(n)} onClick={onOpen} onKeyDown={onKeyDown}>
      <i aria-hidden="true" />
      <b>
        {n}
        <span>{needSaid(n).slice(String(n).length)}</span>
      </b>
    </button>
  )
}

/** That the small page in view asks to open something, with Open: there for as long as a notice of it would be, and held as one is while the pointer or the keys are on it. */
function AsksToOpen({ words, onOpen, onGone }: { words: string; onOpen: () => void; onGone: () => void }) {
  const { held, on } = useHeld()
  useTimeToGo(FAULT_MS, held, onGone)
  return (
    <>
      <span className="cw-wait" role="alert" title={words} {...on}>
        {words}
      </span>
      <button type="button" className="cw-later cw-again" onClick={onOpen} {...on}>
        Open
      </button>
    </>
  )
}

/**
 * That a call in view ended from elsewhere before the person's answer to it was taken: there for as
 * long as it takes to read, with what they had typed in it to copy where they had typed anything, and
 * held then as a notice is. That it was copied is said on the button, since a notice waits behind the window.
 */
function CallOver({ typed, may, onGone }: { typed: string; may: boolean; onGone: () => void }) {
  const { held, on } = useHeld()
  const [copied, setCopied] = useState<boolean | null>(null)
  useTimeToGo(typed ? FAULT_MS : OVER_MS, held, onGone)
  // Copied, there is nothing left to stay for, wherever the pointer and the keys are
  useEffect(() => {
    if (!copied) return
    const then = setTimeout(onGone, SENT_MS)
    return () => clearTimeout(then)
  }, [copied, onGone])
  return (
    <>
      <span className="cw-wait" data-tone="bad" data-over={typed ? '' : undefined} title={CALL_OVER} {...on}>
        {CALL_OVER}
      </span>
      {typed && (
        <button type="button" className="cw-later cw-again" onClick={() => may && !copied && void copy(typed).then(setCopied)} {...on}>
          <span role="status">{copied === null ? COPY_TYPED : copied ? 'Copied' : 'Copy failed'}</span>
        </button>
      )}
    </>
  )
}

// ── The window ──────────────────────────────────────────────────────────────────────────────────

/** The height of the browser's window, kept as it changes. */
function useViewHeight(): number {
  return useSyncExternalStore(
    (fn) => {
      window.addEventListener('resize', fn)
      return () => window.removeEventListener('resize', fn)
    },
    () => window.innerHeight,
  )
}

const typingIn = (el: Element | null): boolean => el?.closest('input, textarea, select, [contenteditable="true"]') != null

/**
 * The window the pill grows into: the calls of `queue`, one after another. `onLater` puts a call
 * off, and `onClose` closes the window, saying whether the keys are to go back to the pill.
 */
export function CallWindow({
  queue,
  later,
  onLater,
  onClose,
}: {
  queue: OpenCall[]
  later: string[]
  onLater: (id: string) => void
  onClose: (keys: boolean) => void
}) {
  const [at, setAt] = useState<string>(() => queue[0]?.id ?? '')
  /** The call that was answered or put away here, kept in view while the head says so, though it is open no more. */
  const [sent, setSent] = useState<OpenCall | null>(null)
  /** Whether that was its being put away, and not its answer. */
  const [sentAway, setSentAway] = useState(false)
  /** Or its having ended from elsewhere before the person's answer to it was taken. */
  const [notSent, setNotSent] = useState(false)
  /** And what they had typed in it. */
  const [overTyped, setOverTyped] = useState('')
  const [heights, setHeights] = useState<Record<string, number>>({})
  const tell = useCallback((id: string, tall: number) => setHeights((was) => (was[id] === tall ? was : { ...was, [id]: tall })), [])
  /** How tall what is said in the place of each small page that has not come is, which the window has room for until it does, and no longer. */
  const [words, setWords] = useState<Record<string, number>>({})
  const tellWord = useCallback((id: string, tall: number) => setWords((was) => ((was[id] ?? 0) === tall ? was : { ...was, [id]: tall })), [])
  /** Whether the small page of each has come and is there to be seen. */
  const [there, setThere] = useState<Record<string, boolean>>({})
  const tellShown = useCallback((id: string, shown: boolean) => setThere((was) => ((was[id] ?? false) === shown ? was : { ...was, [id]: shown })), [])
  const viewHeight = useViewHeight()
  const box = useRef<HTMLElement>(null)
  const sentence = useRef<HTMLDivElement>(null)

  const inQueue = queue.find((c) => c.id === at) ?? null
  // What was in view last is drawn until the next has taken its place, so that nothing is empty in between
  const last = useRef<OpenCall | null>(null)
  // One that is open no more stays where the person is at its small page, or ended it here and It has
  // yet to say what became of that: the head says so first
  const gone = !inQueue && last.current?.id === at ? last.current : null
  const under = gone !== null && !sent && wentFromUnder(gone.id)
  const kept = gone && (under || beingEnded(gone.id)) ? gone : null
  const view = sent?.id === at ? sent : (inQueue ?? kept)
  if (view) last.current = view
  const shown = view ?? last.current
  /** What became of the person's answer to the call in view, which the head says. */
  const mine = useGiven(shown?.id ?? '')
  /** Why a call could not be put away, said while it is in view, in the head: the site's own words over the screen wait behind the window. */
  const [refused, setRefused] = useState<{ of: string; why: string } | null>(null)
  const away = usePutAway(shown ?? { id: '', sentence: '', at: 0, framed: false }, (of, why) => setRefused({ of, why }))
  // The call that was answered or put away is the one in view, and not one the person has gone on to since
  const answered = sent !== null && sent.id === shown?.id
  const inViewNow = useRef(at)
  inViewNow.current = at
  /** Has the head say what became of a call, where it is still the one in view: any other has just left the queue. */
  const over = (c: OpenCall, putAway: boolean) => {
    if (inViewNow.current !== c.id) return
    setSentAway(putAway)
    setSent(c)
  }

  const now = useRef({ queue, later, onClose, onLater, at })
  now.current = { queue, later, onClose, onLater, at }
  const close = useCallback((keys?: boolean) => now.current.onClose(keys ?? box.current?.contains(document.activeElement) ?? false), [])

  // The keys go into the window as it opens
  useLayoutEffect(() => box.current?.focus({ preventScroll: true }), [])

  const held = useRef(0)
  held.current = tallestOf(Object.values(heights), held.current)
  const room = roomFor(Math.max(held.current, words[shown?.id ?? ''] ?? 0), viewHeight)

  // The pill grows with the window, from how it looked as it is drawn anew
  const roomWas = useRef(room)
  const looked = useRef<Look | null>(null)
  if (roomWas.current === room) looked.current = null
  else if (!looked.current) {
    const el = box.current?.closest('.pl')
    if (el) looked.current = lookOf(el)
  }
  useLayoutEffect(() => {
    if (roomWas.current === room) return
    roomWas.current = room
    const el = box.current?.closest<HTMLElement>('.pl')
    if (el && looked.current) morph(el, looked.current)
    looked.current = null
  }, [room])

  // A call that has only just come into view, and a window that has just moved or grown, takes no
  // press. A height a small page says is applied and covered in one step, so that no frame is drawn
  // in which the window has grown and has no cover yet: one aimed at what was there a moment before lands nowhere, on the small page or on
  // anything of the site's own in the window
  // So does one whose small page comes only now, in the room that its word had
  const fresh = !useStill(box, `${at} ${room} ${at !== null && there[at] === true}`)

  // The call in view ended from elsewhere, its agent having taken it back or another browser having
  // answered it: the next takes its place, at the same height, or the window closes. Where the person
  // was at its small page, or had typed in it, the head says first that their answer was not sent
  const wasOver = useCallback((c: OpenCall) => {
    // The person has gone on to another: it is said over the screen, once the window is closed
    if (now.current.at !== c.id) return sayOver(c.id)
    setOverTyped(endedElsewhere(c.id))
    setNotSent(true)
    setSent(c)
  }, [])
  useEffect(() => {
    if (under && kept) return wasOver(kept)
    if (sent || view) return
    // It has the call's being put away, and the queue is without the call before the press on Put away hears of it
    if (last.current && away.away) {
      setSentAway(true)
      return setSent(last.current)
    }
    const next = last.current && nextUp(queue, later, last.current)
    if (next) setAt(next.id)
    else close()
  }, [sent, view, under, kept, away.away, wasOver, queue, later, close])

  /** Goes on from the call that was answered, put away or over, to the next. */
  const goOn = useCallback(() => {
    if (!sent) return
    const next = nextUp(now.current.queue, now.current.later, sent)
    // What is typed in its small page is none of the next one's
    if (notSent) stillTyping()
    setSent(null)
    setSentAway(false)
    setNotSent(false)
    // The person has gone on to another meanwhile, and stays there
    if (now.current.at !== sent.id) return
    if (next) setAt(next.id)
    else close()
  }, [sent, notSent, close])
  // Answered: the head says so for most of a second, and then the next call takes its place. That an
  // answer was not sent is there for as long as it takes to read (CallOver)
  useEffect(() => {
    if (!sent || notSent) return
    const then = setTimeout(goOn, SENT_MS)
    return () => clearTimeout(then)
  }, [sent, notSent, goOn])

  // An answer that is taken from its being sent again, or once the window was opened again on its call
  useEffect(() => {
    if (mine?.is !== 'sent' || !inQueue || sent) return
    setSentAway(false)
    setSent(inQueue)
  }, [mine, inQueue, sent])

  const step = useCallback(
    (by: 1 | -1) => {
      const to = stepped(now.current.queue, at, by)
      if (to) setAt(to.id)
    },
    [at],
  )
  const putOffNow = () => {
    if (!inQueue || answered) return
    used('call_later')
    const next = nextUp(queue, later, inQueue)
    onLater(at)
    if (next) setAt(next.id)
    else close()
  }
  /** And that the small page of a call has an error in it, for the same reason, as it first has and each time it comes into view. */
  const [fault, setFault] = useState<{ of: string; words: string } | null>(null)
  useEffect(() => {
    if (!fault) return
    const over = setTimeout(() => setFault(null), FAULT_MS)
    return () => clearTimeout(over)
  }, [fault])
  /** And that the small page of a call asks to open something the person is to be asked about, `n` telling one asking from the next. */
  const [toOpen, setToOpen] = useState<{ of: string; n: number; words: string; open: () => void } | null>(null)
  // Put away, for good: once It has it, the head says so as it says Sent, and the next call comes.
  // While It cannot be reached the call stays in view and says that it waits for It
  const putAwayNow = () => {
    const c = inQueue
    if (!c || answered) return
    setRefused(null)
    void away.putAway().then((gone) => gone && over(c, true))
  }

  // Escape closes the window, from wherever the keys are but a field or a menu of something else.
  // The arrows go from one call to the next while the keys are in the window, or nowhere
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || composing(e)) return
      const el = document.activeElement
      const inside = box.current?.contains(el) ?? false
      if (e.key === 'Escape') {
        if (openInSight(DIALOG_OR_MENU) || (!inside && typingIn(el))) return
        e.preventDefault()
        close(true)
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (!inside && el !== document.body && el !== null) return
        e.preventDefault()
        step(e.key === 'ArrowRight' ? 1 : -1)
      }
    }
    // Before anything under the bar hears the key, so that Escape closes the window and nothing else
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [close, step])

  // The small pages that are framed: the one in view and the first of the queue, each once, in the order they were first framed
  const framedBefore = useRef<string[]>([])
  const keep = (sent ?? kept)?.id ?? null
  const framed = useMemo(() => framedOf(queue, at, framedBefore.current, keep), [queue, at, keep])
  framedBefore.current = framed

  // A call that is its sentence alone is as tall as its words
  const plain = shown && !shown.framed ? shown.id : null
  useLayoutEffect(() => {
    if (!plain) return
    tell(plain, sentence.current?.offsetHeight || SENTENCE_ROOM)
  }, [plain, tell])

  // The keys stay in the window as one call takes another's place: where they were in a small page
  // that is now out of sight or gone, or nowhere, they go to the window
  const inView = shown?.id
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at each time another call is in view, or one is answered
  useLayoutEffect(() => {
    const el = document.activeElement
    const lost = !el || el === document.body || (box.current?.contains(el) && el.closest('.cw-page') !== null && el.closest('.cw-page[data-in]') === null)
    if (lost) box.current?.focus({ preventScroll: true })
  }, [inView, sent])

  if (!shown) return null
  const place = queue.findIndex((c) => c.id === shown.id)
  const open = (c: OpenCall) => navigate(hrefOf(c))
  // What the person has just pressed in the small page asks this, and it is there for a moment: what else the head says of the call comes back after it
  const asks = !answered && toOpen?.of === shown.id ? toOpen : null
  const says = !answered && !asks
  return (
    <section ref={box} className="cw" tabIndex={-1} aria-label="Needs you" data-sent={answered || undefined} data-fresh={fresh || undefined}>
      {/* The site's own cover while the window settles, over its head and its small page alike, which takes the press and leaves the keyboard where it was */}
      {fresh && <div className="cw-shield" aria-hidden="true" onPointerDown={hold} onMouseDown={hold} />}
      <header className="cw-head">
        <button type="button" className="cw-name" title={shown.name} onClick={() => open(shown)}>
          <span dir="auto">{shown.name}</span>
        </button>
        {answered && notSent && <CallOver key={shown.id} typed={overTyped} may={!fresh} onGone={goOn} />}
        {answered && !notSent && (
          <span className="cw-sent">
            <Glyph name="check" size={13} />
            {sentAway ? 'Put away' : 'Sent'}
          </span>
        )}
        {asks && (
          <AsksToOpen
            key={asks.n}
            words={asks.words}
            onOpen={() => {
              if (fresh) return
              setToOpen(null)
              // The keys stay in the window as Open goes from under them
              box.current?.focus({ preventScroll: true })
              asks.open()
            }}
            onGone={() => setToOpen(null)}
          />
        )}
        {says && onItsWay(mine) && (
          <span className="cw-wait" data-short={mine?.is === 'sending' || undefined}>
            {mine?.is === 'waiting' ? CALL_WAITS : ANSWER_SENDING}
          </span>
        )}
        {says && away.waiting && <span className="cw-wait">{PUT_AWAY_WAITS}</span>}
        {says && refused?.of === shown.id && (
          <span className="cw-wait" data-tone="bad" role="alert" title={refused.why}>
            {refused.why}
          </span>
        )}
        {says && mine?.is === 'refused' && (
          <span className="cw-wait" data-tone="bad" role="alert" title={`${NOT_SENT} ${mine.why}`}>
            {`${NOT_SENT} ${mine.why}`}
          </span>
        )}
        {/* What came of something the person did is said before it */}
        {says && !mine && !away.away && refused?.of !== shown.id && fault?.of === shown.id && (
          <span className="cw-wait" data-tone="bad" data-long="" role="alert" title={fault.words}>
            {fault.words}
          </span>
        )}
        {says && mine?.is === 'refused' && mine.again && (
          <button type="button" className="cw-later cw-again" onClick={() => !fresh && mine.again?.()}>
            Send again
          </button>
        )}
        <span className="cw-gap" />
        {!answered && queue.length > 1 && place >= 0 && (
          <span className="cw-pager">
            <button type="button" title="The one before (←)" aria-label="The one before" aria-disabled={place === 0} onClick={() => step(-1)}>
              <Glyph name="before" size={18} />
            </button>
            <span className="cw-place">
              {place + 1} of {queue.length}
            </span>
            <button type="button" title="The next (→)" aria-label="The next" aria-disabled={place === queue.length - 1} onClick={() => step(1)}>
              <Glyph name="right" size={18} />
            </button>
          </span>
        )}
        {/* Later keeps it, behind the others and in this browser alone; Put away ends it, and its agent hears of it */}
        {!answered && !away.away && (
          <button type="button" className="cw-later" title="Show it after the others, in this browser. The page still needs you" onClick={putOffNow}>
            Later
          </button>
        )}
        {!answered && !onItsWay(mine) && !away.away && away.offered && (
          <button type="button" className="cw-later cw-away" title={PUT_AWAY_TITLE} aria-description={PUT_AWAY_SAYS} onClick={putAwayNow}>
            Put away
          </button>
        )}
        {/* On a screen that has no keys, where nothing else in the window closes it */}
        <button type="button" className="modal-close cw-close" title="Close (esc)" aria-label="Close" onClick={() => close(true)}>
          <IconX />
        </button>
      </header>
      <div className="cw-body" style={{ height: room }}>
        {framed.map((id) => {
          const c = keep === id ? (sent ?? kept) : queue.find((x) => x.id === id)
          if (!c) return null
          const inView = id === shown.id
          return (
            <div key={id} className="cw-page" data-in={inView || undefined} aria-hidden={!inView} inert={!inView}>
              <CallFrame
                call={c}
                title={c.sentence}
                room={room}
                quiet={!inView}
                onAnswered={() => over(c, false)}
                onOver={() => wasOver(c)}
                onFault={(words) => setFault({ of: id, words })}
                onAsksToOpen={(words, open) => setToOpen((was) => ({ of: id, n: (was?.n ?? 0) + 1, words, open }))}
                // An arrow or Escape pressed in the small page, which it left alone, does what it does in the window
                onKey={(key) => (key === 'Escape' ? close(true) : step(key === 'ArrowRight' ? 1 : -1))}
                onHeight={(tall) => tell(id, tall)}
                onShown={(shown) => tellShown(id, shown)}
                onWord={(tall) => tellWord(id, tall)}
              />
            </div>
          )
        })}
        {!shown.framed && (
          <div className="cw-plain" ref={sentence}>
            <p dir="auto">{shown.sentence}</p>
            <button type="button" className="cw-open" onClick={() => open(shown)}>
              Open the page
            </button>
          </div>
        )}
      </div>
      <span className="sr-only" role="status">
        {answered
          ? notSent
            ? CALL_OVER
            : sentAway
              ? 'Put away'
              : 'Sent'
          : away.waiting
            ? PUT_AWAY_WAITS
            : onItsWay(mine)
              ? mine?.is === 'waiting'
                ? CALL_WAITS
                : ANSWER_SENDING
              : `${needSaid(queue.length)}. ${place + 1} of ${queue.length}: ${theirs(shown.name)}. ${theirs(shown.sentence)}`}
      </span>
    </section>
  )
}

// ── On an opened page ───────────────────────────────────────────────────────────────────────────

/** How many other pages need the person, said, and the first of them, in the owner's own browser: `mine` picks the calls of what is open. Nothing where none does. */
export function useOthersNeed(mine: (c: OpenCall) => boolean): ReturnType<typeof othersNeed> {
  const { role } = useSession()
  const open = useOpenCalls(role === 'owner')
  const [later] = useLater()
  const ended = useEndedHere()
  return open
    ? othersNeed(
        open.filter((c) => !ended.has(c.id)),
        mine,
        later,
      )
    : null
}

/**
 * In the bar of an opened page or workspace: how many other pages need the person, which leads
 * to the first of them. `mine` picks the calls of the page that is open. On a phone it is the
 * dot and the number. Where It fails to say, it is left out, and the page stays.
 */
export const OthersNeed = (those: { mine: (c: OpenCall) => boolean }) => (
  <Quietly>
    <Others {...those} />
  </Quietly>
)

function Others({ mine }: { mine: (c: OpenCall) => boolean }) {
  const others = useOthersNeed(mine)
  if (!others) return null
  const [n, ...words] = others.said.split(' ')
  return (
    <button type="button" className="need-others" aria-label={others.said} onClick={() => navigate(hrefOf(others.first))}>
      <i aria-hidden="true" />
      <b>{n}</b>
      <span className="need-others-words">{words.join(' ')}</span>
      <Glyph name="right" size={13} className="need-others-go" />
    </button>
  )
}
