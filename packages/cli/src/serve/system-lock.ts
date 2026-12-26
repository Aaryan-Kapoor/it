// A lock that the system itself keeps for as long as a program lives, and lets go of when the
// program ends, however it ends: by a kill, a crash or a power cut. It holds between containers
// of one computer that share the folder, where neither sees the other's processes.
//
// It is SQLite's lock on a small empty database, which both runtimes have: Bun, which the
// installed program runs on, and Node. Nothing is ever written to that database. A runtime that
// has no SQLite keeps no such lock, and whoever asks is told that it is not known.
import { closeSync, existsSync, openSync } from 'node:fs'

interface Database {
  exec(sql: string): unknown
  close(): void
}

/** Opens a database that is there. */
function open(file: string): Database {
  if (process.versions.bun) {
    const { Database: Its } = process.getBuiltinModule('bun:sqlite') as unknown as { Database: new (file: string) => Database }
    return new Its(file)
  }
  // Some versions of Node say of SQLite, once, that it is an experiment, which is nothing to whoever runs It
  const { emitWarning } = process
  process.emitWarning = () => {}
  try {
    const { DatabaseSync: Its } = process.getBuiltinModule('node:sqlite') as unknown as { DatabaseSync: new (file: string) => Database }
    return new Its(file)
  } finally {
    process.emitWarning = emitWarning
  }
}

/** The lock on that file, or `busy` where another program has it. Undefined where neither can be told. */
function lock(file: string): Database | 'busy' | undefined {
  let its: Database | undefined
  try {
    its = open(file)
    // Whoever only asks after the lock has it for a moment, and two that ask in the same moment are each refused by the other.
    // So it is tried again for a fifth of a second before another program is said to have it
    its.exec('PRAGMA busy_timeout = 200')
    // No journal in a file beside it
    its.exec('PRAGMA journal_mode = MEMORY')
    its.exec('BEGIN EXCLUSIVE')
    return its
  } catch (err) {
    try {
      its?.close()
    } catch {}
    // SQLITE_BUSY, as each runtime says it
    const { code, errcode } = err as { code?: unknown; errcode?: unknown }
    return code === 'SQLITE_BUSY' || errcode === 5 ? 'busy' : undefined
  }
}

/**
 * The locks this program keeps, by their files. They are named here for as long as they are kept:
 * Bun closes a database that nothing in the program names any more, and the lock would be gone
 * while the program lives. And such a file is not opened again here: the system lets go of every
 * lock a program has on a file as soon as the program closes that file, whichever time it opened it.
 */
const mine = new Map<string, Database>()

/** Takes the lock on a file for as long as this program lives, making the file where there is none. Answers how to let go of it, or undefined where it was not had, as where this program keeps it already. */
export function keep(file: string): (() => void) | undefined {
  if (mine.has(file)) return undefined
  let had: ReturnType<typeof lock>
  try {
    closeSync(openSync(file, 'a', 0o600))
    had = lock(file)
  } catch {}
  if (had === undefined || had === 'busy') return undefined
  const its = had
  mine.set(file, its)
  return () => {
    if (mine.get(file) !== its) return
    mine.delete(file)
    try {
      its.close()
    } catch {}
  }
}

/** Whether a program keeps the lock on a file at this moment, this one or another. Undefined where that cannot be told, as where the file is not there. */
export function isKept(file: string): boolean | undefined {
  if (mine.has(file)) return true
  if (!existsSync(file)) return undefined
  const had = lock(file)
  if (had === undefined) return undefined
  if (had === 'busy') return true
  had.close()
  return false
}
