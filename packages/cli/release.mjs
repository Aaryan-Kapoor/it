// Builds the standalone programs: one file for each system, with nothing else to install.
//   node packages/cli/release.mjs [--tag=v0.2.0]
// With a tag, the release is refused unless the tag is the version the source says it is.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { signature, unsign } from '../../scripts/unsign.mjs'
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
// Each install script must take this release's tag, which is found out before anything is built
const scripts = {}
try {
  for (const name of ['install.sh', 'install.ps1']) scripts[name] = stamp(name, readFileSync(path.join(here, '../../install', name), 'utf8'), `v${VERSION}`)
} catch (e) {
  console.error(e.message)
  process.exit(1)
}
// What each program carries inside it is written first: the add-ons, the tour, the site, and
// the backend functions. The site and the script every page is given are built here, from the
// source as it is now: a site built before the last change to it would be packed as it was.
const top = path.join(here, '../..')
execFileSync(process.execPath, [path.join(top, 'packages/runtime/build.mjs')], { cwd: top, stdio: ['ignore', 'ignore', 'inherit'] })
execFileSync('npm', ['run', '-s', 'build', '-w', 'web'], { cwd: top, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' })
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
await import('./site.mjs')
const { FUNCTIONS_HASH } = await import('../../scripts/functions.mjs')
const out = path.join(here, 'dist/bin')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const sums = []
for (const target of TARGETS) {
  const name = `it-${target}${target.startsWith('windows') ? '.exe' : ''}`
  // The programs for Linux and Windows on Intel and AMD processors carry Bun's baseline runtime,
  // which needs SSE4.2 and POPCNT, where its other runtime needs AVX2. The backend program needs
  // no more than the baseline: it uses AVX2 and anything newer only where the processor says it
  // has them. Bun builds one runtime for an Intel Mac, which needs AVX2, and gives it out under
  // both names, so that program is built from it by the name that says so. docs/install.md has
  // these minimums, and the install scripts check them. The variant is named outright, since
  // without one Bun takes the one it was itself built as, and two builders could differ.
  const compileTarget = `bun-${target}${target === 'darwin-x64' ? '-modern' : target.endsWith('-x64') ? '-baseline' : ''}`
  // A program Bun builds reads a `.env` file from the folder it is started in, unless it is told
  // not to. It takes its settings from its own environment and nowhere else, so a project's
  // `.env` is not to steer it. And in a folder this account may not list, the program Bun 1.3
  // builds starts with no environment at all: no IT_HOME, no HOME, no CODEX_THREAD_ID. Started
  // in It's own folder by an account kept out of it, it then looked for It in the wrong place
  // and said to run `it setup`. A `bunfig.toml` there is not read either: the program would
  // run any script that file names to be loaded first, from whatever folder `it` is run in.
  //
  // The program carries a map from its own code back to the source it was built from, so that
  // an error names the file of the source and the line it was thrown at: that is what the log
  // says of an error nothing caught, and what is counted of one. The source's files are named
  // from the folder Bun is run in, so it is run at the top of the repository, where they are
  // `packages/cli/src/...`. Bun also writes the map to a file beside the program, which is
  // looked at for that and then removed: it is no part of a release.
  //
  // A package that asks for the folder it is in is told the one Bun keeps the program's own
  // files in as it runs. Bun would write in the folder on this machine, and then the same
  // source would give another program in every folder, each with that folder's name in it.
  const inside = target.startsWith('windows') ? 'B:\\~BUN\\root' : '/$bunfs/root'
  execFileSync(
    'bun',
    [
      'build',
      'packages/cli/src/main.ts',
      '--compile',
      '--no-compile-autoload-dotenv',
      '--no-compile-autoload-bunfig',
      '--minify',
      '--sourcemap=linked',
      `--define=__dirname=${JSON.stringify(inside)}`,
      `--target=${compileTarget}`,
      '--outfile',
      path.join(out, name),
    ],
    { cwd: top, stdio: ['ignore', 'ignore', 'inherit'] },
  )
  const map = path.join(out, 'main.js.map')
  let named
  try {
    named = JSON.parse(readFileSync(map, 'utf8')).sources
  } catch {}
  if (!Array.isArray(named) || !named.includes('packages/cli/src/main.ts')) {
    console.error(`${name} would not name the files of its source as they are in the repository, so an error in it could not be found there`)
    process.exit(1)
  }
  rmSync(map, { force: true })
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
  // Nor does it name the folder it was built in
  if (program.includes(path.resolve(top))) {
    console.error(`${name} names the folder it was built in, so another folder would give another program`)
    process.exit(1)
  }
  // A program without the backend functions in it could start a backend and give it nothing
  // to run. The functions are written into it with their hash beside them, so the hash is there
  // only if they are.
  if (!program.includes(FUNCTIONS_HASH)) {
    console.error(`${name} does not carry the backend functions`)
    process.exit(1)
  }
  sums.push(`${createHash('sha256').update(program).digest('hex')}  ${name}`)
  console.log(`built ${name}`)
}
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
