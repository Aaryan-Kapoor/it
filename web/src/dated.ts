// What is said by the time now, as "6 min ago" and "live" are, drawn again when it changes and at
// no other time. Whoever says such a thing says until when it holds, and one timer for the whole
// tab waits for the soonest of those. So a grid of hundreds of cards, most of whose words hold for
// an hour or a day, draws the few that change as they change, and in between does nothing.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { ago, agoUntil, heardAgainAt, heardBy, onTimeMoved, serverNow } from './lib'

/** Something said by the time now, and the moment from which something else is to be said, by the backend's clock. */
export interface Dated<T> {
  is: T
  until: number
}

/** However many things change one after another, they are looked at no oftener than this, and drawn together. */
const EVERY_MS = 5_000
/**
 * And however long nothing is to change, the time is looked at this often: a machine that slept
 * goes on with the time an hour later, and its timers go on with what they had left.
 */
const LOOK_MS = 30_000

interface Waiting {
  until: () => number
  at: number
  hear: () => void
}
const waiting = new Set<Waiting>()
let timer: ReturnType<typeof setTimeout> | undefined
/** The moment the timer waits for, by the backend's clock, whenever it goes off. */
let soonest = Number.POSITIVE_INFINITY
/** When what is waited for was last looked at. */
let looked = Number.NEGATIVE_INFINITY

const arm = (): void => {
  clearTimeout(timer)
  timer = undefined
  // A tab that is not seen says nothing: everything is looked at as it comes back into sight
  if (soonest === Number.POSITIVE_INFINITY || document.hidden) return
  const now = serverNow()
  // Where the time was set back since, when it was last looked at says nothing
  const rest = looked > now ? 0 : looked + EVERY_MS - now
  timer = setTimeout(look, Math.min(LOOK_MS, Math.max(soonest - now, rest, 0)))
}
/** Tells each thing whose moment has come, or every one, and waits for the next. */
const look = (every = false): void => {
  const now = serverNow()
  // Nothing is due yet, unless the time was set back meanwhile
  if (!every && now < soonest && now >= looked) {
    arm()
    return
  }
  const due = every || now < looked ? [...waiting] : [...waiting].filter((w) => w.at <= now)
  looked = now
  for (const w of due) w.at = w.until()
  for (const w of due) w.hear()
  soonest = Number.POSITIVE_INFINITY
  for (const w of waiting) if (w.at < soonest) soonest = w.at
  arm()
}
document.addEventListener('visibilitychange', () => (document.hidden ? arm() : look(true)))
onTimeMoved(() => look(true))

/** Hears when what holds until `until()` holds no more, each time it does. Returns how to stop. */
export function whenPast(until: () => number, hear: () => void): () => void {
  const w: Waiting = { until, at: until(), hear }
  // What holds for good is among them too: it is looked at again where the time itself moves
  waiting.add(w)
  if (w.at < soonest) {
    soonest = w.at
    arm()
  }
  return () => {
    waiting.delete(w)
    if (waiting.size) return
    soonest = Number.POSITIVE_INFINITY
    arm()
  }
}

/** What `work` says of `of` by the time now, drawn again as that changes. Both stay the same from one drawing to the next: `work` is no component's own, and `of` is a value or is kept. */
export function useDated<T extends string | number | boolean, Of>(work: (of: Of, now: number) => Dated<T>, of: Of): T {
  const subscribe = useCallback((hear: () => void) => whenPast(() => work(of, serverNow()).until, hear), [work, of])
  return useSyncExternalStore(subscribe, () => work(of, serverNow()).is)
}

const agoNow = (at: number, now: number): Dated<string> => ({ is: ago(at, now), until: agoUntil(at, now) })
/** How long ago something was, kept true. */
export const useAgo = (at: number): string => useDated(agoNow, at)

const agoWithin = (span: { at: number; ms: number }, now: number): Dated<boolean> =>
  now - span.at < span.ms ? { is: true, until: span.at + span.ms } : { is: false, until: Number.POSITIVE_INFINITY }
/** Whether something was less than `ms` ago, as long as it is. */
export const useWithin = (at: number, ms: number): boolean =>
  useDated(
    agoWithin,
    useMemo(() => ({ at, ms }), [at, ms]),
  )

const passed = (times: () => readonly number[], now: number): Dated<number> => {
  const at = heardBy(now)
  let is = 0
  let next = Number.POSITIVE_INFINITY
  for (const t of times())
    if (t <= at) is++
    else if (t < next) next = t
  // While It is away that time stands still, and none of them comes before it goes on. It does not where It was
  // lost at a time that has not come yet, as where this browser's clock was fast then and has been set right since
  return { is, until: at < now ? (heardAgainAt(now) ?? next) : next }
}
/**
 * The time to judge something by as machines are (`heardBy`), that changes at the moments `times`
 * gives and at no other: the same from one drawing to the next until one of them has passed.
 * `times` is itself the same until what it reads them from is another.
 */
export function useHeardAt(times: () => readonly number[]): number {
  const count = useDated(passed, times)
  // Read afresh as one of them passes, and as they are read from another
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  return useMemo(() => heardBy(serverNow()), [count, times])
}
