// What the third-party notices say of It's native program, which each standalone one carries.
//
// It is built from the Rust in packages/it with the packages its Cargo.lock names, and it holds
// parts of what it is built with: Rust's own standard library, and what Zig and Rust link a program
// against on each system. The check of the notices runs where no Rust and no Zig is, so the words
// of each license are kept in scripts/notices/native, and `sources.json` beside them says what each
// is of, at which version and from where. What is kept is held to Cargo.lock and to the versions
// the build names: another package, or another version of anything, stops the notices from being
// written until its words are kept too.
//
//   node scripts/notices-native.mjs <Cargo's folder> <Zig's folder>
//
// keeps them anew, out of a computer that has just built the native program (packages/it/build.mjs).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ZIG } from '../packages/it/build.mjs'
import { fence } from './notices-runtime.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

/** The packages a Cargo.lock names, but for the native program itself, which has no source there: each as its name and version. */
export const locked = (lock) =>
  [...lock.matchAll(/^\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"\nsource = /gm)].map(([, name, version]) => `${name}-${version}`).sort()
/** The version of Rust the native program is built with. */
export const rustOf = (toolchain) => /^channel = "([^"]+)"$/m.exec(toolchain)?.[1]

/** The section of the notices, or an error that says what is not kept. */
export function nativeNotice(
  kept = path.join(root, 'scripts/notices/native'),
  { lock = read(path.join(root, 'packages/it/Cargo.lock')), rust = rustOf(read(path.join(root, 'packages/it/rust-toolchain.toml'))), zig = ZIG.version } = {},
) {
  const sources = JSON.parse(read(path.join(kept, 'sources.json')))
  const again = 'keep the words of what the native program is built from again, with scripts/notices-native.mjs'
  if (sources.rust !== rust || sources.zig !== zig)
    throw new Error(
      `the native program is built with Rust ${rust} and Zig ${zig}, and scripts/notices/native is of Rust ${sources.rust} and Zig ${sources.zig}: ${again}`,
    )
  const want = locked(lock)
  const have = sources.packages.map((p) => `${p.name}-${p.version}`).sort()
  if (!want.length || want.join() !== have.join())
    throw new Error(`the native program is built from ${want.join(', ')}, and scripts/notices/native has the words of ${have.join(', ')}: ${again}`)
  const all = [...sources.packages, ...sources.beside]
  const files = readdirSync(kept).filter((name) => name !== 'sources.json')
  const stray = files.find((name) => !all.some((one) => one.text === name))
  if (stray) throw new Error(`scripts/notices/native/${stray} is of nothing that sources.json names`)
  const words = (one) => {
    const text = existsSync(path.join(kept, one.text)) ? read(path.join(kept, one.text)).trimEnd() : ''
    if (!text) throw new Error(`no license text is kept for ${one.name} ${one.version}: ${again}`)
    return [`#### ${one.name} ${one.version}`, '', `License: ${one.license}.${one.what ? ` ${one.what}` : ''} Source: <${one.source}>.`, '', fence(text), '']
  }
  return [
    '## The native program inside the standalone programs',
    '',
    `A standalone program carries It's native one, which it puts in its own place once it is installed. That is built from \`packages/it\` in It's source, with Rust ${rust} and, for macOS and Windows, linked by Zig ${zig}. What is given out holds the packages below and parts of what it is built with. Where a license gives a choice that has the MIT License in it, it is used under that one. The words are given for each.`,
    '',
    '### Packages it is built from',
    '',
    ...sources.packages.flatMap(words),
    '### What it is built with',
    '',
    ...sources.beside.flatMap(words),
  ]
}

/** The parts of Rust's standard library that are packages of others and are linked into a program, as the native program has them. */
const INSIDE_STD = ['addr2line', 'adler2', 'cfg-if', 'gimli', 'hashbrown', 'libc', 'memchr', 'miniz_oxide', 'object', 'rustc-demangle']

