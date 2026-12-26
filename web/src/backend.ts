// The connection to the backend, as the site makes it, and what is written to the browser's
// console when something asked of the backend failed.
//
// A refusal the backend gave, with its code, is an answer, and whoever asked sees to it: the
// person is told on the page, or the site does what the refusal calls for. The commonest is
// being refused as nobody, which is what every call of a tab meets once its session is over or
// the browser has been paired again, and which the site answers by asking what the browser is
// now. None of that is an error of the site's, and none of it is written as one. A failure that
// carries no code is trouble on the backend's side, and is written as an error.
import { ConvexReactClient, type ConvexReactClientOptions } from 'convex/react'
import { type FunctionArgs, type FunctionReference, type FunctionReturnType, getFunctionName, type OptionalRestArgs } from 'convex/server'
import { ConvexError } from 'convex/values'
import { leaveUnasked, refusal } from './lib'
import { current, tokenFor } from './session'
import { ON_ITS_WAY_MS } from './workspace-words'

/** Whether something that failed is trouble, and not a refusal the backend gave with its code. */
const trouble = (err: unknown): boolean => refusal(err).code === 'error'

/**
 * Whether the backend itself failed at what was asked of it, with no refusal, as where others were
 * writing the same record at the same moment. Its answer came, and nothing was done, so it may be
 * asked again. Not where the connection was lost, of which no answer says what became of it.
 */
export const backendFailed = (err: unknown): boolean =>
  trouble(err) && err instanceof Error && err.message.startsWith('[CONVEX') && !err.message.includes('Connection lost')

/** What the client writes of a call that failed, which names the function and the request and never says why. */
const A_CALL_FAILED = /^\[CONVEX [MA]\(/

type Logger = Exclude<NonNullable<ConvexReactClientOptions['logger']>, boolean>
/**
 * What the client writes to the console, as it writes it, but for one thing: of a call that
 * failed it writes an error whatever the failure was, before whoever called has seen it. That
 * is left to `failed`, which knows a refusal from trouble.
 */
const logger: Logger = {
  logVerbose: () => {},
  log: (...said) => console.log(...said),
  warn: (...said) => console.warn(...said),
  error: (...said) => {
    if (typeof said[0] === 'string' && A_CALL_FAILED.test(said[0])) return
    console.error(...said)
  },
}

/** A call failed: trouble is written as an error, by the first line the client has for it, and a refusal is not written. Whoever called is given the failure either way. */
function failed(err: unknown): never {
  if (trouble(err)) console.error(String((err as { message?: unknown } | null)?.message ?? err).split('\n')[0])
  throw err
}

/** How a connection calls a function. */
type Calls = Pick<ConvexReactClient, 'mutation' | 'action'>
/** Each connection's calls as they are before a failure is written: what `askTwice` asks with, which writes only the failure it could not get past. */
const unwritten = new WeakMap<ConvexReactClient, Calls>()

/** The connection to the backend at an address. */
export function connect(address: string, options: ConvexReactClientOptions = {}): ConvexReactClient {
  leaveUnasked()
  const client = new ConvexReactClient(address, { ...options, logger })
  const { mutation, action } = client
  unwritten.set(client, { mutation: mutation.bind(client), action: action.bind(client) })
  client.mutation = ((...asked: Parameters<typeof mutation>) => mutation.apply(client, asked).catch(failed)) as typeof mutation
  client.action = ((...asked: Parameters<typeof action>) => action.apply(client, asked).catch(failed)) as typeof action
  return client
}

/** How long the site waits before it asks again for what met trouble: a second or two, and not the same for two tabs that met it together. */
const AGAIN_MS = 1000
export const aMoment = (): Promise<void> => new Promise((r) => setTimeout(r, AGAIN_MS + Math.random() * AGAIN_MS))

/**
 * Asks the backend for something that is harmless to ask for twice, and asks once more by itself
 * where the first asking met trouble. Much of what a browser asks is counted against the one
 * person all its tabs are, and tabs that ask in the same instant can be in each other's way for
 * that instant and not after it. Trouble that the second asking got past is recovered from, and
 * is written nowhere. Trouble that is still there is written as an error, once, and given to
 * whoever asked. A refusal is an answer, and is given at once. Whoever asked can say, with
 * `wanted`, that the answer is wanted no more by the time of the second asking: then nothing
 * more is asked or written, and the first trouble is all that is given.
 */
export async function askTwice<T>(client: ConvexReactClient, ask: (calls: Calls) => Promise<T>, wanted: () => boolean = () => true): Promise<T> {
  const calls = unwritten.get(client) ?? client
  try {
    return await ask(calls)
  } catch (err) {
    if (!trouble(err)) throw err
    await aMoment()
    if (!wanted()) throw err
    return ask(calls).catch(failed)
  }
}

/**
 * Tells `waits` that what is asked of It now waits for it: at once where It cannot be reached, and
 * where it has not answered within a few seconds whatever the connection says of itself, since one
 * can say that it is there and carry nothing. Gives back what is called once It has answered,
 * which says that it waits no more.
 */
export function unlessAnswered(convex: ConvexReactClient, waits: (waiting: boolean) => void): () => void {
  let said = false
  const say = () => {
    said = true
    waits(true)
  }
  const late = setTimeout(say, ON_ITS_WAY_MS)
  if (!convex.connectionState().isWebSocketConnected) say()
  return () => {
    clearTimeout(late)
    if (said) waits(false)
  }
}

/** How long It is given to say that it is there before `askNow` asks for nothing: far longer than that takes where it is, and soon enough for a person who waits. */
const THERE_MS = 5_000
/** And how long it is then given to do what was asked before that is given up on. */
const NOW_MS = 20_000
/** `askNow` had no answer. `sent` says whether It may have had what was asked all the same: where it is false, nothing was asked of it. */
export class Unanswered extends Error {
  constructor(readonly sent: boolean) {
    super(sent ? 'It did not answer.' : 'It could not be reached.')
  }
}
/** What asks for a step with `askNow`, as the question before it does. */
export interface Asker {
  /** Whether the step is still wanted: a question that was closed wants it no more. */
  wanted: () => boolean
  /** The step has gone to It, which may do it from now on. */
  gone: () => void
}
/**
 * Asks the backend for something now or not at all, as what cannot be undone is asked for. The
 * live connection keeps what it is asked while It cannot be reached and asks it once It is back,
 * however long after and wherever the person has gone since. This goes by itself, as one request
 * that nothing keeps and nothing sends again: not where the connection is gone, and otherwise only
 * once It has just answered another request, since a connection can say that it is there and carry
 * nothing. Finding that out can take seconds, in which nothing has been asked: `asker` says whether
 * it is still wanted once it would be sent, and is told as it goes, from when it can be called back
 * no more.
 */
export async function askNow<F extends FunctionReference<'mutation'>>(
  client: ConvexReactClient,
  fn: F,
  args: FunctionArgs<F>,
  asker?: Asker,
): Promise<FunctionReturnType<F>> {
  if (!client.connectionState().isWebSocketConnected) throw new Unanswered(false)
  const { session } = current()
  const there = await fetch('/', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(THERE_MS) }).then(
    (r) => r.ok,
    () => false,
  )
  const token = there ? await Promise.race([tokenFor(session, false), new Promise<null>((r) => setTimeout(() => r(null), THERE_MS))]) : null
  if (!token || asker?.wanted() === false) throw new Unanswered(false)
  asker?.gone()
  let said: { status?: unknown; value?: unknown; errorMessage?: string; errorData?: unknown } | null
  try {
    const answer = await fetch('/api/mutation', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: getFunctionName(fn), args, format: 'json' }),
      cache: 'no-store',
      signal: AbortSignal.timeout(NOW_MS),
    })
    said = await answer.json()
  } catch {
    throw new Unanswered(true)
  }
  if (said?.status === 'success') return said.value as FunctionReturnType<F>
  if (said?.status !== 'error') throw new Unanswered(true)
  failed(said.errorData === undefined ? new Error(said.errorMessage) : new ConvexError(said.errorData as string))
}

