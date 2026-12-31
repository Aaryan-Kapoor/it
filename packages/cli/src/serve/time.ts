// What is said where this computer's clock was set back. The time in the backend's functions is
// never behind the newest record of the database, so that it stands where it was until the clock
// has come to it again. Till then the backend runs nothing that was asked for later or in the
// background, answers no question that asks the time, and fills no allowance: after a few
// requests every command is refused, no page is published or deleted and no notification sent.
// Nothing here can change that. It is said, with until when, in the log, by `it status`, by each
// command that is refused and on the site, by this one reckoning.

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
