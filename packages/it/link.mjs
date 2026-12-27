#!/usr/bin/env node
// What rustc asks of a C compiler when it links, asked of Zig, which has with it what macOS and
// Windows programs are linked against. rustc is told of it by build.mjs, one name for each system:
//   link.mjs <Zig's name for the system> <what rustc says>
// Some of what rustc says is for the libraries another compiler brings, and Zig has them under
// other names or by itself.
import { spawnSync } from 'node:child_process'

const [target, ...words] = process.argv.slice(2)
const OTHERWISE = new Map([
  // Rust's own library asks for it on a Mac and this program uses nothing of it. Zig has no list of what is in it
  ['-liconv', null],
  ['-nodefaultlibs', null],
  // On Windows Zig brings the start of a C program and the C library by itself
  ['-nolibc', null],
  ['-static-libgcc', null],
  ['-m64', null],
  ['-lmingw32', null],
  ['-lmingwex', null],
  ['-lmsvcrt', null],
  ['--unwindlib=libunwind', '-lunwind'],
  ['-lsynchronization', '-lapi-ms-win-core-synch-l1-2-0'],
])
const given = words.map((word) => (OTHERWISE.has(word) ? OTHERWISE.get(word) : word)).filter((word) => word !== null)
const ran = spawnSync(process.env.IT_ZIG, ['cc', '-target', target, ...given], { stdio: 'inherit' })
if (ran.error) console.error(`Zig could not be started: ${ran.error.message}`)
process.exit(ran.status ?? 1)
