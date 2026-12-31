// A call: an agent calling for the person with `it attention`, as the site shows one.
//
// A call is one sentence, and may carry a small page of the agent's own. The small page is an
// agent's document, held to all a page is held to: it is shown from the pages' port, in a frame
// of its own with a ticket of its own, sandboxed, and it reaches the site only over the channel
// the site hands it. The site believes one thing it says: that it wants to send an action. The
// site sends that for it as the call's answer, which ends the call, and gives the frame the
// height the small page says it has, within bounds of the site's own. Where calls are shown one
// after another, it also takes from the small page that an arrow or Escape was pressed in it and
// left alone, while the keyboard is in its frame, and does with the key what it does with its
// own. A mail, phone or messages link in it, and an address its script asks for, is opened as one in
// a page is, and what its script failed with is said to the person. What the person typed in it is
// kept in this tab, for them to copy where the call goes with it. Nothing else is taken from it: it
// keeps nothing, opens no device and hosts no player.
//
// A call with no small page is its sentence alone, and ends once the person has had it in front of
// them, with its page open in a browser of their own that they are at (`useSeen`).
import {
  type AttentionCall,
  CALL_FRAME,
  CALL_KEYS,
  type CallKey,
  CHANNEL_VERSION,
  contentPort,
  jsonText,
  LIMITS,
  MESSAGE,
  PROTOCOL_VERSION,
  SANDBOX,
  type SiteToPage,
  START,
  TAKES,
} from '@it/protocol'
import { useConvex, useMutation } from 'convex/react'
import { type CSSProperties, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { Aloud } from './aloud'
import { handsOn } from './asked'
import { actedIn, attendance, frameSays } from './attended'
import { askTwice, unlessAnswered } from './backend'
import { stillTyping } from './keys'
import { ago, api, backendNow, displayKey, note, onClockLearned, refusal, useBackendTakes, useNow, whenLetGo } from './lib'
import {
  type AskToOpen,
  CARRIED_MOST,
  didNotLoad,
  faultOf,
  KEPT_MOST,
  NotShown,
  Opening,
  openAsked,
  READY_MS,
  SLOW_MS,
  typedWords,
  useTriedAgain,
  whenNothingCame,
  whyNotShown,
} from './mount'
import { say, sayWithWords } from './notifications'
import { onWay, useOnWay } from './onway'
import { thisSession } from './outbox'
import { onUsed, usedSince } from './presence'
import { coverWhereItWas } from './press'
import { onceDrawnFor } from './still'
import { theirs } from './theirs'

export type Call = AttentionCall

/** What became of a call's answer, as its small page is told. */
type Outcome = { ok: true; actionId: string } | { ok: false; error: string }
/** What a call's small page sends the site, as far as the site reads it before it is checked. */
type Asked = { type?: unknown; requestId?: unknown; envelope?: { clientActionId?: unknown; name?: unknown; payload?: unknown } }

/** What is said when the small page of a call sends its answer after the call was closed. */
export const CALL_CLOSED = 'That call is no longer open.'
/** What is said of an answer sent while It cannot be reached, which waits in this tab until It can be. */
export const CALL_WAITS = 'Can’t reach It. Sent when It is back. Keep this tab open'
/** What is said where a call ended from elsewhere before the person's own answer to it was taken: what the bar then says was sent is another's. */
export const CALL_OVER = 'Your answer was not sent: the call was answered, put away or taken back elsewhere first.'
/**
 * What the person typed in the small page of each call, by the call's id, as its document last said
 * it stands there (`it:carry`), in this tab alone: the last few calls only, and none of it once the
 * browser lets go of what it keeps for the person. It is never put into a small page.
 */
const typedIn = new Map<string, string>()
whenLetGo(() => typedIn.clear())
/**
 * The words typed in the small page of a call, one field to a paragraph, and nothing where there are
 * none. They are taken from what is kept, where the call goes from the screen with them in it, so that
 * they are offered to be copied once and no more.
 */
export function takeTypedInCall(id: string): string {
  const carry = typedIn.get(id)
  typedIn.delete(id)
  return carry === undefined ? '' : typedWords(carry).join('\n\n')
}
/** The calls the person answered or put away in this tab, each with whether It has taken that. */
const endedHere = onWay<boolean>()
/** Those calls, as whatever counts or shows calls goes by them: one of them needs the person no more, though it is open until It has taken what they did. */
export const useEndedHere = (): ReadonlyMap<string, boolean> => useOnWay(endedHere)
/** The calls put away in this tab, each with whether that waits for It. */
const awayHere = onWay<boolean>()
/** Whether what the person did to end a call here is on its way to It: what becomes of the call is said once that is known. */
export const beingEnded = (id: string): boolean => endedHere.get(id) === false
/**
 * Whether a call that is open no more has gone from under the person, who did not end it and has the
 * keyboard in its small page, or words of theirs in it, wherever the keyboard is. Asked as the view is
 * drawn anew, while its frame is still there.
 */
export const wentFromUnder = (id: string): boolean => !endedHere.has(id) && (document.activeElement?.closest('.call-frame') != null || typedIn.has(id))
/** The calls that ended from elsewhere before the person's own answer was taken, or with words of theirs in the small page: what is on its way to the agent since is another's answer. */
const overHere = onWay<true>()
export const useOverHere = (): ReadonlyMap<string, true> => useOnWay(overHere)
/**
 * What became of the answer the person gave a call: on its way, waiting for It, taken, or refused,
 * with why and, where the same answer can be sent again, what sends it. It is this tab's and not the
 * view's: an answer that was given does not go with the view it was given in, and whichever head
 * shows the call next says it.
 */
export type Given = { is: 'sending' | 'waiting' | 'sent' } | { is: 'refused'; why: string; again: (() => void) | null }
const given = new Map<string, Given>()
/** What draws each head that shows a call now, by the call's id. Where none does, what became of the answer is said over the screen. */
const heads = new Map<string, Set<() => void>>()
const became = (id: string, now: Given | null): void => {
  if (now) given.set(id, now)
  else given.delete(id)
  for (const drawn of heads.get(id) ?? []) drawn()
}
whenLetGo(() => given.clear())
/** What became of the person's answer to a call, for the head that shows it to say. */
export function useGiven(id: string): Given | undefined {
  const hear = useCallback(
    (drawn: () => void) => {
      const of = heads.get(id) ?? new Set()
      heads.set(id, of.add(drawn))
      return () => {
        of.delete(drawn)
        if (!of.size && heads.get(id) === of) heads.delete(id)
      }
    },
    [id],
  )
  return useSyncExternalStore(hear, () => given.get(id))
}
/** What is said of an answer on its way, and of one that was taken after the person went on from it. */
export const ANSWER_SENDING = 'Sending…'
export const ANSWER_SENT = 'Your answer was sent'
/** What the head says before why an answer was refused. */
export const NOT_SENT = 'Not sent:'
/** Whether an answer was given and It has not said what becomes of it: the call is not put away meanwhile. */
export const onItsWay = (mine: Given | undefined): boolean => mine?.is === 'sending' || mine?.is === 'waiting'
/** What is said when the small page of a call sends its answer while it is framed out of the person's sight. */
export const CALL_UNSEEN = 'This call is not in front of the person yet, so nothing it sends is taken for an answer.'
/** How long the small page of a call may take before anything is said of it. It usually comes sooner, and a word that came and went with each would only flicker. */
const WORD_AFTER_MS = 600
/** How long after the small page of a call was shown afresh, because its showing ran out, before it is shown afresh for that again. */
const AFRESH_EVERY_MS = 60_000
/**
 * How long after a call comes onto the screen, takes another's place there, or moves or changes
 * its size on the screen, its small page takes no press: a press aimed at what was there a moment
 * before lands nowhere, and never on an answer the person has not read.
 */
export const CALL_STILL_MS = 600
/** How many actions the small page of a call may send in a minute: one answers it, and the rest are refused before the backend hears of them. */
const ANSWERS_A_MINUTE = 12
/** Whether it may do once more, now, what it did at each of `times`, which notes it where it may. */
function fewer(times: number[]): boolean {
  const now = Date.now()
  while (times.length && now - times[0]! > 60_000) times.shift()
  return times.length < ANSWERS_A_MINUTE && times.push(now) > 0
}
/**
 * How often the frame follows what the small page says of its height: a small page that changes
 * it more than `most` times within `withinMs` is followed no longer for the rest of that showing,
 * and scrolls in the frame it has. Each change keeps the call from a press for `CALL_STILL_MS`,
 * so a small page that changed its height without end would keep the person from answering it,
 * or from anything of It's own that its frame moves.
 */
export const CALL_HEIGHTS = { most: 12, withinMs: 10_000 } as const

/** Has a press on a shield of the site's leave the keyboard where it was. */
export const hold = (e: { preventDefault(): void }): void => e.preventDefault()

/**
 * Whether what `box` holds has stayed where it is on the screen and as large as it is, and has
 * been drawn as `look` says for as long, for `CALL_STILL_MS`. `of` says what of its box is looked
 * at, which is all of it unless the view says otherwise. Where it is and how large are looked
 * at on every frame the browser draws, so whatever moves it is caught: a small page that says it
 * is taller, a call that comes above it, the window being made smaller. What the view itself
 * changes, it says in `look`: a change there takes the stillness away before that drawing is
 * painted, and not on the frame after. While it is not still, the view lays a shield of the
 * site's own over it. The box is whatever element `box`
 * holds at each look, which may come to be drawn, or be drawn anew, after this began: whichever it
 * is, its size and its holder's are watched from the moment it is there, and one that is no longer
 * held is watched no longer.
 */
export function useStill(box: RefObject<Element | null>, look: unknown, of: (r: DOMRect) => string = whole): boolean {
  const [still, setStill] = useState(false)
  /** Calls off the settling that goes on. */
  const settling = useRef<() => void>(() => {})
  /** Watches the element `box` holds now, where it is not the one watched already. */
  const watch = useRef<() => void>(() => {})
  const unsettle = useCallback(() => {
    setStill(false)
    settling.current()
    settling.current = onceDrawnFor(CALL_STILL_MS, () => setStill(true))
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: begun again each time it is drawn otherwise
  useLayoutEffect(() => unsettle(), [look, unsettle])
  // Each time the view is drawn, as soon as it is drawn: the element may have come or been replaced
  useLayoutEffect(() => watch.current())
  useEffect(() => {
    // Nothing yet at the first look, which is the drawing that began the first settling
    let was: string | null = null
    // Looked at before the browser paints a frame, on each frame, and as soon as it has laid out a
    // change of size, and the cover is put on at once, in that same frame
    const look = () => {
      follow()
      const r = box.current?.getBoundingClientRect()
      const at = r ? of(r) : ''
      if (at === was) return
      const before = was
      was = at
      if (before !== null) flushSync(unsettle)
    }
    // Its own size, and the size of what holds it, which changes as anything beside it grows
    const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(look) : null
    let watched: Element | null = null
    let holder: Element | null = null
    const follow = () => {
      const el = box.current
      if (!sized || (el === watched && (el?.parentElement ?? null) === holder)) return
      if (watched) sized.unobserve(watched)
      if (holder) sized.unobserve(holder)
      watched = el
      holder = el?.parentElement ?? null
      if (watched) sized.observe(watched)
      if (holder) sized.observe(holder)
    }
    watch.current = follow
    follow()
    let frame = requestAnimationFrame(function looked() {
      look()
      frame = requestAnimationFrame(looked)
    })
    return () => {
      cancelAnimationFrame(frame)
      sized?.disconnect()
      watch.current = () => {}
      settling.current()
    }
  }, [box, unsettle, of])
  return still
}
/** Where a box is on the screen and how large, all of it. */
const whole = (r: DOMRect): string => `${r.left} ${r.top} ${r.width} ${r.height}`

const pages = () => `${location.protocol}//${location.hostname}:${contentPort(Number(location.port) || (location.protocol === 'https:' ? 443 : 80))}`

/** The height the frame is given for what the small page says of its own: a whole number of pixels within the site's bounds, or nothing for what is no height. */
export function frameHeight(said: unknown, most: number = CALL_FRAME.maxHeight): number | null {
  if (typeof said !== 'number' || !Number.isFinite(said) || said <= 0) return null
  return Math.max(CALL_FRAME.minHeight, Math.min(Math.ceil(said), Math.max(CALL_FRAME.minHeight, Math.floor(most))))
}

/**
 * What the small page of a call may send as the call's answer, as the site sends it on: its name,
 * and what it carries as JSON text. Refused, in words for the page, where the name is one the
 * site itself records under, where what it carries is no JSON or too much, and where it carries a
 * file: a call's answer is data, and files are sent from the page the call is for.
 */
export function answerOf(envelope: { name?: unknown; payload?: unknown }): { name: string; payload: string } {
  const name = typeof envelope.name === 'string' ? envelope.name : ''
  if (name === MESSAGE || name === START) throw new Error(`A page may not send an action named ${name}.`)
  const files: Blob[] = []
  const payload = jsonText(envelope.payload, LIMITS.actionPayloadBytes, files)
  if (files.length) throw new Error('The small page of a call sends no files. Send them from the page the call is for.')
  return { name, payload }
}

/**
 * The small page of a call, in its frame. `most` is the most height the frame is given, where
 * the place it is shown in has less room than a call may take. `room` is the height the frame is
 * given whatever its page says of its own, where the place it is shown in keeps one height: a
 * page taller than that scrolls in it. Until the small page has come, that place shows the call's
 * sentence too, which it has nowhere else. `onAnswered` is told once the call's answer has been
 * accepted, and `onHeight` how tall the small page says it is, held to what a call's frame may
 * be, each time it says so. `onWord` is told how tall what is said in its place is, while it has not
 * come and is the one in view, and nothing once it says its own height. While `quiet`, the small page is framed and measured and nothing it
 * sends is taken for the call's answer: it is not the one the person is looking at. `onKey` is
 * told of an arrow or Escape that was pressed in the small page and that the page did not use,
 * while the keyboard is in its frame. What becomes of the person's answer is for the head to say
 * (`useGiven`), and goes on becoming it once the small page is out of view or gone. `onOver` is told that the person's answer was not taken, the call having ended from elsewhere
 * first, `onFault` that the small page in view has an error in it, in words for the person, and
 * `onAsksToOpen` that it asks to open an address the person is to be asked about first, each to be
 * said in the view's own place for it: they are said over the screen where that is left out.
 */
export function CallFrame({
  call,
  title,
  most,
  room,
  quiet = false,
  settling = false,
  onAnswered,
  onHeight,
  onShown,
  onWord,
  onKey,
  onOver = () => sayOver(call.id),
  onFault = (words) => say(words, 'error'),
  onAsksToOpen,
}: {
  call: Call
  title: string
  most?: number
  room?: number
  quiet?: boolean
  /** Whether it has only just come or moved where it is drawn, and takes no press yet. */
  settling?: boolean
  onAnswered?: () => void
  onHeight?: (height: number) => void
  /** Told whether its small page is there to be seen, as that changes and before it is drawn. */
  onShown?: (shown: boolean) => void
  onWord?: (height: number) => void
  onKey?: (key: CallKey) => void
  onOver?: () => void
  onFault?: (words: string) => void
  onAsksToOpen?: AskToOpen
}) {
  const convex = useConvex()
  const frame = useRef<HTMLIFrameElement>(null)
  const [address, setAddress] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  const [height, setHeight] = useState<number | null>(null)
  /** Whether the small page changed its height so often that the frame follows it no longer, and lets it scroll. */
  const [unfollowed, setUnfollowed] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  /** Whether it has taken so long to come that it is said to be opening, and so long that where it comes from is said. */
  const [late, setLate] = useState(false)
  const [slow, setSlow] = useState(false)
  /** What its script failed with first, where it did: said once, while the call is in view. */
  const [fault, setFault] = useState<string | null>(null)
  /** Counted up to have the small page shown afresh, when its showing ran out or failed. */
  const [again, setAgain] = useState(0)
  const lapsedAt = useRef(0)
  const answered = useRef(onAnswered)
  answered.current = onAnswered
  const seen = useRef(onShown)
  seen.current = onShown
  useLayoutEffect(() => seen.current?.(shown), [shown])
  const heard = useRef(onHeight)
  heard.current = onHeight
  const hushed = useRef(quiet)
  hushed.current = quiet
  const keyed = useRef(onKey)
  keyed.current = onKey
  const over = useRef(onOver)
  over.current = onOver
  const faulted = useRef(onFault)
  faulted.current = onFault
  const asksToOpen = useRef(onAsksToOpen)
  asksToOpen.current = onAsksToOpen
  /** Sends now what is held until it is known whose it is. */
  const letGo = useRef<(() => void) | null>(null)
  /** When the small page last came into view while the browser said the person had just acted. */
  const cameInView = useRef(0)
  const limit = most ?? CALL_FRAME.maxHeight

  // A showing of the call's small page, as a page's is asked for: a mount, and its one ticket
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is counted up to have the small page shown afresh, and is read by nothing
  useEffect(() => {
    let live = true
    setAddress(null)
    setShown(false)
    setFailed(null)
    setUnfollowed(false)
    askTwice(
      convex,
      async (calls) => {
        const m = await calls.mutation(api.attention.show, { call: call.id, displayKey: displayKey() })
        if (!live) return null
        const { ticket } = await calls.action(api.mounts.ticket, { mountId: m.mountId })
        return `${pages()}/open/${ticket}`
      },
      () => live,
    ).then(
      (at) => live && at && setAddress(at),
      (err) => {
        if (!live) return
        // One that was closed meanwhile goes from the screen by itself, as the call does: nothing is said of it
        if ((refusal(err) as { closed?: boolean }).closed) return
        setFailed(whyNotShown(err))
      },
    )
    return () => {
      live = false
    }
  }, [convex, call.id, again])

  // What a page that does not come says, the small page of a call says too: that it is opening, then
  // where it comes from, and then why it did not come, after which it is tried again
  // biome-ignore lint/correctness/useExhaustiveDependencies: another call in this one's place is waited for afresh
  useEffect(() => {
    if (shown) return setLate(false)
    const timer = setTimeout(() => setLate(true), WORD_AFTER_MS)
    return () => clearTimeout(timer)
  }, [shown, call.id])
  useEffect(() => {
    setSlow(false)
    if (!address || shown) return
    const slowly = setTimeout(() => setSlow(true), SLOW_MS)
    const timer = setTimeout(() => setFailed(didNotLoad()), READY_MS)
    return () => {
      clearTimeout(slowly)
      clearTimeout(timer)
    }
  }, [address, shown])
  /** Whether the frame came to nothing the last time too (mount.tsx). */
  const cameToNothing = useRef(false)
  const tryNow = useTriedAgain(
    failed !== null ? 'failed' : shown ? 'shown' : 'loading',
    useCallback(() => setAgain((n) => n + 1), []),
  )
  const word = failed !== null ? 'failed' : shown ? null : slow ? 'slow' : late ? 'late' : null
  const worded = useRef<HTMLDivElement>(null)
  const wording = useRef(onWord)
  wording.current = onWord
  useLayoutEffect(() => {
    if (word && !quiet) wording.current?.(worded.current?.offsetHeight ?? 0)
    else if (height !== null) wording.current?.(0)
  }, [word, quiet, height])

  // The small page's own script says hello, and is given a channel that says the site frames a
  // call. Over it the site takes its height, its keys and, where the browser does not say whose an
  // answer is, its answer, and refuses whatever else it asks. A channel is for the one document that
  // said hello for it, and is closed at the next load of the frame, whichever document that is: one
  // that is still there says hello again and is given another, and one that has gone is spoken for
  // by nobody, wherever its end of the channel is now
  useEffect(() => {
    if (!address) return
    let live = true
    let channel: MessageChannel | null = null
    /** Tells the document that has the channel now. */
    let tell: ((message: SiteToPage) => void) | null = null
    let doc = ''
    let later: ReturnType<typeof setTimeout> | undefined
    const came = whenNothingCame(frame.current, () => {
      if (cameToNothing.current) return setFailed(didNotLoad())
      cameToNothing.current = true
      setAgain((n) => n + 1)
    })
    /** When each of its last actions was sent, for how many it may send. */
    const sent: number[] = []
    /** When each of the last addresses it asked for was opened, which are as many in a minute as its answers may be. */
    const opened: number[] = []
    const mayOpen = () => fewer(opened)
    /** When the frame last took a new height from the small page, within `CALL_HEIGHTS.withinMs`, and the height it took. */
    const resized: number[] = []
    let tallNow: number | null = null
    let follows = true
    /**
     * What became of each answer sent in this showing, by the id the small page gave it: one that
     * was on its way as its channel was closed is sent again over the next, and is told what became
     * of the first, and never sent twice.
     */
    const answers = new Map<string, Promise<Outcome>>()
    /**
     * The answers held until it is known whether the person pressed them (attended.ts), each with what
     * lets it go. The person sees the small page take their press and goes on, as they may: an answer
     * is held for that knowledge alone, so where they go first it is sent without it, marked as one
     * that is not known to be theirs, which is what it is.
     */
    const holding = new Set<() => void>()
    const goes = () => {
      for (const go of [...holding]) go()
    }
    letGo.current = goes
    // A tab that is closed has no other moment. One put behind another goes on waiting, and what it held is still the person's
    window.addEventListener('pagehide', goes)
    // Whether the person was at the small page when it sent its answer (attended.ts). Where the
    // browser says it of the message itself, as Chromium does, that word on the answer alone; and
    // elsewhere as a page's action is judged, but for a press made before the small page came into view
    const says = frameSays()
    const presence = attendance(
      () => frame.current,
      () => cameInView.current,
    )
    /** Takes an answer the small page sent, judged as `was` says, and tells it over `reply` what became of it. */
    const answer = (asked: Asked, was: boolean | (() => Promise<boolean>), reply: (message: SiteToPage) => void) => {
      const requestId = typeof asked.requestId === 'string' ? asked.requestId.slice(0, 100) : ''
      const refuse = (error: string) => reply({ type: 'it:result', requestId, ok: false, error })
      const e2 = asked.envelope ?? {}
      const clientActionId = typeof e2.clientActionId === 'string' ? e2.clientActionId : ''
      const answering = (outcome: Outcome) =>
        outcome.ok ? reply({ type: 'it:result', requestId, ok: true, actionId: outcome.actionId }) : refuse(outcome.error)
      // An answer that was on its way when the channel it came over was closed, sent again: it is
      // told what became of it, and is not sent again
      const before = clientActionId ? answers.get(clientActionId) : undefined
      if (before) return void before.then((outcome) => live && answering(outcome))
      // One that is framed where the person cannot see it answers nothing
      if (hushed.current) return refuse(CALL_UNSEEN)
      // Whether it is the person's, or may be: what becomes of it is then said to them wherever they
      // have gone. In the head it is said of any answer, since one that a small page took its time
      // over is not known to be theirs either
      const theirs = was !== false
      const tells = (now: Given | null) => {
        // One that was taken stays taken, whatever else its small page sends after it
        if (!endedHere.get(call.id) || now?.is === 'sent') became(call.id, now)
      }
      const cannot = (error: string) => {
        tells({ is: 'refused', why: error, again: null })
        refuse(error)
      }
      if (!fewer(sent)) return cannot('This page is sending too much at once. Try again in a moment.')
      let sends: { name: string; payload: string }
      try {
        sends = answerOf(e2)
      } catch (err) {
        return cannot(err instanceof Error ? err.message.slice(0, 500) : 'That cannot be sent.')
      }
      /** Whether the person went on while it was held, before they saw what became of it. */
      let left = false
      // Said by the site, not the page: whether the person was at the small page when it sent this.
      // Sent while It cannot be reached, it waits for It in this tab, and the head says so
      const send = (attended: boolean, made: ReturnType<typeof backendNow>): Promise<Outcome> => {
        tells({ is: 'sending' })
        const done = unlessAnswered(convex, (waiting) => tells({ is: waiting ? 'waiting' : 'sending' }))
        // One the call was answered with already is not undone by what its small page sends after it
        if (!endedHere.get(call.id)) endedHere.set(call.id, false)
        // It has an id of its own, so it is asked once more by itself where the backend met trouble
        return askTwice(convex, (calls) =>
          calls.mutation(api.attention.answer, {
            call: call.id,
            displayKey: displayKey(),
            expectedSession: thisSession(),
            ...(made ? { madeAt: made.at, madeWithin: made.within } : {}),
            envelope: { v: PROTOCOL_VERSION, clientActionId, ...sends, attended },
          }),
        ).then(
          ({ actionId }) => {
            done()
            endedHere.set(call.id, true)
            typedIn.delete(call.id)
            tells({ is: 'sent' })
            if (live) answered.current?.()
            if (left && !heads.has(call.id)) say(ANSWER_SENT)
            return { ok: true as const, actionId }
          },
          (err) => {
            done()
            const { message: why, closed } = refusal(err) as ReturnType<typeof refusal> & { closed?: boolean }
            if (endedHere.get(call.id)) return { ok: false as const, error: closed ? CALL_CLOSED : why }
            endedHere.delete(call.id)
            if (closed) {
              tells(null)
              // Said whether or not the call is still in view, where a person answered it or had typed in it: it goes as It says that it is over
              if (theirs || typedIn.has(call.id)) (live ? over.current : () => sayOver(call.id))()
              return { ok: false as const, error: CALL_CLOSED }
            }
            // It is there to be sent again, as it was given, for as long as the tab is open
            const again = () => void send(attended, backendNow())
            tells({ is: 'refused', why, again })
            if (theirs && !heads.has(call.id)) say(`Your answer was not sent: ${why}`, 'error', { label: 'Send again', run: again })
            return { ok: false as const, error: why }
          },
        )
      }
      const made = backendNow()
      /** What is known of whose it is, once it is, or as soon as the person goes on. */
      const known = (whose: () => Promise<boolean>) =>
        new Promise<boolean>((resolve) => {
          tells({ is: 'sending' })
          const go = () => {
            holding.delete(go)
            left = true
            resolve(false)
          }
          holding.add(go)
          void whose().then((sure) => holding.delete(go) && resolve(sure))
        })
      const outcome: Promise<Outcome> = typeof was !== 'function' ? send(was, made) : known(was).then((sure) => send(sure, made))
      if (clientActionId) answers.set(clientActionId, outcome)
      void outcome.then((r) => live && answering(r))
    }
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return
      const said = e.data as (Asked & { doc?: unknown }) | null
      // The answer, where the browser says whose it is: on the small page's own window, with that
      // word, and taken only while a document of the frame has a channel to be told over
      if (said?.type === 'it:action') {
        if (says && tell) answer(said, actedIn(e, frame.current), tell)
        return
      }
      // A link in it to a mail, phone or messages app, or an address it asks It to open: opened as it is
      // from a page, and never left to the frame, where the browser's error page would take the call's place
      if (said?.type === 'it:open') {
        if (tell && !hushed.current) openAsked(e, presence, mayOpen, asksToOpen.current)
        return
      }
      if (said?.type !== 'it:hello' || typeof said.doc !== 'string' || !said.doc || said.doc === doc) return
      doc = said.doc
      came()
      cameToNothing.current = false
      channel?.port1.close()
      channel = new MessageChannel()
      const mine = channel.port1
      const told = (message: SiteToPage) => mine.postMessage(message)
      tell = told
      mine.onmessage = (m) => {
        const asked = m.data as (Asked & { height?: unknown; key?: unknown; message?: unknown; carry?: unknown }) | null
        if (asked?.type === 'it:height') {
          const tall = frameHeight(asked.height)
          if (tall === null || tall === tallNow || !follows) return
          // A small page that keeps changing its height is followed no longer in this showing
          const now = Date.now()
          while (resized.length && now - resized[0]! > CALL_HEIGHTS.withinMs) resized.shift()
          if (tallNow !== null && resized.push(now) > CALL_HEIGHTS.most) {
            follows = false
            setUnfollowed(true)
            return
          }
          tallNow = tall
          setHeight(tall)
          heard.current?.(tall)
          return
        }
        if (asked?.type === 'it:key') {
          // Taken while the keyboard is in the small page, in a tab that is showing, and its call is
          // the one in view: at most it goes to the call beside it, or closes the window
          const key = asked.key as CallKey
          if (!hushed.current && CALL_KEYS.includes(key) && presence.inFrame()) keyed.current?.(key)
          return
        }
        if (asked?.type === 'it:lapsed') {
          // One that ran out so soon after the last was begun is shown afresh when that while has passed
          const afresh = () => {
            lapsedAt.current = Date.now()
            setAgain((n) => n + 1)
          }
          const wait = Math.min(lapsedAt.current + AFRESH_EVERY_MS - Date.now(), AFRESH_EVERY_MS)
          if (wait < 0) afresh()
          else later ??= setTimeout(afresh, wait)
          return
        }
        if (asked?.type === 'it:carry') {
          // Of one the person cannot see, only that what they typed while they could is otherwise now
          if (hushed.current && !typedIn.has(call.id)) return
          let carry: string
          try {
            carry = jsonText(asked.carry ?? null, CARRIED_MOST)
          } catch {
            return
          }
          typedIn.delete(call.id)
          if (typedWords(carry).length) typedIn.set(call.id, carry)
          for (const old of typedIn.keys()) if (typedIn.size > KEPT_MOST) typedIn.delete(old)
          return
        }
        if (asked?.type === 'it:fault') {
          setFault((was) => was ?? faultOf(asked.message))
          return
        }
        if (asked?.type === 'it:store') {
          const requestId = typeof asked.requestId === 'string' ? asked.requestId.slice(0, 100) : ''
          return told({ type: 'it:result', requestId, ok: false, error: 'The small page of a call keeps nothing. Keep it on the page the call is for.' })
        }
        if (asked?.type !== 'it:action') return
        // Where the browser says whose an answer is, it says it on the window alone: what comes
        // over the channel, which a small page can hand to another document, is nobody's press
        answer(asked, says ? false : presence.attended(), told)
      }
      ;(e.source as Window).postMessage({ type: 'it:port', v: CHANNEL_VERSION, call: true, opens: true }, '*', [channel.port2])
      setShown(true)
    }
    window.addEventListener('message', onMessage)
    // A document has loaded in the frame: the one the channel was made for, or another that took its
    // place unseen, and the site cannot tell which in time. The channel is closed either way, and the
    // document there is told so: It's script in one that is still there says hello again, under a
    // new name, and sends again over the next channel what was on its way
    const shown = frame.current
    const loaded = () => {
      if (!channel) return
      channel.port1.close()
      channel = null
      tell = null
      shown?.contentWindow?.postMessage({ type: 'it:gone' }, '*')
    }
    shown?.addEventListener('load', loaded)
    return () => {
      live = false
      goes()
      if (letGo.current === goes) letGo.current = null
      window.removeEventListener('pagehide', goes)
      window.removeEventListener('message', onMessage)
      shown?.removeEventListener('load', loaded)
      clearTimeout(later)
      came()
      channel?.port1.close()
      presence.stop()
    }
  }, [address, convex, call.id])
  // Coming into view, as the next call in the window does just after the person answered the one
  // before, while the browser still says the person had just acted: that press was not in this one
  useEffect(() => {
    // And out of view, as the person goes on from it with Later or an arrow
    if (quiet) letGo.current?.()
    if (!quiet && (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive) cameInView.current = Date.now()
  }, [quiet])

  // As the bar says it of a page whose script failed. Its agent does not hear of it from here
  useEffect(() => {
    if (fault !== null && !quiet) faulted.current(`This call has an error in its small page, so it may not send your answer. Tell your agent: ${theirs(fault)}`)
  }, [fault, quiet])

  const given = room ?? Math.min(height ?? CALL_FRAME.minHeight, Math.max(CALL_FRAME.minHeight, limit))
  const style: CSSProperties = { height: given }
  return (
    <div className="call-frame" style={word ? undefined : style} data-shown={shown}>
      {word && (
        <div className="call-word" ref={worded}>
          {room !== undefined && (
            <p className="call-asks" dir="auto">
              {call.sentence}
            </p>
          )}
          {failed !== null ? <NotShown why={failed} onAgain={tryNow} /> : <Opening slow={slow} />}
        </div>
      )}
      {address && failed === null && (
        <iframe
          ref={frame}
          className="call-page"
          title={title}
          src={address}
          sandbox={SANDBOX}
          allow="focus-without-user-activation 'none'"
          referrerPolicy="no-referrer"
          // The small page says how tall it is, and the frame is made that tall: nothing of it scrolls out of sight unsaid
          scrolling={unfollowed || (height !== null && (room !== undefined ? height > room : height >= limit)) ? 'auto' : 'no'}
        />
      )}
      {settling && <div className="call-shield" aria-hidden="true" onPointerDown={hold} onMouseDown={hold} />}
    </div>
  )
}

/** Takes note that a call ended from elsewhere before the person's answer to it was taken, and gives what they had typed in it, to be offered with the word that says so. */
export function endedElsewhere(id: string): string {
  overHere.set(id, true)
  return takeTypedInCall(id)
}
/** Says that over the screen, with what they had typed in it to copy, where they had typed anything. */
export const sayOver = (id: string): void => sayWithWords(CALL_OVER, endedElsewhere(id), 'error')
/** Says it of a call that was not in view as it ended, where words of theirs went with it. */
export const sayOverIfTyped = (id: string): void => {
  if (!endedHere.has(id) && typedIn.has(id)) sayOver(id)
}

/** What a screen that is not the person's own browser is told of a call it shows and cannot answer. */
export const ANSWERED_ELSEWHERE = 'This screen shows the question. A browser paired as yours answers it.'
/** And what the person's own browser is told while it is locked to a page: the lock keeps it from the workspace, where the call is answered. */
export const ANSWERED_UNLOCKED = 'This display is locked to this page. Unlock it to answer, or answer in another browser of yours.'

/** What Put away does, as the pointer and a screen reader are told: unlike Later, it ends the call, and its agent hears of it. */
export const PUT_AWAY_SAYS = 'Close it unanswered. Its agent is told you put it away'
/** And the whole of it as the title of what does it, after its name. */
export const PUT_AWAY_TITLE = `Put away: ${PUT_AWAY_SAYS.charAt(0).toLowerCase()}${PUT_AWAY_SAYS.slice(1)}`
/** What is said of a call put away while It cannot be reached, which is put away once It is back, for as long as the tab is open. */
export const PUT_AWAY_WAITS = 'Can’t reach It. Put away when It is back. Keep this tab open'

/**
 * Puts a call away without answering it (`attention.putAway`), from the browsers that may answer
 * it: the call ends, and its agent is told with what the person next does or types for it. Says
 * whether it is offered here, which takes a backend that does it, whether this call was put away
 * here, and whether that waits for It, as one pressed while It cannot be reached does, for as long
 * as the tab is open. A call answered, put away or taken back elsewhere meanwhile, or replaced by
 * another, is gone already, and nothing is said of it: one in its place is left as it is. Refused
 * for any other reason it is open again, and `onRefused` is told which call it was, since another may
 * be in view by then, and why, to say it where it is shown.
 */
export function usePutAway(
  call: Call,
  onRefused: (id: string, why: string) => void,
): { offered: boolean; away: boolean; waiting: boolean; putAway: () => Promise<boolean> } {
  const convex = useConvex()
  const offered = useBackendTakes(TAKES.putAway)
  const gone = useOnWay(awayHere)
  const refused = useRef(onRefused)
  refused.current = onRefused
  /** Puts it away, and says once It has whether it is gone: put away here, or gone already. */
  const putAway = useCallback(async (): Promise<boolean> => {
    if (awayHere.has(call.id)) return false
    awayHere.set(call.id, false)
    endedHere.set(call.id, false)
    const done = unlessAnswered(convex, (waits) => awayHere.set(call.id, waits))
    const why = await convex.mutation(api.attention.putAway, { call: call.id, expectedSession: thisSession() }).then(() => null, refusal)
    done()
    // Gone already is what was asked: anything else leaves it open, and in view
    if (!why || (why as { closed?: boolean }).closed) {
      endedHere.set(call.id, true)
      typedIn.delete(call.id)
      return true
    }
    endedHere.delete(call.id)
    awayHere.delete(call.id)
    note('a call could not be put away', why.code)
    refused.current(call.id, why.message)
    return false
  }, [convex, call.id])
  return { offered, away: gone.has(call.id), waiting: gone.get(call.id) === true, putAway }
}

/** The cross that puts a call away, as the one that puts away a sentence that was kept does, said in full to the pointer and a screen reader. */
function PutAwayButton({ onPress, still }: { onPress: () => unknown; still: boolean }) {
  return (
    <button
      type="button"
      className="call-away call-put-away"
      aria-label="Put away"
      aria-description={PUT_AWAY_SAYS}
      title={PUT_AWAY_TITLE}
      // As the call's small page does, it takes no press while the call has only just come into view or moved
      aria-disabled={!still || undefined}
      onClick={() => still && onPress()}
    >
      <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2">
        <path d="M18 6 6 18M6 6l12 12" />
      </svg>
    </button>
  )
}

/** What the keyboard goes to as something that has it goes, asked for then. */
export type GoesOn = () => HTMLElement | null
/**
 * As the card of a call goes with the keyboard in it, or in its small page, the keyboard goes to
 * `next`, or else to what the card was drawn in, and not to nothing. So it does as a sentence that
 * was kept is put away.
 */
function useGoesOn(box: RefObject<HTMLElement | null>, next?: GoesOn): void {
  const now = useRef(next)
  now.current = next
  useLayoutEffect(() => {
    const el = box.current
    return handsOn(el, () => {
      const to = now.current?.()
      if (to) return to
      const holder = el?.parentElement?.closest<HTMLElement>('section, .ws-agent, main')
      if (holder) holder.tabIndex = -1
      return holder
    })
  }, [box])
}

/**
 * A call as it is shown where its page or its workspace is open: a thin head of the site's own,
 * with the call's sentence and since when, and under it the small page in its frame, as its
 * agent wrote it, or nothing where the call is its sentence alone. `shows` is false where this
 * browser is not shown the small page, as a screen is not shown a workspace's own call: the
 * sentence is there with `elsewhere`, which says where the call is answered.
 */
export function CallCard({
  call,
  shows = true,
  elsewhere = ANSWERED_ELSEWHERE,
  most,
  className,
  barSays = false,
  next,
}: {
  call: Call
  shows?: boolean
  elsewhere?: string
  most?: number
  className?: string
  /** Whether it is under the bar of its page, which says aloud that the answer went as it does of anything done there: the card does not say it as well. */
  barSays?: boolean
  next?: GoesOn
}) {
  const now = useNow(30_000)
  const [answered, setAnswered] = useState(false)
  // Put away from here: it goes once It says the call is over, and says so until then
  const away = usePutAway(call, (_, why) => say(why, 'error'))
  /** What became of the person's answer to it, given here or in another view of it in this tab. */
  const mine = useGiven(call.id)
  /** How tall its small page last said it is, which changes the card's size as it is drawn. */
  const [tall, setTall] = useState(0)
  const box = useRef<HTMLElement>(null)
  useGoesOn(box, next)
  // Answered in its small page, it goes from under the finger that answered it
  useLayoutEffect(() => {
    const el = box.current
    return () => coverWhereItWas(el)
  }, [])
  // Another call in this one's place is a new one, not yet answered
  // biome-ignore lint/correctness/useExhaustiveDependencies: the call's id is what it is reset for
  useEffect(() => setAnswered(false), [call.id])
  const taken = answered || mine?.is === 'sent'
  const waiting = mine?.is === 'waiting'
  /** Whether it has only just come onto the screen, or moved or changed its size there, while which its small page takes no press. */
  // A height its small page says is applied and covered in one step, so that no frame is drawn in
  // which the card has its new size and no cover yet
  const [there, setThere] = useState(false)
  const fresh = !useStill(box, `${call.id} ${tall} ${there}`)
  return (
    <section
      ref={box}
      tabIndex={-1}
      className={`call${className ? ` ${className}` : ''}`}
      aria-label="Needs you"
      data-answered={taken || undefined}
      data-away={away.away || undefined}
      data-fresh={fresh || undefined}
    >
      <div className="call-head">
        <i className="call-dot" aria-hidden="true" />
        <span className="call-sentence" dir="auto">
          {call.sentence}
        </span>
        {/* The head of a card is narrow: an answer that waits says so in two words, and whole to the pointer */}
        <span className="call-since" title={away.waiting ? PUT_AWAY_WAITS : !taken && waiting ? CALL_WAITS : undefined}>
          {away.away
            ? away.waiting
              ? 'Waiting for It'
              : 'Put away'
            : taken
              ? 'Sent'
              : waiting
                ? 'Waiting for It'
                : mine?.is === 'sending'
                  ? ANSWER_SENDING
                  : ago(call.at, now)}
        </span>
        {/* Where this browser may answer it, and until it is answered or put away */}
        {shows && away.offered && !taken && !onItsWay(mine) && !away.away && (
          <PutAwayButton
            onPress={() => {
              // The cross goes from under the keyboard as it is pressed, which stays on the card
              box.current?.focus({ preventScroll: true })
              void away.putAway()
            }}
            still={!fresh}
          />
        )}
        {/* What became of it is said aloud in the words the window of calls says it in */}
        <Aloud>{away.away ? (away.waiting ? PUT_AWAY_WAITS : 'Put away') : taken ? (barSays ? '' : 'Sent') : waiting ? CALL_WAITS : ''}</Aloud>
      </div>
      {mine?.is === 'refused' && !taken && !away.away && (
        <p className="call-refused" role="alert">
          <span>{`${NOT_SENT} ${mine.why}`}</span>
          {mine.again && (
            <button type="button" className="call-again" onClick={mine.again}>
              Send again
            </button>
          )}
        </p>
      )}
      {call.framed && shows && (
        <CallFrame call={call} title={call.sentence} most={most} settling={fresh} onAnswered={() => setAnswered(true)} onHeight={setTall} onShown={setThere} />
      )}
      {/* Said to a screen, which may itself be a phone: where it is answered, and not that it is answered on a phone */}
      {!shows && <p className="call-elsewhere">{elsewhere}</p>}
    </section>
  )
}

/** How long a sentence is in front of somebody before it counts as seen: as long as it takes to notice it. One passed on the way to something else was not. */
export const SEEN_MS = 1500
/**
 * A call that is its sentence alone ends once the person has seen it with its page open: this tells
 * It so, once for each such call, from the owner's own browser. A tab that is showing is not a person
 * looking at it. So the sentence has to have been in sight for `SEEN_MS` in a tab that somebody has
 * been at since the call was made: that they opened the view for it, or used the tab since. Until then
 * it stands there, on a display that nobody is at for as long as nobody comes, and the call is open
 * everywhere. Somebody who only reads, and touches nothing, cannot be told from nobody: it ends with
 * the next thing they do.
 *
 * The sentence is kept here for as long as the view is open, so that the person who came for it can
 * still read it, until they put it away or another call takes its place. One that ended before it was
 * seen here, taken back by its agent or seen on another screen, goes.
 */
export function useSeen(call: Call | null | undefined, owner: boolean): { kept: Call | null; putAway: () => void } {
  const seen = useMutation(api.attention.seen)
  // One that ended from elsewhere while the person was at its small page, or had typed in it, took with
  // it what they had begun there, and the bar goes on to say what becomes of the other's answer: this
  // one was not sent
  const had = useRef(call)
  const under = call !== undefined && had.current != null && had.current.id !== call?.id && wentFromUnder(had.current.id)
  useLayoutEffect(() => {
    const was = had.current
    if (call !== undefined) had.current = call
    if (!under || !was) return
    stillTyping()
    sayOver(was.id)
  }, [call, under])
  const [kept, setKept] = useState<Call | null>(null)
  /** The call It was last told was seen here. */
  const told = useRef('')
  const plain = call && !call.framed && owner ? call : null
  const now = useRef({ call, plain, seen })
  now.current = { call, plain, seen }
  const tell = useCallback(() => {
    const { plain: c, seen } = now.current
    // Not of one the person has just put away, which is told its agent as that
    if (!c || told.current === c.id || endedHere.has(c.id)) return
    told.current = c.id
    seen({ call: c.id, expectedSession: thisSession() }).catch(() => {
      // Not told: it is told again once the person has been at it for as long again
      if (told.current === c.id) told.current = ''
    })
  }, [])
  const known = call === undefined ? undefined : (call?.id ?? null)
  useEffect(() => {
    if (known === undefined) return
    // A call with a small page takes the place of a sentence that was kept
    if (known !== null) return setKept(now.current.plain)
    setKept((was) => (was && told.current === was.id && !awayHere.has(was.id) ? was : null))
  }, [known])
  const id = plain?.id
  const at = plain?.at ?? 0
  useEffect(() => {
    if (!id) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => {
      if (document.visibilityState !== 'visible') {
        clearTimeout(timer)
        timer = undefined
        return
      }
      if (timer !== undefined || told.current === id || !usedSince(at)) return
      timer = setTimeout(() => {
        timer = undefined
        tell()
      }, SEEN_MS)
    }
    look()
    const stops = [onUsed(look), onClockLearned(look)]
    document.addEventListener('visibilitychange', look)
    return () => {
      clearTimeout(timer)
      for (const stop of stops) stop()
      document.removeEventListener('visibilitychange', look)
    }
  }, [id, at, tell])
  return {
    kept,
    putAway: () => {
      // Put away by hand while It still has it open: it was seen, whatever else is known
      tell()
      setKept(null)
    },
  }
}

/** A call that was its sentence alone, which ended once the person had seen it in this view: its sentence, in sight until it is put away. It was said aloud as the call came, and is not said again as it is kept. */
export function SeenCall({ call, onPutAway, className, next }: { call: Call; onPutAway: () => void; className?: string; next?: GoesOn }) {
  const box = useRef<HTMLParagraphElement>(null)
  useGoesOn(box, next)
  return (
    <p ref={box} className={`call-seen${className ? ` ${className}` : ''}`}>
      <i className="call-dot" aria-hidden="true" />
      <span dir="auto">{call.sentence}</span>
      <button type="button" className="call-away" aria-label="Put this away" title="Put this away" onClick={onPutAway}>
        <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </p>
  )
}
