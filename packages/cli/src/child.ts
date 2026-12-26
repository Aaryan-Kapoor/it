// What It makes of a child it started and waited for with `spawnSync`.
import type { SpawnSyncReturns } from 'node:child_process'

/**
 * Whether a child that came back as ended after `ms` had not run for its whole limit, and so was
 * ended by something else. A limit that really ran out has always passed by the time the child
 * comes back, and the twentieth of a second allowed is for the clocks being read a little apart.
 */
export const cutShort = (ms: number, limit: number): boolean => ms < limit - 50

/**
 * What a child printed, where it ended well, as `execFileSync` gives it. Where it did not, this
 * throws, as `execFileSync` does: the error it could not be run or was ended with, or else one
 * that says how it ended, with its exit code as `status` and its signal as `signal`.
 */
export function printed(ran: SpawnSyncReturns<string>): string {
  if (ran.error) throw ran.error
  if (ran.status !== 0)
    throw Object.assign(new Error(ran.signal ? `ended by ${ran.signal}` : `ended with exit code ${ran.status}`), { status: ran.status, signal: ran.signal })
  return ran.stdout
}
