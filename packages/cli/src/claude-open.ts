// Which Claude Code conversations are open on this machine now, as Claude Code itself keeps note
// of them. Each Claude Code that runs writes a file of its own in its folder's `sessions`, named
// by its process id, which says which conversation it has open, when it began, what kind of
// session it is and what started it, and removes the file when it ends. A file left by one that
// did not end cleanly names a process that is gone, or one that is another program by now, and
// is passed over.
import { type ChildProcess, execFile } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface OpenClaude {
  /** The conversation's id, as Claude Code's own commands and It's add-on know it. */
  id: string
  /** When the Claude Code that has it open began, by its own clock. */
  startedAt: number
}

/**
 * Whether a conversation that was last written to at `wrote` was closed with that, as the notes
 * in Claude Code's folder show. Each Claude Code, of any kind, notes its conversation before it
 * writes anything of it, and as it ends it takes the note away and writes its last line, both
 * within a few milliseconds. So no note names a closed conversation, and the folder of the notes
 * last changed as it was last written to.
 *
 * That no note names it is not enough. Two in containers of their own that share the folder can
 * have the same process id, and so the same note, which the first of them to close takes away. The
 * other goes on writing with none, or is silent over a long command. And a note counts whether or
 * not its process is found here, since the process id of one in a container means nothing here.
 * Where the notes cannot be read, nothing is known to be closed.
 */
export function claudeClosed(folder: string, id: string, wrote: number): boolean {
  const dir = path.join(folder, 'sessions')
  try {
    const names = readdirSync(dir).filter((name) => /^\d{1,10}\.json$/.test(name))
    const noted = names.map((name) => (JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as { sessionId?: unknown } | null)?.sessionId)
    if (noted.some((its) => typeof its !== 'string' || its.toLowerCase() === id.toLowerCase())) return false
    return Math.abs(wrote - statSync(dir).mtimeMs) <= 1000
  } catch {
    return false
  }
}

/** How many files are read of one folder, at most: far more Claude Codes than anyone runs at once. */
const MOST = 200
/** And how long one may be: the file is a few hundred bytes. */
const LONGEST = 64 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Whether a process is running, as the system says: one it will not let this program signal is running all the same. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * When a process began, as Linux counts it, which is what Claude Code writes as `procStart`
 * there: a process id that has been given to another program since is told by it. Undefined
 * where the system does not say it this way.
 */
export function startOf(pid: number): string | undefined {
  if (process.platform !== 'linux') return undefined
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    // The program's name, in brackets, may hold spaces and brackets of its own: the fields are counted after the last
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
  } catch {
    return undefined
  }
}

