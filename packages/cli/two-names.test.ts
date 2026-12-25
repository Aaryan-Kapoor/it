// A file that is made once is given its name as a second one, and its first is then taken away.
// Windows can come to refuse for good that such a file be replaced, where anything looked it up
// while it had both names. So nothing may be asked about either name in between, which `rmSync`
// does by itself in Node and in Bun from 1.4 on (`dropName`).
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { dropName, rename } from './src/lib'
import { makeOnce } from './src/serve/config'

let folder: string
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-names-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

/** What was asked of the file system while `run` ran, by the names of the calls that look a file up, or give or take away a name. */
const asked = (run: () => void): string[] => {
  const calls: string[] = []
  const names = ['linkSync', 'unlinkSync', 'rmSync', 'statSync', 'lstatSync', 'renameSync'] as const
  const real = names.map((name) => fs[name])
  for (const name of names)
    (fs as unknown as Record<string, unknown>)[name] = new Proxy(fs[name], {
      apply(target, self, args) {
        calls.push(name)
        return Reflect.apply(target as (...given: unknown[]) => unknown, self, args)
      },
    })
  syncBuiltinESMExports()
  try {
    run()
  } finally {
    for (const [i, name] of names.entries()) (fs as unknown as Record<string, unknown>)[name] = real[i]
    syncBuiltinESMExports()
  }
  return calls
}

// Bun does not let a test stand in for the calls of a module that has imported them
test.skipIf('Bun' in globalThis)('a file that is made once is looked up by nothing while it has two names', () => {
  const [whole, file] = [path.join(folder, 'whole'), path.join(folder, 'file')]
  writeFileSync(whole, 'first')
  expect(asked(() => expect(makeOnce(whole, file)).toBe(true))).toEqual(['linkSync', 'unlinkSync'])
  expect([readdirSync(folder), readFileSync(file, 'utf8')]).toEqual([['file'], 'first'])
  // Nor where the name was taken, and the one that was there is kept
  writeFileSync(whole, 'second')
  expect(asked(() => expect(makeOnce(whole, file)).toBe(false))).toEqual(['linkSync', 'unlinkSync'])
  expect([readdirSync(folder), readFileSync(file, 'utf8')]).toEqual([['file'], 'first'])
})

test('a name that is not there is no trouble to take away, and one that cannot be is', () => {
  expect(() => dropName(path.join(folder, 'none'))).not.toThrow()
  expect(() => dropName(folder)).toThrow()
})

// On Windows this is where a fault of the system's shows; elsewhere it only passes
test('files made once are each replaced at once, two hundred in a row', () => {
  for (let n = 0; n < 200; n++) {
    const [whole, file, next] = ['whole', 'file', 'next'].map((name) => path.join(folder, `${name}-${n}`)) as [string, string, string]
    writeFileSync(whole, 'first')
    makeOnce(whole, file)
    writeFileSync(next, 'second')
    rename(next, file)
  }
  expect(readdirSync(folder)).toHaveLength(200)
}, 60_000)
