// Finding the agent harnesses on this machine and connecting the ones the person chose.
//
// It is a plugin to each harness and nothing more: an add-on is installed with the harness's
// own plugin commands, from files this program carries, and removed the same way. Nothing in
// a harness is patched, wrapped or replaced.
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CODEX_MIN_VERSION, HARNESSES, type Harness, newer as newerVersion } from '@it/protocol'
import type { AddonRuntime } from './addon-runtime'
import { ADDONS, LICENSE } from './addons.generated'
import { claudeDefaultFolder } from './claude-open'
import { approveCodexHooks, type CodexHere, codexHooks, NotApproved, type Ours, type Shown, type Why } from './codex-approval'
import { CODEX_RULES, CODEX_RULES_REL, codexConfig, codexRulesWarning } from './codex-settings'
import { hookSeenFile } from './home'
import { harnessEnv, home, inHome, Problem, readJson, rename, VERSION, writePrivate } from './lib'
import { checkHardLinks, keepOriginal, putAbsent, removeOriginal, removeOwnOriginals, restoreAbsent, withoutFileWait } from './preserve'
import { alone as oneAtATime } from './serve/backend'

/**
 * How It's add-on in an app stands. `disabled`: It's add-on is in the app, and the app has it
 * turned off, which the person may have done on purpose. It is not turned on again but by the
 * person: with Turn back on on the site, or by running `it setup` themselves.
 */
export type AddonState = 'connected' | 'not_connected' | 'needs_approval' | 'disabled' | 'too_old' | 'unavailable' | 'error'
export interface HarnessStatus {
  id: Harness
  version?: string
  addon: AddonState
  detail?: string
  runtime?: AddonRuntime
}
/**
 * An app as `it status` says it, which goes by the add-on the app has loaded where one has
 * reported to the connector, and not only by what is installed. `outdated`: the app runs an
 * earlier build of the add-on than the one installed, which still takes clicks, and a restart of
 * the app loads the new one. `incompatible`: what the app has loaded cannot take clicks from this
 * It, and they wait. An agent that reads `connected` counts on a message arriving by itself.
 */
export type LoadedStatus = Omit<HarnessStatus, 'addon'> & { addon: AddonState | 'outdated' | 'incompatible' }
/**
 * What became of an app's add-on when it was brought to what is wanted: put in, to begin with or
 * to bring it up to date, or not put in, with why. Not said of an app whose add-on was left as it
 * was. `restart` is there where the add-on's own code is not the build the app had before: an app
 * that is running goes on with the build it loaded, which still takes clicks, until it is
 * restarted. An add-on that could not be put in leaves the app with the one it had.
 */
export interface AddonOutcome {
  id: Harness
  did: 'installed' | 'failed'
  restart?: true
  detail?: string
}
export const asLoaded = (h: HarnessStatus): LoadedStatus =>
  h.addon !== 'connected' || !h.runtime
    ? h
    : h.runtime.state === 'incompatible'
      ? { ...h, addon: 'incompatible' }
      : h.runtime.outdated
        ? { ...h, addon: 'outdated' }
        : h

interface Known {
  label: string
  bin: string
  min?: string
}
export const KNOWN: Record<Harness, Known> = {
  'claude-code': { label: 'Claude Code', bin: 'claude', min: '2.1.287' },
  codex: { label: 'Codex', bin: 'codex', min: CODEX_MIN_VERSION },
  openclaw: { label: 'OpenClaw', bin: 'openclaw', min: '2026.9.6' },
  hermes: { label: 'Hermes Agent', bin: 'hermes', min: '0.20.5' },
  opencode: { label: 'OpenCode', bin: 'opencode', min: '1.18.32' },
  pi: { label: 'Pi', bin: 'pi', min: '0.82.0' },
}
const PLUGIN = 'it-bridge'
const MARKET = 'it'

interface Ran {
  ok: boolean
  out: string
  err: string
  /** Why a command that did not succeed failed, in a word that holds nothing of what it printed: it took too long, it could not be started, or it ran and refused. */
  failed?: 'timeout' | 'missing' | 'refused'
}
/**
 * On Windows a harness is usually a .cmd file, which only a shell can start. Every word is then
 * quoted, and a word the shell could read as more than a word is refused outright.
 */
const unsafe = (args: string[]) => process.platform === 'win32' && args.some((a) => /["&^%|<>!\r\n]/.test(a))
const UNSAFE: Ran = {
  ok: false,
  out: '',
  err: 'A path on this machine has a character that cannot be passed safely to a command on Windows, so the command was not run and nothing was changed.',
}
/** Read-only discovery shares answers, including failures, only until that pass ends. */
const detection = new AsyncLocalStorage<Map<string, Promise<Ran>>>()
/**
 * While one app is being connected, what it has answered is kept until it is run to do something
 * that may change the answer: each start of an app is a second or so on some machines, and
 * looking at it, checking whose its plugin is and installing it all ask it the same. A failure is
 * not kept, so whatever asks next tries again.
 */
const connecting = new AsyncLocalStorage<Map<string, Promise<Ran>>>()
/** How long an app that was asked to stop is given to do so. */
const ENDED_AFTER_MS = 30_000
/** The commands that change nothing in an app. Any other is taken to change something. */
const ONLY_ASKS = /^(?:--version|list|debug paths|plugins? (?:marketplace )?(?:list|inspect)(?: .*)?)$/
/**
 * Runs a harness's own command, outside any agent session this program may itself be inside.
 * `env` is given when the command is for an add-on installed where the harness kept its
 * settings at the time, which may not be where it keeps them now. `noAnswers` closes the
 * command's input at once, for a command that may ask a question nobody is there to answer: it
 * then takes the answer it gives where nobody is at a terminal, and does not wait to be killed.
 */
function run(bin: string, args: string[], timeoutMs = 60_000, env: NodeJS.ProcessEnv = harnessEnv(), noAnswers = false): Promise<Ran> {
  const windows = process.platform === 'win32'
  if (unsafe(args)) return Promise.resolve(UNSAFE)
  const words = windows ? args.map((a) => `"${a}"`) : args
  const pass = detection.getStore()
  const kept = pass ? undefined : connecting.getStore()
  const key = JSON.stringify([bin, args, env, noAnswers])
  const asks = ONLY_ASKS.test(args.join(' '))
  if (!asks) kept?.clear()
  const previous = (pass ?? kept)?.get(key)
  if (previous) return previous
  const result = new Promise<Ran>((resolve) => {
    const limit = pass ? Math.min(timeoutMs, 15_000) : timeoutMs
    let late: NodeJS.Timeout | undefined
    const child = execFile(
      bin,
      words,
      {
        env,
        timeout: limit,
        ...(pass ? { killSignal: 'SIGKILL' as const } : {}),
        shell: windows,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      },
      (err, out, stderr) => {
        clearTimeout(late)
        resolve({
          ok: !err,
          out: String(out).trim(),
          err: String(stderr).trim() || (err ? err.message : ''),
          ...(err ? { failed: err.killed ? 'timeout' : (err as { code?: unknown }).code === 'ENOENT' ? 'missing' : 'refused' } : {}),
        })
      },
    )
    // Asked to stop when its time is up, an app that does not is ended in the end: left to itself
    // it would hold up whoever waits for all of them for as long as it liked. Not soon, since one
    // that does stop may first have its settings to write to their end
    late = setTimeout(() => child?.kill?.('SIGKILL'), limit + ENDED_AFTER_MS)
    late.unref()
    if (noAnswers) child?.stdin?.end()
  })
  pass?.set(key, result)
  if (kept && asks) {
    const forget = () => kept.get(key) === result && kept.delete(key)
    kept.set(key, result)
    void result.then((r) => r.ok || forget(), forget)
  }
  return result
}

const semver = (s: string) => /(\d+)\.(\d+)\.(\d+)/.exec(s)?.slice(1).map(Number)
export function older(have: string, need: string): boolean {
  const a = semver(have)
  const b = semver(need)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! < b[i]!
  return false
}

// ---------- where things are kept ----------

const addonDir = (id: string) => inHome('addons', id)
export const stampFile = (id: string) => inHome('addons', `${id}.json`)

/** Where a harness keeps its settings: what an add-on is installed into, and later removed from. */
interface Place {
  /** Of the variables that say where the harness keeps its settings, those that were set, as they were. */
  env: Record<string, string>
  /** For an add-on whose files this program copies in itself: the harness's folder they go into. */
  dir?: string
}
/** A file this program put into a harness's folder, and a checksum of what it held when it was put there. */
interface Put {
  path: string
  sha256: string
  /** The bytes seen before an unfinished replacement. Either checksum still belongs to this installation. */
  previousSha256?: string
}
/**
 * One installation of an add-on. Where it was made is kept, because the person may point the
 * harness at another folder afterwards, and the add-on is then still removed from where it was
 * put. One with no place is what a note that cannot be read stands for: it is taken to be about
 * the place the harness is found in now.
 */
interface Installation extends Partial<Place> {
  /**
   * The add-on's version, or 'installing' while the add-on is not whole: from when an install
   * starts until it has finished, and after a removal that had to leave some of it.
   */
  version: string
  at: number
  /** The version of It that installed it. By this, and not by a time, a newer It is told from an older one. */
  by?: string
  /** The build of the add-on's own code that was installed, by which an install tells whether an app that is running has to be restarted to load the new one. */
  build?: string
  /** For an add-on whose files this program copies in itself: every file it wrote and has not seen gone, and no other. */
  files?: Put[]
}
/** What is kept about a harness's add-on: each installation of it that this program made and has not yet seen gone. */
interface Stamp {
  installs: Installation[]
}

function installations(id: string): Installation[] {
  const stamp = readJson<Partial<Stamp>>(stampFile(id))
  if (Array.isArray(stamp?.installs)) return stamp.installs.filter((i) => i && typeof i.version === 'string')
  // A note that cannot be read, or that holds no list of installations, still says that
  // something was installed. Where, and which files, it does not say.
  return existsSync(stampFile(id)) ? [{ version: 'installing', at: 0 }] : []
}
/**
 * The folders Claude Code keeps its settings in where It's add-on was put: the one
 * `CLAUDE_CONFIG_DIR` named when it was, or Claude Code's own where nothing named another. Its
 * conversations that run from those folders are the ones that load the add-on.
 */
export function claudeFolders(): string[] {
  return [
    ...new Set(
      installations('claude-code')
        .filter((i) => i.version !== 'installing')
        .map((i) => i.env?.CLAUDE_CONFIG_DIR || claudeDefaultFolder()),
    ),
  ]
}

/** A damaged record cannot grant ownership or prove that every installation has gone. */
function unreadInstallations(id: Harness): string | undefined {
  if (reached(stampFile(id)) === 'none') return undefined
  const stamp = readJson<Stamp>(stampFile(id))
  const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  const valid =
    Array.isArray(stamp?.installs) &&
    stamp.installs.every(
      (i) =>
        i &&
        typeof i.version === 'string' &&
        (i.by === undefined || typeof i.by === 'string') &&
        (i.build === undefined || typeof i.build === 'string') &&
        Number.isFinite(i.at) &&
        (i.env === undefined ||
          (typeof i.env === 'object' && i.env !== null && !Array.isArray(i.env) && Object.values(i.env).every((v) => typeof v === 'string'))) &&
        (i.dir === undefined || (typeof i.dir === 'string' && path.isAbsolute(i.dir))) &&
        (i.files === undefined ||
          (Array.isArray(i.files) &&
            i.files.every(
              (f) => f && typeof f.path === 'string' && path.isAbsolute(f.path) && hash(f.sha256) && (f.previousSha256 === undefined || hash(f.previousSha256)),
            ))),
    )
  if (!valid)
    return `The installation record for ${KNOWN[id].label} could not be read. Restore its addons/${id}.json file from a backup, then run \`it setup\` again. No add-on was changed and the record is kept.`
  return undefined
}
/** Whether this folder has a note of an add-on that it put into an agent app and has not seen gone. */
export const holdsAddons = (): boolean => HARNESSES.some((id) => unreadInstallations(id) !== undefined || installations(id).length > 0)
function keep(id: string, installs: Installation[]): void {
  writePrivate(stampFile(id), { installs } satisfies Stamp)
}
/** Where an installation was made, when that was noted with it. */
const placed = (i: Installation): Place | undefined => (i.env ? { env: i.env, dir: i.dir } : undefined)
/** Two places are one when the files went into the same folder, or the harness was told the same about where it keeps its settings. */
const samePlace = (a: Place, b: Place) => (a.dir ?? JSON.stringify(Object.entries(a.env).sort())) === (b.dir ?? JSON.stringify(Object.entries(b.env).sort()))
/** The environment for a harness's command about an add-on at a place: as now, but with what said where its settings were as it was then. */
function envAt(profile: readonly string[], at: Place): NodeJS.ProcessEnv {
  const env = harnessEnv()
  for (const k of profile) {
    if (at.env[k] === undefined) delete env[k]
    else env[k] = at.env[k]
  }
  return env
}

const real = (dir: string) => {
  try {
    return realpathSync(dir)
  } catch {
    return path.resolve(dir)
  }
}
/** This It folder, by the one name it has however it was reached. */
const thisHome = () => real(home())
/**
 * The name of the note inside an add-on that says which It folder installed it. Two It folders
 * on one machine may be connected to the same harness, and an add-on that one of them put there
 * is not the other's to replace or remove.
 */
const HOME_NOTE = 'it-home.json'

const sum = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
/** Whether an error says that nothing is there. Any other says only that it could not be looked at, which is not the same. */
const absent = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')
/** Whether a folder is another, or is inside it. */
const holds = (top: string, inner: string) => {
  const rel = path.relative(top, inner)
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}
/**
 * What is at a place in a harness's folder where this program puts a file, or once put one:
 *  - 'file', with a checksum of what it holds: an ordinary file
 *  - 'other': something that is not an ordinary file, such as a link or a folder
 *  - 'none': nothing
 *  - 'outside': the place is not inside the harness's folder once every link on the way to it
 *    is followed. Nothing there is this program's to read, write or remove.
 *  - 'closed': it could not be looked at, so nothing is known of it. That is never taken to
 *    mean that nothing is there.
 */
type Found = { is: 'file'; sha256: string } | { is: 'other' | 'none' | 'outside' | 'closed' }
function lookAt(root: string, file: string): Found {
  const place = path.resolve(file)
  if (!holds(path.resolve(root), path.dirname(place))) return { is: 'outside' }
  try {
    const top = realpathSync(root)
    // The folder the file is in, by the one name it has however it is reached. Where that
    // folder is not there, the nearest one above it that is.
    let dir = path.dirname(place)
    let missing = false
    for (;;) {
      try {
        dir = realpathSync(dir)
        break
      } catch (err) {
        if (!absent(err) || dir === path.dirname(dir)) throw err
        missing = true
        dir = path.dirname(dir)
      }
    }
    if (!holds(top, dir)) return { is: 'outside' }
    if (missing) return { is: 'none' }
    if (!lstatSync(place).isFile()) return { is: 'other' }
    return { is: 'file', sha256: sum(readFileSync(place)) }
  } catch (err) {
    return { is: absent(err) ? 'none' : 'closed' }
  }
}
/** Whether a file is there and holds just what this program put in it. */
const matchesPut = (f: Put | undefined, sha256: string) => f !== undefined && (sha256 === f.sha256 || sha256 === f.previousSha256)
/**
 * Makes a folder inside a harness's folder, one step at a time. A step that is a link leading
 * out of the harness's folder is not gone through, so nothing is ever made on the far side of it.
 */
function makeWithin(root: string, dir: string): void {
  mkdirSync(root, { recursive: true })
  const top = realpathSync(root)
  let at = path.resolve(root)
  for (const step of path.relative(at, path.resolve(dir)).split(path.sep).filter(Boolean)) {
    at = path.join(at, step)
    try {
      mkdirSync(at)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
    if (step === '..' || !holds(top, realpathSync(at))) throw new Error(`${at} is not inside ${root}, so nothing was written there`)
  }
}
/**
 * Puts a file in place. It is written beside its place and then moved into it, so that the file
 * is never half there. The name it is written under is one nobody could have known beforehand,
 * and the file of that name is made new by this very call and never opened through a link: what
 * is written can go nowhere but into that new file.
 */
function putInPlace(data: Buffer, to: string, before?: () => string | undefined, mode?: number, publishing?: () => void): void {
  const part = `${to}.${randomBytes(12).toString('hex')}.part`
  const made = openSync(part, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o666)
  try {
    try {
      writeFileSync(made, data)
      if (mode !== undefined) fchmodSync(made, mode)
      fsyncSync(made)
    } finally {
      closeSync(made)
    }
    if (!before) {
      // Tried again for a little while on Windows, where a program that looks into every new file may have this one open for a moment
      rename(part, to)
      // Flush the new name where the system permits syncing a directory, as for ownership records.
      try {
        const folder = openSync(path.dirname(to), 'r')
        try {
          fsyncSync(folder)
        } finally {
          closeSync(folder)
        }
      } catch {}
    } else {
      // Check publication support before moving any existing entry, including a person's
      // file or directory. Probe with the staged file because directories cannot be linked.
      checkHardLinks(part, `${part}.link-check`)
      // Publish at a free name after preserving what occupied it.
      const original = before?.()
      try {
        publishing?.()
        putAbsent(part, to)
      } catch (err) {
        if (original) restoreAbsent(original, to)
        throw err
      }
    }
  } catch (err) {
    rmSync(part, { force: true })
    throw err
  }
}
/** Whether a file, a folder or anything else is at a place. One that cannot be looked at is not known to be gone. */
const reached = (file: string): 'there' | 'none' | 'closed' => {
  try {
    statSync(file)
    return 'there'
  } catch (err) {
    return absent(err) ? 'none' : 'closed'
  }
}
const there = (file: string) => {
  try {
    lstatSync(file)
    return true
  } catch {
    return false
  }
}
/** A name beside a file for a copy of it that is being kept: the first such name that is free. */
function aside(file: string): string {
  for (let n = 1; ; n++) {
    const name = `${file}.set-aside-by-it${n > 1 ? `-${n}` : ''}`
    if (!there(name)) return name
  }
}

/** Whether two paths are one file, however each is spelled. */
function oneFile(a: string, b: string): boolean {
  if (path.resolve(a) === path.resolve(b)) return true
  try {
    const [one, other] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })]
    return one.dev === other.dev && one.ino === other.ino
  } catch {
    return false
  }
}