/** How long `ps` says a process has run, `[[dd-]hh:]mm:ss`, in milliseconds: undefined where it is not that. */
export function ranFor(etime: string): number | undefined {
  const m = /^\s*(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(etime)
  if (!m) return undefined
  const [, d = '0', h = '0', min, sec] = m
  return (((Number(d) * 24 + Number(h)) * 60 + Number(min!)) * 60 + Number(sec!)) * 1000
}

/** How long stopping discovery waits for its children to be gone, so that a child that cannot be killed never holds up shutdown. */
const STOP_WAIT_MS = 2_000

/** Discovery belongs to one connector lifetime; stopping it cannot stop a later connector. */
export class ClaudeDiscovery {
  private ended = false
  private children = new Map<ChildProcess, { cancel: () => void; exited: Promise<void> }>()
  /** What the last look at Windows' Claude processes found, when, and for which notes. */
  private windowsSeen?: { at: number; starts: ReadonlyMap<number, number>; for: Set<string> }
  /** When each process a note names began, as `ps` said it, and when it was asked: by note, as for `windowsStarts`. */
  private psSeen = new Map<string, { at: number; began: number }>()

  get stopped(): boolean {
    return this.ended
  }

  /**
   * Kill only discovery's own child PIDs, settle scans as unknown, and wait until the PIDs are gone, for at most
   * STOP_WAIT_MS: a child the system would not kill, or that never says it ended, is left, and stopping goes on.
   */
  async stop(): Promise<void> {
    this.ended = true
    const waits: Promise<void>[] = []
    for (const [child, scan] of [...this.children]) {
      scan.cancel()
      const running = child.exitCode === null && child.signalCode === null
      // A kill the system refused leaves nothing to wait for
      if (!running || child.kill('SIGKILL')) waits.push(scan.exited)
      else this.children.delete(child)
    }
    if (!waits.length) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([Promise.all(waits), new Promise<void>((done) => (timer = setTimeout(done, STOP_WAIT_MS)))])
    clearTimeout(timer)
  }

  /**
   * Windows' Claude processes and their starts, for the notes given, each named `pid:startedAt`.
   * PowerShell is started only where the last look did not cover one of these notes, or is older
   * than `keptMs`: a process's start never changes, and a note whose Claude Code has ended is
   * told by `running` on every scan, which then takes the note out of what the look covers
   * (`windowsGone`), so that the number's next program is looked at. What a look that is kept
   * cannot see is a number given to another program between two scans, after a Claude Code
   * ended without taking its note away, and that is seen at the next look. A look that could not
   * be read is not kept: the next scan looks again, as it would have without any look kept.
   */
  async windowsStarts(notes: readonly string[], keptMs: number): Promise<ReadonlyMap<number, number>> {
    const seen = this.windowsSeen
    if (seen && performance.now() - seen.at < keptMs && notes.every((note) => seen.for.has(note))) return seen.starts
    const starts = await readWindowsStarts(this)
    this.windowsSeen = starts && !this.ended ? { at: performance.now(), starts, for: new Set(notes) } : undefined
    return starts ?? new Map()
  }

  /** Notes, named as for `windowsStarts`, whose process a scan has found ended: a process given the number later is looked at afresh. */
  windowsGone(notes: readonly string[]): void {
    for (const note of notes) this.windowsSeen?.for.delete(note)
  }

  /**
   * When the process a note names began, as `ps` says it, by an answer that is up to `keptMs`
   * old. What is kept here, what it cannot see, and that a failed look is not kept, is as for
   * `windowsStarts`; `ps` is asked for each process by itself, so each has a look of its own.
   */
  async psStart(pid: number, startedAt: number, keptMs: number): Promise<number | undefined> {
    const note = `${pid}:${startedAt}`
    const seen = this.psSeen.get(note)
    if (seen && performance.now() - seen.at < keptMs) return seen.began
    const began = await beganAt(pid, this)
    if (began === undefined) this.psSeen.delete(note)
    else this.psSeen.set(note, { at: performance.now(), began })
    return began
  }

  /** Every other note's answer is let go: its Claude Code has ended, or taken its note away, and a process given the number later is asked about afresh. */
  psKeepOnly(notes: readonly string[]): void {
    for (const note of this.psSeen.keys()) if (!notes.includes(note)) this.psSeen.delete(note)
  }

  output(file: string, args: string[], timeout: number): Promise<string | undefined> {
    if (this.ended) return Promise.resolve(undefined)
    return new Promise((resolve) => {
      let answered = false
      let didExit = false
      const child = execFile(file, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 64 * 1024 }, (err, out) => {
        answered = true
        if (didExit) this.children.delete(child)
        resolve(this.ended || err ? undefined : out)
      })
      // Spawn failures have no PID. Their callback still settles the scan as unknown.
      if (child.pid !== undefined) {
        const exited = new Promise<void>((gone) => {
          // A child that fails, a kill refused among them, may say so without ever saying it ended
          const ended = () => {
            didExit = true
            if (answered) this.children.delete(child)
            gone()
          }
          child.once('exit', ended)
          child.once('error', ended)
        })
        this.children.set(child, { cancel: () => resolve(undefined), exited })
      }
    })
  }
}

/** When a process began, by this machine's clock, as `ps` says how long it has run, to the second. */
async function beganAt(pid: number, discovery: ClaudeDiscovery): Promise<number | undefined> {
  const out = await discovery.output('ps', ['-o', 'etime=', '-p', String(pid)], 2000)
  const ran = out === undefined ? undefined : ranFor(out)
  return ran === undefined ? undefined : Date.now() - ran
}

/** How much later than its process a Claude Code may say its session began, as the two clocks are read: a few seconds. */
const SLACK_MS = 5_000

/**
 * How long one look at Windows' Claude processes is gone by, while the notes it was taken for
 * are all that is open, for what decides where a click goes: a click is never held back for long
 * by a process number that has been given to another program since. One look is half a second of
 * a core, so a click that waits for /reload-plugins costs one every this often. On a Mac a look
 * is a `ps` for each note, and is gone by for as long.
 */
export const KEPT_FOR_CLICKS_MS = 30_000
/**
 * And for the site's notice of conversations that have not loaded the add-on, which is looked at
 * every few seconds for as long as Claude Code is connected, and decides nothing about a click.
 */
export const KEPT_FOR_NOTICE_MS = 5 * 60_000

/** Claude processes and their starts, read together as the backend reads Windows process identity: undefined where they could not be read. */
async function readWindowsStarts(discovery: ClaudeDiscovery): Promise<Map<number, number> | undefined> {
  const found = new Map<number, number>()
  const script =
    "$ProgressPreference = 'SilentlyContinue'; Get-Process -Name claude -ErrorAction SilentlyContinue | ForEach-Object { try { '{0} {1}' -f $_.Id, $_.StartTime.ToFileTimeUtc() } catch {} }"
  const out = await discovery.output(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    5000,
  )
  if (out === undefined) return undefined
  for (const line of out.split(/\r?\n/)) {
    const m = /^(\d+) (\d+)$/.exec(line.trim())
    if (!m) continue
    // FILETIME counts 100ns ticks since 1601. Divide before converting to preserve milliseconds.
    const began = Number(BigInt(m[2]!) / 10_000n - 11_644_473_600_000n)
    if (Number.isSafeInteger(began) && began > 0) found.set(Number(m[1]), began)
  }
  return found
}

