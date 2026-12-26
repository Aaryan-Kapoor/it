import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { INSTALLATION_FILE } from './installation'
import { FULL } from './installation-home'
import { withInstallerLock } from './installer-lock'
import { claimLeft, claimLock } from './legacy-lock'
import { Problem, RUN_ONCE, WINDOWS_CLEANUP, windowsDeletionCommand } from './lib'
import { aloneAt, holderRuns, startOf } from './serve/backend'

/** These are individual files It reserves in a marked home. */
export const ROOT_FILES = [
  'service.json',
  'startup.json',
  'startup.json.unreadable',
  'installation.json.unreadable',
  'machine.json',
  'machine.pending.json',
  'token.json',
  'push.json',
  'left.json',
  'was.json',
  'updates-off',
  'releases.json',
  'connector.json',
  'connector.sock',
  'connector.new',
  'door.json',
  'door.lock',
  'backed.json',
  'heard.json',
  'journal.jsonl',
  'delivery-recovery.json',
  'delivery-recovery.json.unreadable',
  'conversations.json',
  'conversation-notes-erasing',
  'aliases.json',
  't3-threads.json',
  't3-asked.json',
  't3-launched.json',
  'opencode-unclaimed.json',
  'tour-pictures.json',
  'browser-opened.json',
  'runs.json',
  'runs.json.unreadable',
  'cut-off.json',
  'stopped.json',
  'claude-runs.json',
  'service.stop',
  'telemetry.json',
  'telemetry-off',
  'usage.jsonl',
  'usage.jsonl.taken',
  'telemetry-sending',
  'running.json',
  'LICENSE.md',
  'THIRD_PARTY_NOTICES.md',
]
// These folders hold only It's own files. The top level can also hold a person's files
// if IT_HOME was set to a project by mistake, so only that level uses a file list.
export const ROOT_FOLDERS = ['backend', 'content', 'content-data', 'logs', 'publication-pending', 'addons', 'bin', 'tour-pictures']
/**
 * A file on its way to its name, by any part of It that writes one: its name, the number of the
 * program that writes it, and a mark that is another each time (`beside` in `lib.ts`, and in
 * `packages/it/src/files.rs`). It may hold what the file does, the key of this machine too.
 */
const ON_ITS_WAY = /^(.*?)\.([1-9]\d*)(?:\.[0-9a-f]{16})?\.tmp$/
const LOCK_SUFFIX = /^(?:\.after\.(?:[0-9a-f]{16}|unread-\d+-\d+))?(?:(?:\.[1-9]\d*)?\.[0-9a-f]{16}\.tmp)?$/
export const ROOT_LOCKS = ['connector.lock', 'setup.lock', 'enrol.lock']
/**
 * The locks a command takes beside a note of conversations, or the note of when a browser was
 * last opened, while it changes the note (`claimLock`). A command that was killed leaves its
 * lock, and the claims beside it, behind.
 */
export const NOTE_LOCKS = ['conversations.json.lock', 'opencode-unclaimed.json.lock', 'tour-pictures.json.lock', 'browser-opened.json.lock']
/** What follows such a lock's name in a claim made beside it, with a recovering command's mark or a left empty lock's, or in its record on its way to its name. */
const NOTE_SUFFIX = /^(?:\.after\.(?:[0-9a-f]{16}|legacy-[0-9a-f]{64}))?(?:(?:\.[1-9]\d*)?\.[0-9a-f]{16}\.tmp)?$/
const LOCKS: Record<string, string[]> = {
  '': ROOT_LOCKS,
  addons: ['setup.lock'],
  bin: ['it.upgrade.lock', 'it.exe.upgrade.lock'],
}
const lockRecord = (value: unknown): value is { pid: number; started: string; where: string; holder: string } =>
  typeof value === 'object' &&
  value !== null &&
  'pid' in value &&
  typeof value.pid === 'number' &&
  Number.isInteger(value.pid) &&
  value.pid > 0 &&
  'started' in value &&
  typeof value.started === 'string' &&
  'where' in value &&
  typeof value.where === 'string' &&
  'holder' in value &&
  typeof value.holder === 'string' &&
  /^[0-9a-f]{16}$/.test(value.holder)

/** A file is reached only through real directories. Even a dangling link remains the person's. */
export function installationFile(folder: string, relative: string): string | undefined {
  const parts = relative.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..' || p.includes('\\'))) return undefined
  let at = folder
  for (const part of parts.slice(0, -1)) {
    at = path.join(at, part)
    if (!lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) return undefined
  }
  at = path.join(at, parts[parts.length - 1]!)
  const stat = lstatSync(at, { throwIfNoEntry: false })
  return stat && (stat.isFile() || stat.isSocket()) ? at : undefined
}

