// How the backend's database writes. SQLite keeps what a change needs to be whole either in a
// journal, which it makes, writes to the disk twice and removes again for every change, or in a
// log written ahead of the database, to which a change is added with one write to the disk. The
// backend program chooses neither and takes the one the database itself is noted to use, which
// for a new one is the journal. On most disks nearly all the time a small change takes is that
// journal. So It notes the log in the database, while no program has it open.
//
// The log is only for a folder of this machine's own. SQLite keeps an index of it in memory that
// is mapped from a file beside the database, which a network's folder may not carry. So it is
// chosen only where the system says that the folder is on a kind of disk known to carry it, it
// has to prove itself before the program is started on it, and whatever is not as expected puts
// the journal back.
//
// The program carries a release of SQLite in which a log can be damaged where two connections
// write to one database at the same instant (https://sqlite.org/wal.html#walresetbug). It has one
// connection, and this file opens one only where the caller holds the folder and no program runs
// on it. Nothing else of It's may open the database.
import { spawnSync } from 'node:child_process'
import { closeSync, lstatSync, openSync, readSync, realpathSync, statfsSync, statSync } from 'node:fs'
import path from 'node:path'
import { diskOf } from '../win32'

interface Statement {
  get(...values: number[]): Record<string, unknown> | null | undefined
  finalize?(): void
}
interface Database {
  exec(sql: string): void
  prepare(sql: string): Statement
  close(): void
}

/** Opens the database with whichever SQLite the program It runs under has, never one that is not there. */
function open(file: string): Database {
  const builtin = (name: string) => process.getBuiltinModule(name) as unknown as Record<string, new (file: string, how: object) => Database>
  return 'Bun' in globalThis
    ? new (builtin('bun:sqlite').Database!)(file, { readwrite: true, create: false })
    : new (builtin('node:sqlite').DatabaseSync!)(file, {})
}

/** Runs one statement and gives the values of its first row. */
function row(db: Database, sql: string): unknown[] {
  const statement = db.prepare(sql)
  try {
    return Object.values(statement.get() ?? {})
  } finally {
    // A statement still held keeps Bun's database open after it is closed
    statement.finalize?.()
  }
}

/** Something that did not go as it has to, with why in a code. */
class Unproven extends Error {}
const must = (is: boolean, why: string) => {
  if (!is) throw new Unproven(why)
}
/** Why something failed, in a code: never an error's own words, which may name a folder. */
function code(err: unknown): string {
  if (err instanceof Unproven) return err.message
  const { errcode, errno, code: word } = err as { errcode?: unknown; errno?: unknown; code?: unknown }
  // SQLite's own number, under the name each of the two modules gives it
  const number = typeof errcode === 'number' ? errcode : String(word).startsWith('SQLITE') && typeof errno === 'number' ? errno : undefined
  if (number !== undefined) return `sqlite_${number}`
  return /^E[A-Z0-9_]{2,30}$/.test(String(word)) ? String(word) : 'error'
}

/**
 * Linux's numbers for the kinds of disk that are the machine's own and map a file for more than
 * one program alike: ext2 to ext4, XFS, Btrfs, F2FS, ZFS, bcachefs, tmpfs, and overlayfs, which
 * containers have over one of those. What is not here is left alone: network folders, FUSE, which
 * may be anything, and 9p, by which WSL 2 shows the folders of Windows.
 */
const LINUX_DISKS = new Set([0xef53, 0x58465342, 0x9123683e, 0xf2f52010, 0x2fc12fc1, 0xca451a4e, 0x01021994, 0x794c7630])

/** Where the disks of a Mac are that the log is fit for, by what `mount` there says: its own, with one of its own two file systems. */
export const macDisks = (said: string): { at: string }[] =>
  said.split('\n').flatMap((line) => {
    const [, at, noted] = /^.* on (\/.*) \((?:apfs|hfs)((?:, [^,()]+)*)\)$/.exec(line) ?? []
    return at && noted?.split(', ').includes('local') ? [{ at }] : []
  })

/**
 * The names that the best known programs which carry a folder to other computers give theirs. They
 * carry it file by file, so a database and its log could come to another computer that do not
 * belong together. One that is not known by its name is not seen, and a folder that only has such
 * a name loses nothing but the log.
 */
