// The check of every part's types (scripts/typecheck.mjs): that it misses no part, says what is
// wrong in each of them, and is never led by the record of its last run to pass what is wrong
// now. The parts checked here are two small ones, of which one imports the other's source.
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PARTS, typecheck } from '../scripts/typecheck.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let at
const write = (file, text) => writeFileSync(path.join(at, file), text)
const run = async () => {
  let said = ''
  const failed = await typecheck(['shared', 'uses'], at, (words) => {
    said += words
  })
  return { failed, said }
}

beforeEach(() => {
  at = mkdtempSync(path.join(os.tmpdir(), 'it-typecheck-'))
  for (const part of ['shared', 'uses']) {
    mkdirSync(path.join(at, part))
    write(
      `${part}/tsconfig.json`,
      '{ "compilerOptions": { "strict": true, "rootDir": "..", "module": "ESNext", "moduleResolution": "Bundler" }, "include": ["*.ts"] }',
    )
  }
  write('shared/index.ts', 'export const size = 1\n')
  write('uses/index.ts', "import { size } from '../shared/index'\nexport const wide: number = size\n")
})
afterEach(() => rmSync(at, { recursive: true, force: true }))

test('every folder with a tsconfig.json is a part that is checked', () => {
  const files = execFileSync('git', ['ls-files', 'tsconfig.json', '**/tsconfig.json'], { cwd: root, encoding: 'utf8' }).trim().split('\n')
  expect(files.map((file) => path.posix.dirname(file)).sort()).toEqual([...PARTS].sort())
})

test('an error in one part hides none in another, and both are said again when nothing has changed', async () => {
  write('shared/index.ts', 'export const size = 1\nexport const a: string = 2\n')
  write('uses/index.ts', 'export const b: string = 3\n')
  const first = await run()
  expect(first.failed).toEqual(['shared', 'uses'])
  expect(first.said).toMatch(/shared\/index\.ts\(2,14\): error TS2322/)
  expect(first.said).toMatch(/uses\/index\.ts\(1,14\): error TS2322/)
  expect(await run()).toEqual(first)
})

test('a part is checked again when only what it imports from another has changed, though its file says an older date', async () => {
  expect(await run()).toEqual({ failed: [], said: '' })
  write('shared/index.ts', "export const size = 'one'\n")
  utimesSync(path.join(at, 'shared/index.ts'), new Date(0), new Date(0))
  const wrong = await run()
  expect(wrong.failed).toEqual(['uses'])
  expect(wrong.said).toMatch(/uses\/index\.ts\(2,14\): error TS2322/)
  write('shared/index.ts', 'export const size = 2\n')
  expect(await run()).toEqual({ failed: [], said: '' })
})

test('a record that was cut short, as by a run that was stopped, passes nothing that is wrong', async () => {
  write('uses/index.ts', 'export const b: string = 3\n')
  const first = await run()
  const kept = path.join(at, 'node_modules/.cache/typecheck')
  expect(readdirSync(kept)).toHaveLength(2)
  for (const name of readdirSync(kept)) {
    const record = readFileSync(path.join(kept, name))
    writeFileSync(path.join(kept, name), record.subarray(0, record.length / 2))
  }
  expect(await run()).toEqual(first)
})

test('it checks, and does not end well having done nothing, where the checkout is reached through a link', () => {
  // A checkout with no compiler in it, so that every part fails at once
  mkdirSync(path.join(at, 'checkout/scripts'), { recursive: true })
  copyFileSync(path.join(root, 'scripts/typecheck.mjs'), path.join(at, 'checkout/scripts/typecheck.mjs'))
  symlinkSync(path.join(at, 'checkout'), path.join(at, 'link'), 'junction')
  const ran = spawnSync(process.execPath, [path.join(at, 'link/scripts/typecheck.mjs')], { encoding: 'utf8' })
  expect(ran.stdout).toContain(`The types do not pass in ${PARTS.join(', ')}`)
  expect(ran.status).toBe(1)
})
