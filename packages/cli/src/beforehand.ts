// What an update asked for on the site has the new program fetch before that takes this one's
// place. A version of It names the release of the backend program it runs. Where that is not on
// this machine yet it is 50 to 65 MB to fetch, and It cannot answer anyone until it is there.
// Fetched by the service as it starts, it keeps It away from everyone for that long, and for as
// long as the line is down where it is. So the new program is asked for it once it has been
// tried, with nothing replaced yet and this It still answering.
import { execFile } from 'node:child_process'
import { home, Problem } from './lib'

/** What the new program answered: whether it fetched anything, and where it could not, the code of why. */
export interface Fetched {
  fetched: boolean
  problem?: string
}
/** How many times it is asked where it could not reach the place it fetches from, and how long is left before each time after the first. */
const TRIES = 3
const BETWEEN_MS = 10_000

/** Asks a program to fetch the backend program it runs. Nothing where it did not say how that went, as one that ended on its own, was cut off by `within`, or knows no such command. */
export function askToFetch(program: string, within: number): Promise<Fetched | null> {
  return new Promise((resolve) => {
    const env = { ...process.env, IT_HOME: home() }
    const child = execFile(
      program,
      ['service', 'fetch'],
      { timeout: Math.max(1, Math.round(within)), killSignal: 'SIGKILL', windowsHide: true, env },
      (_, out) => {
        process.off('exit', end)
        try {
          const said = JSON.parse(String(out)) as Partial<Record<keyof Fetched, unknown>> | null
          if (typeof said?.fetched !== 'boolean') return resolve(null)
          resolve({ fetched: said.fetched, ...(typeof said.problem === 'string' && /^\w{1,40}$/.test(said.problem) ? { problem: said.problem } : {}) })
        } catch {
          resolve(null)
        }
      },
    )
    // It does not outlive the service that asked: one that is stopped to be uninstalled would be fetched for into its folder again
    const end = () => void child.kill('SIGKILL')
    process.on('exit', end)
  })
}

/**
 * Has the new program (`program`, of version `to`) fetch the backend program it runs, where that
 * is not here yet, until `until` by `performance.now()` at the latest.
 *
 * Where the new program says that it cannot be had, this throws, and the update ends there with
 * nothing changed: the service would meet the same as it starts, and nobody would be answered
 * until that was over. Where it does not say how it went, the update goes on, and the service
 * fetches it as it starts: nothing that is wrong with the asking keeps an It from being updated.
 */
export async function backendBeforehand(
  program: string,
  to: string,
  { until, say, ask = askToFetch, between = BETWEEN_MS }: { until: number; say: (line: string) => void; ask?: typeof askToFetch; between?: number },
): Promise<void> {
  const began = performance.now()
  for (let tries = 1; ; tries++) {
    // A program the system refuses to start at all may be told of by a throw, which is no answer either
    const said = await ask(program, until - performance.now()).catch(() => null)
    if (!said) return say(`whether the backend program of ${to} is here could not be learned, and it is seen to as that starts`)
    if (!said.problem) {
      if (said.fetched) say(`the backend program of ${to} was fetched in ${Math.round((performance.now() - began) / 1000)} seconds, while this version went on`)
      return
    }
    if (said.problem === 'offline' && tries < TRIES && performance.now() + between < until) {
      await new Promise((r) => setTimeout(r, between))
      continue
    }
    say(`the backend program of ${to} could not be fetched (${said.problem}), so nothing was changed`)
    const full = said.problem === 'ENOSPC' || said.problem === 'EDQUOT'
    throw new Problem(
      `The backend program that It ${to} runs could not be fetched (${said.problem}), so nothing was changed.`,
      said.problem === 'offline' ? 'offline' : 'upgrade_program',
      full
        ? 'It takes about 200 MB on this machine’s disk. Make room for it, then request the update again.'
        : said.problem === 'offline'
          ? 'Check that this machine is online and can reach the place it is fetched from, then request the update again. If this happens again, run `it upgrade` on this machine, which waits longer.'
          : 'Request the update again. If this happens again, run `it upgrade` on this machine, which says more.',
    )
  }
}
