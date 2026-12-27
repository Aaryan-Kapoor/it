// The Ctrl-C by which the backend program is asked to stop on Windows, raised by the runtime inside
// the standalone program. It is run where Bun is on the machine, as it is where It is built.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { FULL, itself } from './src/installation-home'
import { raising } from './src/serve/backend'
import { saysItIs } from './src/upgrade'

/** The runtime of the standalone program, where it is on this machine: the program carries it, and has it raise Ctrl-C at the backend program's console. */
const bun =
  process.platform === 'win32'
    ? (process.env.PATH ?? '')
        .split(path.delimiter)
        .map((dir) => path.join(dir, 'bun.exe'))
        .find((file) => existsSync(file))
    : undefined
describe.skipIf(!bun)('Ctrl-C raised at another program by the runtime of the standalone program', () => {
  const raise = (pid: number) => spawnSync(bun!, ['-e', raising(pid)], { windowsHide: true, stdio: 'ignore', timeout: 30_000 }).status

  test('is heard by that program, on the hidden console it was started with', { timeout: 60_000 }, async () => {
    // Whether Ctrl-C is ignored is handed down from whatever runs the tests, so the program first says that it is not
    const hears = `
      const { dlopen } = await import('bun:ffi')
      dlopen('kernel32.dll', { SetConsoleCtrlHandler: { args: ['ptr', 'i32'], returns: 'i32' } }).symbols.SetConsoleCtrlHandler(null, 0)
      process.on('SIGINT', () => process.exit(7))
      console.log('listening')
      setInterval(() => {}, 1000)`
    const program = spawn(bun!, ['-e', hears], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const ended = new Promise<number | null>((resolve) => program.once('exit', resolve))
    try {
      await new Promise((resolve) => program.stdout.once('data', resolve))
      expect(raise(program.pid!)).toBe(0)
      expect(await ended).toBe(7)
    } finally {
      program.kill()
    }
    // One that has ended has no console to hear on, and no other program is asked in its place
    expect(raise(program.pid!)).toBe(3)
  })
})

// Once the front has the name `it.exe`, a program that was started by that name goes on under it,
// with its own file beside it. The front here is a file that starts nothing
describe.skipIf(!bun)('a program that starts itself as its runtime, with its front beside it', () => {
  let folder: string
  const was = process.execPath
  beforeEach(() => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-itself-'))
    mkdirSync(path.join(folder, 'bin'))
    copyFileSync(bun!, path.join(folder, 'bin', FULL))
    writeFileSync(path.join(folder, 'bin', 'it.exe'), 'a front')
  })
  afterEach(() => {
    process.execPath = was
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })

  test.each(['it.exe', FULL])('raises Ctrl-C and asks a new version what it is through its own file, started as %s', { timeout: 60_000 }, async (name) => {
    process.execPath = path.join(folder, 'bin', name)
    expect(itself()).toBe(path.join(folder, 'bin', FULL))
    const env = { ...process.env, BUN_BE_BUN: '1', BUN_OPTIONS: '' }
    // Nothing has this number, which the runtime says with a code of its own, and no front could
    expect(spawnSync(itself(), ['-e', raising(0x7ffffffc)], { env, windowsHide: true, timeout: 30_000 }).status).toBe(3)
    // What stands for the new version is a small program that says it, by the compiler that every Windows has
    const asked = path.join(folder, 'new.exe')
    const source = path.join(folder, 'new.cs')
    writeFileSync(
      source,
      'class New { static void Main() { System.Console.Write("{\\"version\\": \\"9.9.9\\", \\"by\\": \\"" + System.Environment.GetEnvironmentVariable("BUN_BE_BUN") + "\\"}"); } }',
    )
    const csc = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
    expect(spawnSync(csc, ['-nologo', `-out:${asked}`, source], { encoding: 'utf8' }).status).toBe(0)
    expect(await saysItIs(asked, itself())).toBe('9.9.9')
  })
})