/**
 * Whether the running process a note names is the Claude Code that wrote it, and not another
 * program that has been given its number since that Claude Code ended without taking its note
 * away. On Linux the moment it began is the one the note says, exactly. On macOS it began no
 * later than the note's session did, as a process given the number afterwards cannot have. On
 * Windows its program is Claude Code's and began no later than the session did. A note that cannot be checked is passed over.
 */
export async function sameProcess(
  pid: number,
  note: { procStart?: unknown; startedAt: number },
  windows?: ReadonlyMap<number, number>,
  discovery = new ClaudeDiscovery(),
  keptMs = KEPT_FOR_CLICKS_MS,
): Promise<boolean> {
  if (discovery.stopped) return false
  if (process.platform === 'linux' && typeof note.procStart === 'string') return startOf(pid) === note.procStart
  if (process.platform === 'linux' || process.platform === 'darwin') {
    const began = await discovery.psStart(pid, note.startedAt, keptMs)
    return began !== undefined && began <= note.startedAt + SLACK_MS
  }
  if (process.platform === 'win32') {
    const began = (windows ?? (await readWindowsStarts(discovery)))?.get(pid)
    return began !== undefined && began <= note.startedAt + SLACK_MS
  }
  return false
}

/**
 * The conversations that are open now in Claude Code at a person's keyboard, in each of the
 * folders given. Only where a person can type to it: a session run for a script, or by It
 * itself to reopen a conversation, has no prompt for a person to type `/reload-plugins` at, and
 * neither has a Claude Code that T3 Code runs, whose clicks reach it through T3 Code's own thread.
 * On Windows a look at the processes that `discovery` keeps is taken for one that is up to
 * `keptMs` old (`ClaudeDiscovery.windowsStarts`), and so is what `ps` said on a Mac (`psStart`).
 */
export async function openClaude(
  folders: readonly string[],
  alive: (pid: number) => boolean = running,
  same: (pid: number, note: { procStart?: unknown; startedAt: number }) => boolean | Promise<boolean> = sameProcess,
  discovery = new ClaudeDiscovery(),
  keptMs = KEPT_FOR_CLICKS_MS,
): Promise<OpenClaude[]> {
  const open = new Map<string, OpenClaude>()
  // Every note is read first, so that on Windows one look at the processes is taken for all of them, and only where one is live
  const live: { pid: number; id: string; procStart: unknown; startedAt: number }[] = []
  const gone: string[] = []
  for (const folder of new Set(folders)) {
    const dir = path.join(folder, 'sessions')
    let names: string[]
    try {
      names = readdirSync(dir)
        .filter((name) => /^\d{1,10}\.json$/.test(name))
        .slice(0, MOST)
    } catch {
      continue
    }
    for (const name of names) {
      if (discovery.stopped) return []
      try {
        const file = path.join(dir, name)
        if (statSync(file).size > LONGEST) continue
        const s = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
        const pid = Number(name.slice(0, -5))
        if (s.pid !== pid || typeof s.sessionId !== 'string' || !UUID.test(s.sessionId) || typeof s.startedAt !== 'number') continue
        if (s.kind !== 'interactive' || s.entrypoint === 't3-code') continue
        if (alive(pid)) live.push({ pid, id: s.sessionId.toLowerCase(), procStart: s.procStart, startedAt: s.startedAt })
        else gone.push(`${pid}:${s.startedAt}`)
      } catch {
        // A file being written or removed this moment is read the next time
      }
    }
  }
  const windows = same === sameProcess && process.platform === 'win32'
  if (windows) discovery.windowsGone(gone)
  discovery.psKeepOnly(live.map((note) => `${note.pid}:${note.startedAt}`))
  const starts =
    windows && live.length
      ? await discovery.windowsStarts(
          live.map((note) => `${note.pid}:${note.startedAt}`),
          keptMs,
        )
      : undefined
  for (const note of live) {
    if (discovery.stopped) return []
    try {
      const ok =
        same === sameProcess
          ? await sameProcess(note.pid, note, starts, discovery, keptMs)
          : await same(note.pid, { procStart: note.procStart, startedAt: note.startedAt })
      if (!ok) continue
    } catch {
      continue
    }
    const was = open.get(note.id)
    if (!was || was.startedAt < note.startedAt) open.set(note.id, { id: note.id, startedAt: note.startedAt })
  }
  return discovery.stopped ? [] : [...open.values()]
}

/** The folder Claude Code keeps its settings in where nothing names another. */
export const claudeDefaultFolder = (): string => path.join(os.homedir(), '.claude')
