// Knows whether the site and the backend functions would come out as they already are, so that
// they need not be made again. They are left only where every file they could be made from, the
// packages that are installed, the Node that runs and the settings a bundler takes from the
// environment are as they were when they were made, and so is every file that was made. Files
// are told by what is in them and by their names, never by their dates.
//
// It goes by whole folders, not by what each tool says it read: a file that is new, or that a
// tool reads and does not say so, counts like any other. e2e/generate.test.mjs holds that the
// folders are all there are. A file changed by hand inside node_modules is not noticed.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** The folders that the site, the check of its types and the backend functions are made from. The files at the root count too. */
export const MADE_FROM = ['web', 'convex', 'packages/protocol', 'packages/content', 'install', 'scripts']
const MAKES = ['web/dist', 'packages/cli/src/functions.generated.ts']
const NOT_SOURCE = /^(node_modules|\.git)$|\.tsbuildinfo$/
// What is said by a run is often put into a file at the root, which is changing all the while
const SAID = /\.(log|txt)$/
const SETTINGS = /^(NODE_ENV|BABEL_ENV|VITE_.*|BROWSERSLIST.*)$/
/** How long a run that was stopped is taken to have left something behind that may still be writing. */
const LINGERS = 10 * 60_000

const isFolder = (at) => statSync(at, { throwIfNoEntry: false })?.isDirectory() ?? false
/**
 * Every file and folder at a place and under it, but for what `leave` names in the place itself.
 * None where there is nothing. A folder that holds something left out is not named: the system
 * says it changed whenever that comes or goes, as what is built does.
 */
function under(at, leave) {
  if (!isFolder(at)) return statSync(at, { throwIfNoEntry: false }) ? [at] : []
  const all = readdirSync(at)
  const names = all.filter((name) => name !== leave && !NOT_SOURCE.test(name))
  return [...(names.length === all.length ? [at] : []), ...names.flatMap((name) => under(path.join(at, name)))]
}
/** One word for the names of the files among these, what is in each, and whatever else is given. */
function sumOf(root, all, more = []) {
  const files = all.filter((at) => !isFolder(at)).sort()
  const said = files.map((file) => [path.relative(root, file), createHash('sha256').update(readFileSync(file)).digest('hex')])
  return createHash('sha256')
    .update(JSON.stringify([said, more]))
    .digest('hex')
}
/** Whether It's own packages, as they are installed, are those of this checkout: installed packages can be shared with another. */
function ownPackages(root) {
  const at = path.join(root, 'node_modules/@it')
  return !isFolder(at) || readdirSync(at).every((name) => realpathSync(path.join(at, name)).startsWith(realpathSync(root) + path.sep))
}

/**
 * Leaves the site and the functions as they are and answers true, or has `make` make them and
 * answers false. With `fresh` they are always made.
 */
export async function kept(root, fresh, make) {
  const sources = () => {
    const atRoot = readdirSync(root).filter((name) => !NOT_SOURCE.test(name) && !SAID.test(name) && !isFolder(path.join(root, name)))
    // What a part builds is in a folder `dist` of its own. One further down is a source like any other
    return [...MADE_FROM, ...atRoot, 'node_modules/.package-lock.json'].flatMap((place) => under(path.join(root, place), 'dist'))
  }
  const madeFrom = () => {
    const settings = Object.entries(process.env).filter(([name]) => SETTINGS.test(name))
    return sumOf(root, sources(), [process.version, process.platform, process.arch, settings.sort()])
  }
  const made = () =>
    sumOf(
      root,
      MAKES.flatMap((place) => under(path.join(root, place))),
    )
  // `npm ci` deletes it with the rest of the folder
  const cache = path.join(root, 'node_modules/.cache/generate')
  const record = path.join(cache, 'record.json')
  const last = () => {
    try {
      return JSON.parse(readFileSync(record, 'utf8'))
    } catch {
      return {}
    }
  }
  let from
  try {
    if (ownPackages(root)) from = madeFrom()
  } catch {
    // Something here cannot be read, such as a link to itself, so nothing can be known by it
  }
  if (!fresh && from && last().from === from && last().made === made()) return true

  rmSync(record, { force: true })
  mkdirSync(cache, { recursive: true })
  for (const place of MAKES) mkdirSync(path.join(root, path.dirname(place)), { recursive: true })
  mkdirSync(path.join(root, MAKES[0]), { recursive: true })
  // Another run that has not ended, or was stopped a moment ago, may write among what this one makes
  const alone = readdirSync(cache).every((name) => Date.now() - statSync(path.join(cache, name)).mtimeMs > LINGERS)
  const mark = path.join(cache, `run-${randomUUID()}`)
  writeFileSync(mark, '')
  const began = statSync(mark).ctimeMs
  try {
    await make()
    const makes = made()
    // Nothing is recorded where something changed meanwhile, even if it was then put back: the
    // system notes the time of every change, whatever date a file is given
    const still = from && alone && sources().every((at) => statSync(at).ctimeMs < began) && madeFrom() === from
    if (still) writeFileSync(record, JSON.stringify({ from, made: makes }))
  } finally {
    rmSync(mark, { force: true })
  }
  return false
}