const CARRIED = /^(OneDrive( - .+)?|Dropbox( \(.+\))?|iCloudDrive|Mobile Documents|CloudStorage|Google Drive|My Drive)$/i

/**
 * Why the log is not for the database in this folder, in a code, or undefined where it is. It is
 * only where the system says so: what cannot be told is a reason as well.
 */
export function unfit(file: string): string | undefined {
  try {
    // The log goes by the database's name. One with a second name has a second log, and whoever
    // opened it by the other name would miss whatever is in this one.
    const its = lstatSync(file)
    if (its.isSymbolicLink() || its.nlink > 1) return 'linked'
    // Where a drive's letter or a link leads, which for a share of another machine is a name that begins with two of these
    const folder = realpathSync.native(path.dirname(file))
    if (folder.split(path.sep).some((name) => CARRIED.test(name))) return 'carried'
    if (process.platform === 'win32') {
      if (folder.startsWith('\\\\')) return 'network'
      const disk = diskOf(folder)
      if (!disk) return 'not_told'
      return disk.fixed && (disk.kind === 'NTFS' || disk.kind === 'ReFS') ? undefined : 'disk'
    }
    if (process.platform === 'darwin') {
      const { status, stdout } = spawnSync('/sbin/mount', [], { encoding: 'utf8', timeout: 5000, env: { LC_ALL: 'C' } })
      if (status !== 0) return 'not_told'
      const on = statSync(folder).dev
      // Only the disks that would do are looked at: a look at a network's may never come back, where the other machine has gone
      return macDisks(stdout).some(({ at }) => statSync(at, { throwIfNoEntry: false })?.dev === on) ? undefined : 'disk'
    }
    if (process.platform !== 'linux') return 'not_told'
    return LINUX_DISKS.has(statfsSync(folder).type >>> 0) ? undefined : 'disk'
  } catch (err) {
    return code(err)
  }
}

/**
 * Whether the database is noted to use the log, read from the two bytes of its header that say so
 * and with no connection to it. Undefined for a file that is no database of SQLite's, or none yet.
 */
export function writesAhead(file: string): boolean | undefined {
  const head = Buffer.alloc(20)
  const fd = openSync(file, 'r')
  try {
    if (readSync(fd, head, 0, 20, 0) !== 20 || head.toString('latin1', 0, 16) !== 'SQLite format 3\0') return undefined
  } finally {
    closeSync(fd)
  }
  return head[18] === 2 && head[19] === 2
}
const logged = (file: string): number => {
  try {
    return statSync(`${file}-wal`).size
  } catch {
    return 0
  }
}

/**
 * Whether another program holds the log, or its index, so that nothing else may write to it, as a
 * backup or a scanner of files on Windows can. Neither SQLite nor the backend program can open the
 * database then. No other system has such a hold. The files are opened and closed again, unread.
 */
const held = (file: string): boolean =>
  process.platform === 'win32' &&
  ['-wal', '-shm'].some((end) => {
    try {
      closeSync(openSync(file + end, 'r+'))
      return false
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EBUSY'
    }
  })

/** For how long another program is waited for that holds the log. A scanner has long gone by then. */
const HELD_MS = 60_000
/**
 * Waits until no other program holds the database's log, or its time is over, or the service is
 * asked to stop. A program started on the database before that ends at once, and whatever starts
 * It again may wait far longer than the other program needed. `look` and `pause` are what a test
 * stands in for.
 */
export async function letGo(
  file: string,
  say: (line: string) => void,
  signal?: AbortSignal,
  look: (file: string) => boolean = held,
  pause = 1000,
): Promise<void> {
  if (!look(file)) return
  say('backend: another program holds the database’s log, and is waited for, for a minute at most (log_held)')
  for (const until = Date.now() + HELD_MS; Date.now() < until && !signal?.aborted; ) {
    await new Promise((resolve) => setTimeout(resolve, pause))
    if (!look(file)) return
  }
}

/**
 * Opens the database, does something with it and closes it, whatever happens. `alone` is said
 * before anything else is, since the first look at a database that has a log is what maps its
 * index: with it SQLite keeps that index to itself, and needs no file for it.
 */
