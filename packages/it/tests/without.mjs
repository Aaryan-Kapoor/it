// Leaves out each check of the door and of the content service, one at a time, and sees that the
// test fails which docs/what-it-protects.md names for it: a check that nothing fails without is one
// that could be lost and nobody would hear of it.
//   node packages/it/tests/without.mjs [<how a check begins> …]
// After `npm run generate`, whose native program leaves out the check IT_WITHOUT names. What is given
// out has no such thing in it. With IT_E2E_NETWORK=1 the tests that open a door to this machine's network are run too.
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const FOLDERS = ['packages/cli', 'packages/it/tests', 'packages/it/src', 'packages/it/src/serve']
/** The checks by the names they have in the source, each once. */
export function checks() {
  const files = readdirSync(path.join(root, 'packages/it/src'), { recursive: true }).filter((file) => file.endsWith('.rs'))
  const source = files.map((file) => readFileSync(path.join(root, 'packages/it/src', file), 'utf8')).join('\n')
  return [...new Set([...source.matchAll(/\b(?:holds|stops)!\(\s*"([^"]+)"/g)].map((found) => found[1]))].sort()
}
/** What the document says: each check, with the file of its test and the test's own name. */
export function said() {
  const page = readFileSync(path.join(root, 'docs/what-it-protects.md'), 'utf8')
  return [...page.matchAll(/^\| (.+?) \| `([\w.]+)`: (.+?) \|$/gm)].map(([, check, file, test]) => {
    const folder = FOLDERS.find((one) => readdirSync(path.join(root, one)).includes(file))
    if (!folder) throw new Error(`there is no ${file}, which is named for "${check}"`)
    return { check, file: `${folder}/${file}`, test }
  })
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Whether the test fails without the check. */
function fails({ check, file, test }) {
  const [program, words, cwd] = file.endsWith('.rs')
    ? ['cargo', ['test', '--locked', '--features', 'lab', '--lib', test], path.join(root, 'packages/it')]
    : [process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', file, '-t', `${escaped(test)}$`], root]
  return new Promise((resolve) => {
    let text = ''
    const child = spawn(program, words, { cwd, env: { ...process.env, IT_WITHOUT: check, NO_COLOR: '1' }, windowsHide: true })
    for (const from of [child.stdout, child.stderr]) from.on('data', (piece) => (text += piece))
    child.on('close', (code) =>
      resolve(
        code === 0 ? (/^\s+Tests\s+\d+ skipped/m.test(text) ? 'was left out' : 'passes all the same') : /\bfailed\b/i.test(text) ? '' : 'could not be run',
      ),
    )
  })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const asked = process.argv.slice(2)
  const all = said().filter(({ check }) => asked.length === 0 || asked.some((begins) => check.startsWith(begins)))
  let bad = 0
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (let one = all.shift(); one; one = all.shift()) {
        const wrong = await fails(one)
        if (wrong) bad++
        console.log(wrong ? `NOT SO  ${one.check}: "${one.test}" ${wrong}` : `ok      ${one.check}`)
      }
    }),
  )
  process.exit(bad ? 1 : 0)
}