/** A step that cannot be undone, as it is spoken of where it was not done: what it is done to, and what that then is, as "this page" and "deleted". */
export interface Step {
  what: string
  was: string
}
/**
 * What is said where a step asked for with `askNow` was not done, in the same words for every one:
 * what It refused, or that It could not be reached, and so nothing was done and nothing will be
 * once it is back. Where It was lost between being asked and answering, whether it was done is not
 * known, and it is not said that nothing was.
 */
export const notDone = (err: unknown, { what, was }: Step): string =>
  !(err instanceof Unanswered)
    ? refusal(err).message
    : err.sent
      ? `It stopped answering, so it is not known whether ${what} was ${was}. Look again when It is back.`
      : `Can’t reach It, so nothing was ${was}. Try again when It is back.`

/** What Convex fails an action with that had been sent as the connection went, once it is back. */
const LOST_IN_FLIGHT = /Connection lost while action was in flight/
/**
 * Asks an action of the backend that is harmless to ask twice, as locking a display is, until it is
 * answered. A mutation sent as the connection goes is sent again by the connection once it is back,
 * and an action is not, but fails. Such a one is asked again here, so that it waits for It as
 * everything else that is pressed does, and is done as it is said to be (`orWaits`).
 */
export async function askTillAnswered<F extends FunctionReference<'action'>>(
  client: ConvexReactClient,
  fn: F,
  args: FunctionArgs<F>,
): Promise<FunctionReturnType<F>> {
  const { action } = unwritten.get(client) ?? client
  for (;;)
    try {
      return await action(fn, ...([args] as unknown as OptionalRestArgs<F>))
    } catch (err) {
      if (!LOST_IN_FLIGHT.test(String((err as { message?: unknown } | null)?.message))) return failed(err)
    }
}

/**
 * Something a view threw was caught, and the site shows what it is in the view's place. A
 * refusal of the backend's is shown as what it says, or, where it is a refusal as nobody,
 * answered by asking what the browser is now: it is not written. Anything else is written as
 * an error.
 */
export function caught(error: unknown): void {
  if (trouble(error)) console.error(error)
}
