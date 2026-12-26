// Builds everything the program carries, and then the program: what `npm run generate` runs.
//   npm run generate [-- --fresh]
// The site, with the check of its types, and the backend functions take nearly all of the time.
// They are made at the same time, and are left as they are where nothing they are made from has
// changed (scripts/kept.mjs). The rest takes a moment and is made every time. With --fresh, and
// on CI, everything is made.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kept } from './kept.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
/** Runs a command line to its end. One that fails has said why itself. */
const run = (line) =>
  new Promise((resolve, reject) => {
    const child = spawn(line, { cwd: root, stdio: 'inherit', shell: true })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`\`${line}\` failed`))))
  })

// The site's tests read the script that is placed in every page, so it is there before their types are checked
await import('../packages/runtime/build.mjs')
try {
  const left = await kept(root, Boolean(process.env.CI) || process.argv.includes('--fresh'), async () => {
    const ended = await Promise.allSettled([run('npm run -s build -w web'), run('node scripts/functions.mjs')])
    const failed = ended.filter((one) => one.status === 'rejected').map((one) => one.reason.message)
    if (failed.length) throw new Error(failed.join('\n'))
  })
  if (left) console.log('the site and the backend functions: nothing they are made from has changed')
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
await import('../packages/cli/build.mjs?functions=written')