function on<T>(file: string, work: (db: Database) => T, alone = false): T {
  const db = open(file)
  try {
    if (alone) db.exec('PRAGMA locking_mode = EXCLUSIVE')
    // One that something else holds for a moment, as a scanner of files may, is waited for
    db.exec('PRAGMA busy_timeout = 2000')
    db.exec('PRAGMA synchronous = FULL')
    return work(db)
  } finally {
    db.close()
  }
}

/** Puts every change that is in the log into the database, and leaves the log empty. */
const emptied = (db: Database) => must(row(db, 'PRAGMA wal_checkpoint(TRUNCATE)')[0] === 0, 'not_emptied')

/** Notes the log in the database, and has it prove itself: a change is written to it, put into the database, and found by a second look. */
function choose(file: string): void {
  const version = on(file, (db) => {
    must(row(db, 'PRAGMA journal_mode = WAL')[0] === 'wal', 'refused')
    // A number of the database's own that the backend program has no use for, written as it is: it changes nothing, and is a change like any other to SQLite
    const [version] = row(db, 'PRAGMA user_version')
    must(Number.isInteger(version), 'unread')
    db.exec(`PRAGMA user_version = ${version}`)
    must(logged(file) > 0, 'not_logged')
    const [busy, wrote, moved] = row(db, 'PRAGMA wal_checkpoint(PASSIVE)')
    must(busy === 0 && Number(wrote) > 0 && wrote === moved, 'not_moved')
    emptied(db)
    return version
  })
  on(file, (db) => {
    must(row(db, 'PRAGMA journal_mode')[0] === 'wal', 'not_kept')
    must(row(db, 'PRAGMA user_version')[0] === version && Number(row(db, 'SELECT count(*) FROM sqlite_schema')[0]) > 0, 'unread')
  })
}

/**
 * Puts the journal back. The log is emptied first. SQLite would do that as well, and then remove
 * the file, but it says nothing where the file stays: where another program holds it on Windows,
 * and always with the SQLite of macOS, which is the one Bun has there. A log left whole beside a
 * database that is noted to keep a journal is used all the same by whoever opens it next. An empty
 * one is none.
 */
function goBack(file: string): void {
  // Alone, so that a folder that cannot carry the log can be left as well
  on(
    file,
    (db) => {
      emptied(db)
      must(row(db, 'PRAGMA journal_mode = DELETE')[0] === 'delete', 'refused')
    },
    true,
  )
}

/**
 * Has the database write ahead where its folder is fit for it, and not where it is not, and
 * leaves its log empty. It is called while the caller holds the folder and no program has the
 * database open: before the backend program is started, and after it has ended.
 *
 * That a database keeps its journal is said before a start and not again as it stops, and not
 * where the system cannot be asked about the disk, as Windows cannot by Node: nothing was found
 * out there, and nothing is other than it was.
 * It never throws, and never stands in the way of a start: a database it could do nothing with
 * is left to the program as it is, which reads either kind. A database that is as it should be
 * is not opened, so such a start or stop changes no byte of it.
 */
export function writeAhead(
  file: string,
  say: (line: string) => void,
  when: 'start' | 'stop' = 'start',
  fit: (file: string) => string | undefined = unfit,
): void {
  let now: boolean | undefined
  try {
    now = writesAhead(file)
    if (now === undefined) return
    const why = fit(file)
    if (why === undefined && now) {
      if (logged(file) > 0) on(file, emptied)
      return
    }
    if (why === undefined) {
      choose(file)
      say('backend: the database writes ahead from now on (write_ahead)')
      return
    }
    if (now) goBack(file)
    if (now || (when === 'start' && why !== 'not_told')) say(`backend: the database ${now ? 'goes back to' : 'keeps'} its journal (${why})`)
  } catch (err) {
    // It does write ahead then, and is left as it is
    if (now && held(file)) {
      say(`backend: another program holds the database’s log (log_held, ${code(err)})`)
      return
    }
    let after = ''
    try {
      if (now !== undefined && writesAhead(file)) goBack(file)
    } catch (again) {
      after = `, and could not go back, ${code(again)}`
    }
    say(`backend: the database does not write ahead (${code(err)}${after})`)
  }
}
