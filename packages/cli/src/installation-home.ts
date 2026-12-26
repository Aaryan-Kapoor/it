// Which It folder a program belongs to, which every command asks before anything else. It is
// apart from what makes and removes an installation (`installation.ts`), so that asking it does
// not load the locks and the service those need.
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { LICENSE } from './carried.generated'

export const INSTALLATION_FILE = 'installation.json'
// The installers write these same bytes before putting the folder on PATH.
export const INSTALLATION = '{"product":"It","format":1,"about":"This folder holds an installation of It."}\n'

// Bun asks the system where this program is the first time that is wanted, and keeps the answer. Linux
// says of a program whose name has been given to another file since, as an update and the laying out
// do (`native.ts`), that it is "it (deleted)". The name is what everything here goes by
if (process.platform === 'linux') process.execPath = process.execPath.replace(/ \(deleted\)$/, '')
const ending = process.platform === 'win32' ? '.exe' : ''
/** The name of It's native program, which everything outside It names, and of this one beside it. */
export const IT = `it${ending}`
export const FULL = `it-full${ending}`
/** The address to name It's program by: `it` in this one's folder, where this is the one beside it. */
export const address = (program = process.execPath): string => (path.basename(program).toLowerCase() === FULL ? path.join(path.dirname(program), IT) : program)
/** No native program is as large as this, and none of this kind as small: the runtime in it alone is more. It is what tells the two apart, and `release.mjs` holds them to it. */
export const WHOLE_LEAST = 32 * 1024 * 1024
/**
 * The file of this very program, for starting it as the runtime that is inside it (`BUN_BE_BUN`).
 * One that was started as `it` may have given that name to the native program since, which has no
 * such runtime. Whatever starts this program so asks here.
 */
export function itself(program = process.execPath): string {
  const size = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0
  const full = path.join(path.dirname(program), FULL)
  return size(program) < WHOLE_LEAST && size(full) >= WHOLE_LEAST ? full : program
}

/** Reading a path must not move a damaged record; explicit ownership checks keep it aside. */
export function installationRecord(folder: string): boolean | undefined {
  const file = path.join(folder, INSTALLATION_FILE)
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return undefined
    if (stat.isFile() && stat.size <= 1024 && readFileSync(file, 'utf8') === INSTALLATION) return true
  } catch {
    // A record that cannot be opened gives no more proof than one with the wrong bytes.
  }
  return false
}

/** A standalone program belongs to its real bin folder. A PATH symlink cannot assign it another home. */
export function installationHome(program = process.execPath, script = program === process.execPath ? process.argv[1] : undefined): string | undefined {
  if (script && /\.(m?js|ts)$/.test(script)) return undefined
  let real: string
  try {
    real = realpathSync(program)
  } catch {
    return undefined
  }
  const bin = path.basename(path.dirname(real))
  if (!/^it(?:-full)?(?:\.exe)?$/i.test(path.basename(real)) || (process.platform === 'win32' ? bin.toLowerCase() : bin) !== 'bin') return undefined
  const folder = path.dirname(path.dirname(real))
  // A missing or unreadable marker gives no proof. The program in its own bin can still
  // be recognised with its installed terms, including after an older updater replaced it.
  // A bare program copied to /usr/local/bin keeps the usual default home.
  if (!installationRecord(folder) && !legacyInstallation(folder, real, script)) return undefined
  // A folder junction is the same installation, but its spelling is what PATH and the
  // service registration retain. An executable symlink alone never assigns another home.
  const named = path.resolve(program)
  const namedFolder = path.dirname(path.dirname(named))
  try {
    if (lstatSync(named).isFile() && path.basename(path.dirname(named)).toLowerCase() === 'bin' && realpathSync(namedFolder) === folder) return namedFolder
  } catch {}
  return folder
}

/** The running program and its installed terms identify a legacy home. JSON shapes alone do not. */
export function legacyInstallation(folder: string, program = process.execPath, script = program === process.execPath ? process.argv[1] : undefined): boolean {
  if (script && /\.(m?js|ts)$/.test(script)) return false
  try {
    const bin = path.join(folder, 'bin')
    const executable = path.join(bin, IT)
    return (
      lstatSync(executable).isFile() &&
      realpathSync(bin) === path.join(realpathSync(folder), 'bin') &&
      realpathSync(executable) === realpathSync(address(program)) &&
      lstatSync(path.join(folder, 'LICENSE.md')).isFile() &&
      readFileSync(path.join(folder, 'LICENSE.md'), 'utf8') === LICENSE &&
      lstatSync(path.join(folder, 'THIRD_PARTY_NOTICES.md')).isFile()
    )
  } catch {
    return false
  }
}
