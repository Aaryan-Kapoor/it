// How the backend's database is told to write (`src/serve/write-ahead.ts`), on databases of
// this file's own. CI runs it under Node with the others and under Bun, whose own SQLite the
// standalone program uses.
import { spawn } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { letGo, macDisks, unfit, writeAhead, writesAhead } from './src/serve/write-ahead'

const bun = 'Bun' in globalThis
let folder: string
let file: string
let said: string[]
const say = (line: string) => void said.push(line)
const FIT = () => undefined
const open = (at = file) => {
  const sqlite = process.getBuiltinModule(bun ? 'bun:sqlite' : 'node:sqlite') as any
  return bun ? new sqlite.Database(at) : new sqlite.DatabaseSync(at)
}
/** What the database holds, by a connection of its own. */
const rows = (at = file): number => {
  const db = open(at)
  try {
    const all = db.prepare('SELECT count(*) AS n FROM documents')
    const { n } = all.get() as { n: number }
    all.finalize?.()
    return n
  } finally {
    db.close()
  }
}
/** How large the log beside a database is, where none is as large as one that is empty. */
const log = (at = file): number => (existsSync(`${at}-wal`) ? statSync(`${at}-wal`).size : 0)
/** The way the database is kept by whoever opens it next, which is not always the one its header is noted to have. */
const kept = (at = file): string => {
  const db = open(at)
  try {
    const mode = db.prepare('PRAGMA journal_mode')
    const said = Object.values(mode.get())[0] as string
    mode.finalize?.()
    return said
  } finally {
    db.close()
  }
}
/** The database and its log as a program that is ended by force leaves them, with a third row that is only in the log. */
const cutOff = (): string => {
  writeAhead(file, say, 'start', FIT)
  const db = open()
  db.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO documents (json_value) VALUES ('three')")
  const left = path.join(folder, 'left.sqlite3')
  copyFileSync(file, left)
  copyFileSync(`${file}-wal`, `${left}-wal`)
  db.close()
  said = []
  return left
}
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-write-ahead-'))
  file = path.join(folder, 'db.sqlite3')
  said = []
  const db = open()
  db.exec("CREATE TABLE documents (id INTEGER PRIMARY KEY, json_value TEXT); INSERT INTO documents (json_value) VALUES ('one'), ('two')")
  db.close()
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

test('a database that keeps a journal is noted to write ahead, with all it held, and is left alone from then on', () => {
  expect(writesAhead(file)).toBe(false)
  writeAhead(file, say, 'start', FIT)
  expect([writesAhead(file), rows(), said]).toEqual([true, 2, ['backend: the database writes ahead from now on (write_ahead)']])
  // Nothing is left beside it but at most an empty log, which the SQLite of macOS does not remove, so the one file has everything
  expect([log(), existsSync(`${file}-journal`)]).toEqual([0, false])
  const bytes = readFileSync(file)
  writeAhead(file, say, 'start', FIT)
  expect([readFileSync(file).equals(bytes), said.length]).toEqual([true, 1])
})

test('what is still in the log when a program is ended by force goes into the database, and the log is left empty', () => {
  const left = cutOff()
  expect(readFileSync(left).includes('three')).toBe(false)
  writeAhead(left, say, 'start', FIT)
  expect(readFileSync(left).includes('three')).toBe(true)
  expect(log(left)).toBe(0)
  expect([rows(left), said]).toEqual([3, []])
})

/** Another program that has the log open, on Windows, and lets others do no more than `share` says, until it is told to let go. */
const holding = async (at: string, share: string) => {
  const other = spawn('powershell.exe', [
    '-NoProfile',
    '-Command',
    `$f = [IO.File]::Open('${at}-wal', 'Open', 'Read', '${share}'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close()`,
  ])
  const gone = new Promise<void>((resolve) => other.once('exit', () => resolve()))
  await new Promise<void>((resolve) => other.stdout.once('data', () => resolve()))
  return () => {
    if (!other.stdin.writableEnded) other.stdin.end('\n')
    return gone
  }
}

test('a log that another program holds is looked at again until it is let go, and a service asked to stop waits no longer', async () => {
  const left = [true, true, true, false]
  await letGo(file, say, undefined, () => left.shift()!, 1)
  expect([left, said]).toEqual([[], [expect.stringMatching(/^backend: another program holds the database’s log, and is waited for/)]])
  const stop = new AbortController()
  let looks = 0
  const look = () => {
    if (++looks === 3) stop.abort()
    return looks < 100
  }
  await letGo(file, say, stop.signal, look, 1)
  expect(looks).toBe(3)
  // One that nobody holds is not waited for, and nothing is said of it
  said = []
  await letGo(file, say)
  expect(said).toEqual([])
})

test.skipIf(process.platform !== 'win32')(
  'a program on Windows that shuts others out of the log is told as that, is waited for, and leaves everything there',
  async () => {
    for (const [before, share] of ['None', 'Read'].entries()) {
      const left = cutOff()
      const release = await holding(left, share)
      try {
        writeAhead(left, say, 'start', FIT)
        expect([share, said]).toEqual([share, [expect.stringMatching(/^backend: another program holds the database’s log \(log_held, sqlite_\d+\)$/)]])
        expect([writesAhead(left), log(left) > 0]).toEqual([true, true])
        let over = false
        const waited = letGo(left, say, undefined, undefined, 50).then(() => (over = true))
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(over).toBe(false)
        await release()
        await waited
      } finally {
        await release()
      }
      writeAhead(left, say, 'start', FIT)
      // Each of the two rounds adds a row to the database it begins from
      expect([log(left), rows(left)]).toEqual([0, 3 + before])
    }
  },
)

