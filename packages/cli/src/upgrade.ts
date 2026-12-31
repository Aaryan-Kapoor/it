// A newer It: learning that one is out, and putting it in place of this one.
//
// A release is a handful of files in one place, laid out as GitHub lays out a repository's
// releases and as the install scripts take them: the program for each system, the license, the
// notices, `SHA256SUMS` with the checksum of each, and `latest.json`, which says which version
// they are. The place is the one the install scripts download from, or the one IT_INSTALL_BASE
// names instead.
//
// Learning of a newer version sends nothing about this installation: one plain request for
// `latest.json`, with no id and nothing of what It holds. An upgrade then fetches every file
// from the release of the version `latest.json` named, by its tag, so that it installs exactly
// that version even where a newer one is published while it runs. The service makes it every half hour until
// that is turned off (`it updates off`).
//
// An upgrade trusts what an install trusts and no more: the place it downloads from, over
// https, and the checksums published beside the files. It replaces a program only by one that
// matches its checksum, that starts on this system, and that says of itself that it is newer.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeSync } from 'node:fs'
import path from 'node:path'
import { INSTALL, newer } from '@it/protocol'
import { ask, home, inHome, Problem, readJson, rename, VERSION, writePrivate } from './lib'
import { aloneAt, startOf } from './serve/backend'

/** No program is anywhere near this large, and nothing else of a release is near the second. */
const PROGRAM_MOST = 400 * 1024 * 1024
const TEXT_MOST = 8 * 1024 * 1024
/** How many times a request for a release's file may be sent on to another address. */
const SENT_ON_AT_MOST = 8
/**
 * How long everything an update fetches may take between it, however it comes. It is less than
 * the time after which the site offers an update to be tried again (`UPGRADE_MS`): an update
 * that was still waiting then, on an answer that never ends, would have the next try turned away.
 */
export const FETCHED_WITHIN_MS = 12 * 60_000

/**
 * Where releases are, and whether that is a place on this machine, which is how an upgrade is
 * tried before anything is published. Anywhere else has to be asked over https, as the install
 * scripts insist too.
 */
export function releases(): { base: string; plain: boolean } {
  const base = (process.env.IT_INSTALL_BASE || keptBase() || INSTALL.releases).replace(/\/+$/, '')
  const plain = /^http:\/\/(127\.0\.0\.1|localhost):\d+(\/|$)/.test(base)
  if (!plain && !/^https:\/\/[^/]/.test(base)) throw new Problem('IT_INSTALL_BASE must be an https address.', 'invalid')
  return { base, plain }
}

// An It that was installed from another place than the usual one is updated from there too.
// The install script is told the place by a variable, which the setup it goes on to still has
// and nothing after it does: not the service, and not a terminal opened the next day. So setup
// writes it down in It's folder, and takes it away again when it is set up from the usual place.
const baseFile = () => inHome('releases.json')
const keptBase = (): string | undefined => {
  const kept = readJson<{ base?: unknown }>(baseFile())?.base
  return typeof kept === 'string' && kept ? kept : undefined
}
/** Notes where this It's releases are, as the variable says while it is set up. Nothing is changed where the variable is not set. */
export function keepBase(): void {
  const named = process.env.IT_INSTALL_BASE?.replace(/\/+$/, '')
  if (!named) return
  try {
    if (named === INSTALL.releases) rmSync(baseFile(), { force: true })
    else if (/^https:\/\/[^/]/.test(named) || /^http:\/\/(127\.0\.0\.1|localhost):\d+(\/|$)/.test(named)) writePrivate(baseFile(), { base: named })
  } catch {}
}

/**
 * One file of a release, whole and in memory, or the reason it could not be had: of the release
 * whose tag is `tag`, or of the newest where no tag is given.
 */
