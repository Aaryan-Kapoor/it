// It's settings on the machine it runs on. They are one file in It's folder, made the first
// time `it setup` runs: the port everything is counted from, and the secrets the service works
// with. Whoever can read the file can do anything to It's data, so it is this person's alone.
import { spawnSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { accessSync, constants, existsSync, linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PORTS, STORAGE, sizeSaid, storageBytes } from '@it/protocol'
import { asPort, dropName, home, inHome, Problem, portAsked, readJson, settingsFile, writeFlushed, writePrivate as writeWhole } from '../lib'
import { asksWindows, movedToFree } from '../win32'

// How a record is written lives with everything else that writes into It's folder, and is
// given on from here under the names the service knows it by
export { rename, writeAll, writeFlushed, writePrivate as writeWhole } from '../lib'

export interface ServiceConfig {
  /** The port the door listens on. Every other port is counted from it. */
  port: number
  /** Whether the door answers other machines on the network, or this one alone. */
  network: boolean
  /** With the network on, whether the door answers the person's tailnet alone, and no other network this machine is on. */
  tailnet?: boolean
  /**
   * With the network on, whether the door answers at every address the machine has, the
   * internet's among them, and whoever can reach one. Without it, the network on is the private
   * networks the machine is on: its home network or whatever network it is on, and its tailnet.
   */
  internet?: boolean
  /**
   * The machine's name on its tailnet, where It answers there over https as well: Tailscale's own
   * server on this machine (`tailscale serve`) takes https at that name, on the door's two ports,
   * and hands each request to the door on this machine. `it https on` sets it up and writes it.
   */
  https?: string
  /** What the backend program makes its own keys from. */
  instanceSecret: string
  /** What the service shows the backend to load functions into it and to run its internal ones. */
  adminKey: string
  /** What the pages' sessions are sealed with. */
  sessionSecret: string
  /** The hash of the functions and settings last loaded into the backend. There is none until a first load has worked. */
  functions?: string
  /** The release of the backend program that last ran on this folder's data. */
  backend?: string
}

/** The release of Convex's backend program that this version of It runs. */
export const RELEASE = 'precompiled-2026-09-28-5c7cb5b'
/** Where the backend keeps its database and its files, and where the program itself is kept. */
export const backendFolder = () => inHome('backend')
/**
 * The backend program: the one IT_BACKEND_BIN names, used as it is, or else the one fetched
 * for this release. Each release has a folder of its own, so that a program fetched for an
 * earlier one is never taken for this one's.
 */
export const programFile = () =>
  process.env.IT_BACKEND_BIN
    ? path.resolve(process.env.IT_BACKEND_BIN)
    : path.join(backendFolder(), 'bin', RELEASE, `convex-local-backend${process.platform === 'win32' ? '.exe' : ''}`)
/**
 * The name the backend runs under, which it says to whoever asks at its port. It follows from
 * the secret, so two folders on one machine never have the same one, and a backend that
 * answers with this name is this folder's.
 */
export const instanceName = (instanceSecret: string) => `it-${createHash('sha256').update(instanceSecret).digest('hex').slice(0, 12)}`

/** The settings as the file holds them. Null when there is no file, and a refusal when there is one that It did not write. */
function kept(): ServiceConfig | null {
  if (!existsSync(settingsFile())) return null
  const c = readJson<Record<string, unknown>>(settingsFile())
  const port = asPort(c?.port)
  if (
    !c ||
    port === undefined ||
    typeof c.network !== 'boolean' ||
    (c.tailnet !== undefined && typeof c.tailnet !== 'boolean') ||
    (c.internet !== undefined && typeof c.internet !== 'boolean') ||
    (c.https !== undefined && (typeof c.https !== 'string' || !HTTPS_NAME.test(c.https))) ||
    typeof c.instanceSecret !== 'string' ||
    !/^[0-9a-f]{64}$/.test(c.instanceSecret) ||
    typeof c.adminKey !== 'string' ||
    !c.adminKey ||
    typeof c.sessionSecret !== 'string' ||
    !c.sessionSecret ||
    (c.functions !== undefined && typeof c.functions !== 'string') ||
    (c.backend !== undefined && typeof c.backend !== 'string')
  )
    throw new Problem(
      `It’s settings in ${settingsFile()} are not as It wrote them.`,
      'settings',
      'They hold the keys to what It keeps on this machine, so It makes no new ones in their place. Put the file back as it was.',
    )
  return {
    port,
    network: c.network,
    ...(c.tailnet === true ? { tailnet: true } : {}),
    ...(c.internet === true ? { internet: true } : {}),
    ...(typeof c.https === 'string' ? { https: c.https } : {}),
    instanceSecret: c.instanceSecret,
    adminKey: c.adminKey,
    sessionSecret: c.sessionSecret,
    ...(c.functions === undefined ? {} : { functions: c.functions }),
    ...(c.backend === undefined ? {} : { backend: c.backend }),
  }
}

/** How much It keeps on this machine's disk, in bytes, as `STORAGE` says what each is. */
export interface Storage {
  pages: number
  actionFiles: number
  keepFree: number
}
/**
 * How much It keeps, as the settings in the environment say: in GB, where one is given, and what
 * It keeps without one where none is. A setting that is given and is no number of GB is
 * refused by its name, so that a mistyped one is never taken for some other amount.
 */
export function storageAsked(env: NodeJS.ProcessEnv = process.env): Storage {
  const of = (kept: (typeof STORAGE)[keyof typeof STORAGE]): number => {
    const written = env[kept.setting]
    if (written === undefined || written === '') return kept.bytes
    const bytes = storageBytes(written)
    if (bytes === null)
      throw new Problem(
        `${kept.setting} is a number of GB, such as ${kept.bytes / 1024 ** 3}, and "${written.slice(0, 40)}" is not one.`,
        'invalid',
        `Set it to a number of GB, or unset it for ${sizeSaid(kept.bytes)}.`,
      )
    return bytes
  }
  return { pages: of(STORAGE.pages), actionFiles: of(STORAGE.actionFiles), keepFree: of(STORAGE.keepFree) }
}

/** It's settings, with the port IT_PORT names in place of the file's when it names one. Null where It has not been set up. */
export function readConfig(): ServiceConfig | null {
  const config = kept()
  return config && { ...config, port: portAsked() ?? config.port }
}

/**
 * The key the backend takes as its administrator's, which the backend program itself makes
 * from its secret. So the program has to be on this machine before the settings can be made.
 */
function adminKey(instanceSecret: string): string {
  // Key generation uses no project files. A deleted or inaccessible caller folder must not
  // stop a working backend program from starting, or be mistaken for a missing loader.
  const cwd = backendFolder()
  try {
    mkdirSync(cwd, { recursive: true, mode: 0o700 })
    accessSync(cwd, constants.R_OK | constants.X_OK)
  } catch {
    throw new Problem(
      `It cannot enter its backend folder at ${cwd}.`,
      'backend_program',
      'Make that folder accessible to your user, then run `it setup` again.',
    )
  }
  const ran = spawnSync(programFile(), ['keygen', 'admin-key', '--instance-name', instanceName(instanceSecret), '--instance-secret', instanceSecret], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  })
  const key = ran.status === 0 ? ran.stdout.trim() : ''
  if (!key.startsWith(`${instanceName(instanceSecret)}|`)) {
    const system = cannotRunHere(ran.stderr ?? '', (ran.error as NodeJS.ErrnoException | undefined)?.code, existsSync(programFile()))
    if (system) throw new Problem(`It cannot run on this system: ${system}`, 'backend_program', '`it login` can still join an It that runs on another machine.')
    if (ran.error)
      throw new Problem(
        'The backend program could not be started to make its key.',
        'backend_program',
        `Check that the program at ${programFile()} can be run by your user.`,
      )
    throw new Problem('The backend program could not make the key It runs it with.', 'backend_program', `It is the program at ${programFile()}.`)
  }
  return key
}

