// What must never take the rest of the site down with it: what stands beside it, which is left out
// while the backend fails to answer for it, and the lists that every view stands on and the page or
// workspace that is open, which stay as they were last answered.
import { type ConvexReactClient, useQuery } from 'convex/react'
import { type FunctionArgs, type FunctionReference, type FunctionReturnType, getFunctionName } from 'convex/server'
import { Component, type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { refusal } from './lib'

/**
 * Around something small of the site's own, such as the bell or the button for an update: where the
 * backend fails to answer it for a moment, it is left out and asked for again half a minute on, and
 * nothing else on the site is taken down with it. `instead` is drawn meanwhile, where part of it can
 * do without the answer. A refusal as from nobody is passed on, to be answered as the site answers
 * it anywhere.
 */
export class Quietly extends Component<{ children: ReactNode; instead?: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown }
  private timer: ReturnType<typeof setTimeout> | undefined
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  override componentDidCatch() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.setState({ error: null }), 30_000)
  }
  // What holds it is put out of sight, as Pages and the bar are while a page is open, or goes: nothing
  // asks again meanwhile, and it is asked again at once as it is shown again
  private wasAway = false
  override componentWillUnmount() {
    this.wasAway = true
    clearTimeout(this.timer)
  }
  override componentDidMount() {
    if (this.wasAway && this.state.error) this.setState({ error: null })
    this.wasAway = false
  }
  override render() {
    if (this.state.error && refusal(this.state.error).code === 'unauthenticated') throw this.state.error
    return this.state.error ? (this.props.instead ?? null) : this.props.children
  }
}

/** A question that views keep the last answer to, for as long as one of them is there. */
interface Question {
  /** How many ask it now. */
  asked: number
  /** The last answer, once there is one. */
  last?: { said: unknown }
  /** What it failed with, and since when it has, until it is answered again. */
  failed?: { why: unknown; since: number }
  /** Whether nobody asks it for the moment, so that it is asked anew after that: what is still asked keeps the failure it had. */
  rests: boolean
  tries: number
  timer?: ReturnType<typeof setTimeout>
}
const questions = new Map<string, Question>()
const hearers = new Set<() => void>()
const hear = (fn: () => void) => {
  hearers.add(fn)
  return () => void hearers.delete(fn)
}
const tell = () => {
  for (const fn of hearers) fn()
}
/** How long a question that failed rests before it is asked again: a few seconds the first time, and longer where that fails too. */
const RESTS_MS = [5_000, 15_000, 30_000]
/** How long questions have to have failed for what is shown to be said to be old, as long as It has to be out of reach for that to be said. */
const OLD_MS = 5_000
/** What the backend refuses a question with that asking again does not change: it is told to whoever asked, as anywhere. */
const FOR_GOOD = ['not_found', 'unauthenticated', 'forbidden', 'invalid', 'conflict']

const nameOf = (query: FunctionReference<'query'>, args: unknown): string => `${getFunctionName(query)} ${JSON.stringify(args)}`

/**
 * What the backend answers to a question, as `useQuery` gives it, for what must stay on the screen
 * where the backend fails to answer or is too slow to, as on a computer that is busy: the last
 * answer stays, and the question is asked again a little later. Where there is no answer yet, the
 * failure is thrown, for whoever stands around the view to say; or, for what can do `without`, it
 * is as if the answer were still on its way.
 */
export function useKept<Q extends FunctionReference<'query'>>(query: Q, args: FunctionArgs<Q> | 'skip', without = false): FunctionReturnType<Q> | undefined {
  const name = args === 'skip' ? null : nameOf(query, args)
  const rests = useSyncExternalStore(hear, () => name !== null && questions.get(name)?.rests === true)
  let said: FunctionReturnType<Q> | undefined
  let failed: { why: unknown } | null = null
  try {
    // biome-ignore lint/correctness/useHookAtTopLevel: it is called on every drawing, and throws only once every hook in it has been
    said = useQuery(query as FunctionReference<'query'>, rests ? 'skip' : (args as Record<string, unknown> | 'skip'))
  } catch (why) {
    if (FOR_GOOD.includes(refusal(why).code)) throw why
    failed = { why }
  }
  useLayoutEffect(() => {
    if (name === null) return
    const q = questions.get(name) ?? { asked: 0, rests: false, tries: 0 }
    questions.set(name, q)
    q.asked++
    return () => {
      if (--q.asked) return
      clearTimeout(q.timer)
      questions.delete(name)
      if (q.failed) tell()
    }
  }, [name])
  useLayoutEffect(() => {
    const q = name === null || rests ? undefined : questions.get(name)
    if (!q) return
    if (failed) {
      if (q.rests) return
      q.failed = { why: failed.why, since: q.failed?.since ?? Date.now() }
      q.rests = true
      q.timer = setTimeout(
        () => {
          q.rests = false
          tell()
        },
        RESTS_MS[Math.min(q.tries++, RESTS_MS.length - 1)],
      )
      tell()
    } else if (said !== undefined) {
      q.last = { said }
      q.tries = 0
      if (!q.failed) return
      q.failed = undefined
      tell()
    }
  })
  if (said !== undefined) return said
  const q = name === null ? undefined : questions.get(name)
  if (q?.last) return q.last.said as FunctionReturnType<Q>
  const why = failed ?? q?.failed
  if (why && !without) throw why.why
  return undefined
}