/**
 * A fixed address for this program, so that a hook's text never changes: a harness asks the
 * person to approve a hook again whenever its definition changes, and a desktop app often does
 * not have the terminal's PATH.
 */
export function shim(): string {
  const windows = process.platform === 'win32'
  let file = inHome('bin', windows ? 'it.cmd' : 'it')
  const self = process.execPath
  const script = process.argv[1]
  // A standalone build is the program itself; under Node or Bun it is the runtime plus a script
  const standalone = !script || !/\.(m?js|ts)$/.test(script) || /^it(\.exe)?$/.test(path.basename(self))
  // When It's own folder is not the usual one, whatever runs this later (a hook, a service) is
  // told where it is, since it will not have the environment this was set up from
  const elsewhere = process.env.IT_HOME ? path.resolve(process.env.IT_HOME) : null
  // Whether this program is the installed one is asked of the files and not of how their paths
  // are spelled: It's folder may be named through a link, and on a Mac in other capitals, and
  // a launcher written where the program then turned out to be would be written over it
  const installed = standalone && oneFile(self, inHome('bin', windows ? 'it.exe' : 'it'))
  // The installed program is its own fixed address, unless it has to be told where its folder
  // is: then a launcher beside it does the telling
  if (installed && !elsewhere) return self
  if (installed) file = inHome('bin', windows ? 'it-here.cmd' : 'it-here')
  const target = standalone ? [self] : [self, path.resolve(script!)]
  const quote = (t: string) => `'${t.replace(/'/g, `'\\''`)}'`
  // In a .cmd file a percent sign begins a variable's name, so one in a path is doubled. The
  // launcher's own folder is never written into it: `%~dp0` is where cmd.exe found the file,
  // whatever characters and whatever alphabet that folder's name is in, and It's folder is the
  // one above it.
  const inCmd = (t: string) => (path.dirname(t) === path.dirname(file) ? `%~dp0${path.basename(t).replace(/%/g, '%%')}` : t.replace(/%/g, '%%'))
  const run = windows ? `${target.map((t) => `"${inCmd(t)}"`).join(' ')} %*` : `exec ${target.map(quote).join(' ')} "$@"`
  const body = windows
    ? [
        '@echo off',
        // An exclamation mark in a path, or in what the launcher is given, is then only itself,
        // whatever the shell that runs the launcher has been set to read it as
        'setlocal DisableDelayedExpansion',
        // A path outside It's folder is written here as it is, and this file is written as
        // UTF-8. cmd.exe is told so before it reads the line, only where a letter in it needs
        // that: the console keeps what it is told after the launcher has ended.
        ...(/[\u0080-\uffff]/.test(run) ? ['chcp 65001 >nul 2>&1'] : []),
        ...(elsewhere ? ['if not defined IT_HOME set "IT_HOME=%~dp0.."'] : []),
        run,
        '',
      ].join('\r\n')
    : // The folder's name is written in apostrophes, where a shell reads every character as
      // itself. Written inside `${IT_HOME:=…}` it would end at the first closing brace in it.
      `#!/bin/sh\n${elsewhere ? `[ -n "\${IT_HOME:-}" ] || IT_HOME=${quote(elsewhere)}\nexport IT_HOME\n` : ''}${run}\n`
  if (!existsSync(file) || readFileSync(file, 'utf8') !== body) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, body)
    if (!windows) chmodSync(file, 0o755)
  }
  return file
}

/**
 * An add-on that runs inside a harness finds It's folder by itself. When that folder is not
 * the usual one, it is written into the add-on here: the harness may be started later from
 * somewhere that was never told.
 */
export function itHomeWritten(text: string, elsewhere = home() !== path.join(os.homedir(), '.it') ? home() : null): string {
  if (!elsewhere) return text
  return text
    .replace(/^const IT_HOME_AT_SETUP = null$/m, () => `const IT_HOME_AT_SETUP = ${JSON.stringify(elsewhere)}`)
    .replace(/^IT_HOME_AT_SETUP = None$/m, () => `IT_HOME_AT_SETUP = ${JSON.stringify(elsewhere)}`)
}

/** Keeps files outside the current package beside its source, where the app cannot load them. */
function retireUnpacked(dir: string, files: string[]): void {
  makeWithin(home(), dir)
  if (!lstatSync(dir).isDirectory()) throw new Error(`${dir} is not an ordinary folder, so it was left as it is`)
  const wanted = new Set(files.map((rel) => path.join(dir, ...rel.split('/'))))
  const folders = new Set<string>()
  for (const file of wanted) {
    for (let parent = path.dirname(file); parent !== dir; parent = path.dirname(parent)) folders.add(parent)
  }
  const extra: string[] = []
  const inspect = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name)
      if (wanted.has(file) && entry.isFile()) continue
      if (folders.has(file)) {
        if (entry.isSymbolicLink()) throw new Error(`${file} is not an ordinary folder, so it was left as it is`)
        if (entry.isDirectory()) {
          inspect(file)
          continue
        }
      }
      extra.push(file)
    }
  }
  inspect(dir)
  if (!extra.length) return
  // Earlier packages did not record their source files. Keep everything that is no longer
  // packaged, since it may include the person's own files. A fresh sibling cannot be loaded
  // as part of this plugin, and no existing backup is replaced. Move links without following them.
  const saved = mkdtempSync(`${dir}.set-aside-by-it-`)
  for (const file of extra) {
    const to = path.join(saved, path.relative(dir, file))
    makeWithin(saved, path.dirname(to))
    rename(file, to)
  }
}

/** Formats the fixed launcher address exactly as the host reads it. */
export function addonHookCommand(id: Harness, it: string, short: (file: string) => string | null = shortPath): string {
  // The launcher's address, written so that a shell reads it as one word whatever is in it:
  // a space, an apostrophe, a dollar sign. On Windows a harness may hand a hook to cmd or to
  // PowerShell, and the two read an address in quotes differently: PowerShell takes it for a
  // piece of text, not for a command to run. An address with nothing in it that needs quotes
  // is written without them, which both read alike.
  const windows = process.platform === 'win32'
  const plain = windows ? /^[A-Za-z0-9_:.~\\/-]+$/ : /^[A-Za-z0-9_@%+=:,./-]+$/
  if (plain.test(it)) return `${it} hook ${id}`
  if (!windows) return `'${it.replace(/'/g, `'\\''`)}' hook ${id}`
  // Codex hands a hook to the person's shell as one argument, and that shell is PowerShell, so
  // an address in quotes is never run. The same file's short (8.3) name, where Windows has one
  // that needs no quotes, is written instead. Where it has none, the address is written as cmd
  // reads it, and `it status` says that Codex cannot run the hooks (`hookUnrunnable`).
  const brief = short(it)
  return brief && plain.test(brief) ? `${brief} hook ${id}` : `"${it}" hook ${id}`
}

const shortForms = new Map<string, string | null>()
/**
 * The short (8.3) form of the path of a file that is there, as Windows gives it, where it is
 * the same file: null where it could not be had. A drive may have short names turned off, and a
 * folder made while they were has none. cmd.exe is asked, with the path in a variable of its
 * own so that nothing in it is read as cmd's own, and answers in UTF-16.
 */
export function shortPath(file: string): string | null {
  // A double quote, which no name on Windows has, would end the quotes the path is put in
  if (process.platform !== 'win32' || /["\r\n]/.test(file)) return null
  if (shortForms.has(file)) return shortForms.get(file)!
  let found: string | null = null
  try {
    const r = spawnSync(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'),
      ['/d /u /v:off /s /c "for %I in ("%IT_SHORT_OF%") do @echo(%~sI"'],
      {
        env: { ...process.env, IT_SHORT_OF: file },
        windowsVerbatimArguments: true,
        windowsHide: true,
        timeout: 15_000,
      },
    )
    const said = r.status === 0 && r.stdout ? Buffer.from(r.stdout).toString('utf16le').trim() : ''
    if (said && !said.includes('\n') && path.isAbsolute(said) && existsSync(said) && oneFile(said, file)) found = said
  } catch {}
  shortForms.set(file, found)
  return found
}

/** The commands of the hooks in a hooks.json, each as it is written there: none where it cannot be read. */
function hookCommands(hooks: string | null): unknown[] {
  try {
    const said = JSON.parse(hooks ?? '') as { hooks?: Record<string, { hooks?: { command?: unknown }[] }[]> }
    return Object.values(said.hooks ?? {}).flatMap((groups) => groups.flatMap((group) => (group.hooks ?? []).map((hook) => hook.command)))
  } catch {
    return []
  }
}

/**
 * Why Codex cannot run the hooks in It's add-on as they are written in `hooks`, its hooks.json:
 * on Windows, a command whose address is in quotes, which PowerShell does not run. Undefined
 * where it can, or where there is nothing to read.
 */
export function hookUnrunnable(hooks: string | null, windows = process.platform === 'win32'): string | undefined {
  if (!windows || hooks === null) return undefined
  return hookCommands(hooks).some((command) => typeof command === 'string' && command.startsWith('"')) ? HOOKS_UNRUNNABLE : undefined
}
export const HOOKS_UNRUNNABLE =
  'Codex cannot run It’s hooks, and says that a hook failed at every turn: it runs each one in PowerShell, which cannot run a program whose path is in quotes, and the path of It’s folder needs them, for a space or another character in it, while Windows gives that folder no short name that does not. It hands Codex no click until that changes: what is done on a page waits for `it wait`.'
/**
 * Whether hooks that Codex cannot run would be read by PowerShell as more than a path in quotes:
 * where the path has a character that PowerShell takes for a double quote, which would end the
 * quotes. Such hooks are not given to Codex at all. The rest of what would change their reading
 * (`"`, `%`, `!`) is refused for every command that names the folder (`unsafe`).
 */
const hooksUnsafe = (hooks: string | null) => hookUnrunnable(hooks) !== undefined && /[“”„]/.test(hooks ?? '')

/** What It writes into a file of an add-on, whose hooks run `command`. */
function addonText(id: Harness, rel: string, text: string, command: string): string {
  // A hook is one fixed command at one fixed address; all the logic is inside this program
  // Put into the JSON as a value, so that whatever the address contains it stays one string
  if (rel.endsWith('hooks.json')) return text.replaceAll(JSON.stringify(`it hook ${id}`), JSON.stringify(command))
  // The note of which It folder the add-on comes from says this one
  if (path.basename(rel) === HOME_NOTE) return `${JSON.stringify({ ...(readNote(text) ?? {}), home: thisHome() }, null, 1)}\n`
  return itHomeWritten(text)
}
/** Writes an add-on's files where the harness will install them from. */
export function unpack(id: Harness): string {
  const addon = ADDONS[id]
  if (!addon) throw new Error(`there is no add-on for ${id}`)
  const dir = addonDir(id)
  // The terms are kept in It's own folder wherever an add-on is installed from it, as the
  // install script leaves them. An add-on that is one file with no folder of its own (OpenCode's)
  // says in its first lines that they are here.
  if (!existsSync(inHome('LICENSE.md')) || readFileSync(inHome('LICENSE.md'), 'utf8') !== LICENSE) {
    mkdirSync(home(), { recursive: true })
    writeFileSync(inHome('LICENSE.md'), LICENSE)
  }
  retireUnpacked(dir, Object.keys(addon.files))
  const it = shim()
  const command = addonHookCommand(id, it)
  for (const [rel, text] of Object.entries(addon.files)) {
    const file = path.join(dir, ...rel.split('/'))
    makeWithin(home(), path.dirname(file))
    const found = lookAt(home(), file)
    if (found.is !== 'file' && found.is !== 'none') throw new Error(`${file} cannot be replaced safely, so it was left as it is`)
    const content = addonText(id, rel, text, command)
    // A registered marketplace must keep its manifest and ownership note throughout an upgrade.
    // Replacing whole files in place leaves those proofs readable if unpacking stops, so the
    // next setup or disconnect can pass the same ownership checks.
    putInPlace(Buffer.from(content), file)
  }
  return dir
}
const readNote = (text: string): { home?: unknown } | null => {
  try {
    const said: unknown = JSON.parse(text)
    return typeof said === 'object' && said !== null && !Array.isArray(said) ? said : null
  } catch {
    return null
  }
}

// ---------- each harness ----------

interface Adapter {
  /**
   * The variables that say where this harness keeps its settings. What they were when an
   * add-on was installed is noted with it, and its removal is done with the same.
   */
  profile: readonly string[]
  /**
   * Set for a harness that gives a conversation the same name in every folder it keeps its
   * settings in. Its add-on is then in one of those folders at most: see `staying`.
   */
  single?: boolean
  /** For an add-on whose files this program copies in itself: the harness's folder they go into, as things stand now. */
  folder?(): Promise<string>
  /** Whether our add-on is installed in the harness right now, and switched on. `was` is what this program noted when it installed one there. */
  installed(at: Place, was?: Installation): Promise<boolean>
  /**
   * Whether our add-on is in the harness and the harness has it turned off. Only what the
   * harness says counts: one that could not be asked is not taken to have it off.
   */
  off?(at: Place, was?: Installation): Promise<boolean>
  /**
   * Turns our add-on on again with the harness's own command, and answers whether the harness
   * then has it on. Run only where the person asked for it. Not there for a harness that has no
   * command for it.
   */
  enable?(at: Place): Promise<Ran>
  /**
   * For an add-on whose files this program copies in: whether the file the harness loads it from
   * is the one this program put there, unchanged since. A file of that name the person changed,
   * or put there, is theirs, and is not turned on for them.
   */
  owned?(at: Place, was: Installation | undefined): boolean
  /**
   * Whether our add-on is in the harness at all, switched on or not. Null when the harness
   * could not be asked: that is not the same as the add-on being gone.
   */
  present(at: Place, was?: Installation): Promise<boolean | null>
  /**
   * Where the note of which It folder installed it is, in the add-on the harness has. Null when
   * the harness has none, or does not say where it keeps it.
   */
  note?(at: Place): Promise<string | null>
  /** Refuses an occupied plugin or marketplace name unless this installation owns it. */
  preflight?(at: Place, was: Installation | undefined): Promise<string | undefined>
  /**
   * Whether a file of the add-on that this program may write is not as this version would have
   * it, though the add-on's version is this one's: a file that is not part of the version, and
   * changes on its own. The add-on is then put in again.
   */
  stale?(at: Place, was: Installation | undefined): boolean
  /**
   * Whether the app runs something else than this version writes, though it is the version that
   * was put in: changed in the app since, by whoever. Setup puts the add-on in again for it, as an
   * upgrade run at a terminal does, and the connector, which nobody asked, leaves it, and says
   * that it is not as It wrote it.
   */
  changed?(at: Place): boolean
  /**
   * `wrote` records ownership before a file changes and after its replacement finishes. `restart`
   * says that the app reads something new only once it starts again, though the build of the
   * add-on's code is the one it had.
   */
  install(
    dir: string,
    at: Place,
    was: Installation | undefined,
    wrote: (files: Put[]) => void,
  ): Promise<Ran & { files?: Put[]; aside?: string[]; recovery?: string[]; restart?: boolean }>
  /** Takes the add-on out. What it returns are the files it did not take out. */
  remove(at: Place, was?: Installation): Promise<Left | undefined>
  /** Something the person still has to do inside the harness, if anything. */
  pending?(): string | undefined
  /** Why the harness cannot run the add-on as it is written, if it cannot: the add-on is then not connected. */
  unrunnable?(): string | undefined
}

/** The files of an add-on that a removal left where they were. */
interface Left {
  recovery?: string[]
  /** The host has not yet confirmed removal, so companion cleanup has not run. */
  pending?: boolean
  /** Changed by the person since they were put there, so theirs to keep or to take out. */
  changed: string[]
  /** Could not be looked at, or could not be taken out. */
  closed: string[]
  /** Not inside the harness's own folder now, by the address this program has for them. */
  outside: string[]
  /**
   * Nothing was looked for or taken out, because the note of the installation does not say
   * where it was made, and no add-on of It's is where the harness keeps its settings now. Where
   * it was put is then not known, and is not guessed.
   */
  nowhere?: boolean
  /**
   * Nothing was taken out, because the file the harness loads the add-on from is the one the
   * person changed. It stays, and the harness goes on running it, so the rest of the add-on
   * stays with it: the skill above all, which tells an agent how to treat what arrives.
   */
  whole?: boolean
}
const NOWHERE: Left = { changed: [], closed: [], outside: [], nowhere: true }
/**
 * Whether an installation was noted without its place, and the harness has no add-on of It's
 * where it keeps its settings now. A harness that could not be asked is not known to have none.
 */
const unplaced = async (adapter: Pick<Adapter, 'present'>, at: Place, was: Installation | undefined) =>
  was !== undefined && !placed(was) && (await adapter.present(at)) === false

/** What Claude Code says of our plugin. Null when it could not be asked, and nothing when it has none. */
async function claudeHas(at: Place): Promise<{ enabled?: boolean; installPath?: unknown; version?: unknown; readFromFolder?: unknown } | undefined | null> {
  const r = await run('claude', ['plugin', 'list', '--json'], 60_000, envAt(['CLAUDE_CONFIG_DIR'], at))
  if (!r.ok) return null
  try {
    return (JSON.parse(r.out) as { id: string; enabled?: boolean; installPath?: unknown; version?: unknown; readFromFolder?: unknown }[]).find(
      (p) => p.id === `${PLUGIN}@${MARKET}`,
    )
  } catch {
    return null
  }
}
/**
 * Whether Pi lists the package in this It folder. Pi lists each package by the source its
 * settings name, with ` (filtered)` after it where the settings choose which of its resources
 * load, and under it the folder it is loaded from.
 */
const piListed = (list: string): boolean => {
  const ours = path.resolve(addonDir('pi'))
  return list.split('\n').some((line) => {
    const said = line.trim().replace(/ \(filtered\)$/, '')
    return said === ours || (path.isAbsolute(said) && path.resolve(said) === ours)
  })
}
/** The add-on's one extension, as a filter in Pi's settings names it, from the package's own folder. */
const PI_EXTENSION = 'extensions/it.js'
/**
 * Whether Pi's settings filter the add-on's extension out of the package in this It folder, as
 * `pi config` does when the person turns it off: an empty list of extensions, or patterns that
 * leave it out, read as Pi reads them (`applyPatterns` and the autoload delta in Pi's package
 * manager). Asked only where Pi lists the package as filtered. Settings that cannot be read,
 * and a pattern that is not one of the simple forms read here, leave it on.
 */
function piOff(list: string, at: Place): boolean {
  if (!list.split('\n').some((line) => line.trim().endsWith(' (filtered)'))) return false
  const said = at.env.PI_CODING_AGENT_DIR
  const agent = path.resolve(said ? said.replace(/^~(?=$|[\\/])/, os.homedir()) : path.join(os.homedir(), '.pi', 'agent'))
  const packages = readJson<{ packages?: unknown }>(path.join(agent, 'settings.json'))?.packages
  if (!Array.isArray(packages)) return false
  const root = path.resolve(addonDir('pi'))
  const entry = packages.find((p): p is { source: string; extensions?: unknown; autoload?: unknown } => {
    if (!p || typeof p !== 'object' || typeof (p as { source?: unknown }).source !== 'string') return false
    const source = (p as { source: string }).source.replace(/^~(?=$|[\\/])/, os.homedir())
    return path.resolve(agent, source) === root
  })
  if (!entry) return false
  const patterns = entry.extensions
  if (patterns === undefined) return entry.autoload === false
  if (!Array.isArray(patterns) || !patterns.every((x) => typeof x === 'string')) return false
  return !piLoads(patterns as string[], entry.autoload === false, path.join(root, ...PI_EXTENSION.split('/')))
}
/** Whether Pi loads the extension at `file` under these patterns from its settings. */
function piLoads(patterns: string[], delta: boolean, file: string): boolean {
  const forms = [PI_EXTENSION, path.basename(file), file.split(path.sep).join('/')]
  const strip = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '')
  // The forms of glob a filter is written in: `**/` and `**` for any folders, `*` and `?` within one name
  const glob = (p: string) => {
    const source = strip(p)
      .split(/(\*\*\/|\*\*|\*|\?)/)
      .map((part) =>
        part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part === '?' ? '[^/]' : part.replace(/[.+^$(){}|[\]\\]/g, '\\$&'),
      )
      .join('')
    return new RegExp(`^${source}$`)
  }
  const matches = (p: string) => forms.some((f) => glob(p).test(f))
  const exactly = (p: string) => forms.some((f) => f === strip(p))
  if (delta) {
    // Each pattern that names it says on or off, and the last one says it
    let loads = false
    for (const p of patterns) {
      const sign = /^[+!-]/.test(p) ? p[0] : ''
      const target = sign ? p.slice(1) : p
      if (sign === '+' || sign === '-' ? exactly(target) : matches(target)) loads = sign !== '-' && sign !== '!'
    }
    return loads
  }
  if (!patterns.length) return false
  const plain = patterns.filter((p) => !/^[+!-]/.test(p))
  let loads = plain.length === 0 || plain.some(matches)
  if (patterns.some((p) => p.startsWith('!') && matches(p.slice(1)))) loads = false
  if (patterns.some((p) => p.startsWith('+') && exactly(p.slice(1)))) loads = true
  if (patterns.some((p) => p.startsWith('-') && exactly(p.slice(1)))) loads = false
  return loads
}
/** What Hermes lists as the status of our plugin. Null where Hermes could not be asked, and nothing where it lists none. */
async function hermesStatus(env: NodeJS.ProcessEnv): Promise<string | undefined | null> {
  const r = await run('hermes', ['plugins', 'list', '--json', '--no-bundled'], 30_000, env)
  if (!r.ok) return null
  try {
    const status = (JSON.parse(r.out) as { name?: string; status?: unknown }[]).find((p) => p.name === PLUGIN)?.status
    return typeof status === 'string' ? status : undefined
  } catch {
    return null
  }
}
/** What Codex says of our plugin in the list of its marketplace: its status, its version and the folder it came from. Null when Codex could not be asked. */
async function codexHas(at: Place): Promise<string | undefined | null> {
  const r = await run('codex', ['plugin', 'list', '--marketplace', MARKET], 60_000, envAt(['CODEX_HOME'], at))
  return r.ok ? new RegExp(`^${PLUGIN}@${MARKET}\\s+(.*)$`, 'm').exec(r.out)?.[1] : null
}
const OPENCLAW_VARS = ['OPENCLAW_HOME', 'OPENCLAW_STATE_DIR', 'OPENCLAW_CONFIG_PATH'] as const
/** What OpenClaw says of our plugin. Null when it could not be asked, and nothing when it has none. */
async function openclawHas(at: Place): Promise<{ enabled?: boolean; status?: string; rootDir?: unknown } | undefined | null> {
  const r = await run('openclaw', ['plugins', 'inspect', PLUGIN, '--json'], 30_000, envAt(OPENCLAW_VARS, at))
  // OpenClaw saying it knows no such plugin is the one refusal that means it is gone
  if (!r.ok) return /not found|no such plugin|unknown plugin|not installed/i.test(`${r.out}\n${r.err}`) ? undefined : null
  try {
    const result = JSON.parse(r.out.slice(r.out.indexOf('{'))) as { plugin?: { enabled?: boolean; status?: string; rootDir?: unknown } } | null
    const plugin = result?.plugin
    return plugin && typeof plugin === 'object' && !Array.isArray(plugin) ? plugin : null
  } catch {
    return null
  }
}