/**
 * Why the backend program cannot be run on this system at all, where that is what its failing
 * says: the system's C library is older than the one the program was built against, or is
 * another library altogether. Null where it failed for any other reason.
 */
export function cannotRunHere(stderr: string, code: string | undefined, there: boolean): string | null {
  const needs = [...stderr.matchAll(/GLIBC_(\d+)\.(\d+)['’`]? not found/g)].map((m) => [Number(m[1]), Number(m[2])] as const)
  if (needs.length) {
    const [major, minor] = needs.reduce((most, v) => (v[0] > most[0] || (v[0] === most[0] && v[1] > most[1]) ? v : most))
    return `the backend program it runs needs version ${major}.${minor} of the system’s C library (glibc), which Ubuntu 22.04, Debian 12 and Fedora 36 have, and this system’s is older.`
  }
  // The file is there and the system says there is no such file: it is the program's loader that is missing
  if (code === 'ENOENT' && there) return 'the backend program it runs is built for the GNU C library, and this system has another, as Alpine does.'
  return null
}

/** Said where a disk has no way for only one of several programs to make a file. */
const unfit = (code: string) =>
  new Problem(
    `It cannot keep its folder at ${home()}: the disk it is on did not let It make a file there in the one way that only one program at a time can${/^E[A-Z0-9_]{2,30}$/.test(code) ? ` (${code})` : ''}.`,
    'home_unfit',
    'The folder has to be on a disk of this computer’s own, and not on a memory stick or a network share. IT_HOME names another folder for It.',
  )
const codeOf = (err: unknown) => String((err as NodeJS.ErrnoException).code ?? '')

/** The folders that were seen to let a file have a second name. */
const twoNames = new Set<string>()
/**
 * Refuses a folder on a disk that cannot give a file a second name. A file can be moved to a
 * free name there all the same. But an It from before that, and It under Node, make their locks
 * by a second name only, and would not be kept from the folder by one that was moved. It is asked
 * of a file made for the asking, once for each folder.
 */
function takesTwoNames(folder: string): void {
  if (twoNames.has(folder)) return
  const asked = path.join(folder, `.names.${process.pid}`)
  try {
    writeFileSync(asked, '', { mode: 0o600 })
    linkSync(asked, `${asked}.two`)
  } catch (err) {
    // One was left there by a program under the same number: the disk gave it then
    if (codeOf(err) !== 'EEXIST') throw unfit(codeOf(err))
  } finally {
    for (const name of [`${asked}.two`, asked])
      try {
        rmSync(name, { force: true })
      } catch {
        // It holds nothing, and that it stays says nothing of the disk
      }
  }
  twoNames.add(folder)
}

/**
 * Gives a file that has been written whole its name, where nothing has that name yet. It is done
 * in one step and only where the name is free, so of all the programs that try at the same moment
 * one does it, and what the others then find under the name is finished. Whether this program was
 * the one. The file's first name is gone either way.
 *
 * The file is given a second name and its first is taken away. Windows can come to refuse for
 * good that a file be replaced which another program looked up while it had both names. So there
 * the standalone program moves the file instead (`movedToFree`), which then never has two. Only
 * Windows saying that it moved it counts. Where it says that it did not, what is on the disk
 * tells why: something has the name, or it is tried again for a second, since a program that
 * looks into every new file may have this one open. Refused after that as well, or not to be
 * asked, the file is given its second name there too.
 *
 * This is the only way It makes a file that must be made once: its settings, and its locks.
 * A disk that cannot give a file a second name has no other step that every It can take, only one
 * program at a time, and that leaves nothing half made for another to find. So It does not keep
 * its folder on such a disk, and says so here.
 */
export function makeOnce(whole: string, file: string, move = asksWindows() ? movedToFree : undefined): boolean {
  try {
    if (move) takesTwoNames(path.dirname(file))
    for (let tries = 0; move && tries < 40; tries++) {
      const moved = move(whole, file)
      if (moved === undefined) break
      if (moved) return true
      if (existsSync(file)) return false
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
    linkSync(whole, file)
    return true
  } catch (err) {
    if (err instanceof Problem) throw err
    if (codeOf(err) === 'EEXIST') return false
    throw unfit(codeOf(err))
  } finally {
    dropName(whole)
  }
}

/**
 * That a record It keeps and acts on is there and is not as It wrote it. Such a record is
 * never taken for one that says nothing: whatever would have acted on it stops here, and the
 * person is told which file it is and what they can do.
 */
export const unread = (said: string, todo: string) => new Problem(said, 'record_unread', todo)

/**
 * Makes the settings, on a first run: the secrets are made here, and the file is written for
 * this person alone. It is written whole or not at all, and only where there is none: settings
 * that are already there are given back as they are, and never made again. Of two programs
 * that make the settings at the same moment, one's are kept and both use them.
 */
export function makeConfig(): ServiceConfig {
  const existing = readConfig()
  if (existing) return existing
  const instanceSecret = randomBytes(32).toString('hex')
  const config: ServiceConfig = {
    port: portAsked() ?? PORTS.base,
    network: false,
    instanceSecret,
    adminKey: adminKey(instanceSecret),
    sessionSecret: randomBytes(32).toString('base64url'),
  }
  const file = settingsFile()
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const whole = `${file}.${process.pid}.tmp`
  writeFlushed(whole, JSON.stringify(config, null, 1))
  if (makeOnce(whole, file)) return readConfig() ?? config
  // Another program made them first, and those are the settings
  const theirs = readConfig()
  if (!theirs) throw new Problem(`It’s settings in ${file} were removed while they were being read.`, 'settings', 'Run `it setup` again.')
  return theirs
}

/**
 * Turns the network on or off in the settings, which are otherwise left as the file has them.
 * `tailnet` says that, on, it is the person's tailnet alone that is answered, and `internet`
 * that it is every address the machine has, the internet's included. Neither is kept once the
 * network is off, and the tailnet alone goes before the internet where both are asked.
 * The running service looks there every second, and opens its door anew when this has changed.
 * False where there are no settings to change.
 */
export function noteNetwork(network: boolean, tailnet = false, internet = false): boolean {
  const config = kept()
  // The tailnet alone and the internet are ways of being on, and are not kept once the network is off
  const only = network && tailnet
  const wide = network && !only && internet
  if (config && (config.network !== network || (config.tailnet === true) !== only || (config.internet === true) !== wide)) {
    const { tailnet: _, internet: __, ...rest } = config
    writeWhole(settingsFile(), { ...rest, network, ...(only ? { tailnet: true } : {}), ...(wide ? { internet: true } : {}) })
  }
  return config !== null
}

/**
 * The name a machine has on its tailnet, as It keeps it for https: parts of lower-case letters,
 * digits and hyphens joined by dots, as Tailscale gives it. A name of that shape is all the door
 * takes, so that what the settings say is a name and nothing else.
 */
export const HTTPS_NAME = /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/
/** Writes the name It answers at over https on the tailnet, or that it answers at none. True where there were settings to write it in. */
export function noteHttps(name: string | undefined): boolean {
  const config = kept()
  if (config && config.https !== name) {
    const { https: _, ...rest } = config
    writeWhole(settingsFile(), { ...rest, ...(name ? { https: name } : {}) })
  }
  return config !== null
}

/** Notes what was last loaded into the backend, and which release ran, beside settings that are otherwise left as the file has them. */
export function noteLoaded(loaded: Pick<ServiceConfig, 'functions' | 'backend'>): void {
  const config = kept()
  if (config) writeWhole(settingsFile(), { ...config, ...loaded })
}

/**
 * What the door shows the backend with a request about a session. The backend is given the same
 * words as a setting, and answers such a request only when it carries them: a browser that
 * reaches the backend's own port, with nothing of the door's in between, is answered nothing.
 */
export const doorKey = (config: ServiceConfig): string => createHmac('sha256', config.sessionSecret).update('it-door').digest('base64url')