async function file(name: string, most: number, signal?: AbortSignal, progress?: (got: number, of: number | undefined) => void, tag?: string): Promise<Buffer> {
  const { base, plain } = releases()
  const url = tag ? `${base}/download/${tag}/${name}` : `${base}/latest/download/${name}`
  // Where a release is named, it is the version this upgrade is for, which may no longer be the newest
  const which = tag ? `It ${tag.replace(/^v/, '')}` : 'The newest release of It'
  const unreachable = () =>
    new Problem(
      `${which} could not be fetched (${name}).`,
      'offline',
      base !== INSTALL.releases
        ? `It is fetched from ${base}, where this It was installed from. Check that ${tag ? `the release ${tag}` : 'a release'} is there, then try again.`
        : 'Check that this machine is online, then try again.',
    )
  const tooLarge = () => new Problem(`What was fetched as ${name} is larger than any release of It holds, so none of it was kept.`, 'checksum')
  // A place on this machine is asked directly, whatever proxy the environment names, and its
  // answer is read whole up to the most a release's file can be
  if (plain) {
    const at = new URL(url)
    const answer = await ask(
      { host: at.hostname, port: Number(at.port) },
      { path: `${at.pathname}${at.search}`, headers: { host: at.host }, most, signal },
    ).catch((err) => {
      throw (err as NodeJS.ErrnoException)?.code === 'EMSGSIZE' ? tooLarge() : unreachable()
    })
    if (answer.status !== 200) throw unreachable()
    progress?.(answer.body.length, answer.body.length)
    return Buffer.from(answer.body)
  }
  // Anywhere else is asked as any https address is. Where it sends on to another address, that
  // one is asked in its turn, a few times at most and only while each is an https address: no
  // step of the way is one that somebody on the network could read or answer in its place
  let answer: Response
  try {
    for (let at = url, hops = 0; ; hops++) {
      answer = await fetch(at, { redirect: 'manual', signal })
      if (answer.status < 300 || answer.status >= 400) break
      const on = answer.headers.get('location')
      await answer.body?.cancel().catch(() => {})
      if (!on || hops >= SENT_ON_AT_MOST) throw unreachable()
      at = new URL(on, at).href
      if (!at.startsWith('https://')) throw unreachable()
    }
  } catch {
    throw unreachable()
  }
  if (!answer.ok || !answer.body) throw unreachable()
  const length = Number(answer.headers.get('content-length'))
  const of = Number.isInteger(length) && length > 0 ? length : undefined
  const pieces: Uint8Array[] = []
  let size = 0
  try {
    for await (const piece of answer.body as unknown as AsyncIterable<Uint8Array>) {
      size += piece.length
      if (size > most) throw tooLarge()
      progress?.(size, of)
      pieces.push(piece)
    }
  } catch (err) {
    throw err instanceof Problem ? err : unreachable()
  }
  return Buffer.concat(pieces)
}

/**
 * The newest version there is, as the place releases are kept says it. Nothing where it cannot
 * be asked or does not say: not knowing is not a problem to tell anyone of.
 */
export async function latest(signal?: AbortSignal): Promise<string | null> {
  try {
    // Twenty seconds for it, whoever else may also call the asking off
    const within = AbortSignal.timeout(20_000)
    const said = JSON.parse((await file('latest.json', 4096, signal ? AbortSignal.any([signal, within]) : within)).toString('utf8')) as {
      version?: unknown
    } | null
    const version = typeof said?.version === 'string' ? said.version.trim().replace(/^v/, '') : ''
    return /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ? version : null
  } catch {
    return null
  }
}

// ---------- whether the service looks for a newer version by itself ----------

// Off is a file of its own in It's folder, as it is for usage reporting, and for the same
// reason: a copy of the switch in the service's definition would turn it off again each time
// the service started, after the person had turned it back on.
const offFile = () => inHome('updates-off')
const offByVariable = () => ['false', '0', 'off', 'no', 'n', 'disabled'].includes((process.env.IT_UPDATE_CHECK ?? '').trim().toLowerCase())
/** How often the service asks whether a newer version is out: often enough that one is known of within the hour it is published. */
export const LOOKS_EVERY_MS = 30 * 60_000
/** Whether this installation looks for a newer version by itself. It does until it is told not to. */
export const watching = (): boolean => !offByVariable() && !existsSync(offFile())
export function watch(on: boolean): { on: boolean; because?: string } {
  if (on) rmSync(offFile(), { force: true })
  else writePrivate(offFile(), { off: true })
  return watched()
}
export const watched = (): { on: boolean; because?: string } =>
  offByVariable() ? { on: false, because: 'IT_UPDATE_CHECK' } : existsSync(offFile()) ? { on: false, because: 'it updates off' } : { on: true }

// ---------- putting a newer program in place ----------

/** The name a release gives the program for this system, or nothing where it has none for it. */
export function programName(platform: string = process.platform, arch: string = process.arch): string | null {
  const os = platform === 'linux' ? 'linux' : platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'windows' : null
  const chip = arch === 'x64' ? 'x64' : arch === 'arm64' ? 'arm64' : null
  if (!os || !chip || (os === 'windows' && chip !== 'x64')) return null
  return `it-${os}-${chip}${os === 'windows' ? '.exe' : ''}`
}

