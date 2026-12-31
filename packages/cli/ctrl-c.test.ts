// The Ctrl-C by which the backend program is asked to stop on Windows, raised by the runtime inside
// the standalone program. It is run where Bun is on the machine, as it is where It is built.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { raising } from './src/serve/backend'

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