/** Whether a question that is asked with `useKept` has failed and has had no answer yet, so that whoever waits for one goes on without it. */
export function useUnanswered(query: FunctionReference<'query'>, args: unknown): boolean {
  const name = nameOf(query, args)
  return useSyncExternalStore(hear, () => {
    const q = questions.get(name)
    return Boolean(q?.failed && !q.last)
  })
}

/** Whether what is shown may be old, since the backend has failed for longer than a moment to answer something it stands on: any question here, or one of those given in `of`. */
export function useOld(of?: readonly FunctionReference<'query'>[]): boolean {
  const names = of?.map((query) => `${getFunctionName(query)} `)
  const since = useSyncExternalStore(hear, () =>
    [...questions].reduce(
      (s, [name, q]) => (names && !names.some((n) => name.startsWith(n)) ? s : Math.min(s, q.failed?.since ?? s)),
      Number.POSITIVE_INFINITY,
    ),
  )
  const [old, setOld] = useState(false)
  useEffect(() => {
    if (since === Number.POSITIVE_INFINITY) return setOld(false)
    const t = setTimeout(() => setOld(true), Math.max(0, since + OLD_MS - Date.now()))
    return () => clearTimeout(t)
  }, [since])
  return old
}

/**
 * A list that is asked for in parts where the backend tells it in parts (`apart`), as `parts` has them
 * put together: undefined while one is on its way, and null where they do not fit each other. It is
 * asked for whole, with nothing said of how, where the backend does not, where they do not fit, and
 * where one of them (`of`) is not answered, so that a fault in the parts costs what they save and
 * nothing more. What was there last stays from the one way to the other, as it does within each
 * (`useKept`): a service that goes back to an older version, or on to a newer, empties nothing.
 */
export function useInParts<T>(
  query: FunctionReference<'query'>,
  { ask = true, apart, parts, of, without = false }: { ask?: boolean; apart: boolean; parts: T | null | undefined; of: readonly Part[]; without?: boolean },
): T | undefined {
  const last = useRef<T | undefined>(undefined)
  const failed = useFailed(of)
  const whole = useKept(query, ask && (!apart || parts === null || failed) ? {} : 'skip', without || last.current !== undefined) as T | undefined
  // The parts are gone by again the moment each of them is answered: the whole list, which is asked for until it is answered too, may be old by then
  const wrong = useSyncExternalStore(hear, () => of.some(([q, args]) => Boolean(questions.get(nameOf(q, args))?.failed)))
  const now = (apart && !wrong ? parts : null) ?? whole ?? (apart ? (parts ?? undefined) : undefined)
  useLayoutEffect(() => {
    last.current = ask ? (now ?? last.current) : undefined
  })
  return ask ? (now ?? last.current) : undefined
}
/** A question and what it is asked with. */
type Part = readonly [query: FunctionReference<'query'>, args: Record<string, unknown>]
/** Whether one of these has had no answer yet and failed, or has failed for longer than a moment. */
function useFailed(of: readonly Part[]): boolean {
  const names = of.map(([query, args]) => nameOf(query, args))
  const old = useOld(of.map(([query]) => query))
  return useSyncExternalStore(hear, () => names.some((name) => Boolean(questions.get(name)?.failed && !questions.get(name)?.last))) || old
}

/** Goes on asking for something that nothing draws, but for as long as it rests, so that it is asked anew then. Gives back what stops it. */
export function keepAsking(convex: ConvexReactClient, query: FunctionReference<'query'>, args: Record<string, unknown>): () => void {
  const name = nameOf(query, args)
  let stop: (() => void) | undefined
  const look = () => {
    if (questions.get(name)?.rests) {
      stop?.()
      stop = undefined
    } else stop ??= convex.watchQuery(query, args).onUpdate(() => {})
  }
  look()
  const deaf = hear(look)
  return () => {
    deaf()
    stop?.()
  }
}