/**
 * The file this program is, where it is the standalone program an install puts in place: the
 * one file an upgrade replaces. Nothing where It runs from its bundle under Node or Bun, or
 * from its source: that is put there some other way, and is updated that way.
 */
export function standalone(): string | null {
  const script = process.argv[1]
  if (script !== undefined && /\.(m?js|ts)$/.test(script)) return null
  return process.execPath
}

/**
 * Removes the programs an update on Windows moved aside from the folder the program is in. One
 * that is still running cannot be removed, and is left for the next time: each update looks, and
 * so does the service as it starts, which after an update asked for on the site is the new
 * program, started once the one moved aside has ended.
 *
 * With them goes, on every system, a program that was fetched by an update which was ended before
 * it put that in place, once the process that fetched it is gone.
 */
export function sweepOldPrograms(dir: string): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  const left = (name: string) => {
    const by = Number(/^\.it-upgrade-(\d+)(?:\.exe)?$/.exec(name)?.[1] ?? process.pid)
    return by !== process.pid && startOf(by) === null
  }
  for (const old of names.filter((f) => /^it\.old\.\d+\.exe$/.test(f) || left(f)))
    try {
      rmSync(path.join(dir, old), { force: true })
    } catch {}
}

/** Writes a file whole, with every byte on the disk, beside where it goes, and only then gives it its name. */
function put(to: string, bytes: Buffer, mode: number): void {
  const part = `${to}.${process.pid}.part`
  try {
    const out = openSync(part, 'w', mode)
    try {
      for (let at = 0; at < bytes.length; ) at += writeSync(out, bytes, at, Math.min(1024 * 1024, bytes.length - at))
      fsyncSync(out)
    } finally {
      closeSync(out)
    }
    // Tried again for a little while on Windows, where a program that looks into every new file may have this one open for a moment
    rename(part, to)
  } finally {
    rmSync(part, { force: true })
  }
}

/** How long a program is given to say its version. */
const SAYS_MS = 30_000
/** What a runtime is given to run to ask another program its version, as `saysItIs` asks it, and to print what that printed. */
const ASKING = [
  "const { spawnSync } = require('node:child_process')",
  'const { BUN_BE_BUN, BUN_OPTIONS, ...env } = process.env',
  `const said = spawnSync(process.argv.at(-1), ['--version'], { env, windowsHide: true, timeout: ${SAYS_MS}, killSignal: 'SIGKILL' })`,
  "process.stdout.write(said.stdout ?? '')",
  'process.exit(said.status ?? 1)',
].join('\n')

/**
 * What a program says its version is, asked as anyone would ask it. Nothing where it does not start, or does not say.
 *
 * Windows has every program looked through that it has not seen before as that is started, and
 * whoever starts it does nothing else until that is done. For a program as large as this one it
 * takes ten seconds, in which a service that updated itself gave out no page and heard no click.
 * So there the program is started by a process that nothing waits for (`by`): this same program,
 * told to be nothing but the runtime inside it. Where that does not get an answer, the program
 * is started from here.
 */
export async function saysItIs(program: string, by: string | null = process.platform === 'win32' ? standalone() : null): Promise<string | null> {
  const env = { ...process.env, IT_HOME: home() }
  const said = by && (await printedBy(by, ['-e', ASKING, program], { ...env, BUN_BE_BUN: '1', BUN_OPTIONS: '' }, SAYS_MS + 5000))
  return said || printedBy(program, ['--version'], env, SAYS_MS)
}
/** The version a program prints. */
function printedBy(program: string, args: string[], env: NodeJS.ProcessEnv, timeout: number): Promise<string | null> {
  return new Promise((resolve) => {
    // Ended outright when its time is over: asked to end, a program that will not would be
    // waited for without end, and the update with it. It is a program nobody has installed
    // yet, started only to be asked this, and nothing of anyone's is in its keeping
    execFile(program, args, { timeout, killSignal: 'SIGKILL', env, windowsHide: true }, (err, out) => {
      if (err) return resolve(null)
      try {
        const said = (JSON.parse(String(out)) as { version?: unknown } | null)?.version
        const version = typeof said === 'string' ? said.trim().replace(/^v/, '') : ''
        resolve(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ? version : null)
      } catch {
        resolve(null)
      }
    })
  })
}

