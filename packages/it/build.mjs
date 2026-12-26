// Builds It's native program.
//   node packages/it/build.mjs --here         for this computer, into packages/it/dist, as `npm run generate` does
//   node packages/it/build.mjs --key          says what the first is kept by: one name for all it is built from
//   node packages/it/build.mjs [<system> …]   for the systems it is given out for, into packages/it/dist/release
// Both need rustup, which fetches the Rust that rust-toolchain.toml names. The first is what the
// tests start, and does nothing where all it is built from is as it was the last time.
//
// The second is run on Linux, for every system there. The programs for Linux are linked by Rust's
// own linker and hold all they need. Those for macOS and Windows are linked by Zig, which is one
// download with everything in it: no Mac, no Windows and nothing of Apple's or Microsoft's is part
// of the build. It is fetched here, and checked, unless IT_ZIG names one of the same version.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { wrongWith } from './built.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '../..')
/** The Zig it is linked with, for Linux on an Intel or AMD processor, and the checksum ziglang.org publishes for it. */
export const ZIG = { version: '0.17.1', sha256: '3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a' }
/** Each system as a release names it, as Rust does, and as Zig does where it links. */
export const SYSTEMS = {
  'linux-x64': { rust: 'x86_64-unknown-linux-musl' },
  'linux-arm64': { rust: 'aarch64-unknown-linux-musl' },
  'darwin-x64': { rust: 'x86_64-apple-darwin', zig: 'x86_64-macos' },
  'darwin-arm64': { rust: 'aarch64-apple-darwin', zig: 'aarch64-macos' },
  'windows-x64': { rust: 'x86_64-pc-windows-gnullvm', zig: 'x86_64-windows-gnu' },
}

async function zig() {
  const named = process.env.IT_ZIG
  const kept = path.join(here, '.zig', ZIG.version)
  const program = named || path.join(kept, 'zig')
  if (!named && !existsSync(program)) {
    if (process.platform !== 'linux' || process.arch !== 'x64')
      throw new Error(`Zig ${ZIG.version} is fetched only on Linux x64: put it here yourself and name it in IT_ZIG`)
    const name = `zig-x86_64-linux-${ZIG.version}.tar.xz`
    const answer = await fetch(`https://ziglang.org/download/${ZIG.version}/${name}`)
    if (!answer.ok) throw new Error(`Zig could not be fetched: ${answer.status}`)
    const bytes = Buffer.from(await answer.arrayBuffer())
    const have = createHash('sha256').update(bytes).digest('hex')
    if (have !== ZIG.sha256) throw new Error(`what was fetched as ${name} has the checksum ${have}, and not the one written here`)
    rmSync(kept, { recursive: true, force: true })
    mkdirSync(kept, { recursive: true })
    execFileSync('tar', ['xJf', '-', '-C', kept, '--strip-components=1'], { input: bytes })
  }
  const version = execFileSync(program, ['version'], { encoding: 'utf8' }).trim()
  if (version !== ZIG.version) throw new Error(`the native program is linked with Zig ${ZIG.version}, which the notices describe, and ${program} is ${version}`)
  return program
}

/**
 * What it carries is written first, and is part of what it is built from: the scripts of a page
 * and the site, built from their source as it is now, and what the two programs share.
 */
