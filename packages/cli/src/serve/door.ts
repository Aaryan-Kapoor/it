// The door is the native program's: `it serve` (packages/it/src/serve) listens, serves the site and
// the pages, and passes on what is the backend's. This program is started by it, has no door of its
// own, and goes by two files in It's folder: what the door is to be stands in the settings, which
// `it network`, `it https` and the site change, and how it stands the door writes here.
import { rmSync } from 'node:fs'
import { inHome, Problem, readJson, writePrivate } from '../lib'
import type { ServiceConfig } from './config'

/** How the door stands, as it last wrote it. */
export interface Door {
  /** The program that has it. */
  pid: number
  port: number
  /** Whether it answers at all: this machine, and with `network` other machines too, of the tailnet alone or of the internet as well. */
  open: boolean
  network: boolean
  tailnet: boolean
  internet: boolean
  /** The name it answers at over https, through Tailscale. */
  https?: string
  /** What the settings asked for when it last looked at them. */
  asked: Required<Pick<ServiceConfig, 'network' | 'tailnet' | 'internet'>>
  /** Why it could not be as that says, and at which port. */
  cannot?: { port: number; code: string }
}
export const doorFile = () => inHome('door.json')

/**
 * The program that has the door and started this one, by its number, which it says on Linux and
 * macOS: by the time this one asks, that may be gone, and another its parent.
 */
export const startedBy = Number(process.env.IT_DOOR) || process.ppid
delete process.env.IT_DOOR

/**
 * Tells the door whether It's own backend answers at the backend's ports, by its number, which
 * the door goes by for as long as it runs. Where this is not said the door passes nothing on and
 * believes no key: whoever has an account on this machine can listen at those ports while It's
 * backend does not.
 */
export const backed = (is: boolean): void => {
  const file = inHome('backed.json')
  if (is) writePrivate(file, { door: startedBy })
  else rmSync(file, { force: true })
}

/** Whether a program runs. One that may not be asked about does. */
export const runs = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}
/** How the door stands now, or nothing where no program has one open here: a note may be left from one that has ended. */
export function doorNow(): Door | null {
  const door = readJson<Door>(doorFile())
  return typeof door?.pid === 'number' && typeof door.open === 'boolean' && door.asked && runs(door.pid) ? door : null
}

const HINT = 'It listens on one port and on the one after it. Stop whatever is using this one, or choose another first port by setting IT_PORT.'
/**
 * Waits for the door that was opened just before this program was started, and gives why where it
 * cannot be: another program has one of its ports.
 *
 * Where another service has the door of this folder, none is opened here, and what it says there
 * stays: this one's door would have taken that away as it took the folder. Whether that service
 * lives is not asked by its number, which says nothing where it is in another container. Nothing is
 * waited for then: whoever has the folder is found by the backend's lock, and said by that.
 */
export async function doorOpened(signal: AbortSignal, ms = 20_000, others = 3000): Promise<void> {
  const began = Date.now()
  for (const until = began + ms; !signal.aborted; await new Promise((resolve) => setTimeout(resolve, 25))) {
    const door = doorNow()
    if (door?.open) return
    const by = readJson<Door>(doorFile())?.pid
    if (by !== undefined && by !== startedBy && Date.now() - began >= others) return
    if (door?.cannot?.code === 'EADDRINUSE')
      throw new Problem(`Port ${door.cannot.port} is already in use on this machine, so It cannot listen on it.`, 'port_taken', HINT)
    if (door?.cannot) throw new Problem(`It could not listen on port ${door.cannot.port} (${door.cannot.code}).`, 'cannot_listen', HINT)
    if (Date.now() > until) throw new Problem('It has no door here: this program is started by `it serve`, which has it.', 'cannot_listen', 'Run `it serve`.')
  }
}
