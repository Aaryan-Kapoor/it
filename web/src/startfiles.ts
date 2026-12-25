// A start with files, in the backend's five steps: the start is asked for with the files named,
// which makes its workspace but not the start, and nobody sees it; It is asked to take the files;
// each that It does not have whole is uploaded through the door; It is asked again, which finds
// them all; and the start is asked for once more with their record, and only now is made. The
// start's one id goes with every step, so that each may be done again after a lost connection or
// a second press, and goes on from where it stopped.
import type { ConvexReactClient } from 'convex/react'
import { askTwice } from './backend'
import { api, type Id, refusal } from './lib'
import { orWaits } from './notifications'
import { type Carried, carried, settled, thisSession, upload } from './outbox'

/** What a start is asked with, as `workspaces.start` takes it. The model and the effort, the app's own words for them, are left out for the app's own default, and the screen for the one it is started from. */
export interface StartAsk {
  machineId: Id<'machines'>
  harness: string
  via?: 't3'
  folder: string
  mode?: string
  model?: string
  effort?: string
  prompt: string
  displayKey: string
  /** The screen it is to appear on once its agent opens a page, where that is not the one it was started from. */
  showOn?: Id<'displays'>
  clientId: string
}

/** How far a start has got, for the composer to show: its files sent so far, from 0 to 1, and whether it waits for It, which may be `there` as far as the connection says, and not answer. */
export interface StartGoing {
  sent: number
  waiting: boolean
  there?: boolean
}

/** What each start's files are, by its id: read once, however often the start is sent. */
const described = new Map<string, Promise<Carried[]>>()

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** How many times trouble on the way (no connection, It not answering) is waited out before the person is told. */
const TRIES = 8

/**
 * Starts a workspace, with files where there are any, and answers its id once the start is made.
 * `hear` is told how far the files have got. Trouble that says nothing of the start is waited out
 * a few times, a little longer each time, while `still` says the composer is there; a refusal for good
 * is thrown as it came, and so is trouble that lasted.
 */
export async function startWith(
  convex: ConvexReactClient,
  ask: StartAsk,
  files: readonly File[],
  hear: (g: StartGoing) => void = () => {},
  still: () => boolean = () => true,
): Promise<{ key: string }> {
  const session = thisSession()
  const expected = session ? { expectedSession: session } : {}
  /**
   * What is asked of It for the start. Where it waits, the composer says so in its own place: at once
   * where It cannot be reached, and after a few seconds where it only has not answered, as anything
   * pressed does (`orWaits`).
   */
  const waited = async <T>(asked: Promise<T>): Promise<T> => {
    let told = false
    const tell = (is: boolean) => {
      told = true
      hear({ sent: 0, waiting: true, there: is })
    }
    const there = () => convex.connectionState().isWebSocketConnected
    if (!there()) tell(false)
    try {
      return await orWaits(asked, { tell: () => tell(there()) })
    } finally {
      if (told) hear({ sent: 0, waiting: false })
    }
  }
  if (!files.length) {
    // Under the one id it is the same start, so it is asked once more where the first asking met trouble, as with something the machine said in that moment
    return waited(askTwice(convex, (calls) => calls.mutation(api.workspaces.start, { ...ask, ...expected }), still))
  }
  if (!described.has(ask.clientId)) described.set(ask.clientId, carried([...files]))
  const what = await described.get(ask.clientId)!
  const total = what.reduce((n, f) => n + f.size, 0)
  for (let tries = 0; ; tries++) {
    try {
      // (1) The workspace, held for its files, or the start already made where it was asked for before
      const first = await waited(convex.mutation(api.workspaces.start, { ...ask, files: what, ...expected }))
      if (!first.attachment) {
        described.delete(ask.clientId)
        return { key: first.key }
      }
      // (2) to (4): It takes the files, the uploads, and It finds them whole
      for (let round = 0; ; round++) {
        const taken = await waited(convex.action(api.files.prepare, { workspace: first.key, clientActionId: ask.clientId, files: what, ...expected }))
        if (taken.stored) break
        if (round >= 2) throw Object.assign(new Error('The files were not all taken.'), { trouble: true })
        let again = false
        for (const n of taken.missing ?? what.map((_, i) => i + 1)) {
          const before = what.slice(0, n - 1).reduce((t, f) => t + f.size, 0)
          if (
            (await upload(n, files[n - 1]!, what[n - 1]!, taken.grant!, (sent) => hear({ sent: total ? (before + sent) / total : 1, waiting: false }))) ===
            'again'
          ) {
            again = true
            break
          }
        }
        if (!again) hear({ sent: 1, waiting: false })
      }
      // (5) The start, made with them
      const made = await waited(convex.mutation(api.workspaces.start, { ...ask, attachment: first.attachment, ...expected }))
      described.delete(ask.clientId)
      return { key: made.key }
    } catch (err) {
      const r = refusal(err) as ReturnType<typeof refusal> & { off?: unknown; paused?: unknown; notPaired?: unknown }
      // Gone for good, or refused for something about the start or its machine: said as it came
      if (settled(err) || ['limit', 'forbidden', 'rate_limited'].includes(r.code) || r.off || r.paused || r.notPaired) {
        if (settled(err)) described.delete(ask.clientId)
        throw err
      }
      if (tries >= TRIES || !still()) throw err
      hear({ sent: 0, waiting: true })
      await sleep(Math.min(1000 * 2 ** tries, 15_000))
    }
  }
}
