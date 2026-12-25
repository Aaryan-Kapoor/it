// What a person is told where Windows will not let one of It's locks be replaced. Windows can come
// to refuse that for good, of a file that had two names for a moment (`makeOnce`), and keeps to it
// until the computer is restarted. The person needs to know nothing of locks for that, and is told
// of no file: taken away while an It runs, a lock keeps nobody out any more. The log names it.

import { rmSync } from 'node:fs'
import path from 'node:path'
import { home, inHome, Problem, readJson, writePrivate } from './lib'

const MARK = Symbol('the lock that was refused')
/**
 * Marks the system's own error as the refusal to replace a lock, where it is Windows' and one that
 * was still so after `rename` had tried for three seconds. The error stays what it was, and is
 * counted and written down as before. Gives it back, to be thrown.
 */
export function refusedLock(err: unknown, file: string): unknown {
  if (process.platform !== 'win32' || !(err instanceof Error) || !['EPERM', 'EACCES', 'EBUSY'].includes(String((err as NodeJS.ErrnoException).code))) return err
  const inside = path.relative(home(), file)
  // One beside a program that is kept elsewhere is named by its own name alone
  return Object.assign(err, { [MARK]: inside.startsWith('..') || path.isAbsolute(inside) ? path.basename(file) : inside.split(path.sep).join('/') })
}
/** What the log says of such a refusal, with the file by its place in It's folder. Undefined for any other error. */
export function lockRefused(err: unknown): string | undefined {
  const file = (err as { [MARK]?: string } | null | undefined)?.[MARK]
  return file === undefined ? undefined : `${file} could not be replaced (${(err as NodeJS.ErrnoException).code})`
}

/** The word for it in the note of failed starts. */
export const LOCK_REFUSED = 'lock_refused'
// Shut down keeps what Windows has in its memory for the next start, unless the person has turned that off, and so keeps this
const RESTART = 'Restart the computer to clear this. Choose Restart and not Shut down, which may leave it as it is.'
const AGAIN = 'If it says this again after the restart, `it service logs` names the file.'
const WILL_NOT = 'Windows will not let It change one of its own files'

/** What to do where the background service cannot start for it. */
export const STARTS_AFTER = `${RESTART} It then starts by itself. ${AGAIN}`
/** What is said wherever It is asked for and is not running for that: by `it status` and `it service status`, and by a command that needs it. */
export const notRunningForIt = () => new Problem('It is not running, because Windows will not let it change one of its own files.', 'offline', STARTS_AFTER)
/** What they say where It runs and its connector alone is refused. */
export const CONNECTOR_REFUSED = `What is done on a page does not reach the agents on this computer, because ${WILL_NOT}. ${RESTART}`
/** What `it serve` says. `byItself` is whether the system starts It on this machine. */
export const cannotStart = (byItself: boolean) =>
  new Problem(`${WILL_NOT}, so It cannot start.`, LOCK_REFUSED, byItself ? STARTS_AFTER : `${RESTART} Then run \`it serve\` again. ${AGAIN}`)
/** What any other command says. It wrote nothing to the service's log, so that is not named. */
export const cannotDo = () => new Problem(`${WILL_NOT}, so it could not do this.`, LOCK_REFUSED, `${RESTART} Then run the command again.`)

// The service goes on where its connector alone is refused, and only the service knows why. It
// keeps that in a note of its own, for as long as it is so, which `it status` looks for.
const noteFile = () => inHome('connector-refused.json')
/** Notes that this service's connector is refused its lock, or takes the note away again. Nothing goes by it but what is said, so it is done without where it cannot be written. */
export function noteConnectorRefused(refused: boolean): void {
  try {
    if (refused) writePrivate(noteFile(), { pid: process.pid })
    else rmSync(noteFile(), { force: true })
  } catch {}
}
/** Whether a service that is still running has noted that. */
export function connectorRefused(): boolean {
  const pid = readJson<{ pid?: unknown }>(noteFile())?.pid
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}