/**
 * The plugin and marketplace names must belong to this installation before either is changed.
 * A legacy record without profile metadata is checked in the caller's current place, just as
 * it is for removal. It still needs the plugin's ownership note and the matching marketplace.
 */
async function marketplacePreflight(id: 'claude-code' | 'codex', at: Place, was: Installation | undefined): Promise<string | undefined> {
  const claude = id === 'claude-code'
  const bin = claude ? 'claude' : 'codex'
  const label = KNOWN[id].label
  const env = envAt(claude ? ['CLAUDE_CONFIG_DIR'] : ['CODEX_HOME'], at)
  const retry = `It could not verify ${label}'s plugin and marketplace names. Nothing was changed. Run \`${bin} plugin marketplace list --json\` and \`${bin} plugin list --json\`, then retry \`it setup\`.`
  const conflict = `The plugin it-bridge@it or marketplace it in ${label} is not owned solely by this installation. Nothing was changed. Inspect them with \`${bin} plugin list --json\` and \`${bin} plugin marketplace list --json\`. If you choose to remove the conflict, use \`${bin} plugin ${claude ? 'uninstall' : 'remove'} it-bridge@it\` or \`${bin} plugin marketplace remove it\`; removing a marketplace also affects its other plugins. Then run \`it setup\` again.`
  const [plugins, markets] = await Promise.all([
    run(bin, claude ? ['plugin', 'list', '--json'] : ['plugin', 'list', '--marketplace', MARKET, '--json'], 60_000, env),
    run(bin, ['plugin', 'marketplace', 'list', '--json'], 60_000, env),
  ])
  if (!plugins.ok || !markets.ok) return retry
  try {
    const object = (value: unknown): Record<string, unknown> => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid entry')
      return value as Record<string, unknown>
    }
    const list = (value: unknown): Record<string, unknown>[] => {
      if (!Array.isArray(value)) throw new Error('invalid list')
      return value.map(object)
    }
    const pluginData: unknown = JSON.parse(plugins.out)
    const marketData: unknown = JSON.parse(markets.out)
    const installed = list(claude ? pluginData : object(pluginData).installed)
    const marketplaces = list(claude ? marketData : object(marketData).marketplaces)
    if (!claude) list(object(pluginData).available)
    const ours = []
    for (const plugin of installed) {
      const name = claude ? plugin.id : plugin.pluginId
      if (typeof name !== 'string') return retry
      if (!name.endsWith(`@${MARKET}`)) continue
      if (name !== `${PLUGIN}@${MARKET}`) return conflict
      if (typeof plugin.enabled !== 'boolean') return retry
      if (claude && plugin.scope !== 'user') return conflict
      const source = claude ? (plugin.readFromFolder ?? plugin.installPath) : object(plugin.source).path
      if (!claude && object(plugin.source).source !== 'local') return conflict
      if (typeof source !== 'string' || !path.isAbsolute(source)) return retry
      const from = readJson<{ home?: unknown }>(path.join(source, HOME_NOTE))?.home
      if (!was || typeof from !== 'string' || real(from) !== thisHome()) return conflict
      ours.push(plugin)
    }
    if (ours.length > 1) return conflict
    const matching = marketplaces.filter((market) => {
      if (typeof market.name !== 'string') throw new Error('invalid name')
      return market.name === MARKET
    })
    if (matching.length > 1) return conflict
    for (const market of matching) {
      const root = claude ? market.path : market.root
      if (claude && market.source !== 'directory') return conflict
      if (!was || typeof root !== 'string' || !path.isAbsolute(root) || real(root) !== real(addonDir(id))) return conflict
      if (!lstatSync(root).isDirectory() || !holds(thisHome(), real(root))) return conflict
      // Read before unpacking: unpacking must not erase evidence of another plugin in this marketplace.
      const file = path.join(root, claude ? '.claude-plugin' : '.agents/plugins', 'marketplace.json')
      if (lookAt(root, file).is !== 'file') return retry
      const manifest = readJson<{ name?: unknown; plugins?: unknown }>(file)
      if (manifest?.name !== MARKET) return retry
      const entries = list(manifest.plugins)
      if (entries.length !== 1 || entries[0]?.name !== PLUGIN) return conflict
      const source = entries[0].source
      if (claude ? source !== './it-bridge' : object(source).source !== 'local' || object(source).path !== './plugins/it-bridge') return conflict
    }
    if (ours.length && !matching.length) return conflict
    return undefined
  } catch {
    return retry
  }
}

/**
 * Whether It's marketplace is registered in the app, which the preflight has already found to
 * be this folder's where it is. Null where the app's answer could not be had or read.
 *
 * It is asked for right before one is added, and afresh, whatever the app has answered a moment
 * ago: one of that name that has come since is not It's, and must not be added over.
 */
async function marketplaceHere(bin: 'claude' | 'codex', env: NodeJS.ProcessEnv): Promise<boolean | null> {
  const result = await connecting.run(new Map(), () => run(bin, ['plugin', 'marketplace', 'list', '--json'], 60_000, env))
  if (!result.ok) return null
  try {
    const parsed = JSON.parse(result.out)
    const entries = bin === 'claude' ? parsed : parsed?.marketplaces
    if (!Array.isArray(entries) || !entries.every((entry) => entry && typeof entry.name === 'string')) return null
    return entries.some((entry) => entry.name === MARKET)
  } catch {
    return null
  }
}
/** What an install says where the app could not say what it has: nothing has been changed. */
const UNASKED = (label: string): Ran => ({ ok: false, out: '', err: `${label} could not say which plugins and marketplaces it has, so nothing was changed.` })

/** Only a well-formed empty listing confirms that the marketplace registration has gone. */
async function marketplaceGone(bin: 'claude' | 'codex', env: NodeJS.ProcessEnv): Promise<boolean> {
  const result = await run(bin, ['plugin', 'marketplace', 'list', '--json'], 60_000, env)
  if (!result.ok) return false
  try {
    const parsed = JSON.parse(result.out)
    const entries = bin === 'claude' ? parsed : parsed?.marketplaces
    return Array.isArray(entries) && entries.every((entry) => entry && typeof entry.name === 'string' && entry.name !== MARKET)
  } catch {
    return false
  }
}

// Claude Code and Codex are given the add-on as a plugin, by their own commands. A skill inside
// a plugin is listed to the agent under the plugin's name and its own, as "it-bridge:it". Beside
// the person's own skills it is listed as "it", which is what the person calls it and what every
// other app lists it as. So the plugin carries the hooks alone, and the skill is copied into
// the app's own skills folder, with the care every copied file is given: a skill of that name
// that this program did not put there is the person's, and is kept beside it.
const SKILL_FILE = 'skills/it/SKILL.md'
/** The app's own settings folder at a place: the one its variable named when the add-on was installed there, and otherwise the usual one. */
const settingsAt = (at: Place, variable: string, usual: string): string => {
  const said = at.env[variable]
  return path.resolve(said ? said.replace(/^~(?=$|[\\/])/, os.homedir()) : path.join(os.homedir(), usual))
}
/** Where Codex's file of rules of It's own is, in Codex's settings folder. */
const codexRulesIn = (root: string) => path.join(root, ...CODEX_RULES_REL.split('/'))
/**
 * Whether a file of the add-on's that is only ever written where nothing of the person's is in
 * its place may be written: nothing is there, or what is there is this program's and as it left
 * it. Anything else is the person's, and is not set aside either, since a file set aside under
 * another name would no longer do what it did. Such a file is then simply not this program's,
 * and the note of it goes.
 */
function free(root: string, file: string, was: Installation | undefined): boolean {
  const now = lookAt(root, file)
  return (
    now.is === 'none' ||
    (now.is === 'file' &&
      matchesPut(
        was?.files?.find((f) => f.path === file),
        now.sha256,
      ))
  )
}
/**
 * Puts the skill into an app's settings folder, once the app's own command has put the plugin
 * in, with any other file of the add-on's that is put there only where it is free (see `free`).
 */
function withSkill(
  installed: Ran,
  root: string,
  dir: string,
  was: Installation | undefined,
  wrote: (files: Put[]) => void,
  ifFree: { rel: string; text: string }[] = [],
): Ran & { files?: Put[]; aside?: string[]; recovery?: string[] } {
  if (!installed.ok) return installed
  const put = putFiles(
    root,
    () => {
      const data = readFileSync(path.join(dir, ...SKILL_FILE.split('/')))
      const others = ifFree
        .map(({ rel, text }) => ({ to: path.join(root, ...rel.split('/')), data: Buffer.from(text) }))
        .filter(({ to }) => free(root, to, was))
        .map((f) => ({ ...f, sha256: sum(f.data) }))
      return [{ to: path.join(root, ...SKILL_FILE.split('/')), data, sha256: sum(data) }, ...others]
    },
    was,
    wrote,
  )
  return { ok: put.err === undefined, out: installed.out, err: put.err ?? installed.err, files: put.files, aside: put.aside, recovery: put.recovery }
}
/**
 * Takes the skill out again, where this program has a note of putting it there, with the other
 * files `withSkill` put beside it. An installation from before the skill was put beside the
 * plugin has none, and nothing to take. A file of `ifFree` that the person has changed since is
 * theirs, and is left as it is without keeping the add-on from being gone: it is no part of what
 * the app loads.
 */
function withoutSkill(root: string, was: Installation | undefined, ifFree: string[] = []): Left | undefined {
  if (!was?.files) return undefined
  const left = takeFiles(root, was.files)
  const theirs = new Set(ifFree.map((rel) => path.join(root, ...rel.split('/'))))
  left.changed = left.changed.filter((file) => !theirs.has(file))
  takeFolders(root, [path.dirname(SKILL_FILE)])
  return left.changed.length || left.closed.length || left.outside.length || left.recovery?.length ? left : undefined
}