/** Setup, login and uninstall take these locks in the same order, including when the command runs from source and has no program lock. */
export async function withInstallationLock<T>(folder: string, run: () => Promise<T>): Promise<T> {
  // A setup can be waiting for the person's answers, and an add-on can be waiting for its
  // app. Refuse immediately while either is busy, with the installation still whole.
  return withRecordLock(
    folder,
    'setup.lock',
    () =>
      withInstallerLock(folder, () =>
        withProgramLock(folder, () => {
          const addons = lstatSync(path.join(folder, 'addons'), { throwIfNoEntry: false })
          if (addons && !addons.isDirectory()) return run()
          return withRecordLock(folder, 'addons/setup.lock', run, 0)
        }),
      ),
    0,
  )
}

async function withProgramLock<T>(folder: string, run: () => Promise<T>): Promise<T> {
  if (!lstatSync(path.join(folder, 'bin'), { throwIfNoEntry: false })?.isDirectory()) return run()
  const relative = `bin/${process.platform === 'win32' ? 'it.exe' : 'it'}.upgrade.lock`
  return withRecordLock(folder, relative, run)
}

async function withRecordLock<T>(folder: string, relative: string, run: () => Promise<T>, forMs?: number): Promise<T> {
  const file = path.join(folder, relative)
  if (lstatSync(file, { throwIfNoEntry: false })) {
    let recognised = false
    try {
      recognised = !!installationFile(folder, relative) && lockRecord(JSON.parse(readFileSync(file, 'utf8')))
    } catch {}
    if (!recognised && lstatSync(file, { throwIfNoEntry: false }))
      throw new Problem(`${relative} is not a recognised lock record. The installation files were kept.`, 'invalid')
  }
  return aloneAt(file, run, forMs)
}

/** Removes known root files and whole owned folders, keeping the locks until their holders release them. */
export function removeInstallationFiles(folder: string, keepAddons: boolean): string[] {
  const remove = (relative: string) => {
    const file = installationFile(folder, relative)
    if (file) unlinkSync(file)
  }
  const json = (relative: string): unknown => {
    const file = installationFile(folder, relative)
    if (!file) return undefined
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return undefined
    }
  }
  const directory = (relative: string): string | undefined => {
    const parts = relative.split('/')
    if (parts.some((p) => !p || p === '.' || p === '..' || p.includes('\\'))) return undefined
    let at = folder
    for (const part of parts) {
      at = path.join(at, part)
      if (!lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) return undefined
    }
    return at
  }
  const children = (relative: string): string[] => {
    const at = directory(relative)
    return at ? readdirSync(at) : []
  }
  const abandoned = (pid: string): boolean => {
    const number = Number(pid)
    return Number.isSafeInteger(number) && number > 0 && startOf(number) === null
  }
  const empty = (relative: string) => {
    const at = directory(relative)
    if (!at) return
    try {
      rmdirSync(at)
    } catch (err) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err
    }
  }
  for (const name of ROOT_FILES) remove(name)
  // Atomic writes reserve sidecars only beside these fixed records, never arbitrary filenames.
  const records = [
    ...ROOT_FILES.filter((name) => name.endsWith('.json')),
    'updates-off',
    'conversation-notes-erasing',
    ...(!keepAddons ? [INSTALLATION_FILE] : []),
  ]
  for (const name of readdirSync(folder)) {
    const sidecar = ON_ITS_WAY.exec(name)
    if (sidecar && records.includes(sidecar[1]!) && abandoned(sidecar[2]!)) remove(name)
    // The shell installer records the process and machine that made each staging folder.
    // Apply its own cleanup rule here too: only a dead local owner proves the downloads
    // are abandoned. An old.* file may be the only copy of something moved aside, so a
    // folder holding one stays for the person to recover, as it does on the next install.
    if (!name.startsWith('.install.')) continue
    const stage = directory(name)
    const owner = installationFile(folder, `${name}/owner`)
    if (!stage || !owner) continue
    const held = /^([1-9]\d*) ([^\r\n]+)\n$/.exec(readFileSync(owner, 'utf8'))
    if (held && held[2] === os.hostname() && abandoned(held[1]!) && !children(name).some((file) => file.startsWith('old.'))) {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  for (const [directory, names] of Object.entries(LOCKS)) {
    for (const name of directory ? children(directory) : readdirSync(folder)) {
      const lock = names.find((base) => name.startsWith(base) && LOCK_SUFFIX.test(name.slice(base.length)))
      if (!lock) continue
      const relative = directory ? `${directory}/${name}` : name
      const owner = json(relative)
      if (lockRecord(owner) && !holderRuns(owner)) remove(relative)
    }
  }
  // Only where the command that took it has ended: one that is still at work keeps its lock. The
  // lock is taken as a command that finds it left takes it, and then let go of, so that a command
  // that takes it in the same moment is never the one whose lock is removed
  for (const base of NOTE_LOCKS) {
    const file = installationFile(folder, base)
    if (!file) continue
    try {
      claimLock(file, 10_000, randomBytes(8).toString('hex'))?.()
    } catch {}
  }
  // And a record on its way to its name that such a command left, which is under that command's
  // own mark and no other's. A claim beside a lock is removed only once the lock itself is gone:
  // while it is there, a command further along the line of claims may be recovering it, and
  // another that found a claim before its own missing could recover it at the same moment
  for (const name of readdirSync(folder)) {
    const base = NOTE_LOCKS.find((lock) => name !== lock && name.startsWith(lock) && NOTE_SUFFIX.test(name.slice(lock.length)))
    if (!base || (!name.endsWith('.tmp') && lstatSync(path.join(folder, base), { throwIfNoEntry: false }))) continue
    const file = installationFile(folder, name)
    if (file && claimLeft(file)) remove(name)
  }
  for (const dir of ROOT_FOLDERS) {
    if (keepAddons && (dir === 'addons' || dir === 'bin')) continue
    const at = directory(dir)
    if (!at) continue
    // Uninstall holds these locks through removal. Deleting one would let a service or
    // updater start again before this command has finished. Its holder removes it on exit;
    // finishInstallationRemoval then takes away the empty folder. Internal links are
    // unlinked by rmSync, which never follows them to files outside this installation.
    for (const name of children(dir)) {
      if (dir === 'backend' && (name === 'lock' || (name.startsWith('lock') && LOCK_SUFFIX.test(name.slice(4))))) continue
      if (LOCKS[dir]?.some((lock) => name.startsWith(lock) && LOCK_SUFFIX.test(name.slice(lock.length)))) continue
      rmSync(path.join(at, name), { recursive: true, force: true })
    }
    empty(dir)
  }
  if (!keepAddons) remove(INSTALLATION_FILE)
  return finishInstallationRemoval(folder)
}

/** Add-on, program and shutdown locks keep their folders until cleanup returns. Remove only empty directories after they are released. */
export function finishInstallationRemoval(folder: string): string[] {
  for (const at of [path.join(folder, 'bin'), path.join(folder, 'backend'), path.join(folder, 'addons'), folder]) {
    if (!lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) continue
    try {
      rmdirSync(at)
    } catch (err) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err
    }
  }
  return lstatSync(folder, { throwIfNoEntry: false }) ? readdirSync(folder) : []
}