function carry() {
  const run = (...words) => execFileSync(process.execPath, words, { cwd: root, stdio: ['ignore', 2, 2] })
  run(path.join(root, 'packages/runtime/build.mjs'))
  execFileSync('npm', ['run', '-s', 'build', '-w', 'web'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' })
  run(path.join(here, 'site.mjs'))
  run(path.join(here, 'carry.mjs'), root)
}

/** One name for everything the program is built from, as it is now. */
export function builtFrom() {
  const hash = createHash('sha256').update(`${process.platform} ${process.arch}`)
  const files = [
    'Cargo.toml',
    'Cargo.lock',
    'rust-toolchain.toml',
    '.cargo/config.toml',
    // What it carries of the site and of the scripts of a page is written there by their own builds
    ...['src', 'assets'].flatMap((folder) => readdirSync(path.join(here, folder), { recursive: true }).map((file) => path.join(folder, file))),
  ]
  for (const file of files.sort())
    if (statSync(path.join(here, file)).isFile())
      hash.update(`\n${file.replaceAll('\\', '/')}\n`).update(readFileSync(path.join(here, file), 'latin1').replaceAll('\r\n', '\n'))
  return hash.digest('hex')
}
function buildHere() {
  carry()
  const end = process.platform === 'win32' ? '.exe' : ''
  const program = path.join(here, 'dist', `it${end}`)
  const note = path.join(here, 'dist', 'it.from')
  const from = builtFrom()
  if (existsSync(program) && existsSync(note) && readFileSync(note, 'utf8') === from) return
  try {
    // With what only a test needs of it (`src/serve/lab.rs`), which is in no program that is given out
    execFileSync('cargo', ['build', '--release', '--locked', '--features', 'lab'], {
      cwd: here,
      env: { ...process.env, IT_RELEASE: undefined, CARGO_TARGET_DIR: path.join(here, 'target') },
      stdio: 'inherit',
    })
  } catch (err) {
    if (err.code === 'ENOENT')
      throw new Error(
        "It's native program is written in Rust, and there is no cargo on this computer's PATH. Install Rust from https://rustup.rs, and run this again.",
      )
    throw err
  }
  mkdirSync(path.dirname(program), { recursive: true })
  copyFileSync(path.join(here, 'target/release', `it${end}`), program)
  writeFileSync(note, from)
}

async function build(systems) {
  const rust = /^channel = "(.+)"$/m.exec(readFileSync(path.join(here, 'rust-toolchain.toml'), 'utf8'))[1]
  const rustc = execFileSync('rustc', ['--version'], { cwd: here, encoding: 'utf8' }).trim()
  if (rustc.split(' ')[1] !== rust)
    throw new Error(`the native program is built with Rust ${rust}, which the notices describe, and what runs as rustc here is ${rustc}`)
  const { version } = await import(pathToFileURL(path.join(root, 'scripts/version.mjs')).href)
  carry()
  const dist = path.join(here, 'dist/release')
  rmSync(dist, { recursive: true, force: true })
  mkdirSync(dist, { recursive: true })
  // Any other build runs nowhere but in a folder IT_HOME names, so that none is ever tried on a person's own It
  const env = { ...process.env, IT_RELEASE: '1', CARGO_TARGET_DIR: path.join(here, 'target') }
  // rustc starts the linker by one name with no words before its own, so each system has a small script for it
  const linkers = path.join(here, 'target', 'link')
  for (const system of systems) {
    const { zig: target } = SYSTEMS[system]
    if (!target) continue
    env.IT_ZIG ??= await zig()
    mkdirSync(linkers, { recursive: true })
    const file = path.join(linkers, target)
    writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${path.join(here, 'link.mjs')}' ${target} "$@"\n`)
    chmodSync(file, 0o755)
    env[`CARGO_TARGET_${SYSTEMS[system].rust.toUpperCase().replaceAll('-', '_')}_LINKER`] = file
  }
  // What names a place in the source names it from the top of this folder or of Cargo's, and
  // never by the folders of the computer it was built on. Words of the builder's own for rustc are left out.
  delete env.RUSTFLAGS
  delete env.CARGO_ENCODED_RUSTFLAGS
  const cargoHome = path.resolve(here, env.CARGO_HOME ?? path.join(os.homedir(), '.cargo'))
  const named = JSON.stringify([`--remap-path-prefix=${cargoHome}=cargo`, `--remap-path-prefix=${here}=it`])
  const rusts = systems.map((system) => SYSTEMS[system].rust)
  // All at once, so that every processor has something to do: the last step of each uses one. For a
  // Mac rustc warns that Apple's own SDK is not there, which nothing here is linked against
  execFileSync('cargo', ['build', '--release', '--locked', ...rusts.flatMap((rust) => ['--target', rust, '--config', `target.${rust}.rustflags=${named}`])], {
    cwd: here,
    env,
    stdio: 'inherit',
  })
  for (const system of systems) {
    const end = system.startsWith('windows') ? '.exe' : ''
    const file = path.join(dist, `it-native-${system}${end}`)
    copyFileSync(path.join(env.CARGO_TARGET_DIR, SYSTEMS[system].rust, 'release', `it${end}`), file)
    const program = readFileSync(file)
    const wrong = wrongWith(program, system, version())
    if (wrong) throw new Error(`${file}: ${wrong}`)
    console.log(`built ${path.basename(file)}, ${Math.ceil(program.length / 1024)} KB`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--key')) {
    carry()
    console.log(builtFrom())
    process.exit()
  }
  const asked = process.argv.slice(2).filter((word) => word !== '--here')
  const unknown = asked.find((system) => !SYSTEMS[system])
  if (unknown !== undefined) {
    console.error(`${unknown} is no system It is given out for: ${Object.keys(SYSTEMS).join(', ')}`)
    process.exit(2)
  }
  await (process.argv.includes('--here') ? Promise.resolve().then(buildHere) : build(asked.length ? asked : Object.keys(SYSTEMS))).catch((err) => {
    console.error(err.message)
    process.exit(1)
  })
}
