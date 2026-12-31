// What is said where this computer's clock was set back. The time in the backend's functions is
// never behind the newest record of the database, so that it stands where it was until the clock
// has come to it again. Till then the backend runs nothing that was asked for later or in the
// background, answers no question that asks the time, and fills no allowance: after a few
// requests every command is refused, no page is published or deleted and no notification sent.
// Nothing here can change that. It is said, with until when, in the log, by `it status`, by each
// command that is refused and on the site, by this one reckoning.

import { execFile } from 'node:child_process'
import os from 'node:os'

/** How far the database may be ahead of the clock before it is said. What was written down a moment ago may always be a little ahead. */
export const BEHIND_MS = 60_000

/** The moment the clock has to come to, as the database last said it. */
let stands = 0

/** Until when that lasts, by this computer's clock, or nothing where the clock is not behind. */
export const clockBehind = (now = Date.now()): number | undefined => (stands - now > BEHIND_MS ? stands : undefined)

/**
 * Asks the database for its time, and notes it. Asked once at each start of the service: a clock
 * that is set back by more than some minutes ends the backend program, and the service with it,
 * which is then started again. Nothing is learned from a backend that does not say, and
 * nothing waits for this.
 */
export async function askTime(time: () => Promise<unknown>, say: (line: string) => void, now: () => number = Date.now): Promise<void> {
  const said = await time().catch(() => undefined)
  stands = typeof said === 'number' && Number.isFinite(said) ? said : 0
  const behind = clockBehind(now())
  if (behind !== undefined)
    say(
      `backend: this computer's clock is ${Math.round((behind - now()) / 60_000)} minutes behind what is in the database, as after it was set back; until ${new Date(behind).toISOString()} most requests are refused, and notifications and deletions wait (clock_behind)`,
    )
}

/** A moment as a person at this computer reads it: the time, with the day where it is not today. */
export function momentHere(at: number, now = Date.now()): string {
  const time = new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (new Date(at).toDateString() === new Date(now).toDateString()) return time
  return `${time} on ${new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}`
}

/** What a person is told of it, with what they can do. */
export const behindSaid = (until: number, now = Date.now()): string =>
  `This computer’s clock was set back, and It can do little until it has come to ${momentHere(until, now)} again: most commands are refused, no notification is sent, and nothing is deleted. If the clock is wrong now, set it right. If it is right, It works again by itself then.`

/** For how long after the computer has started its clock may still be about to be set by the network's time, and how long that is waited for. */
const STARTED_S = 180
const SET_WITHIN_MS = 30_000

/**
 * Whether systemd says that the clock is to be set by the network's time and has not been yet. A
 * system that says nothing of it, as one with no systemd, says no.
 */
const notSet = (): Promise<boolean> =>
  new Promise((resolve) => {
    execFile('timedatectl', ['show', '-p', 'NTP', '-p', 'NTPSynchronized'], { encoding: 'utf8', timeout: 5_000 }, (err, said) =>
      resolve(!err && /^NTP=yes$/m.test(said) && /^NTPSynchronized=no$/m.test(said)),
    )
  })

/** What a test stands in for: the system, for how long the computer has run, and what systemd says. */
interface Started {
  linux?: boolean
  up?: number
  asked?: () => Promise<boolean>
}
/** Whether this is a Linux computer that has only just started and whose clock is still to be set by the network's time. */
export const clockUnset = async ({ linux = process.platform === 'linux', up = os.uptime(), asked = notSet }: Started = {}): Promise<boolean> =>
  linux && up <= STARTED_S && (await asked())

/**
 * Waits, at a start just after that of a Linux computer, until the clock has been set by the
 * network's time, and says first that it does. A computer that also runs Windows keeps the time
 * of its place in its own clock, and Linux takes that for the time of the world: at each start
 * its clock is hours ahead until the network has set it back. What It would have written down in
 * those seconds, it would wait hours for. Where there is no network the wait is half a minute.
 */
export async function clockSet(
  waits: () => void,
  signal?: AbortSignal,
  { wait = 500, within = SET_WITHIN_MS, ...started }: Started & { wait?: number; within?: number } = {},
): Promise<void> {
  if (!(await clockUnset(started))) return
  waits()
  const until = performance.now() + within
  do await new Promise((resolve) => setTimeout(resolve, wait))
  while (!signal?.aborted && performance.now() < until && (await clockUnset(started)))
}

/** What is said of It meanwhile, by a command that finds it not running where it starts by itself, and what to do. Run then, a setup would only wait as well. */
export const STARTS_ONCE_SET = {
  is: 'It has not started yet: this computer has just started, and It waits for the network to set the clock first.',
  todo: 'It starts by itself, within about half a minute. Ask again then.',
}
