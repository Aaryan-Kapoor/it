// The priority the background service runs at, which Windows' Task Scheduler gives it too little
// of. `bun test packages/cli/priority.test.ts` runs the same tests as the standalone program would,
// and there, on Windows, what it asks for the disk and for memory is read back as well.
import { spawn, spawnSync } from 'node:child_process'
import os from 'node:os'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { atUsualPriority, outOfTheWay } from './src/priority'

const { PRIORITY_BELOW_NORMAL, PRIORITY_LOW, PRIORITY_NORMAL, PRIORITY_ABOVE_NORMAL } = os.constants.priority

describe('the priority the service runs at', () => {
  afterEach(() => vi.restoreAllMocks())
  /** Has the system say this priority of the program, and keeps what the program asks for. */
  const running = (priority: number) => {
    const asked: number[] = []
    vi.spyOn(os, 'getPriority').mockReturnValue(priority)
    vi.spyOn(os, 'setPriority').mockImplementation(((first: number, second?: number) => void asked.push(second ?? first)) as typeof os.setPriority)
    return asked
  }
  test('is raised to the usual where Windows started it as background work', async () => {
    for (const low of [PRIORITY_BELOW_NORMAL, PRIORITY_LOW]) {
      const asked = running(low)
      expect(await atUsualPriority(undefined, 'win32')).toBe(true)
      expect(asked).toEqual([PRIORITY_NORMAL])
      vi.restoreAllMocks()
    }
  })
  test('is left alone where it is the usual already, or above it', async () => {
    for (const fine of [PRIORITY_NORMAL, PRIORITY_ABOVE_NORMAL]) {
      const asked = running(fine)
      expect(await atUsualPriority(undefined, 'win32')).toBe(false)
      expect(asked).toEqual([])
      vi.restoreAllMocks()
    }
  })
  test('is left alone on another system, where a low one was the person’s own choice', async () => {
    const asked = running(PRIORITY_BELOW_NORMAL)
    for (const system of ['linux', 'darwin'] as const) expect(await atUsualPriority(undefined, system)).toBe(false)
    expect(asked).toEqual([])
  })
  test('that the system does not let it change keeps nothing from running', async () => {
    vi.spyOn(os, 'getPriority').mockReturnValue(PRIORITY_BELOW_NORMAL)
    vi.spyOn(os, 'setPriority').mockImplementation(() => {
      throw new Error('not permitted')
    })
    expect(await atUsualPriority(undefined, 'win32')).toBe(false)
  })
  test.skipIf(process.platform !== 'win32')(
    'on Windows it is raised in truth, and what the service starts afterwards has it too',
    async () => {
      const before = os.getPriority()
      try {
        os.setPriority(PRIORITY_BELOW_NORMAL)
        expect(await atUsualPriority()).toBe(true)
        expect(os.getPriority()).toBe(PRIORITY_NORMAL)
        // Asked of a program Windows itself has: what stands for Node here may be Bun
        const child = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id $PID).PriorityClass'], { encoding: 'utf8' })
        expect(child.stdout.trim()).toBe('Normal')
        expect(await atUsualPriority()).toBe(false)
      } finally {
        os.setPriority(before)
      }
    },
    60_000,
  )
  test.skipIf(process.platform !== 'win32' || !('Bun' in globalThis))(
    'the standalone program has the usual of the disk and of memory as well, and leaves what is to stay out of the way what a scheduled task has',
    async () => {
      const named = 'bun:ffi'
      const { dlopen, FFIType } = (await import(named)) as {
        dlopen(library: string, symbols: object): { symbols: Record<string, (...args: unknown[]) => number> }
        FFIType: Record<string, unknown>
      }
      const itself = 0xffff_ffff_ffff_ffffn
      const four = { args: [FFIType.u64, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 }
      const nt = dlopen('ntdll.dll', { NtSetInformationProcess: four, NtQueryInformationProcess: { ...four, args: [...four.args, FFIType.ptr] } }).symbols
      const kernel = dlopen('kernel32.dll', {
        SetProcessInformation: four,
        GetProcessInformation: four,
        OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
        CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
      }).symbols
      /** What Windows says a process has of the disk and of memory. */
      const has = (process: unknown) => {
        const disk = new Uint32Array([99])
        const memory = new Uint32Array([99])
        nt.NtQueryInformationProcess!(process, 33, disk, 4, null)
        kernel.GetProcessInformation!(process, 0, memory, 4)
        return [disk[0], memory[0]]
      }
      const before = os.getPriority()
      let child: ReturnType<typeof spawn> | undefined
      try {
        // As Task Scheduler starts a task that says nothing of its priority
        os.setPriority(PRIORITY_BELOW_NORMAL)
        nt.NtSetInformationProcess!(itself, 33, new Uint32Array([1]), 4)
        kernel.SetProcessInformation!(itself, 0, new Uint32Array([2]), 4)
        expect(has(itself)).toEqual([1, 2])
        expect(await atUsualPriority()).toBe(true)
        expect(has(itself)).toEqual([2, 5])
        child = spawn('ping.exe', ['-n', '60', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
        // PROCESS_QUERY_LIMITED_INFORMATION
        const handle = kernel.OpenProcess!(0x1000, 0, child.pid)
        expect(has(handle)).toEqual([2, 5])
        await outOfTheWay(child.pid!)
        expect(has(handle)).toEqual([1, 2])
        kernel.CloseHandle!(handle)
        expect(has(itself)).toEqual([2, 5])
        // And another program is raised by its number, as the launcher that starts the service again is
        os.setPriority(child.pid!, PRIORITY_BELOW_NORMAL)
        const again = kernel.OpenProcess!(0x1000, 0, child.pid)
        expect(await atUsualPriority(child.pid)).toBe(true)
        expect([os.getPriority(child.pid), ...has(again)]).toEqual([PRIORITY_NORMAL, 2, 5])
        kernel.CloseHandle!(again)
        // One that has gone meanwhile is nothing to stop for
        await outOfTheWay(0x7fff_fff0)
        expect(await atUsualPriority(0x7fff_fff0)).toBe(false)
      } finally {
        child?.kill()
        os.setPriority(before)
      }
    },
  )
})
