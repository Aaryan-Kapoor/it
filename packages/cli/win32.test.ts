// What the standalone program asks Windows itself (`src/win32.ts`), held against what `icacls`,
// `whoami` and PowerShell do and say, which is what it asked before and still asks where
// Windows' own functions cannot be called.
//
// Under vitest these run on Node, which cannot call them: there every function has to say so,
// for the old way to be taken. CI also runs this file on Windows with
// `bun test ./packages/cli/win32.test.ts`, under the Bun that the standalone program is built
// with, which is where the second group runs.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { openClaude } from './src/claude-open'
import { psQuote, writePrivate, writePrivateAsync } from './src/lib'
import { keepToOwner, ownerOnly, ownSid } from './src/owner'
import { holderRuns, nothingLeft, programsHere, startOf } from './src/serve/backend'
import { unfit } from './src/serve/write-ahead'
import { accountHere, asksWindows, diskOf, type Ffi, keptTo, ownerOnlyBytes, sidBytes, startedAt, writtenSid } from './src/win32'

const native = process.platform === 'win32' && 'Bun' in globalThis
const SYSTEM = 'S-1-5-18'
const ADMINISTRATORS = 'S-1-5-32-544'
const EVERYONE = 'S-1-1-0'

test('where Windows’ own functions cannot be called, each answer is that it could not be asked', () => {
  if (native) return expect(asksWindows()).toBe(true)
  expect(asksWindows()).toBe(false)
  expect([accountHere(), startedAt(process.pid)]).toEqual([undefined, undefined])
  expect(keptTo(os.tmpdir(), [SYSTEM], true)).toBe(false)
})

test('an account’s id is the same once written and read, and nothing else is taken for one', () => {
  for (const sid of [SYSTEM, ADMINISTRATORS, EVERYONE, 'S-1-5-21-4294967295-2-3-1001', 'S-1-281474976710655-7']) expect(writtenSid(sidBytes(sid))).toBe(sid)
  expect(Buffer.from(sidBytes(ADMINISTRATORS)).toString('hex')).toBe('01020000000000052000000020020000')
  expect(writtenSid(new Uint8Array(256))).toBeUndefined()
  expect(writtenSid(sidBytes(ADMINISTRATORS).subarray(0, 12))).toBeUndefined()
})

// As `icacls` left them on Windows 11, with the numbers of the person's own account changed
test('the permissions are to the last byte the ones `icacls` leaves on a file and on a folder', () => {
  const sids = ['S-1-5-21-1-2-3-1001', SYSTEM, ADMINISTRATORS]
  // The head and the list's own, then an entry for the administrators, the system and the person
  const left = (on: string) =>
    [
      '0100049400000000000000000000000014000000',
      '0200580003000000',
      `000${on}1800ff011f0001020000000000052000000020020000`,
      `000${on}1400ff011f00010100000000000512000000`,
      `000${on}2400ff011f00010500000000000515000000010000000200000003000000e9030000`,
    ].join('')
  expect(Buffer.from(ownerOnlyBytes(sids, false)).toString('hex')).toBe(left('0'))
  expect(Buffer.from(ownerOnlyBytes(sids, true)).toString('hex')).toBe(left('3'))
})