const reg = (args: string[]) => spawnSync('reg.exe', args, { windowsHide: true, timeout: 15_000 }).status === 0

/**
 * Asks Windows to delete a file the next time this person signs in, and says whether it was
 * asked. The file's path goes into the queue as it is, and RunOnce is given only the line that
 * reads it from there. Where RunOnce could not be given the line, the path is taken out of the
 * queue again. `ask` runs reg.exe, and a test stands in for it.
 */
export function deleteAtSignIn(file: string, entry = `ItRemoved${process.pid}-${Date.now().toString(36)}`, ask = reg): boolean {
  const line = windowsDeletionCommand(entry, file)
  if (line === undefined || !ask(['add', WINDOWS_CLEANUP, '/v', entry, '/t', 'REG_SZ', '/d', file, '/f'])) return false
  if (ask(['add', RUN_ONCE, '/v', entry, '/t', 'REG_SZ', '/d', line, '/f'])) return true
  ask(['delete', WINDOWS_CLEANUP, '/v', entry, '/f'])
  return false
}

/**
 * On Windows a program that is running cannot delete its own file, and can move it. So that
 * It's folder can be deleted whole by the program that is in it, this program is moved out of
 * the folder first, to where the system keeps what may be thrown away, or beside the folder
 * where that is on another disk. It cannot delete itself from there either, and nothing it
 * starts can be counted on to outlive it and do so: on the Windows runner, a program started
 * for that was gone when this one was. So Windows is asked to delete the file the next time
 * this person signs in, where it can be counted on to. What the person is told comes back:
 * `said` where Windows was asked, and `left` where they are to delete the file themselves.
 * Nothing comes back where the program did not move, and the folder is then found still to be
 * there, which is said. A test names the program, the folders it may go to, and what stands
 * in for reg.exe.
 */
export function stepOutOf(
  folder: string,
  { program = process.execPath, places = [os.tmpdir(), path.dirname(path.resolve(folder))], ask = reg } = {},
): { said: string } | { left: string } | undefined {
  // By where each really is: the folder may be named through a link, or by its short 8.3 name,
  // while the system names the program by its whole path
  const really = (at: string) => {
    try {
      return realpathSync.native(at)
    } catch {
      return path.resolve(at)
    }
  }
  const inside = path.relative(really(folder), really(program))
  // Run as a script, the program is Node's and is not in the folder
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return undefined
  const name = `it-removed-${process.pid}-${Date.now().toString(36)}${path.basename(program).toLowerCase() === FULL ? '-full' : ''}.exe`
  for (const where of places) {
    const at = path.join(where, name)
    try {
      renameSync(program, at)
    } catch {
      continue
    }
    let later = false
    try {
      // The queue keeps the file's whole name as the system gives it, with no short 8.3 name in
      // it to be made longer on the way, so that the path measured is the path Windows is given
      later = deleteAtSignIn(path.join(realpathSync.native(where), name), undefined, ask)
    } catch {}
    return later
      ? {
          said: `The program moved itself to ${at} to do this, and Windows was asked to delete it from there the next time you sign in. If it remains, delete it yourself.`,
        }
      : { left: `The program moved itself to ${at} to do this. Delete it to finish.` }
  }
  return undefined
}