/**
 * A standalone setup or login owns the program lock itself, since restarting the service may end
 * the updater that started it. No update can replace the program while setup writes its
 * service definition and add-ons, or login saves its machine record. A command overtaken before it takes the lock refuses to
 * write with stale code. Script builds are updated outside this mechanism.
 */
export async function withCurrentProgram<T>(run: () => Promise<T>, command: 'setup' | 'login' = 'setup'): Promise<T> {
  const program = standalone()
  if (!program) return run()
  return aloneAt(`${realpathSync(program)}.upgrade.lock`, async () => {
    if ((await saysItIs(program)) !== VERSION)
      throw new Problem(
        `This ${command} cannot confirm that it is running the installed version of It.`,
        'upgrade_program',
        `Run \`it ${command}\` again with the installed program.`,
      )
    return run()
  })
}

export interface Upgraded {
  from: string
  to: string
  /** The file that was replaced, which is the program to run from now on. */
  program: string
}

/**
 * Puts the newest release's program in place of this one, where it is newer. Nothing where
 * this is the newest already. The license and the notices beside the program are replaced with
 * it. Nothing is started or stopped here: the program that is running runs on as it was until
 * it is started again, and `started` is for whoever calls to see to.
 *
 * The download and program checks finish before replacement. A legal file that cannot be
 * written is reported separately, since the program may already have been installed.
 */