function keep(cargo, zig) {
  const kept = path.join(root, 'scripts/notices/native')
  const crate = path.join(root, 'packages/it')
  const rust = rustOf(read(path.join(crate, 'rust-toolchain.toml')))
  rmSync(kept, { recursive: true, force: true })
  mkdirSync(kept, { recursive: true })
  const put = (name, text) => {
    writeFileSync(path.join(kept, name), `${text.replace(/\r\n/g, '\n').trimEnd()}\n`)
    return name
  }
  const registry = path.join(cargo, 'registry/src')
  const folders = readdirSync(registry).map((index) => path.join(registry, index))
  const packages = locked(read(path.join(crate, 'Cargo.lock'))).map((full) => {
    const dir = folders.map((folder) => path.join(folder, full)).find((at) => existsSync(at))
    if (!dir) throw new Error(`${full} is not in ${registry}: build the native program there first`)
    const manifest = read(path.join(dir, 'Cargo.toml'))
    const said = (key) => new RegExp(`^${key} = "([^"]+)"$`, 'm').exec(manifest)?.[1]
    const license = said('license') ?? ''
    // Under the MIT License where that is one of those it is given under, and otherwise under the one it has, which is looked at first and named here
    const words = readdirSync(dir).find((name) => (/\bMIT\b/.test(license) ? /^licen[cs]e[-_.]mit(\.\w+)?$/i : /^licen[cs]e(\.\w+)?$/i).test(name))
    if (!words || !(/\bMIT\b/.test(license) || license === 'BSD-3-Clause'))
      throw new Error(`${full} is under ${license || 'no license it names'}, and is not looked at yet: read its license, and say here what goes in the notices`)
    return {
      name: said('name'),
      version: said('version'),
      license: said('license'),
      source: said('repository') ?? `https://crates.io/crates/${said('name')}`,
      text: put(`${full}.txt`, read(path.join(dir, words))),
    }
  })
  // Rust says in one page what its standard library is made of, with the words of each license, and in
  // another what all of Rust is made of, which also has the packages the first leaves out
  const sysroot = execFileSync('rustc', ['--print', 'sysroot'], { cwd: crate, encoding: 'utf8' }).trim()
  const plain = (html) => html.replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  const pages = ['COPYRIGHT-library.html', 'COPYRIGHT.html'].map((name) =>
    read(path.join(sysroot, 'share/doc/rust', name))
      .split(/<h3[^>]*>/)
      .slice(1),
  )
  const inside = INSIDE_STD.flatMap((name) => {
    const found = pages.map((crates) => crates.filter((part) => new RegExp(`^📦 ${name}-[0-9]`).test(part))).find((some) => some.length) ?? []
    if (!found.length) throw new Error(`Rust's page says nothing of ${name}: look at what its standard library is made of now`)
    return found.map((part) => {
      const title = plain(part.slice(0, part.indexOf('</h3>'))).replace('📦 ', '')
      const words = [...part.matchAll(/<summary>(.*?)<\/summary>\s*<pre>([\s\S]*?)<\/pre>/g)]
      const mit = words.find(([, file]) => /mit/i.test(file)) ?? words.find(([, file]) => /licen[cs]e/i.test(file))
      if (!mit) throw new Error(`Rust's page gives no words for ${title}`)
      const by = /<p><b>Authors:<\/b>(.*?)<\/p>/.exec(part)?.[1].trim()
      return `${title}${by ? `, by ${plain(by)}` : ''}\n\n${plain(mit[2]).trim()}`
    })
  })
  const licenses = (name) => read(path.join(sysroot, 'share/doc/rust/licenses', name)).trim()
  const zigs = (file) => read(path.join(zig, file))
  const beside = [
    {
      name: "Rust's standard library",
      version: rust,
      license: 'MIT OR Apache-2.0, with parts under Unicode-3.0 and Apache-2.0 WITH LLVM-exception',
      source: 'https://github.com/rust-lang/rust',
      text: put(
        'rust-standard-library.txt',
        [
          'Copyright (c) The Rust Project Developers (see https://thanks.rust-lang.org)',
          licenses('MIT.txt'),
          'For library/core/src/unicode: Copyright 1991-2024 Unicode, Inc',
          licenses('Unicode-3.0.txt'),
          'For the parts from LLVM: Copyright 2003-2019 University of Illinois at Urbana-Champaign',
          licenses('Apache-2.0.txt'),
          licenses('LLVM-exception.txt'),
        ].join('\n\n'),
      ),
    },
    {
      name: "Packages inside Rust's standard library",
      version: rust,
      license: 'as given for each',
      source: 'https://github.com/rust-lang/rust/tree/master/library',
      text: put('rust-standard-library-packages.txt', inside.join(`\n\n${'-'.repeat(80)}\n\n`)),
    },
    {
      name: 'musl',
      version: 'as Rust brings it',
      license: 'MIT',
      what: 'In the programs for Linux.',
      source: 'https://musl.libc.org',
      text: put('musl.txt', zigs('lib/libc/musl/COPYRIGHT')),
    },
    {
      name: 'Zig',
      version: ZIG.version,
      license: 'MIT',
      what: 'Its compiler support library, in the programs for macOS and Windows.',
      source: 'https://ziglang.org',
      text: put('zig.txt', zigs('LICENSE')),
    },
    {
      name: 'MinGW-w64',
      version: `as Zig ${ZIG.version} brings it`,
      license: 'several, given here',
      what: 'In the program for Windows.',
      source: 'https://www.mingw-w64.org',
      text: put('mingw-w64.txt', zigs('lib/libc/mingw/COPYING')),
    },
    {
      name: 'LLVM libunwind',
      version: `as Zig ${ZIG.version} brings it`,
      license: 'Apache-2.0 WITH LLVM-exception',
      what: 'In the program for Windows, and as Rust brings it in those for Linux.',
      source: 'https://github.com/llvm/llvm-project',
      text: put('llvm-libunwind.txt', `${licenses('Apache-2.0.txt')}\n\n${licenses('LLVM-exception.txt')}`),
    },
  ]
  writeFileSync(path.join(kept, 'sources.json'), `${JSON.stringify({ rust, zig: ZIG.version, packages, beside }, null, 2)}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cargo, zig] = process.argv.slice(2)
  if (!cargo || !zig) {
    console.error("Usage: node scripts/notices-native.mjs <Cargo's folder> <Zig's folder>")
    process.exit(2)
  }
  keep(cargo, zig)
  console.log(
    `${nativeNotice().length} lines for the notices, from Rust ${rustOf(read(path.join(root, 'packages/it/rust-toolchain.toml')))} and Zig ${ZIG.version}`,
  )
}
