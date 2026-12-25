// On Windows the service is started by a scheduled task, and Task Scheduler runs a task that says
// nothing of its priority as background work: below the usual for the processor, low for the disk
// and low for memory, and everything the task starts is given the same. A program below the usual
// runs only while nothing at the usual wants the processor. On a computer that builds something on
// every core, the service then stood still until Windows let it have a moment, which it does about
// every four seconds: no page was served, no add-on was answered and no click was delivered
// meanwhile, for as long as the build ran. It does next to nothing most of the time, and a person
// is waiting for the rest.
import os from 'node:os'

/** What of `bun:ffi` this uses. */
interface Ffi {
  dlopen<T extends Record<string, { args: unknown[]; returns: unknown }>>(
    library: string,
    symbols: T,
  ): { symbols: { [K in keyof T]: (...args: (number | bigint | ArrayBufferView)[]) => number | bigint } }
  FFIType: { ptr: unknown; u64: unknown; u32: unknown; i32: unknown }
}
/** The process itself, as Windows' own calls name it. */
const ITSELF = 0xffff_ffff_ffff_ffffn
/** What Windows has for the disk (IO_PRIORITY_HINT) and for memory (MEMORY_PRIORITY): a program a person starts has the first of these, and a scheduled task that says nothing of it the second. */
const USUAL = { disk: 2, memory: 5 }
const BACKGROUND = { disk: 1, memory: 2 }

/** Windows' own calls for the disk and for memory, for which there is no way that every system has. Only the standalone program, which Bun runs, can make them: under Node, which runs It only from source, both stay as they are. */
const windows = async () => {
  // Named through a variable, so that the bundle made for Node does not look for it
  const named = 'bun:ffi'
  const { dlopen, FFIType } = (await import(named)) as Ffi
  const set = { args: [FFIType.u64, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 }
  return {
    ...dlopen('ntdll.dll', { NtSetInformationProcess: set }).symbols,
    ...dlopen('kernel32.dll', {
      SetProcessInformation: set,
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
      CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    }).symbols,
  }
}
let calls: ReturnType<typeof windows> | undefined
/** Sets what a process is given of the disk and of memory: this program, or the one of that number. */
async function diskAndMemory(of: { disk: number; memory: number }, pid?: number): Promise<void> {
  if (process.platform !== 'win32' || !('Bun' in globalThis)) return
  calls ??= windows()
  const ask = await calls
  // PROCESS_SET_INFORMATION
  const handle = pid === undefined ? ITSELF : BigInt(ask.OpenProcess(0x0200, 0, pid))
  if (!handle) return
  // ProcessIoPriority, and ProcessMemoryPriority
  ask.NtSetInformationProcess(handle, 33, new Uint32Array([of.disk]), 4)
  ask.SetProcessInformation(handle, 0, new Uint32Array([of.memory]), 4)
  if (pid !== undefined) ask.CloseHandle(handle)
}

/**
 * Gives this program the usual priority where it was started as background work, and so also
 * whatever it starts from then on; or, by its number, another program of the person's. It is only
 * ever raised to the usual, and a program that is at the usual already, or above it, is left as
 * it is. No right is needed for that.
 *
 * Answers whether it was raised. A priority that cannot be changed is no reason not to run.
 */
export async function atUsualPriority(pid?: number, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform !== 'win32') return false
  try {
    // Counted downwards, as on Unix: what is below the usual is a larger number
    if (os.getPriority(pid) <= os.constants.priority.PRIORITY_NORMAL) return false
    os.setPriority(pid ?? process.pid, os.constants.priority.PRIORITY_NORMAL)
  } catch {
    return false
  }
  // The processor's is what holds the service up, and that has been raised
  await diskAndMemory(USUAL, pid).catch(() => {})
  return true
}

/**
 * Leaves a program that the service has just started, and what that starts in its turn, no more of
 * the disk and of memory than a scheduled task has: the browser that draws pages (`offline.ts`),
 * which is to stay out of the way of what the person is doing. The processor's it is given there.
 */
export const outOfTheWay = (pid: number): Promise<void> => diskAndMemory(BACKGROUND, pid).catch(() => {})
