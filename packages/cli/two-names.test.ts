// A file that is made once is given its name as a second one, and its first is then taken away.
// Windows can come to refuse for good that such a file be replaced, where anything looked it up
// while it had both names. So nothing may be asked about either name in between, which `rmSync`
// does by itself in Node and in Bun from 1.4 on (`dropName`).
import { execFileSync } from 'node:child_process'
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { claimLock } from './src/legacy-lock'
import { dropName, rename } from './src/lib'
import { aloneAt } from './src/serve/backend'
import { makeConfig, makeOnce, noteLoaded, readConfig } from './src/serve/config'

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

// macOS can go on finding a file under the one of its two names that was taken away. What is written
// under that name again goes into the file itself, and has no name to be moved from. The fault is the
// system's and comes once in many thousand times, so it is the names that are held here.
describe.skipIf('Bun' in globalThis)('a name that was one of two is never written under again', () => {
  /** What was written while `run` ran, in order: each name a file was opened under to be written, and which of them had been one of a file's two names by then. */
  const written = async (run: () => unknown) => {
    const [open, link] = [fs.openSync, fs.linkSync]
    const [names, two, again]: [string[], Set<string>, string[]] = [[], new Set(), []]
    fs.openSync = (file, flags, mode) => {
      const name = path.basename(String(file))
      if (flags === 'w' || flags === 'wx') {
        names.push(name)
        if (two.has(name)) again.push(name)
      }
      return open(file, flags, mode)
    }
    fs.linkSync = (from, to) => {
      link(from, to)
      two.add(path.basename(String(from)))
    }
    syncBuiltinESMExports()
    try {
      await run()
    } finally {
      Object.assign(fs, { openSync: open, linkSync: link })
      syncBuiltinESMExports()
    }
    return { names, two: two.size, again }
  }
  const dead = () => Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']))

  test('by a lock that takes the place of one that was left', async () => {
    const lock = path.join(folder, 'setup.lock')
    let own = {}
    await aloneAt(lock, async () => {
      own = JSON.parse(readFileSync(lock, 'utf8'))
    })
    writeFileSync(lock, JSON.stringify({ ...own, pid: dead(), started: 'before', holder: 'a'.repeat(16) }))
    const { names, two, again } = await written(() => aloneAt(lock, async () => {}))
    // Tried where the one that was left is, made as the claim to replace it, and put in its place, under names that are known for a lock's where they are left
    expect([names.length, new Set(names).size, two, again]).toEqual([3, 3, 1, []])
    for (const name of names) expect(name).toMatch(/^setup\.lock(?:\.after\.a{16})?\.[0-9a-f]{16}\.tmp$/)
    expect(readdirSync(folder)).toEqual([])
  })

  test('by the lock of a note of conversations that takes the place of one that was left', async () => {
    const lock = path.join(folder, 'conversations.json.lock')
    writeFileSync(lock, JSON.stringify({ pid: dead(), holder: 'a'.repeat(16) }))
    const { names, two, again } = await written(() => {
      const release = claimLock(lock, 10_000, 'b'.repeat(16))
      expect(JSON.parse(readFileSync(lock, 'utf8'))).toEqual({ pid: process.pid, holder: 'b'.repeat(16) })
      release!()
    })
    expect([names.length, new Set(names).size, two, again]).toEqual([3, 3, 1, []])
    for (const name of names) expect(name).toMatch(/^conversations\.json\.lock\.[0-9a-f]{16}\.tmp$/)
    expect(readdirSync(folder)).toEqual([])
  })

  // The backend program makes a key of the settings' own. A script stands in for it, which is no program on Windows
  test.skipIf(process.platform === 'win32')('by the settings that are changed by the program that made them, as on a first run', async () => {
    const was = { IT_HOME: process.env.IT_HOME, IT_BACKEND_BIN: process.env.IT_BACKEND_BIN }
    const program = path.join(folder, 'program')
    writeFileSync(program, '#!/bin/sh\necho "$4|a-key"\n', { mode: 0o700 })
    Object.assign(process.env, { IT_HOME: folder, IT_BACKEND_BIN: program })
    try {
      const { names, two, again } = await written(() => {
        makeConfig()
        noteLoaded({ functions: 'loaded', backend: 'released' })
      })
      expect([two, again]).toEqual([1, []])
      expect(names[0]).toMatch(new RegExp(`^service\\.json\\.${process.pid}\\.[0-9a-f]{16}\\.tmp$`))
      expect(names.at(-1)).toBe(`service.json.${process.pid}.tmp`)
      expect(readConfig()).toMatchObject({ functions: 'loaded', backend: 'released' })
      expect(readdirSync(folder).sort()).toEqual(['backend', 'program', 'service.json'])
    } finally {
      for (const [name, value] of Object.entries(was)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })
})
