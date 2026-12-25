// What becomes of Windows refusing to have one of It's locks replaced: the system's own error,
// marked and otherwise as it was, and words for a person who knows nothing of locks.
import { execFileSync } from 'node:child_process'
import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { why } from './src/lib'
import { cannotDo, cannotStart, connectorRefused, lockRefused, noteConnectorRefused, notRunningForIt, refusedLock } from './src/refused'
import { aloneAt } from './src/serve/backend'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const on = (value: string) => Object.defineProperty(process, 'platform', { value })
let folder: string
let was: string | undefined
beforeEach(() => {
  was = process.env.IT_HOME
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-refused-'))
  process.env.IT_HOME = folder
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  if (was === undefined) delete process.env.IT_HOME
  else process.env.IT_HOME = was
  rmSync(folder, { recursive: true, force: true })
})
const refusal = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rename '${folder}'`), { code })

test('the refusal is marked on Windows alone, for the codes it comes with, and stays the error it was', () => {
  const lock = path.join(folder, 'backend', 'lock')
  on('win32')
  const err = refusal('EPERM')
  expect(refusedLock(err, lock)).toBe(err)
  expect([why(err), lockRefused(err)]).toEqual(['EPERM', 'backend/lock could not be replaced (EPERM)'])
  // One beside a program that is kept elsewhere is named by its own name, and no folder of the person's is
  expect(lockRefused(refusedLock(refusal('EBUSY'), path.join(os.tmpdir(), 'mine', 'it.exe.upgrade.lock')))).toBe(
    'it.exe.upgrade.lock could not be replaced (EBUSY)',
  )
  for (const other of [refusal('ENOSPC'), new Error('something else'), undefined]) expect(lockRefused(refusedLock(other, lock))).toBeUndefined()
  on('linux')
  expect(lockRefused(refusedLock(refusal('EPERM'), lock))).toBeUndefined()
})

test('a lock that was left and cannot be replaced is refused so to whoever takes it, and what is there is left alone', async () => {
  const lock = path.join(folder, 'setup.lock')
  let own = {}
  await aloneAt(lock, async () => {
    own = JSON.parse(readFileSync(lock, 'utf8'))
  })
  const dead = Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']))
  const left = JSON.stringify({ ...own, pid: dead, started: 'before', holder: 'a'.repeat(16) })
  writeFileSync(lock, left)
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
  let tries = 0
  vi.spyOn(fs, 'renameSync').mockImplementation(() => {
    // Windows from here on alone, since what comes before asks it things that only it can answer
    on('win32')
    tries++
    throw refusal('EPERM')
  })
  syncBuiltinESMExports()
  const run = vi.fn(async () => {})
  const err = await aloneAt(lock, run, 0).catch((e) => e)
  expect([lockRefused(err), tries]).toEqual(['setup.lock could not be replaced (EPERM)', 31])
  expect(run).not.toHaveBeenCalled()
  expect(readFileSync(lock, 'utf8')).toBe(left)
  // The claim that the try made stands, and is this program's own: tried again by the same program,
  // it is told that another is at it, and why it was refused is known from the first time alone
  Object.defineProperty(process, 'platform', platform)
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  await expect(aloneAt(lock, run, 0)).rejects.toMatchObject({ code: 'busy' })
})

test('what a person is told says what clears it and how, and names no file and no lock', () => {
  const all = [cannotStart(true), cannotStart(false), cannotDo(), notRunningForIt()].map((p) => `${p.message}\n${p.hint}`)
  expect(all).toEqual([
    'Windows will not let It change one of its own files, so It cannot start.\nRestart the computer to clear this. Choose Restart and not Shut down, which may leave it as it is. It then starts by itself. If it says this again after the restart, `it service logs` names the file.',
    'Windows will not let It change one of its own files, so It cannot start.\nRestart the computer to clear this. Choose Restart and not Shut down, which may leave it as it is. Then run `it serve` again. If it says this again after the restart, `it service logs` names the file.',
    'Windows will not let It change one of its own files, so it could not do this.\nRestart the computer to clear this. Choose Restart and not Shut down, which may leave it as it is. Then run the command again.',
    'It is not running, because Windows will not let it change one of its own files.\nRestart the computer to clear this. Choose Restart and not Shut down, which may leave it as it is. It then starts by itself. If it says this again after the restart, `it service logs` names the file.',
  ])
  for (const said of all) expect(said).not.toMatch(/\block\b|EPERM|remove|delete/)
})

test('that the connector is refused is known for as long as the service that noted it runs', () => {
  expect(connectorRefused()).toBe(false)
  noteConnectorRefused(true)
  expect(connectorRefused()).toBe(true)
  noteConnectorRefused(false)
  noteConnectorRefused(false)
  expect(connectorRefused()).toBe(false)
  for (const note of ['', '{', '{}', JSON.stringify({ pid: 0 }), JSON.stringify({ pid: 2 ** 30 }), JSON.stringify({ pid: '1' })]) {
    writeFileSync(path.join(folder, 'connector-refused.json'), note)
    expect(connectorRefused(), note).toBe(false)
  }
})
