// How the unit tests' files are shared out (scripts/test-order.mjs): every file is in one part and in one alone.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { longestFirst, parts, seconds } from '../scripts/test-order.mjs'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const files = execFileSync('git', ['ls-files', '*.test.ts', '*.test.mjs'], { cwd: root, encoding: 'utf8' }).trim().split('\n')

const run = (file, project = 'node', order = 0) => ({ file, project, order })
const names = (runs) => runs.map(({ file, project }) => `${file} ${project}`)

test.each(['linux', 'darwin', 'win32'])('on %s every test file is in one part and in no other, whatever order the files are found in', (platform) => {
  // One of them is run by three projects between them, each a part of its tests
  const runs = files.flatMap((file) => (file.endsWith('/connector.test.ts') ? ['a', 'b', 'c'].map((project) => run(file, project, 1)) : [run(file)]))
  for (const count of [1, 2, 3, 4]) {
    const cut = parts(runs, count, platform).map(names)
    expect(cut).toHaveLength(count)
    expect(cut.flat().sort()).toEqual(names(runs).sort())
    expect(parts([...runs].reverse(), count, platform).map(names)).toEqual(cut)
  }
})

test('the longest is begun first, a file nobody has timed is run as a short one, and a later group stays later', () => {
  const [serve, connector] = ['packages/cli/serve.test.ts', 'packages/cli/connector.test.ts']
  expect(names(longestFirst([run('a.test.ts'), run(serve), run(connector)], 'linux'))).toEqual([`${connector} node`, `${serve} node`, 'a.test.ts node'])
  expect(names(longestFirst([run(connector, 'late', 1), run('a.test.ts')], 'linux'))).toEqual(['a.test.ts node', `${connector} late`])
  expect(seconds('a.test.ts')).toBeGreaterThan(0)
})

test('a file that several projects run between them counts for each as its share of the time', () => {
  const file = 'packages/cli/connector.test.ts'
  const cut = longestFirst(
    ['a', 'b', 'c'].map((project) => run(file, project)),
    false,
  )
  expect(cut.map((one) => one.seconds)).toEqual(Array(3).fill(seconds(file, 'linux') / 3))
})

test('every file whose time is written down is there', () => {
  const timed = files.filter((file) => seconds(file, 'linux') !== seconds('a.test.ts') || seconds(file, 'win32') !== seconds('a.test.ts'))
  expect(timed).toContain('packages/cli/connector.test.ts')
  for (const file of timed) expect(existsSync(path.join(root, file)), file).toBe(true)
})

test('the first part is given fewer files, for what it runs beside them', () => {
  const [first, second] = parts(
    files.map((file) => run(file)),
    2,
    'linux',
  ).map((part) => part.reduce((sum, one) => sum + one.seconds, 0))
  expect(second - first).toBeGreaterThan(300)
})
