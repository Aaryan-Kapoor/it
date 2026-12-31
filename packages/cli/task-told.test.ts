// What the running service was told by Windows of its scheduled task, which `it status` goes by
// for as long as nothing has changed the task (`toldBefore` in `src/service.ts`): asked anew, it
// is told through PowerShell, which takes most of the command's time.
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { status, taskFiles, toHandOn, toldBefore, windowsStatus } from './src/service'

const SID = 'S-1-5-21-1-2-3-1001'
let folder: string
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-tasks-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))
const own = () => path.join(folder, `it-${SID}`)
const files = () => taskFiles(SID, folder)
const running = { registered: true, state: 'Running', where: `Scheduled Task "it-${SID}"` }

test('what was told holds for as long as the account’s tasks are as they were', () => {
  writeFileSync(own(), '<Task/>')
  const told = { said: running, files: files() }
  expect(toldBefore(told, files())).toEqual(running)
  // Switched off, or changed in any other way, by whatever program
  writeFileSync(own(), '<Task><Enabled>false</Enabled></Task>')
  expect(toldBefore(told, files())).toBeUndefined()
  // Made anew with the very same words
  writeFileSync(`${own()}.new`, '<Task/>')
  renameSync(`${own()}.new`, own())
  expect(toldBefore(told, files())).toBeUndefined()
  // Taken away
  rmSync(own())
  expect(toldBefore(told, files())).toBeUndefined()
})

test('a task of the name an earlier It gave it counts as well', () => {
  writeFileSync(own(), '<Task/>')
  const told = { said: running, files: files() }
  writeFileSync(path.join(folder, 'it'), '<Task/>')
  expect(toldBefore(told, files())).toBeUndefined()
})

test('a service that was started by hand beside a task hands on nothing of it, since it does not see the task started', () => {
  writeFileSync(own(), '<Task/>')
  const ready = { ...running, state: 'Ready' }
  expect(toldBefore(toHandOn(ready, files(), false), files())).toBeUndefined()
  // Run by the task, it ends with it, and that there is no task of this folder's is so whoever started it
  expect(toldBefore(toHandOn(running, files(), true), files())).toEqual(running)
  const anothers = { registered: false, state: 'not installed', where: 'Scheduled Task for this Windows account' }
  expect(toldBefore(toHandOn(anothers, files(), false), files())).toEqual(anothers)
  // What it was told it keeps for itself in any case
  expect(toHandOn(ready, files(), false).said).toEqual(ready)
})

test('that there is no task holds until there is one', () => {
  const none = { registered: false, state: 'not registered', where: 'Scheduled Task for this Windows account' }
  const told = { said: none, files: files() }
  expect(toldBefore(told, files())).toEqual(none)
  writeFileSync(own(), '<Task/>')
  expect(toldBefore(told, files())).toBeUndefined()
})

test('Windows is asked where it cannot be told whether the answer holds, or the files do not bear it out', () => {
  // A folder that is not there, or that this account may not look into, and an account that is not known
  expect(taskFiles(SID, path.join(folder, 'nowhere'))).toBeUndefined()
  expect(taskFiles(null, folder)).toBeUndefined()
  expect(toldBefore({ said: running, files: undefined }, undefined)).toBeUndefined()
  // Told of a task that has no file here, as where Windows keeps them elsewhere
  expect(toldBefore({ said: running, files: files() }, files())).toBeUndefined()
  writeFileSync(own(), '<Task/>')
  expect(toldBefore({ said: { ...running, registered: false, state: 'not registered' }, files: files() }, files())).toBeUndefined()
  // A service that says nothing of it, as an older one does, or something else
  for (const told of [undefined, null, 'Running', {}, { files: files() }, { said: { registered: 'yes', state: 'Running', where: '' }, files: files() }])
    expect(toldBefore(told, files())).toBeUndefined()
  // Nothing but these three is taken from it
  expect(toldBefore({ said: { ...running, note: 'x', startup: {} }, files: files() }, files())).toEqual(running)
})

test.skipIf(process.platform !== 'win32')(
  'on Windows the files are told, and what holds is what Windows says when it is asked anew',
  () => {
    const now = taskFiles()
    expect(now).toMatch(/^(none|\d+:\d+:\d+) (none|\d+:\d+:\d+)$/)
    const said = windowsStatus()
    expect(said.note).toBeUndefined()
    expect(toldBefore({ said, files: now })).toEqual({ registered: said.registered, state: said.state, where: said.where })
    // The answer of the service is the one given, and Windows is not asked
    const other = { ...said, where: 'as the service was told' }
    expect(status({ said: other, files: now }).where).toBe('as the service was told')
  },
  60_000,
)