describe.skipIf(!native)('Windows, asked by the standalone program itself', () => {
  let folder: string
  let children: ChildProcess[]
  beforeEach(() => {
    children = []
    // A name as a person's own may be
    folder = mkdtempSync(path.join(os.tmpdir(), 'it win32 Ünï 文 '))
  })
  afterEach(async () => {
    for (const child of children) child.kill('SIGKILL')
    // Windows lets a folder go a moment after the last program that ran in it has ended
    for (let tries = 0; ; tries++) {
      try {
        return rmSync(folder, { recursive: true, force: true })
      } catch (err) {
        if (tries >= 100) throw err
      }
      await pause(50)
    }
  }, 30_000)

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  /** A program that runs on until it is ended, once it has started. */
  async function runs(program: string, args: string[]): Promise<ChildProcess & { pid: number }> {
    const child = spawn(program, args, { stdio: 'ignore', windowsHide: true })
    children.push(child)
    await new Promise((resolve, reject) => child.once('spawn', () => resolve(undefined)).once('error', reject))
    return child as ChildProcess & { pid: number }
  }
  const waits = (...words: string[]) => runs(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', ...words])
  /** What PowerShell prints for a script, a line at a time. */
  function powershell(script: string): string[] {
    const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
    })
    if (ran.status !== 0) throw new Error(ran.stderr)
    return ran.stdout.trim().split(/\r?\n/)
  }
  const icacls = (...args: string[]) => {
    const ran = spawnSync('icacls.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
    if (ran.status !== 0) throw new Error(ran.stdout + ran.stderr)
  }
  const { dlopen, FFIType: is } = (native ? process.getBuiltinModule('bun:ffi') : { FFIType: {} }) as unknown as Ffi
  /** The permissions of a file as Windows keeps them, byte for byte. */
  function kept(file: string): string {
    const { GetFileSecurityW } = dlopen('advapi32.dll', {
      GetFileSecurityW: { args: [is.ptr, is.u32, is.ptr, is.u32, is.ptr], returns: is.i32 },
    }).symbols
    const bytes = new Uint8Array(4096)
    const length = new Uint32Array(1)
    if (!GetFileSecurityW(Buffer.from(`${path.win32.toNamespacedPath(file)}\0`, 'utf16le'), 4, bytes, bytes.length, length)) throw new Error('not said')
    return Buffer.from(bytes.subarray(0, length[0]!)).toString('hex')
  }
  const wanted = (isFolder: boolean) => Buffer.from(ownerOnlyBytes([ownSid()!, SYSTEM, ADMINISTRATORS], isFolder)).toString('hex')
  test('names the account that `whoami` names', () => {
    const said = spawnSync(path.join(process.env.SystemRoot!, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(accountHere()).toBe(/"(S-1-[0-9-]+)"\s*$/.exec(said.stdout.trim())![1])
  }, 120_000)

  test('gives a file and a folder the very permissions `icacls` gives them, and what is given to the folder above later does not reach them', () => {
    const at = (name: string) => path.join(folder, name)
    icacls(folder, '/grant', `*${EVERYONE}:(OI)(CI)(RX)`)
    for (const name of ['here.json', 'icacls.json']) writeFileSync(at(name), '')
    for (const name of ['here', 'icacls']) mkdirSync(at(name))
    const open = kept(at('here.json'))
    const everyone = Buffer.from(sidBytes(EVERYONE)).toString('hex')
    expect(open).toContain(everyone)
    icacls(...ownerOnly(at('icacls.json'), ownSid()!, false))
    icacls(...ownerOnly(at('icacls'), ownSid()!, true))
    expect([keptTo(at('here.json'), [ownSid()!, SYSTEM, ADMINISTRATORS], false), keptTo(at('here'), [ownSid()!, SYSTEM, ADMINISTRATORS], true)]).toEqual([
      true,
      true,
    ])
    const same = () => {
      expect([kept(at('here.json')), kept(at('here'))]).toEqual([kept(at('icacls.json')), kept(at('icacls'))])
      expect([kept(at('here.json')), kept(at('here'))]).toEqual([wanted(false), wanted(true)])
    }
    same()
    // Opened again, as Codex's sandbox opens the folder each time it runs a command
    icacls(folder, '/grant', `*${EVERYONE}:(OI)(CI)(F)`)
    same()
    writeFileSync(path.join(at('here'), 'in it.json'), '')
    expect(kept(path.join(at('here'), 'in it.json'))).not.toContain(everyone)
    // And as Windows writes them down
    const [mine, theirs, mineFolder, theirsFolder] = powershell(
      ['here.json', 'icacls.json', 'here', 'icacls']
        .map((name) => `(Get-Item -LiteralPath ${psQuote(at(name))} -Force).GetAccessControl('Access').GetSecurityDescriptorSddlForm('Access')`)
        .join('\n'),
    )
    expect(mine).toMatch(/^D:PAI\(A;;FA;;;/)
    expect([mine, mineFolder]).toEqual([theirs, theirsFolder])
  }, 120_000)

  test('reaches a file whose address is longer than Windows takes by itself, and says so where there is no such file', () => {
    const deep = path.join(folder, ...Array(6).fill('a folder with a rather long name, to go past the limit'))
    mkdirSync(deep, { recursive: true })
    const file = path.join(deep, 'machine.json')
    writeFileSync(file, '')
    expect(file.length).toBeGreaterThan(300)
    expect(keepToOwner(file)).toBe(true)
    expect(kept(file)).toBe(wanted(false))
    expect(keptTo(path.join(folder, 'none.json'), [SYSTEM], false)).toBe(false)
    expect(keepToOwner(path.join(folder, 'none.json'))).toBe(false)
  }, 60_000)

  test('a record is written and kept to the person where `icacls` and `whoami` are not to be found', async () => {
    const root = process.env.SystemRoot
    // Both are run by where this says they are
    process.env.SystemRoot = path.join(folder, 'no Windows here')
    try {
      writePrivate(path.join(folder, 'made', 'machine.json'), { id: 'm' })
      await writePrivateAsync(path.join(folder, 'made too', 'receipts.json'), ['{}'], () => true)
      expect(ownSid()).toMatch(/^S-1-/)
    } finally {
      process.env.SystemRoot = root
    }
    expect(JSON.parse(readFileSync(path.join(folder, 'made', 'machine.json'), 'utf8'))).toEqual({ id: 'm' })
    for (const name of ['made', 'made too']) expect(kept(path.join(folder, name))).toBe(wanted(true))
    for (const name of ['made/machine.json', 'made too/receipts.json']) expect(kept(path.join(folder, name))).toBe(wanted(false))
  }, 60_000)

  test('a lock’s holder is known by when it was started, asked far more often than a program could be started to ask it', async () => {
    const child = await waits()
    const lock = { pid: child.pid, started: startOf(child.pid)!, where: os.hostname() }
    const began = performance.now()
    for (let n = 0; n < 200; n++) if (!holderRuns(lock)) throw new Error('its holder runs')
    expect(performance.now() - began).toBeLessThan(10_000)
    expect(holderRuns({ ...lock, started: startOf(process.pid)! })).toBe(false)
  }, 120_000)

  test('says when a process was started, digit for digit as PowerShell does, and leaves to PowerShell what it may not ask of', async () => {
    const child = await waits()
    const told = powershell(`(Get-Process -Id ${process.pid}).StartTime.ToFileTimeUtc()\n(Get-Process -Id ${child.pid}).StartTime.ToFileTimeUtc()`)
    expect([startedAt(process.pid), startedAt(child.pid)]).toEqual(told as [string, string])
    // Windows opens the process of the nearest number below one that is no process's
    expect([startedAt(process.pid + 1), startOf(process.pid + 1)]).toEqual([undefined, null])
    // The system's own, of which only an administrator may ask, and otherwise PowerShell's list of all that runs says it
    const systems = startOf(4)
    expect(systems).toMatch(/^\d+$/)
    expect([undefined, systems]).toContain(startedAt(4))
  }, 120_000)

  // As a program is that was ended while something keeps it from going, for hours on some machines, with its files and its number
  test('one that was ended and has not gone is none that holds a lock, and keeps no backend program from being started', async () => {
    const debug = dlopen('kernel32.dll', {
      DebugActiveProcess: { args: [is.u32], returns: is.i32 },
      DebugActiveProcessStop: { args: [is.u32], returns: is.i32 },
    }).symbols
    const program = path.join(folder, 'convex-local-backend.exe')
    writeFileSync(program, readFileSync(process.execPath))
    const name = () => `it-${randomBytes(6).toString('hex')}`
    // The backend program of another folder
    const child = await runs(program, ['-e', 'setInterval(() => {}, 1000)', '--', '--instance-name', name(), path.join(folder, 'elsewhere', 'db.sqlite3')])
    const home = process.env.IT_HOME
    process.env.IT_HOME = folder
    mkdirSync(path.join(folder, 'backend'))
    writeFileSync(path.join(folder, 'backend', 'db.sqlite3'), '')
    try {
      const lock = { pid: child.pid, started: startOf(child.pid)!, where: os.hostname() }
      expect(holderRuns(lock)).toBe(true)
      // Whatever watches a program as a debugger does has its end wait for it
      expect(debug.DebugActiveProcess(child.pid)).not.toBe(0)
      child.kill('SIGKILL')
      for (const end = Date.now() + 10_000; startedAt(child.pid) && Date.now() < end; ) await pause(10)
      expect(powershell(`(Get-CimInstance Win32_Process -Filter 'ProcessId = ${child.pid}').ProcessId`)).toEqual([String(child.pid)])
      expect([startedAt(child.pid), startOf(child.pid), holderRuns(lock)]).toEqual([undefined, null, false])
      expect(programsHere(name())).toEqual([])
    } finally {
      debug.DebugActiveProcessStop(child.pid)
      if (home === undefined) delete process.env.IT_HOME
      else process.env.IT_HOME = home
    }
  }, 120_000)

  test('a backend program that a service left behind, and that does not hear that it is to stop, is ended and the folder is free', async () => {
    const program = path.join(folder, 'convex-local-backend.exe')
    writeFileSync(program, readFileSync(process.execPath))
    const database = path.join(folder, 'backend', 'db.sqlite3')
    mkdirSync(path.dirname(database))
    writeFileSync(database, '')
    writeFileSync(
      path.join(folder, 'service.json'),
      JSON.stringify({ port: 47901, network: false, instanceSecret: randomBytes(32).toString('hex'), adminKey: 'it-x|x', sessionSecret: 'x'.repeat(43) }),
    )
    // Windows takes a moment to let go of the memory of one that ended, and lists it for that long
    const busy = `process.on('SIGINT', () => {}); const held = new Uint8Array(2e8).fill(1); setInterval(() => held.length, 1000)`
    const before = { IT_HOME: process.env.IT_HOME, IT_BACKEND_BIN: process.env.IT_BACKEND_BIN }
    Object.assign(process.env, { IT_HOME: folder, IT_BACKEND_BIN: program })
    try {
      const child = await runs(program, ['-e', busy, '--', database, '--instance-name', 'it-left'])
      const left = { pid: 4_000_000, started: '1', where: os.hostname(), holder: randomBytes(8).toString('hex'), program: child.pid }
      writeFileSync(path.join(folder, 'backend', 'lock'), JSON.stringify({ ...left, api: 'http://127.0.0.1:47931', programStarted: startOf(child.pid) }))
      const said: string[] = []
      await nothingLeft((line) => said.push(line))
      expect(said[0]).toBe(`backend: one left running by a service that is gone is asked to stop (pid ${child.pid})`)
      expect(startOf(child.pid)).toBeNull()
    } finally {
      for (const [name, value] of Object.entries(before))
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
    }
  }, 120_000)

  test('a Claude Code that is open is found also once an update has given its file another name', async () => {
    const id = '0b6f1f3e-6f0e-4a52-9d0a-0f1f5f6f7f8f'
    const claude = path.join(folder, 'claude.exe')
    // A program of that name that runs on for a while: Windows' own, under another name
    writeFileSync(claude, readFileSync(path.join(process.env.SystemRoot!, 'System32', 'PING.EXE')))
    const child = await runs(claude, ['-n', '60', '127.0.0.1'])
    mkdirSync(path.join(folder, 'sessions'))
    const startedAt = Date.now()
    const note = { pid: child.pid, sessionId: id, startedAt, kind: 'interactive', entrypoint: 'cli' }
    writeFileSync(path.join(folder, 'sessions', `${child.pid}.json`), JSON.stringify(note))
    renameSync(claude, `${claude}.old.${startedAt}`)
    expect(await openClaude([folder])).toEqual([{ id, startedAt }])
  }, 60_000)
})

describe.skipIf(!native)('the disk a folder is on', () => {
  test('is one fixed in this machine, by the name Windows gives its file system, and a share of a machine is none', () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-disk-')), 'a file')
    writeFileSync(file, '')
    const said = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Volume -FilePath ${psQuote(file)}).FileSystemType`], {
      encoding: 'utf8',
    }).stdout.trim()
    expect(diskOf(path.dirname(file))).toEqual({ fixed: true, kind: said })
    expect(unfit(file)).toBeUndefined()
    // The same folder by way of this machine's own share of its disk
    const shared = `\\\\localhost\\${file.replace(':', '$')}`
    if (existsSync(shared)) expect(unfit(shared)).toBe('network')
    rmSync(path.dirname(file), { recursive: true, force: true })
  })
})