const ADAPTERS: Partial<Record<Harness, Adapter>> = {
  'claude-code': {
    profile: ['CLAUDE_CONFIG_DIR'],
    preflight: (at, was) => marketplacePreflight('claude-code', at, was),
    installed: async (at) => Boolean((await claudeHas(at))?.enabled),
    // Listed, and said to be off: the person turned it off, or Claude Code's settings no longer name it among the plugins it loads
    off: async (at) => (await claudeHas(at))?.enabled === false,
    async enable(at) {
      const r = await run('claude', ['plugin', 'enable', `${PLUGIN}@${MARKET}`, '--scope', 'user'], 60_000, envAt(this.profile, at))
      // Claude Code refuses to turn on what is on already: what it says it has afterwards is what counts
      if ((await claudeHas(at))?.enabled === true) return { ok: true, out: r.out, err: '' }
      return { ok: false, out: '', err: r.ok ? 'Claude Code still has It’s plugin turned off.' : r.err || r.out, failed: r.failed }
    },
    async present(at) {
      const ours = await claudeHas(at)
      return ours === null ? null : ours !== undefined
    },
    // Claude Code keeps a copy of the plugin, and says where
    async note(at) {
      const ours = await claudeHas(at)
      return typeof ours?.installPath === 'string' && path.isAbsolute(ours.installPath) ? path.join(ours.installPath, HOME_NOTE) : null
    },
    async install(dir, at, was, wrote) {
      // Looked at before anything is changed, so that an install that cannot go ahead leaves what was there
      if (unsafe([dir])) return UNSAFE
      const env = envAt(this.profile, at)
      // Nothing is taken out first, so that the app is never without the add-on while this
      // runs, nor after it where a step fails: the add-on that was there stays, and still takes
      // clicks. The marketplace is this folder, which unpacking has just brought up to date, and
      // where it is registered already it is read again. The plugin is then updated in place:
      // Claude Code copies it anew whenever the version in its manifest changes, which each
      // build of it does, and keeps the copy a running session loaded.
      const registered = await marketplaceHere('claude', env)
      if (registered === null) return UNASKED('Claude Code')
      const placed = registered
        ? await run('claude', ['plugin', 'marketplace', 'update', MARKET], 60_000, env)
        : await run('claude', ['plugin', 'marketplace', 'add', dir], 60_000, env)
      if (!placed.ok) return placed
      const had = await claudeHas(at)
      if (had === null) return UNASKED('Claude Code')
      const installed = await run('claude', ['plugin', had ? 'update' : 'install', `${PLUGIN}@${MARKET}`, '--scope', 'user'], 60_000, env)
      if (!installed.ok) return installed
      // And it is seen to be the plugin of this build, or one read from this very folder
      const now = await claudeHas(at)
      const wanted = readJson<{ version?: unknown }>(path.join(dir, 'it-bridge', '.claude-plugin', 'plugin.json'))?.version
      const fromHere = typeof now?.readFromFolder === 'string' && real(now.readFromFolder) === real(path.join(dir, 'it-bridge'))
      if (!now || (!fromHere && now.version !== wanted))
        return { ok: false, out: '', err: 'Claude Code did not take the new build of the add-on, and keeps the one it had.' }
      return withSkill(installed, settingsAt(at, 'CLAUDE_CONFIG_DIR', '.claude'), dir, was, wrote)
    },
    async remove(at, was) {
      if (await unplaced(this, at, was)) return NOWHERE
      const env = envAt(this.profile, at)
      await run('claude', ['plugin', 'uninstall', `${PLUGIN}@${MARKET}`], 60_000, env)
      // The place it was installed from goes only once the add-on itself is seen to be gone:
      // while it is still listed, there is something left to try removing again. The skill
      // goes then too, and no sooner: a plugin that stayed would go on telling the agent to
      // load a skill that was no longer there.
      if ((await this.present(at)) !== false) return { changed: [], closed: [], outside: [], pending: true }
      await run('claude', ['plugin', 'marketplace', 'remove', MARKET], 60_000, env)
      if (!(await marketplaceGone('claude', env))) return { changed: [], closed: [], outside: [], pending: true }
      return withoutSkill(settingsAt(at, 'CLAUDE_CONFIG_DIR', '.claude'), was)
    },
  },
  codex: {
    profile: ['CODEX_HOME'],
    preflight: (at, was) => marketplacePreflight('codex', at, was),
    installed: async (at) => /^installed, enabled/.test((await codexHas(at)) ?? ''),
    off: async (at) => /^installed, disabled/.test((await codexHas(at)) ?? ''),
    // Codex has no command of its own that only turns a plugin on. Its command for adding one
    // turns it on as it adds it, from the marketplace in this It folder, and keeps the approval
    // of its hooks, which Codex ties to the plugin's contents and not to whether it is on.
    async enable(at) {
      // Codex copies the plugin from It's folder as it turns it on, so its hooks are held to what install holds them to
      const dir = addonDir('codex')
      if (unsafe([dir]) || hooksUnsafe(textOf(path.join(dir, ...CODEX_HOOKS_REL.split('/'))))) return UNSAFE
      const r = await run('codex', ['plugin', 'add', `${PLUGIN}@${MARKET}`], 60_000, envAt(this.profile, at))
      if (/^installed, enabled/.test((await codexHas(at)) ?? '')) return { ok: true, out: r.out, err: '' }
      return { ok: false, out: '', err: r.ok ? 'Codex still has It’s plugin turned off.' : r.err || r.out, failed: r.failed }
    },
    async present(at) {
      const ours = await codexHas(at)
      // Codex lists what a marketplace offers as well as what is installed from it. An add-on
      // that is merely on offer there ("not installed") is not in Codex.
      return ours === null ? null : ours !== undefined && !ours.startsWith('not installed')
    },
    // Codex says which folder it took the plugin from: its status, its version, and then that folder
    async note(at) {
      const from = /^installed\b.*?\s{2,}\S+\s{2,}(\S.*)$/.exec((await codexHas(at)) ?? '')?.[1]?.trim()
      return from && path.isAbsolute(from) ? path.join(from, HOME_NOTE) : null
    },
    async install(dir, at, was, wrote) {
      // Looked at before anything is changed, so that an install that cannot go ahead leaves what was there
      if (unsafe([dir]) || hooksUnsafe(textOf(path.join(dir, ...CODEX_HOOKS_REL.split('/'))))) return UNSAFE
      const env = envAt(this.profile, at)
      // Nothing is taken out first, as in Claude Code. Codex reads a local marketplace from its
      // folder, which unpacking has just brought up to date, and its own command for adding a
      // plugin copies it anew over the one it had, which keeps the approval of its hooks.
      const registered = await marketplaceHere('codex', env)
      if (registered === null) return UNASKED('Codex')
      if (!registered) {
        const added = await run('codex', ['plugin', 'marketplace', 'add', dir], 60_000, env)
        if (!added.ok) return added
      }
      const installed = await run('codex', ['plugin', 'add', `${PLUGIN}@${MARKET}`], 60_000, env)
      // With the skill goes the file of rules that lets `it` out of Codex's sandbox, which as
      // Codex comes reaches nothing on this machine. One of that name that is not It's is the
      // person's, and stays as it is. Codex reads its rules as it starts, so a change to them is
      // one it has to be started again for.
      const root = settingsAt(at, 'CODEX_HOME', '.codex')
      const rules = codexRulesIn(root)
      const before = lookAt(root, rules)
      const put = withSkill(installed, root, dir, was, wrote, [{ rel: CODEX_RULES_REL, text: CODEX_RULES }])
      const after = lookAt(root, rules)
      const changed = after.is === 'file' && (before.is !== 'file' || before.sha256 !== after.sha256)
      return changed ? { ...put, restart: true } : put
    },
    // The rules are no part of the add-on's version, so a change to them alone, or a file of It's
    // that is gone or holds what an earlier It wrote, is seen here
    stale(at, was) {
      const root = settingsAt(at, 'CODEX_HOME', '.codex')
      const rules = codexRulesIn(root)
      const now = lookAt(root, rules)
      if (free(root, rules, was) && !(now.is === 'file' && now.sha256 === sum(CODEX_RULES))) return true
      // And hooks written by an It from before it wrote a short name where an address needs
      // quotes on Windows: written now, they would be run. Asked only of hooks in quotes, so that
      // nothing changes for hooks that Codex runs already.
      const written = textOf(path.join(addonDir('codex'), ...CODEX_HOOKS_REL.split('/')))
      return hookUnrunnable(written) !== undefined && !addonHookCommand('codex', shim()).startsWith('"')
    },
    changed(at) {
      const { wrote, runs } = codexOurs(settingsAt(at, 'CODEX_HOME', '.codex'))
      return runs !== null && runs !== wrote
    },
    async remove(at, was) {
      if (await unplaced(this, at, was)) return NOWHERE
      const env = envAt(this.profile, at)
      await run('codex', ['plugin', 'remove', `${PLUGIN}@${MARKET}`], 60_000, env)
      // Its marketplace is what `present` looks in. It goes only once the add-on is seen to be
      // gone from Codex (whoever removed it): otherwise a failed removal would look like a
      // finished one. The skill goes then too, and no sooner, as in Claude Code.
      if ((await this.present(at)) !== false) return { changed: [], closed: [], outside: [], pending: true }
      await run('codex', ['plugin', 'marketplace', 'remove', MARKET], 60_000, env)
      if (!(await marketplaceGone('codex', env))) return { changed: [], closed: [], outside: [], pending: true }
      return withoutSkill(settingsAt(at, 'CODEX_HOME', '.codex'), was, [CODEX_RULES_REL])
    },
    pending() {
      if (!codexHooksPending()) return undefined
      return t3Here() ? `${CODEX_APPROVE} ${CODEX_IN_T3}` : CODEX_APPROVE
    },
    // The hooks as Codex has them, in its own copy of the plugin
    unrunnable() {
      const folder = codexPluginFolder(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'))
      return folder ? hookUnrunnable(textOf(path.join(folder, 'hooks', 'hooks.json'))) : undefined
    },
  },
}
/** Where the plugin's hooks are, in the add-on's folder. */
const CODEX_HOOKS_REL = 'plugins/it-bridge/hooks/hooks.json'
/** A file's text, or null where it cannot be read. */
const textOf = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** What a folder holds, by the names in it: another folder, or a file's bytes. */
type Held = Map<string, Held | Buffer>
/**
 * What Codex takes a plugin's contents to be, as Codex 0.167 reckons them for its approval of the
 * plugin's hooks (`plugin_content_hash` in Codex's hooks engine): every entry under the plugin's
 * folder, by its path in the folder, its kind, and a file's length and bytes, in the order of the
 * entries' names.
 */
function pluginHash(held: Held): string {
  const length = (n: number) => {
    const b = Buffer.alloc(8)
    b.writeBigUInt64LE(BigInt(n))
    return b
  }
  const hash = createHash('sha256').update('codex-plugin-bundle-v1')
  const put = (rel: string, what: Held | Buffer) => {
    const said = Buffer.from(rel)
    hash.update(length(said.length)).update(said)
    if (Buffer.isBuffer(what)) return void hash.update('file').update(length(what.length)).update(what)
    hash.update('directory')
    for (const name of [...what.keys()].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) put(path.join(rel, name), what.get(name)!)
  }
  put('', held)
  return `sha256:${hash.digest('hex')}`
}
/** The same of a plugin's folder, leaving out what Python makes of itself, as Codex does. Null where it cannot be read whole, or holds something Codex would refuse, such as a link. */
export function codexPluginHash(root: string): string | null {
  const read = (folder: string): Held => {
    const held: Held = new Map()
    for (const name of readdirSync(folder)) {
      if (name === '__pycache__' || name === '.venv' || name.endsWith('.pyc') || name.endsWith('.egg-info')) continue
      const at = path.join(folder, name)
      const kind = lstatSync(at)
      if (kind.isDirectory()) held.set(name, read(at))
      else if (kind.isFile()) held.set(name, readFileSync(at))
      else throw new Error('neither a file nor a folder')
    }
    return held
  }
  try {
    return lstatSync(root).isDirectory() ? pluginHash(read(root)) : null
  } catch {
    return null
  }
}

/**
 * A TOML string at the start of the text, basic or literal, on one line or in three quotation
 * marks closed on the same line, or undefined where none is there. A string that goes on over
 * further lines is not read, and is taken as not readable.
 */
const tomlString = (text: string): string | undefined => {
  const triple = /^\s*('''|""")/.exec(text)
  if (triple) {
    const inner = new RegExp(`^\\s*${triple[1]}([\\s\\S]*?)${triple[1]}(?!${triple[1]![0]})`).exec(text)?.[1]
    return inner === undefined ? undefined : triple[1] === '"""' ? inner.replace(/\\(["\\])/g, '$1') : inner
  }
  const m = /^\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/.exec(text)
  return m ? (m[1] !== undefined ? m[1].replace(/\\(["\\])/g, '$1') : m[2]) : undefined
}

/** The key Codex keeps an approval under, by the hook's own text, bare or in either quotation mark. */
const TRUST_KEY = /(?:^|\.)\s*(?:trusted_hash|"trusted_hash"|'trusted_hash')\s*$/
const TRUST_IN_TABLE = /(?:^|[{,])\s*(?:trusted_hash|"trusted_hash"|'trusted_hash')\s*=/
/** The key Codex keeps the approved contents under, bare or in either quotation mark. */
const CONTENT_KEY = /(?:^|\.)\s*(?:trusted_content_hash|"trusted_content_hash"|'trusted_content_hash')\s*$/
const CONTENT_IN_TABLE = /(?:^|[{,])\s*(?:trusted_content_hash|"trusted_content_hash"|'trusted_content_hash')\s*=/

/**
 * The contents of It's plugin that Codex approved the hooks of, as Codex keeps them for each hook
 * in its settings (`trusted_content_hash` under `[hooks.state."it-bridge@it:..."]`), how many
 * hooks of It's have an approval noted there at all, and whether a value of It's could not be
 * read. A Codex before 0.167 noted no contents, and approved a hook by its own text alone
 * (`trusted_hash`). One that the person switched off is noted there too (`enabled = false`),
 * approved or not, and that is no approval. Codex writes each
 * hook as a table of its own, and a person may write the same as dotted keys or an inline table,
 * with either kind of quotation mark: all of those are read.
 */
export function codexApproved(config: string): { noted: number; contents: string[]; unread: boolean } {
  const contents: string[] = []
  const noted = new Set<string>()
  let unread = false
  let table = ''
  const ours = (key: string) => /(^|\.)\s*["']it-bridge@it:/.test(key) && /^\s*hooks\s*\.\s*state\s*\./.test(key)
  for (const line of config.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue
    const header = /^\s*(\[\[?)\s*(.*?)\s*\]\]?\s*(#.*)?$/.exec(line)
    if (header) {
      // An array of tables is never It's
      table = header[1] === '[[' ? '\u0000' : header[2]!
      continue
    }
    const pair = /^\s*((?:[^=\s"']+|"(?:[^"\\]|\\.)*"|'[^']*'|\s*\.\s*)+?)\s*=\s*(.*)$/.exec(line)
    if (!pair) continue
    const key = table ? `${table}.${pair[1]}` : pair[1]!
    if (!ours(key)) continue
    const value = pair[2]!
    const inTable = value.trimStart().startsWith('{')
    if (TRUST_KEY.test(pair[1]!) || CONTENT_KEY.test(pair[1]!) || (inTable && (TRUST_IN_TABLE.test(value) || CONTENT_IN_TABLE.test(value))))
      noted.add(/["'](it-bridge@it:[^"']*)["']/.exec(key)?.[1] ?? key)
    if (CONTENT_KEY.test(pair[1]!)) {
      const said = tomlString(value)
      if (said === undefined) unread = true
      else contents.push(said)
    } else if (inTable && CONTENT_IN_TABLE.test(value)) {
      const at = CONTENT_IN_TABLE.exec(value)!
      const said = tomlString(value.slice(at.index + at[0].length))
      if (said === undefined) unread = true
      else contents.push(said)
    }
  }
  return { noted: noted.size, contents, unread }
}

/**
 * The folder Codex runs It's plugin from: the newest of the versions it keeps under its cache,
 * each a folder named for its version. Anything else there, such as a file a system leaves in
 * every folder, is no version. Undefined where it keeps none.
 */
function codexPluginFolder(home: string): string | undefined {
  const plugin = path.join(home, 'plugins', 'cache', MARKET, PLUGIN)
  let versions: string[] = []
  try {
    versions = readdirSync(plugin, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+(\.\d+)*([-+].*)?$/.test(entry.name))
      .map((entry) => entry.name)
  } catch {}
  const newest = versions.reduce<string | undefined>((best, v) => (best === undefined || older(best, v) ? v : best), undefined)
  return newest === undefined ? undefined : path.join(plugin, newest)
}

/**
 * Where Codex 0.167 keeps what It's plugin held when a hook approved by its text alone, as a Codex
 * before 0.167 approved one, first ran: in `.hook-trust` beside its settings, under a name made of
 * the settings file's path and the plugin's name (`legacy_trust_path` in Codex's hooks engine).
 * From then on Codex runs the hooks only while the plugin holds the same.
 */
export function codexLegacyBaseline(home: string): string {
  const config = path.resolve(home, 'config.toml')
  const hash = createHash('sha256')
  for (const part of [Buffer.from(config), Buffer.from(`${PLUGIN}@${MARKET}`)]) {
    const length = Buffer.alloc(8)
    length.writeBigUInt64LE(BigInt(part.length))
    hash.update(length).update(part)
  }
  return path.join(path.dirname(config), '.hook-trust', hash.digest('hex'))
}

/**
 * Whether Codex has yet to run It's hooks as they are now. Codex runs no hook until the person
 * has approved it, and says nothing when it skips one. Codex 0.167 ties the approval to the
 * contents of the whole plugin, and runs none of its hooks once a file in it is not as it was
 * when they were approved, as after an upgrade that changed one: so the contents Codex noted with
 * the approval, or with an approval by the hooks' text alone the contents it kept when they first
 * ran, are held to the plugin as Codex runs it now. With nothing noted, a hook of It's having run
 * is the proof. Where the approval or the plugin cannot be read, it cannot be told to be out of
 * date, and nothing is asked. Codex asks for the approval only as it starts, so a Codex that was
 * open when It's add-on was put in or changed neither asks nor runs the hooks until it is started
 * again.
 */
export function codexHooksPending(home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')): boolean {
  const { noted, contents, unread } = codexApproved(codexConfig(home) || '')
  if (unread) return false
  const folder = codexPluginFolder(home)
  // Approved one by one in Codex, and not all of them: it goes on asking for the rest, and runs none of those
  if (noted && noted < hookCommands(folder ? textOf(path.join(folder, 'hooks', 'hooks.json')) : null).length) return true
  const now = () => (folder ? codexPluginHash(folder) : null)
  if (contents.length) {
    const hash = now()
    return hash !== null && !contents.every((approved) => approved === hash)
  }
  if (noted) {
    let baseline: string
    try {
      baseline = readFileSync(codexLegacyBaseline(home), 'utf8').trim()
    } catch {
      // Not there yet, Codex takes the plugin as it finds it when a hook first runs
      return false
    }
    const hash = now()
    return hash !== null && baseline !== hash
  }
  return !existsSync(hookSeenFile('codex'))
}

/**
 * What this It writes for Codex, and what Codex has, as an approval of its hooks is held to
 * (codex-approval.ts). What It writes is made here from the program itself, and read from no file
 * in It's folder, which another program could have changed as well as Codex's copy. Only the
 * command is taken from the copy, where it is one of those It writes: which launcher It names
 * depends on how it was set up (`shim`).
 */
function codexOurs(codexHome: string): Ours {
  const folder = codexPluginFolder(codexHome)
  const commands = new Set(hookCommands(folder ? textOf(path.join(folder, 'hooks', 'hooks.json')) : null))
  const [found] = commands
  const launchers = ['it.exe', 'it.cmd', 'it-here.cmd', 'it', 'it-here'].map((name) => inHome('bin', name))
  // The installed program names itself by the path it was started with
  if (launchers.some((file) => oneFile(process.execPath, file))) launchers.push(process.execPath)
  const command = commands.size === 1 && typeof found === 'string' && launchers.some((it) => addonHookCommand('codex', it) === found) ? found : ''
  const held: Held = new Map()
  for (const [rel, text] of Object.entries(ADDONS.codex?.files ?? {})) {
    const words = rel.split('/')
    if (words[0] !== 'plugins' || words[1] !== PLUGIN) continue
    let at = held
    for (const word of words.slice(2, -1)) {
      const inner = at.get(word)
      const next: Held = inner instanceof Map ? inner : new Map()
      at.set(word, next)
      at = next
    }
    at.set(words.at(-1)!, Buffer.from(addonText('codex', rel, text, command)))
  }
  return {
    plugin: `${PLUGIN}@${MARKET}`,
    command,
    wrote: command ? pluginHash(held) : null,
    runs: folder ? codexPluginHash(folder) : null,
  }
}
/** Where Codex is asked: with the settings it runs with here, and from It's own folder, which is no project of anybody's. */
const codexHere = (command: readonly string[] | null): { at: CodexHere; ours: Ours } => {
  const env = harnessEnv()
  return { at: { command: command ?? [], env, cwd: home() }, ours: codexOurs(env.CODEX_HOME || path.join(os.homedir(), '.codex')) }
}
/**
 * What Codex's answer about It's hooks rests on here, in few letters: Codex's settings, and what
 * its copy of the plugin holds. While this stays the same, so does what there is to approve.
 */
export function hooksStandOn(at = harnessEnv().CODEX_HOME || path.join(os.homedir(), '.codex')): string {
  const folder = codexPluginFolder(at)
  return createHash('sha256')
    .update(JSON.stringify([codexConfig(at), folder ? codexPluginHash(folder) : null]))
    .digest('hex')
}
/** What is said on the site of hooks that could not be approved from there: a sentence for the person, which holds nothing Codex printed, and a word for the log. */
export interface NotFromHere {
  ok: false
  why: string
  code: Why | 'busy' | 'nothing_waits'
}
const IN_CODEX = 'start Codex on that machine and choose “Trust all and continue” there.'
function notFromHere(err: unknown): NotFromHere {
  const {
    why,
    names: { line, off, setting },
  } = err instanceof NotApproved ? err : new NotApproved('ended')
  const said: Record<Why, string> = {
    missing: 'Codex’s command could not be started there, so nothing was approved.',
    timeout: `Codex did not answer in time there. It asks again in a few minutes. Or ${IN_CODEX}`,
    ended: `Codex stopped before it had answered there. It asks again in a few minutes. Or ${IN_CODEX}`,
    unknown: `This version of Codex does not take an approval from It, so nothing was approved. Instead, ${IN_CODEX}`,
    settings: `Codex cannot read its settings file there${line ? `, which has a mistake on line ${line}` : ''}. Nothing was approved.`,
    hooks_off: `Codex has hooks turned off altogether there, with \`${setting} = false\` under \`[features]\` in its settings, so it would run none that you approve.`,
    switched_off: `${off === undefined ? 'Hooks' : off === 1 ? 'One of the hooks' : `${off} of the hooks`} of It’s ${off === 1 ? 'is' : 'are'} switched off in Codex there, which would not run ${off === 1 ? 'it' : 'them'} though you approved. Switch ${off === 1 ? 'it' : 'them'} on with \`/hooks\` in Codex on that machine.`,
    not_listed: 'Codex lists no hooks of It’s there, so there is nothing to approve. Run `it setup` in a terminal on that machine.',
    not_ours: 'What Codex has under It’s name there is not as It wrote it, so It does not approve it. Run `it setup` in a terminal on that machine.',
    changed: 'It’s hooks there changed after you looked at them, so nothing was approved. Look at them again.',
    late: 'It took too long on that machine to get to your approval, so nothing was approved. Look at the hooks again.',
    refused: `Codex refused to note the approval, so nothing was approved. Instead, ${IN_CODEX}`,
    still_asked: `Codex took the approval and still asks for it. Instead, ${IN_CODEX}`,
  }
  return { ok: false, why: said[why], code: why }
}
/** It's hooks as Codex has them on this machine, for the person to be shown on the site. `command` is the words that start Codex, or null where it was not found. */
export async function hooksToApprove(command: readonly string[] | null): Promise<({ ok: true } & Shown) | NotFromHere> {
  const { at, ours } = codexHere(command)
  return codexHooks(at, ours).then(
    ({ token, hooks, waiting }) =>
      waiting
        ? { ok: true as const, token, hooks }
        : {
            ok: false as const,
            why: 'Codex says that it has your approval. If what you do on a page still does not reach it, start Codex again on that machine.',
            code: 'nothing_waits' as const,
          },
    notFromHere,
  )
}
/**
 * Has Codex note that the person approved It's hooks, as they did on the site, where those are
 * still the hooks they were shown, as `shown` has them. Only the connector calls this, and
 * only for an approval that It says the person gave: no command of `it`'s does it, and nothing
 * that an agent or a page can ask of this machine. The add-ons are not changed while it runs,
 * so it waits for a change that is under way, which can take minutes: `stands` says, once it is
 * about to be noted, whether the approval is still one that the person has given.
 */
export async function approveHooks(
  command: readonly string[] | null,
  shown: Shown,
  stands: () => Promise<boolean>,
): Promise<{ ok: true; open: boolean } | NotFromHere> {
  let answer: { ok: true; open: boolean } | NotFromHere | undefined
  try {
    await inTurn(async () => {
      const { at, ours } = codexHere(command)
      answer = await approveCodexHooks(at, ours, shown, stands).then((r) => ({ ok: true as const, ...r }), notFromHere)
    })
  } catch {}
  return (
    answer ?? {
      ok: false,
      why: 'Another change to the add-ons on that machine was still under way, so nothing was approved. Try again in a moment.',
      code: 'busy',
    }
  )
}

/**
 * Whether T3 Code is on this machine, by the folder it keeps its things in. Codex never asks
 * there whether to trust It's hooks, since T3 Code neither shows Codex's review of them nor runs
 * them without it, and what is done on a page reaches a thread of T3 Code through T3 Code itself.
 */
export const t3Here = (): boolean => existsSync(path.join(process.env.T3CODE_HOME || path.join(os.homedir(), '.t3'), 'userdata'))

/** What is left to do in Codex, wherever it runs, until it has run It's hooks. */
export const CODEX_APPROVE =
  'Start Codex again, and choose "Trust all and continue" when it says the hooks need review, or approve them on It’s site, under Machines. Until they are approved, Codex runs none of It’s hooks, and gets a click only as a new message once it is idle. A Codex that is already open may ask before every `it` command until it is started again.'
/** What is said beside it where T3 Code is on this machine, so that nobody looks there for a review that never comes. */
export const CODEX_IN_T3 = 'In T3 Code, Codex never asks this, and nothing needs approving there: what you do on a page reaches its threads through T3 Code.'

/** OpenCode's own settings folder, as OpenCode itself reports it. */
async function opencodeConfig(): Promise<string> {
  const r = await run('opencode', ['debug', 'paths'], 15_000)
  const line = r.ok ? r.out.split('\n').find((l) => /^config\s/.test(l)) : undefined
  const said = line?.replace(/^config\s+/, '').trim()
  return said && path.isAbsolute(said) ? said : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode')
}

/** What has to be said about an add-on whose files this program copies into a harness's folder itself. */
interface Copied {
  profile: readonly string[]
  folder(): Promise<string>
  /** Where each of the add-on's files goes in that folder. */
  goes(rel: string): string
  /** The file whose being there makes the harness load the add-on. */
  main: string
  /** Folders that are the add-on's alone. One is taken away only when nothing is left in it; the harness's own folders never are. */
  own: readonly string[]
  /** The harness's own word on whether the add-on is switched on, where it has one. */
  on?(at: Place): Promise<boolean>
  /** The harness's own word that it has the add-on and has it switched off, where it has one. */
  off?(at: Place): Promise<boolean>
  /** The harness's own command for switching it on again. */
  enable?(at: Place): Promise<Ran>
  /** What the harness is told once the files are in. */
  after?(at: Place): Promise<Ran>
  /** What the harness is told before they are taken out. */
  before?(at: Place, was: Installation | undefined): Promise<void>
}

/** A file an add-on is to have in a harness's folder: where, and what it holds. */
interface Wanted {
  to: string
  data: Buffer
  sha256: string
}

/**
 * Puts an add-on's files into a harness's folder. Only a file this program put there itself, and
 * that is still as it left it, is written over. Whatever else stands in a file's place is the
 * person's, though it hold the very same words, and is kept beside the new one under another
 * name. `wanted` is asked for here, so that a file of the add-on that cannot be read is a
 * failure like any other. `wrote` records every owned file before and after each replacement. What is
 * returned says the same at the end, with what was set aside, and with why it stopped where it
 * did not finish.
 */
function putFiles(
  root: string,
  wanted: () => Wanted[],
  was: Installation | undefined,
  wrote: (files: Put[]) => void,
): { files: Put[]; aside: string[]; recovery: string[]; err?: string } {
  const kept: string[] = []
  const recovery: string[] = []
  // The files that are this program's: what the last install left, and then each file this
  // one intends to write, with the old contents kept until the new contents are in place
  const mine = new Map((was?.files ?? []).map((f) => [f.path, f]))
  const noted = () => [...mine.values()]
  const finished = (original: string, sha256: string) => {
    const saved = lookAt(root, original)
    if (saved.is === 'file' && saved.sha256 === sha256) {
      removeOriginal(original)
      recovery.splice(recovery.indexOf(original), 1)
    }
  }
  try {
    const files = wanted()
    const look = (file: string) => {
      const now = lookAt(root, file)
      if (now.is === 'outside') throw new Error(`${file} is not inside ${root}, so nothing was written there`)
      if (now.is === 'closed') throw new Error(`${file} could not be looked at, so nothing was written there`)
      return now
    }
    // Every place is looked at before anything is written, so that an add-on which cannot
    // all go in is not put in by halves
    for (const f of files) look(f.to)
    for (const f of files) {
      const now = look(f.to)
      const own = now.is === 'file' && matchesPut(mine.get(f.to), now.sha256)
      if (own && now.sha256 === f.sha256) {
        if (mine.get(f.to)?.previousSha256 !== undefined) {
          mine.set(f.to, { path: f.to, sha256: f.sha256 })
          wrote(noted())
        }
        continue
      }
      makeWithin(root, path.dirname(f.to))
      const mode = now.is === 'file' ? statSync(f.to).mode & 0o777 : undefined
      const previous = mine.get(f.to)
      let original: string | undefined
      try {
        putInPlace(
          f.data,
          f.to,
          () => {
            // A stopped publication can leave only its owned original. Clear that copy
            // using the saved record too, even when the live name is still absent.
            if (previous) {
              removeOwnOriginals(f.to, previous.sha256)
              if (previous.previousSha256) removeOwnOriginals(f.to, previous.previousSha256)
            }
            if (now.is === 'none') return undefined
            // Moving the actual entry captures a save after the checksum, even an atomic save.
            const name = own ? keepOriginal(f.to) : aside(f.to)
            if (!own) renameSync(f.to, name)
            mine.delete(f.to)
            ;(own ? recovery : kept).push(name)
            if (own) original = name
            return name
          },
          mode,
          () => {
            // Record the replacement before publication, so an interrupted install still
            // knows every file it may have published. Removal also checks its checksum.
            mine.set(f.to, { path: f.to, sha256: f.sha256, ...(own && now.is === 'file' ? { previousSha256: now.sha256 } : {}) })
            wrote(noted())
          },
        )
      } catch (err) {
        // A failed call may have published the replacement or restored the original. Keep
        // ownership only where either recorded checksum is still there. A personal file
        // restored after a failed first install does not become ours.
        const after = lookAt(root, f.to)
        const pending = mine.get(f.to) ?? previous
        if (after.is === 'file' && matchesPut(pending, after.sha256)) mine.set(f.to, pending!)
        else if (after.is !== 'closed') mine.delete(f.to)
        throw err
      }
      mine.set(f.to, { path: f.to, sha256: f.sha256 })
      wrote(noted())
      if (original && own && now.is === 'file') finished(original, now.sha256)
    }
    // A file noted as put there that this add-on does not have is taken away, where it is still as it was put
    for (const [file, put] of [...mine]) {
      if (files.some((f) => f.to === file)) continue
      const now = lookAt(root, file)
      if (now.is === 'file' && matchesPut(put, now.sha256)) {
        removeOwnOriginals(file, now.sha256)
        const original = keepOriginal(file)
        recovery.push(original)
        if (look(file).is !== 'none') throw new Error(`${file} was recreated by another program, so its removal is unfinished`)
        finished(original, now.sha256)
      }
      if (now.is !== 'closed') mine.delete(file)
    }
    return { files: noted(), aside: kept, recovery }
  } catch (err) {
    return { files: noted(), aside: kept, recovery, err: (err as Error).message }
  }
}

/** Notes a file that a removal leaves where it is, under what it was found to be. */
function leaveAs(left: Left, file: string, now: Found): void {
  if (now.is === 'file' || now.is === 'other') left.changed.push(file)
  else if (now.is !== 'none') left[now.is].push(file)
}
/** Takes out each file this program put into a harness's folder that is still as it left it. What it did not take out is returned. */
function takeFiles(root: string, files: Put[]): Left {
  const left: Left = { changed: [], closed: [], outside: [] }
  for (const f of files) {
    try {
      const now = lookAt(root, f.path)
      if (now.is === 'outside' || now.is === 'closed') {
        leaveAs(left, f.path, now)
        continue
      }
      removeOwnOriginals(f.path, f.sha256)
      if (f.previousSha256) removeOwnOriginals(f.path, f.previousSha256)
      if (now.is !== 'file' || !matchesPut(f, now.sha256)) leaveAs(left, f.path, now)
      else {
        const original = keepOriginal(f.path)
        const after = lookAt(root, f.path)
        leaveAs(left, f.path, after)
        const saved = lookAt(root, original)
        if (after.is === 'none' && saved.is === 'file' && matchesPut(f, saved.sha256)) removeOriginal(original)
        else {
          left.recovery ??= []
          left.recovery.push(original)
        }
      }
    } catch (err) {
      if (!absent(err)) left.closed.push(f.path)
    }
  }
  return left
}
/** Takes away each folder that was an add-on's alone, where nothing is left in it. */
function takeFolders(root: string, own: readonly string[]): void {
  for (const folder of own) {
    const dir = path.join(root, ...folder.split('/'))
    // A link standing where the folder was is not the add-on's folder
    if (lookAt(root, dir).is !== 'other' || lstatSync(dir).isSymbolicLink()) continue
    try {
      rmdirSync(dir)
    } catch {}
  }
}

/**
 * An add-on that is copied in. It is given the same care a harness's own installer would take:
 * this program replaces and removes only the files it put there itself and that are still as
 * it left them. A file that was there already, or that the person has changed since, is theirs.
 * On the way in it is kept beside the new one under another name, and on the way out it is left
 * where it is.
 */
function copied(id: Harness, c: Copied): Adapter {
  const all = (at: Place) => Object.keys(ADDONS[id]?.files ?? {}).map((rel) => ({ rel, to: path.join(at.dir!, ...c.goes(rel).split('/')) }))
  // The file the add-on is loaded from is there, and this program has a note of putting it there: a file of that name which it has no note of is not our add-on
  const ours = (at: Place, was: Installation | undefined) => {
    const main = path.join(at.dir!, ...c.main.split('/'))
    return Boolean(was && (!was.files || was.files.some((f) => f.path === main)) && there(main))
  }
  return {
    profile: c.profile,
    folder: c.folder,
    async installed(at, was) {
      if (!ours(at, was)) return false
      return c.on ? c.on(at) : true
    },
    ...(c.off ? { off: async (at: Place, was?: Installation) => ours(at, was) && (await c.off!(at)) } : {}),
    owned(at, was) {
      const main = path.join(at.dir!, ...c.main.split('/'))
      const now = lookAt(at.dir!, main)
      return (
        now.is === 'file' &&
        matchesPut(
          was?.files?.find((f) => f.path === main),
          now.sha256,
        )
      )
    },
    ...(c.enable
      ? {
          async enable(at: Place) {
            const r = await c.enable!(at)
            if (c.on && (await c.on(at))) return { ok: true, out: r.out, err: '' }
            return { ok: false, out: '', err: r.ok ? 'The app still has It’s add-on turned off.' : r.err || r.out, failed: r.failed }
          },
        }
      : {}),
    async present(at, was) {
      // Whatever is still where this program put a file, changed since or not. A note that
      // holds no list of what was written is taken to be of the files an add-on always has.
      const found = (was?.files?.map((f) => f.path) ?? all(at).map((f) => f.to)).map((file) => lookAt(at.dir!, file).is)
      // A file that cannot be looked at is not known to be gone
      if (found.includes('closed')) return null
      return found.some((is) => is === 'file' || is === 'other')
    },
    async note(at) {
      return all(at).find((f) => path.basename(f.rel) === HOME_NOTE)?.to ?? null
    },
    async install(dir, at, was, wrote) {
      const put = putFiles(
        at.dir!,
        () =>
          all(at).map((f) => {
            const data = readFileSync(path.join(dir, ...f.rel.split('/')))
            return { to: f.to, data, sha256: sum(data) }
          }),
        was,
        wrote,
      )
      if (put.err !== undefined) return { ok: false, out: '', err: put.err, files: put.files, aside: put.aside, recovery: put.recovery }
      return { ...((await c.after?.(at)) ?? { ok: true, out: '', err: '' }), files: put.files, aside: put.aside, recovery: put.recovery }
    },
    async remove(at, was) {
      const root = at.dir!
      const main = path.join(root, ...c.main.split('/'))
      // A note that holds no list of what was written, as one that cannot be read holds none,
      // says neither the place nor which files are It's. The folder the harness uses now is
      // taken for that place only when the file the add-on is loaded from is there and says
      // that it is It's add-on. A file of that name which does not is the person's own, and
      // nothing is asked of the harness.
      if (!was?.files) {
        // A first install can stop while unpacking, before any destination file is recorded.
        // Forget that attempt only at its recorded place, with every possible file confirmed
        // absent. No app command is needed, and an unknown or redirected path is not absence.
        if (was?.version === 'installing' && placed(was)?.dir && all(at).every((f) => lookAt(root, f.to).is === 'none')) return undefined
        const now = lookAt(root, main)
        if (now.is === 'closed') return { changed: [], closed: [main], outside: [] }
        if (now.is !== 'file' || !readFileSync(main, 'utf8').includes('The It add-on for ')) return NOWHERE
      }
      // The file the add-on is loaded from, changed by the person since: nothing is taken out
      const loaded = was?.files?.find((f) => f.path === main)
      if (loaded) {
        const now = lookAt(root, main)
        if (now.is === 'other' || (now.is === 'file' && !matchesPut(loaded, now.sha256))) return { changed: [main], closed: [], outside: [], whole: true }
      }
      await c.before?.(at, was)
      let left: Left = { changed: [], closed: [], outside: [] }
      if (was?.files) left = takeFiles(root, was.files)
      else {
        // Its files cannot be shown to be as this program left them, so they are put out of the
        // harness's way under another name and not deleted.
        for (const f of all(at)) {
          const now = lookAt(root, f.to)
          if (now.is === 'file' || now.is === 'other') renameSync(f.to, aside(f.to))
          else leaveAs(left, f.to, now)
        }
      }
      takeFolders(root, c.own)
      return left
    },
    // Neither harness that is given its files this way asks the person to approve anything
    pending: () => undefined,
  }
}

Object.assign(ADAPTERS, {
  // Pi installs a package from a folder with its own command, and loads it from there. It knows
  // an add-on by that folder, which is inside this It folder: another It folder's add-on is
  // another package to Pi, and each folder puts in and takes out its own.
  pi: {
    profile: ['PI_CODING_AGENT_DIR'],
    async installed(at) {
      const r = await run('pi', ['list'], 60_000, envAt(this.profile, at))
      return r.ok && piListed(r.out) && !piOff(r.out, at)
    },
    // Pi has no command that turns a package's extension on or off: `pi config` does it, in a
    // terminal, by a filter in Pi's settings, and the package is then listed as filtered
    async off(at) {
      const r = await run('pi', ['list'], 60_000, envAt(this.profile, at))
      return r.ok && piListed(r.out) && piOff(r.out, at)
    },
    async present(at) {
      const r = await run('pi', ['list'], 60_000, envAt(this.profile, at))
      return r.ok ? piListed(r.out) : null
    },
    install(dir, at) {
      return run('pi', ['install', dir], 60_000, envAt(this.profile, at))
    },
    async remove(at, was) {
      if (await unplaced(this, at, was)) return NOWHERE
      await run('pi', ['remove', addonDir('pi')], 60_000, envAt(this.profile, at))
      return undefined
    },
  },
  // OpenCode loads whatever is in its settings folder's plugins and skills folders. The files
  // are copied there, since OpenCode has no command that both adds and removes a plugin, and it
  // reads its plugins when it starts.
  opencode: copied('opencode', {
    profile: ['XDG_CONFIG_HOME'],
    folder: opencodeConfig,
    goes: (rel) => rel,
    main: 'plugins/it-bridge.js',
    // The skill's own folder; OpenCode's plugins and skills folders are never removed
    own: ['skills/it'],
  }),
  // OpenClaw installs a plugin from a folder with its own command. A running gateway applies
  // the change by itself; one that is stopped picks it up when it next starts.
  openclaw: {
    profile: OPENCLAW_VARS,
    // OpenClaw names a conversation by a key such as `agent:main:main`, which is the same in
    // every profile, and the add-on asks the connector for a conversation's clicks by that key
    single: true,
    async preflight(at, was) {
      const plugin = await openclawHas(at)
      if (plugin === null)
        return 'It could not inspect the OpenClaw plugin. Nothing was changed. Run `openclaw plugins inspect it-bridge --json`, then retry `it setup`.'
      if (plugin === undefined) return undefined
      // Legacy records use the current place, but still need the installed plugin's proof of ownership.
      const from = typeof plugin.rootDir === 'string' ? readJson<{ home?: unknown }>(path.join(plugin.rootDir, HOME_NOTE))?.home : undefined
      if (!was || typeof from !== 'string' || real(from) !== thisHome())
        return 'The OpenClaw plugin it-bridge is not owned by this installation. Nothing was changed. Inspect it with `openclaw plugins inspect it-bridge --json`. If you choose to remove it, use `openclaw plugins uninstall it-bridge`, then run `it setup` again.'
      return undefined
    },
    async installed(at) {
      const ours = await openclawHas(at)
      return ours?.enabled === true && ours.status !== 'error'
    },
    off: async (at) => (await openclawHas(at))?.enabled === false,
    async enable(at) {
      // Asked for by the person, which is what accepting the plugin's capabilities on their behalf rests on, as when it was installed
      const r = await run('openclaw', ['plugins', 'enable', PLUGIN, '--accept-capabilities'], 180_000, envAt(this.profile, at))
      if ((await openclawHas(at))?.enabled === true) return { ok: true, out: r.out, err: '' }
      return { ok: false, out: '', err: r.ok ? 'OpenClaw still has It’s plugin turned off.' : r.err || r.out, failed: r.failed }
    },
    async present(at) {
      const ours = await openclawHas(at)
      return ours === null ? null : ours !== undefined
    },
    // OpenClaw keeps a copy of the plugin, and says where
    async note(at) {
      const ours = await openclawHas(at)
      return typeof ours?.rootDir === 'string' && path.isAbsolute(ours.rootDir) ? path.join(ours.rootDir, HOME_NOTE) : null
    },
    async install(dir, at) {
      const env = envAt(this.profile, at)
      // Asked for by the person in `it setup` or on the site, which is what accepting the
      // plugin's capabilities on their behalf rests on
      const added = await run('openclaw', ['plugins', 'install', dir, '--force', '--accept-capabilities'], 180_000, env)
      if (!added.ok) return added
      return run('openclaw', ['plugins', 'enable', PLUGIN, '--accept-capabilities'], 180_000, env)
    },
    async remove(at, was) {
      if (await unplaced(this, at, was)) return NOWHERE
      await run('openclaw', ['plugins', 'uninstall', PLUGIN, '--force'], 180_000, envAt(this.profile, at))
      return undefined
    },
  },
  // Hermes loads plugins from a folder in its own home, and has to be told to enable one. Its
  // installer only takes a git address, so the files are copied and Hermes's own command
  // enables them.
  hermes: copied('hermes', {
    profile: ['HERMES_HOME'],
    folder: async () => process.env.HERMES_HOME || path.join(os.homedir(), '.hermes'),
    // The plugin goes into Hermes's plugins folder, and the skill beside Hermes's other skills
    goes: (rel) => (rel.startsWith(`${PLUGIN}/`) ? `plugins/${rel}` : rel),
    main: `plugins/${PLUGIN}/__init__.py`,
    own: [`plugins/${PLUGIN}`, 'skills/it'],
    async on(at) {
      return (await hermesStatus(envAt(this.profile, at))) === 'enabled'
    },
    // Listed with any other word than enabled: Hermes loads it only once it is enabled
    async off(at) {
      const status = await hermesStatus(envAt(this.profile, at))
      return status !== null && status !== undefined && status !== 'enabled'
    },
    // Hermes 0.20.1 asks whether a plugin may replace Hermes's own tools as it enables one, and
    // waits for an answer while its input is open (0.21.5 no longer asks). With the input closed
    // it takes the answer no, which is the one It's add-on needs.
    enable(at) {
      return run('hermes', ['plugins', 'enable', PLUGIN], 60_000, envAt(this.profile, at), true)
    },
    after(at) {
      return run('hermes', ['plugins', 'enable', PLUGIN], 60_000, envAt(this.profile, at), true)
    },
    async before(at) {
      // A whole-folder removal can erase files saved after an ownership check. Disable it
      // through Hermes and preserve each copied file ourselves, leaving every other entry.
      await run('hermes', ['plugins', 'disable', PLUGIN], 60_000, envAt(this.profile, at))
    },
  }),
} satisfies Partial<Record<Harness, Adapter>>)

/** The version of each harness that was found the last time it was looked for. */
const found: Partial<Record<Harness, string>> = {}

/**
 * What a person who has just connected Hermes is told. It depends on the Hermes that was found:
 * up to 0.21.5 a plugin's message reaches the plain terminal and nowhere else. A later Hermes
 * has a setting by which the person allows one, and 0.23.1 runs every conversation's agent in a
 * gateway of its own, the plain terminal's as well, where a plugin's message is refused until it
 * is allowed. So the setting is given for every place Hermes is used, and not for the TUI and
 * the desktop app alone. In 0.23.1 the turn that a click starts is not shown in the plain
 * terminal, though the agent has it, and the person is told so. Not every later Hermes is known
 * to take the setting, so the person is told what happens where one does not. The plain terminal
 * of a Hermes before 0.23.1 tells the add-on nothing when a saved conversation is resumed, so the
 * person is told to send a message there. From 0.22.3 to 0.23.0 the TUI's conversations are held
 * by Hermes's gateway, which says nothing when one is opened again either, so there the person is
 * told so of every saved conversation. From 0.23.1 Hermes says when a conversation is opened, the
 * add-on listens from then, and nothing is said of it.
 */
export function afterHermes(version: string | undefined): string {
  // The one thing everyone has to do comes first and by itself, a line to a thought, with the
  // command on a line of its own so that no terminal breaks it in the middle of a word.
  const first = 'If Hermes is open, restart it. What you do on a page then arrives by itself in the plain `hermes` terminal.'
  if (!version || !older('0.21.5', version))
    return `${first}\nIn this Hermes${version ? ` (${version})` : ''} that is the only place it does: in its TUI, its desktop app and its messaging gateway it waits on the page until the agent runs \`it wait\`.\nA saved conversation you resume in the terminal starts listening once you send a message in it.`
  const resumed = !older(version, '0.23.1')
    ? ''
    : older(version, '0.22.3')
      ? '\nA saved conversation you resume in the terminal starts listening once you send a message in it.'
      : '\nA saved conversation you open again starts listening once you send a message in it.'
  const unseen = older(version, '0.23.1')
    ? ''
    : '\nIn this Hermes the turn a click starts shows in the TUI and not in the plain terminal, though the agent there has it and answers on the page.'
  return `If Hermes is open, restart it, and run this once, which lets It put what you do on a page into a Hermes conversation, in the plain \`hermes\` terminal as well as the TUI and the desktop app:\n    hermes config set plugins.entries.it-bridge.allow_gateway_injection true${resumed}${unseen}\nIf this Hermes (${version}) does not take that setting, what you do waits on the page until the agent runs \`it wait\`, as it does in the messaging gateway.`
}

export {
  CODEX_RULE,
  CODEX_RULE_FILE,
  CODEX_SHUT,
  codexGivesNetwork,
  codexLetsItOut,
  codexReopenedLetsItOut,
  codexRuleLetsItOut,
  codexRulesWarning,
  codexRunsApart,
  codexShutReopened,
  codexShutSaid,
} from './codex-settings'

/** What the person still has to do themselves once an add-on is in, if anything. Shown once, by `it setup`. */
export const AFTER: Partial<Record<Harness, string>> = {
  get hermes() {
    return afterHermes(found.hermes)
  },
  opencode:
    'If OpenCode is open, restart it: it reads its plugins when it starts.\nA saved conversation you open in OpenCode starts listening once you send a message in it.',
  pi: 'If Pi is open, restart it or run /reload in it: it reads its extensions when it starts.',
  get codex() {
    return t3Here() ? `${CODEX_APPROVE} ${CODEX_IN_T3}` : CODEX_APPROVE
  },
}

/**
 * Add-ons that are not yet proven in every place their harness is used. They are not offered
 * until they are, except to someone who asks for them by name (IT_EXPERIMENTAL=openclaw).
 *
 * OpenClaw's has been run on a real gateway, with a real model, for a conversation held in
 * OpenClaw's own interface. It has not been run for a conversation held in a chat channel,
 * which is where most of OpenClaw's are, and where the agent's answer to a click is sent on to
 * the chat: until that has been seen to go where it should, it stays held back.
 */
const HELD_BACK: Partial<Record<Harness, string>> = {
  openclaw:
    'The OpenClaw add-on works for a conversation held in OpenClaw itself, and has not yet been tried in a chat channel, so it is not switched on. To use it all the same, run `IT_EXPERIMENTAL=openclaw it setup` once.',
}
/** The add-ons this person has asked for by name, written down in It's folder. */
const askedForFile = () => inHome('addons', 'asked-for.json')
const askedFor = (): string[] => {
  const kept = readJson<unknown>(askedForFile())
  return Array.isArray(kept) ? kept.filter((x): x is string => typeof x === 'string') : []
}
/**
 * Why an add-on is not offered, or nothing if it is. One that is held back is offered to
 * someone who asks for it by name, with IT_EXPERIMENTAL. That is asked once and then written
 * down in It's folder: the variable is in the terminal the person typed it in, and not in the
 * background service, nor in the shell an agent app runs `it` from, and each of those took the
 * add-on for one nobody had asked for and switched it off again.
 */
const heldBack = (id: Harness) => {
  if (!HELD_BACK[id]) return undefined
  const named = (process.env.IT_EXPERIMENTAL ?? '')
    .split(',')
    .map((x) => x.trim())
    .includes(id)
  const asked = askedFor()
  if (named && !asked.includes(id)) {
    try {
      mkdirSync(path.dirname(askedForFile()), { recursive: true })
      writePrivate(askedForFile(), [...asked, id])
    } catch {
      // Where It's folder cannot be written the variable still counts, for this command
    }
  }
  return named || asked.includes(id) ? undefined : HELD_BACK[id]
}
/** Why an agent app's add-on is not offered here, if it is one that is held back and that nobody has asked for. */
export const whyHeldBack = (id: string): string | undefined => ((HARNESSES as readonly string[]).includes(id) ? heldBack(id as Harness) : undefined)

/** Which add-ons this build carries and offers. */
export const supported = (id: string): id is Harness => id in ADAPTERS && id in ADDONS && !heldBack(id as Harness)

async function versionOf(id: Harness): Promise<string | undefined> {
  // Codex makes its own folder the moment it is run, even to say its version. Asked on a
  // machine whose person does not use Codex (it is installed for everyone, say), that left a
  // `~/.codex` in their home. Where they have none, it is asked with a folder of its own that
  // is taken away again.
  let scratch: string | undefined
  let env: NodeJS.ProcessEnv | undefined
  if (id === 'codex' && !process.env.CODEX_HOME && !existsSync(path.join(os.homedir(), '.codex'))) {
    try {
      scratch = mkdtempSync(path.join(os.tmpdir(), 'it-codex-'))
      env = { ...harnessEnv(), CODEX_HOME: scratch }
    } catch {}
  }
  try {
    const r = await run(KNOWN[id].bin, ['--version'], 15_000, env)
    if (!r.ok) return undefined
    return semver(r.out)?.join('.') ?? r.out.split('\n')[0]!.slice(0, 40)
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Whether Claude's desktop app keeps a Claude Code of its own on this machine. Its Code tab
 * downloads one the first time it is used, into a folder for each version in the app's own
 * folder of data, wherever Electron puts that on each system, and runs it for the sessions it
 * holds on this machine. Those load the plugins that `claude plugin install` puts in, as the
 * terminal's sessions do. Only the folder is looked for: nothing in it is run.
 */
export function claudeDesktopHere(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): boolean {
  const data =
    platform === 'win32'
      ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME)
          ? env.XDG_CONFIG_HOME
          : path.join(home, '.config')
  try {
    return readdirSync(path.join(data, 'Claude', 'claude-code')).some((name) => /^\d+\.\d+\.\d+$/.test(name))
  } catch {
    return false
  }
}

/** Where a harness keeps its settings as things stand now: where an add-on installed now would go. */
async function whereNow(adapter: Pick<Adapter, 'profile' | 'folder'> | undefined): Promise<Place> {
  // Each is noted by its whole address. One that depends on where a command is run from would
  // lead a later command, run from somewhere else, to another folder. One that begins with a
  // tilde is the harness's own to read, and is kept as it was written.
  const whole = (said: string) => (path.isAbsolute(said) || said.startsWith('~') ? said : path.resolve(said))
  const env = Object.fromEntries((adapter?.profile ?? []).flatMap((k) => (process.env[k] ? [[k, whole(process.env[k]!)]] : [])))
  return adapter?.folder ? { env, dir: path.resolve(await adapter.folder()) } : { env }
}

/** The It folder that the add-on a harness has at a place says it was installed from. Null when it has none, or none that says. */
async function cameFrom(adapter: Pick<Adapter, 'note'>, at: Place): Promise<string | null> {
  const file = await adapter.note?.(at)
  const said = file ? readJson<{ home?: unknown }>(file)?.home : undefined
  return typeof said === 'string' && said ? said : null
}
interface Other {
  /** The It folder the add-on says it was installed from. */
  home: string
  /** Whether that folder still has the installation on record. If it has not, nothing will ever remove the add-on from there. */
  kept: boolean
}
/**
 * Whether an It folder has on record an installation of a harness's add-on at a place. What an
 * add-on says of where it came from is only words in a file: it is that folder's own record of
 * having installed it there which makes the add-on that folder's.
 */
function onRecord(from: string, id: Harness, at: Place): boolean {
  const file = path.join(from, 'addons', `${id}.json`)
  const seen = reached(file)
  // A record that cannot be looked at is not known to be gone
  if (seen !== 'there') return seen === 'closed'
  const stamp = readJson<Partial<Stamp>>(file)
  // One that cannot be read still says that something was installed
  if (stamp === null) return true
  return Array.isArray(stamp.installs) && stamp.installs.some((i) => i && typeof i.version === 'string' && samePlace(placed(i) ?? at, at))
}
/** Whether an add-on that says it came from an It folder belongs to another folder than this one. */
const elsewhere = (id: Harness, from: string | null, at: Place): Other | null =>
  from && real(from) !== thisHome() ? { home: from, kept: onRecord(from, id, at) } : null

/** Check the folder holding an add-on, rather than an optional config file or its surviving parent. */
const installationFolders = (id: Harness, i: Installation) => {
  const env = i.env ?? {}
  // An empty saved environment means the default profile. No saved environment means its place is unknown.
  const state = id === 'openclaw' && i.env ? (env.OPENCLAW_STATE_DIR ?? path.join(env.OPENCLAW_HOME ?? os.homedir(), '.openclaw')) : undefined
  return [
    ...Object.entries(env)
      .filter(([key]) => !OPENCLAW_VARS.includes(key as (typeof OPENCLAW_VARS)[number]))
      .map(([, folder]) => folder),
    ...(state ? [state] : []),
    ...(i.dir ? [i.dir] : []),
  ].map((folder) => reached(path.resolve(folder.replace(/^~(?=$|[\\/])/, os.homedir()))))
}

/** Whether every folder an installation was made in is seen to be gone, and the add-on with it. One that cannot be looked at is not known to be. */
const folderGone = (id: Harness, i: Installation) => {
  const folders = installationFolders(id, i)
  return folders.length > 0 && folders.every((seen) => seen === 'none')
}
/**
 * Of the installations on record for a harness that is connected in one folder only, the one
 * that stays: the one made last. Every add-on of such a harness asks the one connector of this
 * It folder for a conversation's clicks by the conversation's name, and the name is the same in
 * each of the harness's folders. Two of them would each be handed what was done on the other's
 * pages, and whichever asked first would put it into a conversation of its own. So a second is
 * never installed, and where an It from before installed two, all but this one are taken out.
 */
const staying = (id: Harness, all: Installation[]): Installation | undefined => all.filter((i) => !folderGone(id, i)).at(-1)
/** The folder the harness says holds its add-on, with links and other spellings resolved. An uncertain place never permits removal. */
async function profileFolder(adapter: Pick<Adapter, 'note'>, at: Place): Promise<string | undefined> {
  const file = await adapter.note?.(at)
  if (!file) return undefined
  try {
    const dir = realpathSync.native(path.dirname(file))
    return statSync(dir).isDirectory() ? dir : undefined
  } catch {
    return undefined
  }
}
const sameProfile = async (adapter: Pick<Adapter, 'note'>, a: Place, b: Place): Promise<boolean> => {
  const [first, second] = await Promise.all([profileFolder(adapter, a), profileFolder(adapter, b)])
  return first !== undefined && first === second
}
async function profileFolders(id: Harness, adapter: Pick<Adapter, 'note'>, all: Installation[]): Promise<Map<Installation, string | undefined>> {
  const folders = new Map<Installation, string | undefined>()
  for (const i of all) if (!folderGone(id, i)) folders.set(i, placed(i) ? await profileFolder(adapter, placed(i)!) : undefined)
  return folders
}
const unfinishedProfiles = (label: string) =>
  `It has not finished taking its add-on out of the other ${label} profiles. A second profile may still receive and answer clicks on your ${label} pages, including new pages. Run \`it setup\` again to retry; the background service will retry as well.`
const uncertainProfiles = (label: string) =>
  `It could not tell whether the recorded ${label} places are different folders, so no add-on was removed. A second profile may still receive and answer clicks on your ${label} pages, including new pages. Run \`it setup\` again to retry; the background service will retry as well.`
/** What a person is told when such a harness is asked for in a second folder. It may be shown on the site, and names no folder. */
const oneOnly = (label: string) =>
  `It’s add-on is already in another folder that ${label} keeps its settings in, and it is connected in one only: ${label} gives a conversation the same name in each, so what is done on a page made in one could reach a conversation in the other. To have it here instead, untick ${label} in \`it setup\`, which takes the add-on out of that folder, and then run \`it setup\` again from here.`

/** What is found out about a harness in one look: its status, and what the status rests on. */
interface Seen {
  status: HarnessStatus
  adapter: Adapter
  at: Place
  /** Every installation this program has on record for the harness, and the one made at this place. */
  all: Installation[]
  was?: Installation
  /** The It folder that the add-on which is there says it came from, if it says. */
  from: string | null
  /** That folder, when it is another than this one. */
  other: Other | null
}
async function look(id: Harness, known?: string): Promise<Seen | HarnessStatus | null> {
  const unread = unreadInstallations(id)
  if (unread) return { id, addon: 'error', detail: unread }
  const version = known ?? (await versionOf(id))
  if (!version) return null
  found[id] = version
  const adapter = ADAPTERS[id]
  if (!adapter || !ADDONS[id]) return { id, version, addon: 'unavailable', detail: `It cannot connect to ${KNOWN[id].label} yet.` }
  const held = heldBack(id)
  if (held) return { id, version, addon: 'unavailable', detail: held }
  const min = KNOWN[id].min
  if (min && older(version, min))
    return {
      id,
      version,
      addon: 'too_old',
      detail: `It needs ${KNOWN[id].label} ${min} or newer, and this one is ${version}. Update ${KNOWN[id].label}, then run \`it setup\` again.`,
    }
  const at = await whereNow(adapter)
  const all = installations(id)
  let was = all.find((i) => samePlace(placed(i) ?? at, at))
  // Connected in one folder only, and that folder is another than this one
  const stays = adapter.single ? staying(id, all) : undefined
  if (stays && all.some((i) => i !== stays && !folderGone(id, i))) {
    const folders = await profileFolders(id, adapter, all)
    const detail = [...folders.values()].some((dir) => dir === undefined)
      ? uncertainProfiles(KNOWN[id].label)
      : [...folders.values()].some((dir) => dir !== folders.get(stays))
        ? unfinishedProfiles(KNOWN[id].label)
        : undefined
    if (detail) return { adapter, at, all, was, from: null, other: null, status: { id, version, addon: 'error', detail } }
  }
  if (stays && !samePlace(placed(stays) ?? at, at)) {
    if (!(await sameProfile(adapter, placed(stays) ?? at, at)))
      return { adapter, at, all, was, from: null, other: null, status: { id, version, addon: 'unavailable', detail: oneOnly(KNOWN[id].label) } }
    was = stays
  }
  // An add-on that another It folder installed brings clicks to that folder's connector, not to
  // this one's. While that folder still has it on record it stays that folder's, and It is not
  // connected here. One that no folder has on record is nobody's, and is replaced when asked for.
  const from = await cameFrom(adapter, at)
  const other = elsewhere(id, from, at)
  const seen = { adapter, at, all, was, from, other }
  if (other?.kept)
    return {
      ...seen,
      status: {
        id,
        version,
        addon: 'unavailable',
        detail: `${KNOWN[id].label} has It’s add-on from another It folder on this machine. It stays with that folder until it is disconnected there.`,
      },
    }
  if (other) return { ...seen, status: { id, version, addon: 'not_connected' } }
  if (!(await adapter.installed(at, was))) {
    // Turned off in the app, where this folder has the add-on on record there and not half put
    // in. One that is half put in is put in again whole, as asked. One with no record here is
    // not shown to be this folder's, and is not turned on either: it is put in again, which
    // refuses where what is under It's name is not this folder's.
    const mine = was !== undefined && was.version !== 'installing'
    if (mine && (await adapter.off?.(at, was))) return { ...seen, status: { id, version, addon: 'disabled', detail: offDetail(id, adapter) } }
    return { ...seen, status: { id, version, addon: 'not_connected' } }
  }
  const cannot = adapter.unrunnable?.()
  if (cannot) return { ...seen, status: { id, version, addon: 'error', detail: cannot } }
  const todo = adapter.pending?.()
  return { ...seen, status: todo ? { id, version, addon: 'needs_approval', detail: todo } : { id, version, addon: 'connected' } }
}
/**
 * Why It's add-on in an app may not be turned on, where it may not: what is in the app under
 * its name could not be shown to be this folder's, which is asked afresh just before, as it is
 * before anything is put in. An installation that is on record is not proof enough: the plugin
 * or the marketplace under It's name may have been replaced since by one that is not It's.
 */
async function mayEnable(adapter: Adapter, at: Place, was: Installation | undefined): Promise<string | undefined> {
  if (adapter.preflight) return adapter.preflight(at, was)
  if (adapter.owned && !adapter.owned(at, was))
    return 'The file the app loads It’s add-on from is not the one It put there, so It did not turn it on. Run `it setup` on that machine to put the add-on in again.'
  return undefined
}
/** What a person is told of an add-on that its app has turned off, and how it is turned on again. */
const offDetail = (id: Harness, adapter: Pick<Adapter, 'enable'>): string =>
  adapter.enable
    ? `It’s add-on is turned off in ${KNOWN[id].label}, so nothing done on a page reaches ${KNOWN[id].label} by itself. Turn it back on under Machines on the site, or by running \`it setup\` on this machine.`
    : id === 'pi'
      ? 'It’s extension is turned off in Pi’s settings, so nothing done on a page reaches Pi by itself. Run `pi config` in a terminal on this machine and turn it back on there.'
      : `It’s add-on is turned off in ${KNOWN[id].label}, so nothing done on a page reaches ${KNOWN[id].label} by itself. Turn it back on in ${KNOWN[id].label}.`
/** How an app stands. `known` is its version, where it said it a moment ago. */
const statusOf = async (id: Harness, known?: string): Promise<HarnessStatus | null> => {
  const seen = await look(id, known)
  return seen && 'status' in seen ? seen.status : seen
}

/**
 * Every harness found on this machine, and whether It is connected to it. One that is in
 * `settled` has just been looked at, and is taken as it stands there.
 */
export async function detectAll(settled: readonly HarnessStatus[] = []): Promise<HarnessStatus[]> {
  // IT_HARNESSES limits which harnesses are looked for at all: for tests, and for a machine
  // where one of them should be left entirely alone
  const only = process.env.IT_HARNESSES?.split(',').map((x) => x.trim())
  const found = await detection.run(new Map(), () =>
    Promise.all(HARNESSES.filter((id) => !only || only.includes(id)).map((id) => settled.find((s) => s.id === id) ?? statusOf(id).catch(() => null))),
  )
  return found.filter((s): s is HarnessStatus => s !== null)
}

/** When this program started: what was installed after that was installed by another copy of it. */
const STARTED = Date.now()
let newer = false
/** Whether, while this program has been running, a newer copy of it installed an add-on. A connector that sees so should make way for the newer one. */
export const newerProgramSeen = (): boolean => newer

/**
 * What to do about a harness's add-on when it is wanted. `stamp` is the version this program
 * last installed, if it installed one; `present` is asked for only where it decides anything.
 *  - connected, at the version this program carries: nothing to do
 *  - connected, at an older one: installed again, so that fixes reach installations that have it
 *  - installed by this program, still there, and not connected: the person switched it off
 *    inside the harness. That is theirs to decide, and is not undone, by a newer version either.
 *  - connected at another version that was installed after this program started: a newer copy of
 *    the program put it there, and this one leaves it alone
 *  - anything else: installed
 */
export async function whatToDo(
  addon: HarnessStatus['addon'],
  stamp: string | undefined,
  carried: string,
  present: () => Promise<boolean | null>,
  /** When the add-on was last installed, and when this program started. */
  installedAt = 0,
  startedAt = STARTED,
  /** The version of It that installed it, where that was written down, and this program's own. */
  installedBy?: string,
  version = VERSION,
): Promise<'nothing' | 'leave switched off' | 'install' | 'leave to the newer program'> {
  // Turned off in the app: theirs to decide whatever this program carries, since putting it in
  // again turns it on in some apps (Codex, OpenClaw and Hermes) and in others leaves it off
  if (addon === 'disabled') return 'leave switched off'
  // Connected at a version this program does not carry, and put there by a newer It: a newer
  // copy of the program did that, while this one (a connector that has been running since
  // before the upgrade) went on. Putting this one's older add-on back over it would undo the
  // upgrade. Which of the two is the newer is told by their versions, and not by when each did
  // what: a clock that was set right in between says nothing of that, and once made a newer It
  // leave an older add-on in place. Only between two copies that call themselves the same
  // version, as builds from source do, is it told by which came later.
  const byNewer = installedBy !== undefined && installedBy !== version ? newerVersion(installedBy, version) : installedAt > startedAt
  if (addon !== 'not_connected' && stamp !== carried && stamp !== undefined && stamp !== 'installing' && byNewer) return 'leave to the newer program'
  if (addon !== 'not_connected') return stamp === carried ? 'nothing' : 'install'
  if (stamp && stamp !== 'installing' && (await present()) === true) return 'leave switched off'
  return 'install'
}

/**
 * `forLog` is how the connector calls this and `disconnect`: what is said is then written to its
 * log, and names no folder and no file.
 */
export function connect(
  id: Harness,
  say: (line: string) => void,
  forLog = false,
  /** Told what became of the add-on, where something was tried: see `AddonOutcome`. */
  told: (outcome: AddonOutcome) => void = () => {},
  /**
   * Whether an add-on that the app has turned off is turned on again first. Only where the
   * person asked: by running `it setup` themselves. Nothing else turns it on.
   */
  turnOn = false,
): Promise<HarnessStatus> {
  // Each connecting asks the app afresh, one that begins anew among them
  return connecting.run(new Map(), () => connectNow(id, say, forLog, told, turnOn))
}
async function connectNow(
  id: Harness,
  say: (line: string) => void,
  forLog: boolean,
  told: (outcome: AddonOutcome) => void,
  turnOn: boolean,
): Promise<HarnessStatus> {
  const label = KNOWN[id].label
  const seen = await look(id)
  if (!seen) return { id, addon: 'error', detail: `${label} was not found on this machine.` }
  if (!('status' in seen)) return seen
  const { status: before, adapter, at, other } = seen
  let { all, was } = seen
  if (adapter.single) {
    // Confirmed absence needs no folder comparison. Keep unknown places and failed
    // inspections, but retire an installation the app says is gone before choosing one to keep.
    const remaining: Installation[] = []
    for (const installation of all) {
      if (folderGone(id, installation)) continue
      const place = placed(installation)
      if (!place || (await adapter.present(place, installation)) !== false) remaining.push(installation)
    }
    if (remaining.length !== all.length) {
      keep(id, remaining)
      return connect(id, say, forLog)
    }
  }
  // A harness that is connected in one folder only. Which folder that is goes by what is on
  // record and not by where this command was run from, so that a setup in a terminal and the
  // background service, which may each find the harness pointed somewhere else, agree on it
  // and neither moves the add-on away from under the other.
  const stays = adapter.single ? staying(id, all) : undefined
  if (stays) {
    const where = (i: Installation) => placed(i) ?? at
    if (all.some((i) => i !== stays && !folderGone(id, i))) {
      const folders = await profileFolders(id, adapter, all)
      if ([...folders.values()].some((dir) => dir === undefined)) {
        const detail = uncertainProfiles(label)
        say(`${label}: ${detail}`)
        return { id, version: before.version, addon: 'error', detail }
      }
      // Two records of one real folder are one installation. Retiring an alias never asks the harness to uninstall anything.
      all = all.filter((i) => i === stays || folders.get(i) !== folders.get(stays))
      keep(id, all)
      if (all.some((i) => i !== stays)) {
        say(
          `${label}: It’s add-on was in more than one of the folders ${label} keeps its settings in, where each could be handed what was done on the other’s pages. It will try to take the add-on out of all but the one it was put into last.`,
        )
        await disconnect(id, say, { only: (i) => !samePlace(where(i), where(stays)) }, forLog)
        all = installations(id)
        if (all.some((i) => i !== staying(id, all) && !folderGone(id, i))) {
          const detail = unfinishedProfiles(label)
          say(`${label}: ${detail}`)
          return { id, version: before.version, addon: 'error', detail }
        }
        // Cleanup may have changed what the harness has. Inspect it afresh before deciding whether to install anything.
        return connect(id, say, forLog)
      }
      was = all.find((i) => samePlace(where(i), at)) ?? ((await sameProfile(adapter, where(stays), at)) ? stays : undefined)
    }
    if (!samePlace(where(stays), at) && !(await sameProfile(adapter, where(stays), at))) {
      say(forLog ? `${label}: its add-on is in another of its settings folders already, and was not put into this one` : `${label}: ${oneOnly(label)}`)
      return { id, version: before.version, addon: 'unavailable', detail: oneOnly(label) }
    }
  }
  if (other?.kept) {
    say(
      forLog
        ? `${label}: its add-on belongs to another It folder, and was left as it is`
        : `${label}: the add-on in it was installed from the It folder at ${other.home}, and was left as it is. To connect ${label} to this It folder instead, take it out of that one first: run \`it setup --none\` with IT_HOME set to that folder, which takes out every add-on that folder put in.`,
    )
    return before
  }
  if (before.addon === 'disabled' && turnOn && adapter.enable) {
    const refused = await mayEnable(adapter, at, was)
    if (refused) {
      say(`${label}: ${forLog ? 'its add-on could not be shown to be this It’s, so it was not turned back on' : refused}`)
      return { ...before, detail: refused }
    }
    say(`turning It’s add-on in ${label} back on`)
    const on = await adapter.enable(at)
    if (!on.ok) {
      const why = forLog ? 'refused' : (on.err || on.out).split('\n').slice(-3).join(' ').slice(0, 200)
      say(`${label}: It’s add-on could not be turned back on${why ? ` (${why})` : ''}`)
      return {
        ...before,
        detail: `${label} did not turn It’s add-on back on${forLog || !why ? '' : `: ${why.replace(/\.$/, '')}`}. ${before.detail ?? ''}`.trim(),
      }
    }
    // Looked at afresh, and brought up to date where it is behind, as any add-on that is on
    return connect(id, say, forLog, told)
  }
  // Copied files from an unrecorded installation are kept aside when replaced.
  let doing = other ? 'install' : await whatToDo(before.addon, was?.version, ADDONS[id]!.version, () => adapter.present(at, was), was?.at, undefined, was?.by)
  // A person who runs setup with this program has chosen this program, whichever of the two is
  // the newer: someone who went back to an earlier It on purpose gets that It's add-on. Only a
  // connector, which was running before the newer It came, leaves the newer add-on alone.
  if (doing === 'leave to the newer program' && !forLog) doing = 'install'
  // Connected, and at this version, with a file that this program put there seen to be gone:
  // the skill above all, which an It from before took out when an app would not let go of its
  // plugin. The add-on is put in again whole. A file that is there and has been changed is the
  // person's, and is no reason to.
  if (doing === 'nothing' && was?.files?.some((f) => reached(f.path) === 'none')) doing = 'install'
  // The same where a file this program may write is not as this version would have it, though
  // the add-on's own version is this one: Codex's rules, which are no part of it
  if (doing === 'nothing' && adapter.stale?.(at, was)) doing = 'install'
  if (doing === 'nothing' && !forLog && adapter.changed?.(at)) doing = 'install'
  if (doing === 'nothing') {
    if (id === 'codex') {
      const warning = codexRulesWarning(settingsAt(at, 'CODEX_HOME', '.codex'))
      if (warning) say(warning)
    }
    return before
  }
  if (doing === 'leave to the newer program') {
    newer = true
    return before
  }
  if (doing === 'leave switched off' && before.addon === 'disabled') return before
  if (doing === 'leave switched off')
    return {
      ...before,
      detail: `It’s add-on is switched off inside ${label}. Switch it on there, or untick ${label} here and tick it again to have the add-on installed afresh.`,
    }
  const refused = await adapter.preflight?.(at, was)
  if (refused) {
    told({ id, did: 'failed', detail: refused })
    return { id, version: before.version, addon: 'error', detail: refused }
  }
  say(`connecting ${label}`)
  // The person is told plainly when what is about to be replaced is not something this It
  // folder put there: an add-on from an It folder that keeps no note of it any more, or one
  // under It's name that this folder has no note of either
  if (other)
    say(
      forLog
        ? `${label}: the add-on in it came from an It folder that has no note of it any more, and now belongs to this one`
        : `${label}: the add-on in it came from the It folder at ${other.home}, which has no note of it any more. It now belongs to this It folder, at ${thisHome()}`,
    )
  // Noted before anything is installed: if installing stops half way, what it left behind is
  // still known to be this program's, and is removed when the person disconnects
  const others = all.filter((i) => i !== was)
  const noted = (version: string, files?: Put[], build?: string): Installation[] => [
    ...others,
    { version, ...(build ? { build } : {}), at: Date.now(), by: VERSION, env: at.env, dir: at.dir, files },
  ]
  keep(id, noted('installing', was?.files))
  const dir = unpack(id)
  // Each file is noted as it is written, from the moment before it is put into an empty place:
  // a file that an install never got as far as is not this program's, whatever was there under
  // its name
  const r = await adapter.install(dir, at, was, (files) => keep(id, noted('installing', files)))
  if (r.aside?.length) {
    const one = r.aside.length === 1
    const found = `${label}: ${one ? 'one file' : `${r.aside.length} files`} that It had not put there, or that had been changed since,`
    say(
      forLog
        ? `${found} ${one ? 'was' : 'were'} kept beside the add-on under another name`
        : `${found} ${one ? 'was' : 'were'} in the add-on’s place. Nothing was written over: ${one ? 'it is' : 'each is'} kept beside the add-on, as ${r.aside.join(', ')}`,
    )
  }
  if (r.recovery?.length)
    say(
      forLog
        ? `${label}: ${r.recovery.length} originals were kept for recovery`
        : `${label}: originals are kept for recovery at ${r.recovery.join(', ')}. Review them before removing their numbered folders`,
    )
  if (!r.ok) {
    if (r.files) keep(id, noted('installing', r.files))
    const detail = (r.err || r.out).split('\n').slice(-3).join(' ').slice(0, 200)
    told({ id, did: 'failed', detail })
    return { id, version: before.version, addon: 'error', detail }
  }
  keep(id, noted(ADDONS[id]!.version, r.files, ADDONS[id]!.build))
  if (id === 'codex') {
    const warning = codexRulesWarning(settingsAt(at, 'CODEX_HOME', '.codex'))
    if (warning) say(warning)
  }
  // An app that had this very build of the add-on's code has nothing to load anew, unless the
  // install says it has, as Codex has when its rules changed. One whose build is not known, as
  // after an install that did not finish, is taken to have another
  told({ id, did: 'installed', ...(was?.version !== 'installing' && was?.build === ADDONS[id]!.build && !r.restart ? {} : { restart: true }) })
  const now = await statusOf(id, before.version)
  // Put in, and the app has it turned off: Claude Code keeps a plugin it updates as it was. Said
  // here, once, and not put in again: from now on it is left as the person has it.
  if (now?.addon === 'disabled')
    say(forLog ? `${label}: addon_disabled: the add-on was brought up to date and the app keeps it turned off` : `${label}: ${now.detail}`)
  return now ?? before
}

/** False when the add-on could not be removed, or it could not be told whether it was: it is then tried again later. */
export async function disconnect(
  id: Harness,
  say: (line: string) => void,
  // What does the removing, and whether the harness can be run at all: given by the tests. And
  // which installations are to go, where it is not all of them: the rest stay on record
  how: {
    adapter?: Pick<Adapter, 'remove' | 'present' | 'note' | 'preflight'>
    runnable?: () => Promise<boolean>
    only?: (was: Installation) => boolean
    keepLocalFiles?: boolean
  } = {},
  forLog = false,
): Promise<boolean> {
  const label = KNOWN[id].label
  const unread = unreadInstallations(id)
  if (unread) {
    say(forLog ? `${label}: its installation record could not be read, so the add-on and record were kept` : unread)
    return false
  }
  // Only what this program installed is removed, and from where it installed it
  let left = installations(id)
  if (!left.length) return true
  const adapter = how.adapter ?? ADAPTERS[id]
  const runnable = how.runnable ?? (async () => Boolean(await versionOf(id)))
  // The harness's own command does the removing. If the harness cannot be run from here, it
  // cannot be told whether the add-on is gone, so the note that it was installed is kept.
  if (!adapter || !(await runnable())) {
    say(`${label} could not be run from here, so its add-on was left as it is`)
    return false
  }
  if (!how.only) say(`disconnecting ${label}`)
  for (const was of left) {
    if (how.only && !how.only(was)) continue
    const at = placed(was) ?? (await whereNow(ADAPTERS[id]))
    // A settings folder the person has deleted since took the add-on with it. The harness is
    // not asked about such a folder: asking would only make it anew.
    const folders = installationFolders(id, was)
    // A folder that cannot be looked at is not known to be gone, and neither is what is in it
    if (folders.length && !folders.includes('there') && folders.includes('closed')) {
      say(`${label}: the folder its add-on was put into could not be looked at, so the add-on was left as it is and the note of it is kept`)
      continue
    }
    if (!folders.length || folders.includes('there')) {
      // What is there now may have been put there since by another It folder, and is then that
      // folder's: this one's installation is gone already, and nothing is taken out. It is
      // another folder's only when that folder has it on record, whatever the add-on says.
      const other = elsewhere(id, await cameFrom(adapter, at), at)
      if (other?.kept) {
        say(
          forLog
            ? `${label}: the add-on in it now belongs to another It folder, and was left as it is`
            : `${label}: the add-on in it now belongs to the It folder at ${other.home}, and was left as it is`,
        )
      } else {
        const refused = await adapter.preflight?.(at, was)
        if (refused) {
          say(refused)
          continue
        }
        const stayed = await adapter.remove(at, was)
        if (stayed?.recovery?.length)
          say(
            forLog
              ? `${label}: ${stayed.recovery.length} originals were kept for recovery`
              : `${label}: originals are kept for recovery at ${stayed.recovery.join(', ')}. Review them before removing their numbered folders`,
          )
        if (stayed?.pending) {
          say(`${label}: removal has not been confirmed, so the companion files and installation note are kept for another try`)
          continue
        }
        if (stayed?.nowhere) {
          say(
            `${label}: It has a note of putting its add-on there that does not say where ${label} kept its settings then, and no add-on of It’s is where ${label} keeps them now. Nothing was touched, and the note is kept`,
          )
          continue
        }
        if (stayed?.whole) {
          const kept = `${label}: the file that ${label} loads the add-on from had been changed since It put it there, so the add-on was left in ${label} as it is`
          say(forLog ? kept : `${kept}. Look at the file, and delete it or move it away to finish: ${stayed.changed.join(', ')}`)
          continue
        }
        const told = (files: string[], one: string, many: (n: number) => string, then = '') =>
          files.length && say(`${label}: ${files.length === 1 ? one : many(files.length)}${forLog ? '' : `${then}: ${files.join(', ')}`}`)
        told(
          stayed?.outside ?? [],
          `one file that It has a note of putting there is not inside ${label}’s own folder now, and was not touched`,
          (n) => `${n} files that It has a note of putting there are not inside ${label}’s own folder now, and were not touched`,
        )
        told(
          stayed?.closed ?? [],
          'one of the add-on’s files could not be looked at or taken out, so it was left as it is and the note of the add-on is kept',
          (n) => `${n} of the add-on’s files could not be looked at or taken out, so they were left as they are and the note of the add-on is kept`,
        )
        // A file the person changed is theirs, and stays. The add-on is not said to be gone
        // while a file of it is there.
        told(
          stayed?.changed ?? [],
          `one of the add-on’s files had been changed since It put it there, and was left where it is, so the add-on is not all gone from ${label}`,
          (n) =>
            `${n} of the add-on’s files had been changed since It put them there, and were left where they are, so the add-on is not all gone from ${label}`,
          `. Look at ${stayed?.changed.length === 1 ? 'it' : 'each'}, and delete it or move it away to finish`,
        )
        if (stayed?.closed.length || stayed?.changed.length) {
          // What is left is noted as an add-on that is not whole: asked for again, it is installed afresh
          was.version = 'installing'
          keep(id, left)
          continue
        }
        // Only the harness saying the add-on is gone counts. Still there, or a harness that could
        // not be asked, leaves the note that it was installed, and removal is tried again later.
        if ((await adapter.present(at, was)) !== false) {
          say(`${label}: the add-on could not be removed, or it could not be told whether it was; it will be tried again`)
          continue
        }
      }
    }
    // Each installation's note is kept until that installation is gone, and not after
    left = left.filter((i) => i !== was)
    if (left.length) keep(id, left)
  }
  if (left.length) return false
  rmSync(stampFile(id), { force: true })
  if (!how.keepLocalFiles) rmSync(addonDir(id), { recursive: true, force: true })
  rmSync(hookSeenFile(id), { force: true })
  return true
}

/** How long a program waits for another that is changing what is installed: longer than one pass over every agent app takes at its slowest. */
const INSTALLING_MS = 15 * 60_000
/**
 * One program at a time changes what is installed: `it setup` and the background connector can
 * both be asked to at the same moment. The lock is a file in It's folder, taken as the
 * backend's is, by the one exclusion there is for a lock that is free and for one that was
 * left behind. A program that holds it and lives keeps it for as long as its work takes, and
 * one that waits for it gives up after `forMs` and says that another is still at it. One left
 * behind by a program that is gone is taken over, by one of those that find it and no more.
 */
export async function alone<T>(work: () => Promise<T>, forMs = INSTALLING_MS): Promise<T> {
  let mine = false
  try {
    return await oneAtATime(
      'addons/setup',
      () => {
        mine = true
        return work()
      },
      forMs,
    )
  } catch (err) {
    if (mine || !(err instanceof Problem && err.code === 'busy')) throw err
    throw new Problem('Another `it` is still changing It’s add-ons in the agent apps on this machine.', 'busy', 'Run this again when it has finished.')
  }
}

/**
 * What went wrong, as it may be written to a log: one of the system's own codes for a file that
 * could not be read or written, or the one word "error". An error's own code, its name and its
 * words are all free text, and any of them can repeat a folder's name or what a person typed.
 */
const CODES = new Set([
  'EACCES',
  'EPERM',
  'ENOENT',
  'EEXIST',
  'ENOSPC',
  'EROFS',
  'EBUSY',
  'ENOTDIR',
  'EISDIR',
  'ENOTEMPTY',
  'EMFILE',
  'ENFILE',
  'EXDEV',
  'ETIMEDOUT',
])
const coded = (err: unknown): string => {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' && CODES.has(code) ? code : 'error'
}

let reconciling: Promise<void> = Promise.resolve()
/**
 * Makes the machine match what the person chose: connects what is wanted, removes what is not.
 * `forLog` is how the connector calls it: what went wrong is then said as a fixed word, never
 * in the words of a harness's own installer or of an error, which can hold a path or a name.
 */
export function reconcile(
  chosen: readonly string[] | (() => readonly string[]),
  say: (line: string) => void,
  forLog = false,
  /** The apps whose add-on is turned on again where the app has it turned off: the ones a person running `it setup` chose. */
  turnOn: readonly string[] = [],
  /** Told how each wanted app stands, as its connecting left it. */
  settled: (status: HarnessStatus) => void = () => {},
): Promise<AddonOutcome[]> {
  if (forLog) return withoutFileWait(() => reconcileWithFiles(chosen, say, forLog, turnOn, settled))
  return reconcileWithFiles(chosen, say, forLog, turnOn, settled)
}

/** The command a person runs to turn It's add-on in an app back on, which says why where it cannot. */
const ENABLE_COMMAND: Partial<Record<Harness, string>> = {
  'claude-code': `claude plugin enable ${PLUGIN}@${MARKET}`,
  codex: `codex plugin add ${PLUGIN}@${MARKET}`,
  openclaw: `openclaw plugins enable ${PLUGIN}`,
  hermes: `hermes plugins enable ${PLUGIN}`,
}

/**
 * Turns It's add-on in an app back on, where the app has it turned off, with the app's own
 * command: what the connector does when the person presses Turn back on on the site. Nothing is
 * put in, and nothing is changed but whether the app has the add-on on. Answers with why not in
 * a sentence for the person, which holds nothing the app printed, and in a word for the log.
 */
export async function turnBackOn(id: Harness): Promise<TurnedOn> {
  const label = KNOWN[id].label
  let answer: TurnedOn | undefined
  try {
    await inTurn(async () => {
      answer = await turnOnNow(id)
    })
  } catch (err) {
    return {
      ok: false,
      why: `${label}’s add-on could not be turned back on, because another change to the add-ons on that machine was still under way. Try again in a moment.`,
      code: coded(err),
    }
  }
  return answer ?? { ok: false, why: `${label}’s add-on could not be looked at, so nothing was changed.`, code: 'error' }
}
type TurnedOn = { ok: true } | { ok: false; why: string; code: string }
/** The work of `turnBackOn`, with the add-ons this program's alone to change. */
async function turnOnNow(id: Harness): Promise<TurnedOn> {
  const label = KNOWN[id].label
  const seen = await look(id)
  if (!seen) return { ok: false, why: `${label} was not found on that machine, so nothing was changed.`, code: 'not_found' }
  const status = 'status' in seen ? seen.status : seen
  if (status.addon === 'connected' || status.addon === 'needs_approval') return { ok: true }
  if (status.addon !== 'disabled' || !('status' in seen))
    return { ok: false, why: `${label} does not have It’s add-on turned off on that machine, so nothing was changed.`, code: 'not_disabled' }
  const command = ENABLE_COMMAND[id]
  if (!seen.adapter.enable || !command)
    return {
      ok: false,
      why:
        id === 'pi'
          ? 'Pi has no command that turns It’s extension back on. Run `pi config` in a terminal on that machine and turn it back on there.'
          : `${label} has no command that turns It’s add-on back on. Turn it back on in ${label} on that machine.`,
      code: 'no_command',
    }
  const refused = await mayEnable(seen.adapter, seen.at, seen.was)
  if (refused)
    return {
      ok: false,
      why: `What ${label} has under It’s name could not be shown to be this It’s add-on, so nothing was changed. Run \`it setup\` in a terminal on that machine, which says why.`,
      code: 'not_ours',
    }
  const r = await seen.adapter.enable(seen.at)
  if (r.ok) return { ok: true }
  const how =
    r.failed === 'timeout'
      ? `${label} did not answer in time`
      : r.failed === 'missing'
        ? `${label}’s command could not be started`
        : r.failed === 'refused'
          ? `${label} refused to turn It’s add-on back on`
          : `${label} still has It’s add-on turned off after being asked to turn it on`
  return { ok: false, why: `${how}. Run \`${command}\` in a terminal on that machine to see why.`, code: r.failed ?? 'still_off' }
}

/**
 * Brings each add-on that this folder put into an agent app, and that is in the app now, up to
 * this version of It, and does nothing else: no app is connected that was not, none is
 * disconnected, and It is not asked what is wanted. What `it upgrade` has the new program do
 * where nothing else would until It is next started.
 */
export function refresh(say: (line: string) => void, forLog = false): Promise<AddonOutcome[]> {
  return inTurn(async (told) => {
    for (const id of HARNESSES) {
      if (!(id in ADAPTERS && id in ADDONS) || !supported(id)) continue
      // A record that cannot be read is not one that holds nothing: it is looked at, and said
      const unread = unreadInstallations(id) !== undefined
      if (!unread && !installations(id).length) continue
      try {
        // An app that is gone from the machine, or too old for It, has nothing brought up to date
        // whatever its record holds, so nothing would have gone by the record: it is passed over
        // here as it is where the record can be read, and the record is left as it is
        if (unread) {
          const version = await versionOf(id)
          const min = KNOWN[id].min
          if (!version || (min && older(version, min))) continue
        }
        const now = await statusOf(id)
        // And Codex where all that is wrong is hooks that an It from before wrote, which it cannot
        // run: brought up to date, they may be ones it can
        const repairable = now?.addon === 'error' && now.detail === HOOKS_UNRUNNABLE
        // What is on record could not be gone by, as where the record itself cannot be read: the
        // add-on was not brought up to date, and that is said. It is not an app whose add-on was
        // taken out or turned off, which is left as it is and has nothing said of it
        if (now?.addon === 'error' && !repairable) {
          told({ id, did: 'failed', detail: forLog ? (unread ? 'record_unread' : 'error') : now.detail })
          say(
            forLog
              ? `${KNOWN[id].label}: ${unread ? 'its installation record could not be read, so the add-on and record were kept' : 'its add-on could not be brought up to date'}`
              : `${KNOWN[id].label}: ${now.detail}`,
          )
          continue
        }
        if (now?.addon !== 'connected' && now?.addon !== 'needs_approval' && !repairable) continue
        const s = await connect(id, say, forLog, told)
        if (s.addon === 'error') say(forLog ? `${KNOWN[id].label}: its add-on could not be installed` : `${KNOWN[id].label}: ${s.detail}`)
      } catch (err) {
        told({ id, did: 'failed', detail: forLog ? coded(err) : (err as { message?: string }).message })
        say(forLog ? `${KNOWN[id].label}: ${coded(err)}` : `${KNOWN[id].label}: ${(err as { message?: string }).message}`)
      }
    }
  })
}

/** Runs a change to the add-ons when the one before it is over, with the folder's lock held, and answers with what became of each. */
function inTurn(work: (told: (outcome: AddonOutcome) => void) => Promise<void>): Promise<AddonOutcome[]> {
  const outcomes: AddonOutcome[] = []
  // One run's failure (the lock could not be had, say) is that run's alone: the next still runs
  const run = reconciling.catch(() => {}).then(() => alone(() => work((outcome) => void outcomes.push(outcome))))
  reconciling = run
  // In the order the apps are always named in, whichever was done first
  return run.then(() => outcomes.sort((a, b) => HARNESSES.indexOf(a.id) - HARNESSES.indexOf(b.id)))
}

function reconcileWithFiles(
  chosen: readonly string[] | (() => readonly string[]),
  say: (line: string) => void,
  forLog: boolean,
  turnOn: readonly string[],
  settled: (status: HarnessStatus) => void,
): Promise<AddonOutcome[]> {
  return inTurn(async (told) => {
    // Whoever follows a choice that can change gives a way to ask for it, and it is asked
    // for here, once the add-ons are this run's alone to change: a run that waited its turn
    // behind another then goes by the choice as it stands, and undoes nothing the other did
    const wanted = typeof chosen === 'function' ? chosen() : chosen
    const only = process.env.IT_HARNESSES?.split(',').map((x) => x.trim())
    // Side by side: most of the time goes into waiting for an app's own command, and what is done
    // for one app touches nothing of another's. Each has its own record, its own files in It's
    // folder and its own settings, and one that fails or is slow keeps none of the others waiting
    const one = async (id: Harness) => {
      if (!(id in ADAPTERS && id in ADDONS) || (only && !only.includes(id))) return
      try {
        // An add-on that is held back is never installed, and one that was installed before
        // it was held back can still be taken out
        if (wanted.includes(id) && supported(id)) {
          const s = await connect(id, say, forLog, told, turnOn.includes(id))
          settled(s)
          if (s.addon === 'error') say(forLog ? `${KNOWN[id].label}: its add-on could not be installed` : `${KNOWN[id].label}: ${s.detail}`)
        } else await disconnect(id, say, {}, forLog)
      } catch (err) {
        if (wanted.includes(id)) told({ id, did: 'failed', detail: forLog ? coded(err) : (err as { message?: string }).message })
        say(forLog ? `${KNOWN[id].label}: ${coded(err)}` : `${KNOWN[id].label}: ${(err as { message?: string }).message}`)
      }
    }
    await Promise.all(HARNESSES.map(one))
  })
}
