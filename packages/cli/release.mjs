// Builds the standalone programs: one file for each system, with nothing else to install.
//   node packages/cli/release.mjs --native=packages/it/dist/release [--tag=v0.2.0]
// Each carries It's native program for its system, out of the folder packages/it/build.mjs leaves
// them in, and puts it at its place once it is installed (`src/native.ts`).
// With a tag, the release is refused unless the tag is the version the source says it is.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { signature, unsign } from '../../scripts/unsign.mjs'
import { wrongWith } from '../it/built.mjs'
import { stamp } from './stamp.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const TARGETS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'windows-x64']
// The programs carry a copy of Bun inside them, and the third-party notices say which Bun: the
// version CI pins, in the one build of it that the notices' own record names by what that Bun
// reports of itself. So the programs are built with that build and no other, by hand as on CI,
// and this is looked at before anything is written or removed.
const pinned = /^\s*BUN_VERSION:\s*(\S+)\s*$/m.exec(readFileSync(path.join(here, '../../.github/workflows/it.yml'), 'utf8'))?.[1]
const record = path.join(here, `../../scripts/notices/bun-${pinned}/sources.json`)
let described
try {
  described = JSON.parse(readFileSync(record, 'utf8')).bun.reports
} catch {}
if (typeof described !== 'string' || !described) {
  console.error(
    `the programs are built with the Bun that THIRD_PARTY_NOTICES.md describes, and ${path.relative(process.cwd(), record)} does not say which Bun that is`,
  )
  process.exit(1)
}
const have = execFileSync('bun', ['--revision'], { encoding: 'utf8' }).trim()
if (have !== described) {
  console.error(
    `the programs are built with the Bun that reports itself as ${described}, which is what THIRD_PARTY_NOTICES.md describes, and this Bun reports itself as ${have}`,
  )
  process.exit(1)
}
// One version, said the same in every place: the program's own word for itself, the site's,
// and `latest.json`, which an installed It compares its own with
const { version } = await import('../../scripts/version.mjs')
let VERSION
try {
  VERSION = version()
} catch (e) {
  console.error(e.message)
  process.exit(1)
}
const tag = process.argv.find((word) => word.startsWith('--tag='))?.slice(6)
if (tag !== undefined && tag !== `v${VERSION}`) {
  console.error(`the tag of a release is "v" and its version, and the source says it is ${VERSION}, which the tag ${tag} is not`)
  process.exit(1)
}
// Every native program is looked at before anything is built: one that was left out, or was built
// from another version or for another system, would be found only by whoever installs that system's program.
const natives = {}
const given = process.argv.find((word) => word.startsWith('--native='))?.slice(9)
for (const target of TARGETS) {
  const file = path.resolve(given ?? path.join(here, '../it/dist/release'), `it-native-${target}${target.startsWith('windows') ? '.exe' : ''}`)
  let fault
  try {
    natives[target] = readFileSync(file)
    fault = wrongWith(natives[target], target, VERSION)
  } catch (e) {
    fault = `it cannot be read: ${e.message}. Build it with node packages/it/build.mjs`
  }
  if (fault) {
    console.error(`${file}: ${fault}`)
    process.exit(1)
  }
}
// Each install script must take this release's tag, which is found out before anything is built
const scripts = {}
try {
  for (const name of ['install.sh', 'install.ps1']) scripts[name] = stamp(name, readFileSync(path.join(here, '../../install', name), 'utf8'), `v${VERSION}`)
} catch (e) {
  console.error(e.message)
  process.exit(1)
}
// What each program carries inside it is written first: the add-ons, the tour, and the backend
// functions. The site and the scripts of a page are the native program's, and built with it.
const top = path.join(here, '../..')
const { codexPluginKept } = await import('./addons.mjs')
// Codex ties its approval of It's hooks to every file in the plugin folder, so a release that
// changes one turns the hooks off for everyone who upgrades. That is done only on purpose, by
// changing the fingerprint that addons-pack.mjs records.
if (!codexPluginKept) {
  console.error(
    "Codex's plugin folder is not the one whose fingerprint packages/cli/addons-pack.mjs records, so this release would turn It's hooks off in Codex until each person approves them again",
  )
  process.exit(1)
}
await import('./tour.mjs')
const { carry, packed } = await import('./native.mjs')
const { FUNCTIONS_HASH } = await import('../../scripts/functions.mjs')
const out = path.join(here, 'dist/bin')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const sums = []
for (const target of TARGETS) {
  const name = `it-${target}${target.startsWith('windows') ? '.exe' : ''}`
  carry(natives[target])
  // On Intel and AMD processors Bun has one runtime for each system, which needs SSE4.2 and
  // POPCNT, and the backend program needs no more: both use AVX2 and anything newer only where
  // the processor says it has them. docs/install.md has these minimums, and the install scripts
  // check them.
  // A program Bun builds reads a `.env` file from the folder it is started in, unless it is told
  // not to. It takes its settings from its own environment and nowhere else, so a project's
  // `.env` is not to steer it. A `bunfig.toml` there is not read either: the program would run
  // any script that file names to be loaded first, from whatever folder `it` is run in.
  //
  // The program carries a map from its own code back to the source it was built from, so that
  // an error names the file of the source and the line it was thrown at: that is what the log
  // says of an error nothing caught, and what is counted of one. The source's files are named
  // from the folder Bun is run in, so it is run at the top of the repository, where they are
  // `packages/cli/src/...`. Bun also writes the maps to files beside the program, which are
  // looked at for that and then removed: they are no part of a release.
  //
  // `--splitting` keeps what the source loads later (`import()`) in parts of their own inside the
  // program, each with a map of its own. Without it the program is one text, and a hook, which
  // needs little of it and which an agent waits for after every tool, has to read all of it first.
  execFileSync(
    'bun',
    [
      'build',
      'packages/cli/src/entry.ts',
      '--compile',
      '--no-compile-autoload-dotenv',
      '--no-compile-autoload-bunfig',
      '--minify',
      '--splitting',
      '--format=esm',
      '--sourcemap=linked',
      `--target=bun-${target}`,
      '--outfile',
      path.join(out, name),
    ],
    { cwd: top, stdio: ['ignore', 'ignore', 'inherit'] },
  )
  const maps = readdirSync(out).filter((file) => file.endsWith('.map'))
  const named = maps.flatMap((map) => JSON.parse(readFileSync(path.join(out, map), 'utf8')).sources ?? [])
  // The entry, and a file of a part that is loaded later
  if (!['packages/cli/src/entry.ts', 'packages/cli/src/main.ts'].every((file) => named.includes(file))) {
    console.error(`${name} would not name the files of its source as they are in the repository, so an error in it could not be found there`)
    process.exit(1)
  }
  for (const map of maps) rmSync(path.join(out, map))
  // Bun leaves on the program for an Intel Mac the signature that its own runtime for that
  // system came with, although it has written the bundle into bytes the signature holds hashes
  // of, and a Mac can be expected to end a program whose signature is not its own as it starts.
  // An Intel Mac runs a program that has no signature, and no Mac is part of this build to make
  // a new one. So the signature is taken off, before the program is read for its checksum, and
  // the file is written only where taking it off left a whole program.
  if (target === 'darwin-x64') {
    try {
      const built = readFileSync(path.join(out, name))
      const stale = signature(built)
      writeFileSync(path.join(out, name), unsign(built))
      console.log(
        `unsigned ${name}: removed the ${stale.size} bytes of the signature Bun left on it, which ${stale.wrong} of its ${stale.pages} pages no longer matched`,
      )
    } catch (e) {
      console.error(`the signature Bun leaves on ${name} could not be taken off: ${e.message}`)
      process.exit(1)
    }
  }
  const program = readFileSync(path.join(out, name))
  // What is given out for a Mac is then held, as it was written, to what a Mac asks of it. The
  // program for an Intel Mac carries no signature. The one for Apple silicon, where nothing
  // unsigned runs, carries the signature Bun makes for it once the bundle is in it: one that
  // holds a hash of every page before it, each the page's own.
  if (target.startsWith('darwin')) {
    let fault
    try {
      const signed = signature(program)
      if (target === 'darwin-x64') fault = signed && 'still carries a signature'
      else if (!signed) fault = 'carries no signature, and a Mac with Apple silicon runs nothing unsigned'
      else if (signed.wrong || signed.uncovered)
        fault = `carries a signature that is not its own: ${signed.wrong} of the ${signed.pages} pages it holds a hash of do not have that hash, and ${signed.uncovered} bytes before it have none`
    } catch (e) {
      fault = `cannot be read as a program for a Mac: ${e.message}`
    }
    if (fault) {
      console.error(`${name} ${fault}`)
      process.exit(1)
    }
  }
  // A program without the backend functions in it could start a backend and give it nothing
  // to run. The functions are written into it with their hash beside them, so the hash is there
  // only if they are.
  if (!program.includes(FUNCTIONS_HASH)) {
    console.error(`${name} does not carry the backend functions`)
    process.exit(1)
  }
  // A smaller one would be taken for a native program where it is installed (`installation-home.ts`)
  if (program.length < 32 * 1024 * 1024) {
    console.error(`${name} is too small to be a whole program`)
    process.exit(1)
  }
  sums.push(`${createHash('sha256').update(program).digest('hex')}  ${name}`)
  if (!program.includes(packed(natives[target]))) {
    console.error(`${name} does not carry the native program`)
    process.exit(1)
  }
  console.log(`built ${name}, with a native program of ${Math.ceil(natives[target].length / 1024)} KB`)
}
// The source is left as it is everywhere else, where none is carried
carry()
// The terms and the notices of what the programs include go beside them, so that whoever takes
// a program from here takes those too, and so do the two install scripts. All are in the
// checksums like the programs. The install scripts are given this release's tag, so that each
// downloads from this release alone (`stamp.mjs`).
for (const [name, from] of [
  ['LICENSE.md', 'LICENSE.md'],
  ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md'],
  // The install scripts too, so that a release holds everything an install asks for
  ['install.sh', 'install/install.sh'],
  ['install.ps1', 'install/install.ps1'],
]) {
  if (scripts[name] !== undefined) writeFileSync(path.join(out, name), scripts[name])
  else copyFileSync(path.join(here, '../..', from), path.join(out, name))
  sums.push(
    `${createHash('sha256')
      .update(readFileSync(path.join(out, name)))
      .digest('hex')}  ${name}`,
  )
}
// Which version these are, for an installed It that asks whether a newer one is out. In the
// checksums like everything else, so that an upgrade knows the file it read is the release's.
writeFileSync(path.join(out, 'latest.json'), `${JSON.stringify({ version: VERSION })}\n`)
sums.push(
  `${createHash('sha256')
    .update(readFileSync(path.join(out, 'latest.json')))
    .digest('hex')}  latest.json`,
)
writeFileSync(path.join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`)