// With the SQLite of macOS, which Bun has there, the first of these is the second: the log's file stays
test('a database that goes back to its journal leaves nothing in the log, and the next to open it keeps a journal', () => {
  const left = cutOff()
  writeAhead(left, say, 'start', () => 'disk')
  expect([log(left), kept(left), rows(left), said]).toEqual([0, 'delete', 3, ['backend: the database goes back to its journal (disk)']])
})

test.skipIf(process.platform !== 'win32')('so it does where another program keeps the log from being removed, as a scanner of files may', async () => {
  const left = cutOff()
  const release = await holding(left, 'ReadWrite')
  try {
    writeAhead(left, say, 'start', () => 'disk')
    expect([existsSync(`${left}-wal`), log(left), kept(left), rows(left)]).toEqual([true, 0, 'delete', 3])
  } finally {
    await release()
  }
})

test('where the folder is not fit for the log the journal stays, and one that writes ahead there goes back to it with all it holds', () => {
  const bytes = readFileSync(file)
  writeAhead(file, say, 'start', () => 'network')
  expect([readFileSync(file).equals(bytes), said]).toEqual([true, ['backend: the database keeps its journal (network)']])
  // Said once for each start, and not again as it stops
  writeAhead(file, say, 'stop', () => 'network')
  expect(said.length).toBe(1)
  writeAhead(file, say, 'start', FIT)
  said = []
  writeAhead(file, say, 'start', () => 'disk')
  expect([writesAhead(file), rows(), said]).toEqual([false, 2, ['backend: the database goes back to its journal (disk)']])
})

test('a folder in which the log cannot prove itself ends with the journal, every row there, and a start that is not held up', () => {
  // The index of the log is a file with this name, which here is a folder
  rmSync(`${file}-shm`, { force: true })
  mkdirSync(`${file}-shm`)
  writeAhead(file, say, 'start', FIT)
  expect(said).toEqual([expect.stringMatching(/^backend: the database does not write ahead \((sqlite_\d+|refused|not_logged)\)$/)])
  expect(writesAhead(file)).toBe(false)
  rmSync(`${file}-shm`, { recursive: true, force: true })
  expect(rows()).toBe(2)
})

test('a file that is no database, and one that is not there, are left as they are', () => {
  const other = path.join(folder, 'other')
  writeFileSync(other, 'not a database at all, but long enough to have a header')
  writeAhead(other, say, 'start', FIT)
  expect(readFileSync(other, 'utf8')).toBe('not a database at all, but long enough to have a header')
  writeAhead(path.join(folder, 'none'), say, 'start', FIT)
  expect([existsSync(path.join(folder, 'none')), said]).toEqual([false, ['backend: the database does not write ahead (ENOENT)']])
  // One whose header is whole and whose rest is not is left to the backend program to say so
  appendFileSync(file, 'x')
  const damaged = readFileSync(file)
  damaged.fill(0, 4096)
  damaged.fill(255, 100, 200)
  writeFileSync(file, damaged)
  writeAhead(file, say, 'start', FIT)
  expect(writesAhead(file)).toBe(false)
})

test('a database with a second name keeps its journal, since a log goes by the name', () => {
  linkSync(file, path.join(folder, 'second'))
  expect(unfit(file)).toBe('linked')
})

test('the folder the tests run in is told by the system’s own word for it, and where it cannot be told the journal stays', () => {
  const why = unfit(file)
  // Node cannot ask Windows
  if (process.platform === 'win32' && !bun) expect(why).toBe('not_told')
  else expect(why).toBeUndefined()
})

test.skipIf(process.platform !== 'linux' || !existsSync('/proc/version'))(
  'a kind of disk that is not known to carry the log is not taken for one that is',
  () => {
    // A folder of the system's own, on a kind of disk that is none
    expect(unfit('/proc/version')).toBe('disk')
  },
)

test('of what macOS says of its disks, only its own with its own file systems are looked at, and never a network’s', () => {
  const said = `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
devfs on /dev (devfs, local, nobrowse)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)
/dev/disk5s1 on /Volumes/an old (disk) (hfs, local, nodev, nosuid, journaled)
//person@server/a share (old) on /Volumes/a share (old) (smbfs, nodev, nosuid, mounted by person)
server:/home on /Volumes/home (nfs, nodev)
server:/other on /Volumes/apfs (apfs, nodev)`
  expect(macDisks(said).map(({ at }) => at)).toEqual(['/', '/System/Volumes/Data', '/Volumes/an old (disk)'])
})

test('a folder that a known program carries to other computers keeps the journal, and one that only sounds like it does not', () => {
  for (const [name, why] of [
    ['OneDrive - A Company', 'carried'],
    ['Dropbox', 'carried'],
    ['Mobile Documents', 'carried'],
    ['Dropbox notes', unfit(file)],
  ] as const) {
    mkdirSync(path.join(folder, name, 'it'), { recursive: true })
    const there = path.join(folder, name, 'it', 'db.sqlite3')
    copyFileSync(file, there)
    expect([name, unfit(there)]).toEqual([name, why])
  }
})
