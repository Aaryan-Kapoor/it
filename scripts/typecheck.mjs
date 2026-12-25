// Checks the types of every part of It, all parts at the same time, and says every error in
// each of them. It fails where any part has one.
//   node scripts/typecheck.mjs
//
// Each part leaves a record in node_modules/.cache of what was checked, by which only what a
// change can reach is checked again. `tsc -p` still reads every file, and compares what the files
// say. A record of another compiler or other options, or one that cannot be read, is not used.
// `npm ci` deletes them all. A record misses one thing: that a JavaScript file imported only for
// what it does (`import './x.mjs'`) has come or gone. Nothing here imports one so.
//
// The record is named here and not in the tsconfig.json files, where `tsc -b` would use it too.
// That goes by the dates of the files, so with a record it can pass a part whose types are wrong.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const compiler = path.join(root, 'node_modules/typescript-7/bin/tsc')
/** Every folder with a tsconfig.json, in the order that what is wrong in them is said. */
export const PARTS = ['packages/protocol', 'packages/runtime', 'packages/cli', 'packages/content', 'convex', 'web']

/** Checks one part, and gives what the compiler said and whether it passed. A compiler that could not start or was stopped has not passed. */
function check(part, at) {
  const record = path.join(at, 'node_modules/.cache/typecheck', `${part.replaceAll('/', '-')}.tsbuildinfo`)
  const args = ['-p', part, '--noEmit', '--incremental', '--tsBuildInfoFile', record, '--pretty', String(Boolean(process.stdout.isTTY))]
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [compiler, ...args], { cwd: at, stdio: ['ignore', 'pipe', 'pipe'] })
    const said = []
    child.stdout.on('data', (some) => said.push(some))
    child.stderr.on('data', (some) => said.push(some))
    child.on('error', (e) => resolve({ part, passed: false, said: `${e.message}\n` }))
    child.on('close', (code) => resolve({ part, passed: code === 0, said: Buffer.concat(said).toString() }))
  })
}

/** Checks the parts of the checkout at `at`, says what is wrong in them part by part, and gives the parts that did not pass. */
export async function typecheck(parts = PARTS, at = root, say = (words) => process.stdout.write(words)) {
  const failed = []
  for (const checked of parts.map((part) => check(part, at))) {
    const { part, passed, said } = await checked
    say(said)
    if (!passed) failed.push(part)
  }
  if (failed.length > 0) say(`The types do not pass in ${failed.join(', ')}\n`)
  return failed
}

// Told by the name alone: the whole path is another where the checkout is reached through a link
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) process.exitCode = (await typecheck()).length > 0 ? 1 : 0