export async function fetchNewer(
  opts: {
    say?: (line: string) => void
    progress?: (got: number, of: number | undefined) => void
    signal?: AbortSignal
    /** The version the host approved for a site update. A changed latest release requires another approval. */
    expectedVersion?: string
    /** What is asked of the new program once it has been tried, with nothing replaced yet. The update ends there where this throws. */
    before?: (fresh: string, to: string) => Promise<void>
    /** The file to replace, where it is not the program this is: for a test, which is no standalone program. */
    program?: string
    /** How long the fetching may take, where it is not the usual: for a test, which does not wait so long. */
    within?: number
  } = {},
): Promise<Upgraded | null> {
  const say = opts.say ?? (() => {})
  const program = opts.program ?? standalone()
  if (!program)
    throw new Problem(
      'This It does not run as the program an install puts in place, so it is not upgraded this way.',
      'invalid',
      'Update it the way it was put here: from its source, or with the package it came in.',
    )
  // The lock follows the program itself, even through a linked folder and when commands
  // with different data folders share this installation. What is reported keeps the path
  // the caller named, as the program to run from now on.
  const lock = `${realpathSync(program)}.upgrade.lock`
  const name = programName()
  if (!name) throw new Problem(`There is no program of It for this system (${process.platform} ${process.arch}).`, 'invalid')
  const to = await latest(opts.signal)
  if (!to) throw new Problem('The newest version of It could not be learned.', 'offline', 'Check that this machine is online, then try again.')
  if (opts.expectedVersion !== undefined && to !== opts.expectedVersion)
    throw new Problem(
      'The newest release changed after this update was requested, so nothing was changed.',
      'upgrade_program',
      'Refresh the Machines page and request the update again.',
    )
  if (!newer(to, VERSION)) return null
  say(`It ${to} is out, and this is ${VERSION}.`)
  // Everything that is fetched from here on has so long between it, and is given up when the
  // time is over, whether nothing comes or a little goes on coming. An update that waited on
  // for ever could never be tried again, and this is the program that would have to fetch
  // whatever put that right.
  const allowed = opts.within ?? FETCHED_WITHIN_MS
  const limit = AbortSignal.timeout(allowed)
  const signal = opts.signal ? AbortSignal.any([opts.signal, limit]) : limit
  const fetchedInTime = <T>(fetching: Promise<T>): Promise<T> =>
    fetching.catch((err) => {
      if (!limit.aborted || opts.signal?.aborted) throw err
      throw new Problem(
        `It ${to} had not been fetched after ${Math.round(allowed / 60_000)} minutes, so it was given up and nothing was changed.`,
        'offline',
        'Try again. On a connection too slow for that, run the line It was installed with again: it waits for as long as the download takes.',
      )
    })
  // Every file comes from the release of the version that was announced, by its tag, and not
  // from whichever release is the newest by the time each is asked for: a release published in
  // the middle would otherwise give this one's checksums or program for another version's.
  // The checksums first: what is fetched after them is held to them
  const tag = `v${to}`
  const sums = new Map<string, string>()
  for (const line of (await fetchedInTime(file('SHA256SUMS', TEXT_MOST, signal, undefined, tag))).toString('utf8').split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim())
    if (m) sums.set(m[2]!, m[1]!)
  }
  const checked = async (of: string, most: number, progress?: (got: number, total: number | undefined) => void): Promise<Buffer> => {
    const want = sums.get(of)
    const bytes = want ? await fetchedInTime(file(of, most, signal, progress, tag)) : null
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== want)
      throw new Problem(
        `What was fetched as ${of} is not the file its release says it is, so nothing was changed.`,
        'checksum',
        'Try again. If it happens again, something between this machine and where releases are kept is changing what is fetched.',
      )
    return bytes
  }
  const fetched = await checked(name, PROGRAM_MOST, opts.progress)
  const license = await checked('LICENSE.md', TEXT_MOST)
  const notices = await checked('THIRD_PARTY_NOTICES.md', TEXT_MOST)
  say('Downloaded, and checked against its checksum.')
  // Beside the program it is to replace, under a name of its own, and started there once to
  // see that it runs on this system and is what it was said to be
  const dir = path.dirname(program)
  mkdirSync(dir, { recursive: true })
  const fresh = path.join(dir, `.it-upgrade-${process.pid}${process.platform === 'win32' ? '.exe' : ''}`)
  try {
    put(fresh, fetched, 0o755)
    const is = await saysItIs(fresh)
    if (!is || is !== to)
      throw new Problem(
        is
          ? `The program that was fetched says it is version ${is}, but the release advertises ${to}, so nothing was changed.`
          : 'The program that was fetched does not start on this system, so the one that is here stays.',
        'upgrade_program',
      )
    await opts.before?.(fresh, to)
    const putLegal = () => {
      // The terms it comes under and the notices of what it includes are this version's too
      for (const [as, bytes] of [
        ['LICENSE.md', license],
        ['THIRD_PARTY_NOTICES.md', notices],
      ] as const) {
        try {
          put(inHome(as), bytes, 0o644)
        } catch {
          // The program is in place, and is what matters: this is said, and is no reason to call the upgrade failed
          say(`${as} could not be written beside it, and is still the one of the version before.`)
        }
      }
    }
    // One update at a time puts its program in place, of however many were asked for at once,
    // at a terminal and on the site. Each took what it fetched to be newer than the version it
    // runs as itself, and by now another may have put a newer one still where this one goes.
    // So the program that is there is asked what it is, once no other update can change it,
    // and is left as it is unless what was fetched is newer than that too.
    return await aloneAt(lock, async () => {
      const there = await saysItIs(program)
      if (!there)
        throw new Problem(
          'The installed program was removed or could not be read before this update could replace it. The update was cancelled.',
          'upgrade_program',
        )
      if (!newer(is, there)) {
        // Another home may have installed this program. This home still needs its matching
        // legal files, but a newer program must never receive this older release's files.
        if (there === is) putLegal()
        say(`It ${there} was put in place by another update meanwhile, and is left as it is.`)
        return { from: VERSION, to: there, program }
      }
      // Windows does not let a program that is running be written over, and does let it be given
      // another name: the one that is running goes on under that name until it ends
      if (process.platform === 'win32') {
        const started = startOf(process.pid)
        if (!started || !/^[0-9]+$/.test(started))
          throw new Problem('The process start time could not be read, so the installed program was left unchanged.', 'upgrade_program')
        sweepOldPrograms(dir)
        const aside = path.join(dir, `it.old.${Date.now()}.exe`)
        const recovery = `${program}.recovery.json`
        put(
          recovery,
          Buffer.from(
            JSON.stringify({ file: path.basename(aside), sha256: createHash('sha256').update(readFileSync(program)).digest('hex'), pid: process.pid, started }),
          ),
          0o600,
        )
        renameSync(program, aside)
        try {
          renameSync(fresh, program)
        } catch (err) {
          // Put back under its own name, so that a failure leaves the program that was there
          renameSync(aside, program)
          throw err
        }
        rmSync(recovery, { force: true })
      } else renameSync(fresh, program)
      putLegal()
      say(`Installed in ${dir}.`)
      return { from: VERSION, to: is, program }
    })
  } finally {
    rmSync(fresh, { force: true })
  }
}
