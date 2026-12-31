// Which Claude Code conversations are open at a person's keyboard, as Claude Code keeps note of
// them in its folder's `sessions`: the ones the site asks the person to load It's add-on in.
import childProcess from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ClaudeDiscovery, claudeClosed, KEPT_FOR_CLICKS_MS, KEPT_FOR_NOTICE_MS, openClaude, ranFor, sameProcess } from './src/claude-open'

const folders: string[] = []
afterEach(async () => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})

/** A Claude Code folder with these sessions in it, each written as Claude Code writes one. */
function folderWith(sessions: Record<string, unknown>[]): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'it-claude-'))
  folders.push(folder)
  mkdirSync(path.join(folder, 'sessions'))
  for (const s of sessions) writeFileSync(path.join(folder, 'sessions', `${s.pid}.json`), JSON.stringify(s))
  return folder
}
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`
const session = (pid: number, more: Record<string, unknown> = {}) => ({
  pid,
  sessionId: id(pid % 10),
  cwd: '/somewhere',
  startedAt: 1_000 + pid,
  procStart: `start-${pid}`,
  version: '2.1.321',
  kind: 'interactive',
  entrypoint: 'cli',
  ...more,
})
// Processes 1 to 6 are running, and each is the Claude Code that wrote its file where its file says the moment it began
const alive = (pid: number) => pid >= 1 && pid <= 6
const started = (pid: number, note: { procStart?: unknown }) => note.procStart === `start-${pid}`

describe('the Claude Code conversations open at a person’s keyboard', async () => {
  test('are those of a running Claude Code that a person types to', async () => {
    const folder = folderWith([session(1), session(2, { entrypoint: 'claude-vscode' })])
    expect(await openClaude([folder], alive, started)).toEqual([
      { id: id(1), startedAt: 1_001 },
      { id: id(2), startedAt: 1_002 },
    ])
  })

  test('are not those run for a script or by T3 Code, which no person types to here', async () => {
    const folder = folderWith([session(1, { kind: 'sdk-cli' }), session(2, { entrypoint: 't3-code' }), session(3)])
    expect((await openClaude([folder], alive, started)).map((c) => c.id)).toEqual([id(3)])
  })

  test('are not those whose Claude Code has ended, or whose process number is another program’s by now, or that cannot be checked', async () => {
    const folder = folderWith([session(7), session(1, { procStart: 'another-start' }), session(2)])
    expect((await openClaude([folder], alive, started)).map((c) => c.id)).toEqual([id(2)])
    // Where it cannot be told that the running process is the Claude Code that wrote the note, it is passed over
    expect(await openClaude([folder], alive, () => false)).toEqual([])
  })

  test('a process is the Claude Code that wrote its note only where it began no later than the session did, as `ps` says it', async () => {
    expect(ranFor('  05:03\n')).toBe(303_000)
    expect(ranFor('1:02:03')).toBe(3_723_000)
    expect(ranFor('2-01:02:03')).toBe(2 * 86_400_000 + 3_723_000)
    expect(ranFor('not a time')).toBeUndefined()
    if (process.platform === 'win32') return
    // This test's own process began before now, and after a moment long ago: a note from long ago is another program's
    expect(await sameProcess(process.pid, { startedAt: Date.now() })).toBe(true)
    expect(await sameProcess(process.pid, { startedAt: 1_000 })).toBe(false)
    // And a process that is not running is nobody's
    expect(await sameProcess(2 ** 22 + 7, { startedAt: Date.now() })).toBe(false)
  })

  test('Windows rejects a reused Claude PID and unreadable starts, and checks all notes in one batch', async () => {
    const platform = process.platform
    const spawn = childProcess.execFile
    let calls = 0
    let readable = true
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      childProcess.execFile = new Proxy(spawn, {
        apply(_target, _self, [file, _args, _opts, callback]) {
          calls++
          // The old image-only check accepts both, even though PID 1 now holds another Claude.
          const stdout = file === 'tasklist' ? '"claude.exe","1"' : readable ? '1 116444736100000000\n2 116444736010000000\n' : '1 unreadable\n'
          queueMicrotask(() => callback(null, stdout, ''))
          return {}
        },
      })
      syncBuiltinESMExports()
      const folder = folderWith([session(1), session(2)])
      expect(await openClaude([folder], alive)).toEqual([{ id: id(2), startedAt: 1_002 }])
      expect(calls).toBe(1)
      // The same identity rule applies when called directly, even on Windows hosts.
      expect(await sameProcess(1, { startedAt: 1_001 })).toBe(false)
      expect(await sameProcess(2, { startedAt: 1_002 })).toBe(true)
      readable = false
      expect(await openClaude([folder], alive)).toEqual([])
      expect(await sameProcess(1, { startedAt: 1_001 })).toBe(false)
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
      childProcess.execFile = spawn
      syncBuiltinESMExports()
    }
  })

  describe('on Windows, where each look at the processes starts a PowerShell', () => {
    const platform = process.platform
    const spawn = childProcess.execFile
    let clock = 0
    let looks: string[] = []
    // What PowerShell answers: process 1 and 2 are Claude Codes that began long ago, and process 3 is another program
    let answer: string | undefined = '1 116444736010000000\n2 116444736010000000\n'
    beforeEach(() => {
      clock = 1_000_000
      looks = []
      answer = '1 116444736010000000\n2 116444736010000000\n'
      vi.spyOn(performance, 'now').mockImplementation(() => clock)
      Object.defineProperty(process, 'platform', { value: 'win32' })
      childProcess.execFile = new Proxy(spawn, {
        apply(_target, _self, [file, args, _opts, callback]) {
          looks.push(Buffer.from(args.at(-1), 'base64').toString('utf16le'))
          expect(file).toBe('powershell.exe')
          const said = answer
          queueMicrotask(() => (said === undefined ? callback(new Error('exited with 1'), '', '') : callback(null, said, '')))
          return {}
        },
      })
      syncBuiltinESMExports()
    })
    afterEach(() => {
      vi.restoreAllMocks()
      Object.defineProperty(process, 'platform', { value: platform })
      childProcess.execFile = spawn
      syncBuiltinESMExports()
    })

    test('a scan for the notice whose notes were all covered by a recent look starts none', async () => {
      const discovery = new ClaudeDiscovery()
      const folder = folderWith([session(1)])
      for (let i = 0; i < 10; i++) {
        expect(await openClaude([folder], alive, undefined, discovery, KEPT_FOR_NOTICE_MS)).toEqual([{ id: id(1), startedAt: 1_001 }])
        clock += 5_000
      }
      expect(looks).toHaveLength(1)
      // PowerShell is told not to write its progress for nobody to read
      expect(looks[0]).toMatch(/^\$ProgressPreference = 'SilentlyContinue'; Get-Process -Name claude /)
    })

    test('a scan that decides a click goes by a look no older than half a minute', async () => {
      const discovery = new ClaudeDiscovery()
      const folder = folderWith([session(1)])
      await openClaude([folder], alive, undefined, discovery, KEPT_FOR_NOTICE_MS)
      clock += KEPT_FOR_CLICKS_MS - 1
      expect(await openClaude([folder], alive, undefined, discovery)).toHaveLength(1)
      expect(looks).toHaveLength(1)
      // Process 1 ended without taking its note away, and its number went to another program before any scan saw it gone
      answer = '2 116444736010000000\n'
      clock += 1
      expect(await openClaude([folder], alive, undefined, discovery)).toEqual([])
      expect(looks).toHaveLength(2)
    })

    test('a conversation opened since the last look is looked for at once, and one that closed needs no look', async () => {
      const discovery = new ClaudeDiscovery()
      const folder = folderWith([session(1)])
      expect(await openClaude([folder], alive, undefined, discovery)).toHaveLength(1)
      writeFileSync(path.join(folder, 'sessions', '2.json'), JSON.stringify(session(2)))
      expect((await openClaude([folder], alive, undefined, discovery)).map((c) => c.id)).toEqual([id(1), id(2)])
      expect(looks).toHaveLength(2)
      rmSync(path.join(folder, 'sessions', '2.json'))
      expect((await openClaude([folder], alive, undefined, discovery)).map((c) => c.id)).toEqual([id(1)])
      // A Claude Code that has ended is told by its process at once, without a look
      expect(await openClaude([folder], (pid) => pid !== 1, undefined, discovery)).toEqual([])
      expect(looks).toHaveLength(2)
    })

    test('a note rewritten for another start of the same process number is looked for again', async () => {
      const discovery = new ClaudeDiscovery()
      const folder = folderWith([session(1)])
      await openClaude([folder], alive, undefined, discovery)
      writeFileSync(path.join(folder, 'sessions', '1.json'), JSON.stringify(session(1, { startedAt: 9_999 })))
      expect(await openClaude([folder], alive, undefined, discovery)).toEqual([{ id: id(1), startedAt: 9_999 }])
      expect(looks).toHaveLength(2)
    })

    test('a note left by a Claude Code whose number is another program’s now is passed over without a look at every scan', async () => {
      const discovery = new ClaudeDiscovery()
      const folder = folderWith([session(1), session(3)])
      for (let i = 0; i < 5; i++) {
        expect((await openClaude([folder], alive, undefined, discovery)).map((c) => c.id)).toEqual([id(1)])
        clock += 5_000
      }
      expect(looks).toHaveLength(1)
    })

    test('a number whose Claude Code a scan found ended, and that runs again later, is looked at afresh', async () => {
      const discovery = new ClaudeDiscovery()
      const folder = folderWith([session(1)])
      expect(await openClaude([folder], alive, undefined, discovery)).toHaveLength(1)
      // Process 1 ends without taking its note away, and a scan sees that
      expect(await openClaude([folder], (pid) => pid !== 1, undefined, discovery)).toEqual([])
      // Another program is given number 1, which PowerShell does not count among Claude's
      answer = '2 116444736010000000\n'
      clock += 5_000
      expect(await openClaude([folder], alive, undefined, discovery)).toEqual([])
      expect(looks).toHaveLength(2)
    })

    test('the notice looks at the processes again once the last look is a few minutes old, and what is gone by then is seen', async () => {
      const discovery = new ClaudeDiscovery()
      const folder = folderWith([session(1)])
      await openClaude([folder], alive, undefined, discovery, KEPT_FOR_NOTICE_MS)
      clock += KEPT_FOR_NOTICE_MS - 1
      await openClaude([folder], alive, undefined, discovery, KEPT_FOR_NOTICE_MS)
      expect(looks).toHaveLength(1)
      // Process 1 has ended without taking its note away, and its number is another program's
      answer = '2 116444736010000000\n'
      clock += 1
      expect(await openClaude([folder], alive, undefined, discovery, KEPT_FOR_NOTICE_MS)).toEqual([])
      expect(looks).toHaveLength(2)
    })

    test('a look that could not be read is not kept, and the next scan looks again', async () => {
      const discovery = new ClaudeDiscovery()
      const folder = folderWith([session(1)])
      expect(await openClaude([folder], alive, undefined, discovery, KEPT_FOR_NOTICE_MS)).toHaveLength(1)
      // A look that is due fails: what was kept before it is let go as well
      writeFileSync(path.join(folder, 'sessions', '2.json'), JSON.stringify(session(2)))
      answer = undefined
      expect(await openClaude([folder], alive, undefined, discovery, KEPT_FOR_NOTICE_MS)).toEqual([])
      // Note 2 goes again, so only what the first look covered is open, and it is looked at again all the same
      rmSync(path.join(folder, 'sessions', '2.json'))
      answer = '1 116444736010000000\n'
      expect(await openClaude([folder], alive, undefined, discovery, KEPT_FOR_NOTICE_MS)).toEqual([{ id: id(1), startedAt: 1_001 }])
      expect(looks).toHaveLength(3)
    })

    test('no look is taken where no note names a running process, and none is kept by a discovery that has stopped', async () => {
      const discovery = new ClaudeDiscovery()
      expect(await openClaude([folderWith([session(7)])], alive, undefined, discovery)).toEqual([])
      expect(looks).toHaveLength(0)
      const folder = folderWith([session(1)])
      expect(await openClaude([folder], alive, undefined, discovery)).toHaveLength(1)
      await discovery.stop()
      expect(await openClaude([folder], alive, undefined, discovery)).toEqual([])
      // Another connector's discovery looks for itself
      expect(await openClaude([folder], alive, undefined, new ClaudeDiscovery())).toHaveLength(1)
      expect(looks).toHaveLength(2)
    })
  })

  // The system is said to be a Mac here, and what `ps` answers is made up: nothing in this group starts one
  describe('on a Mac, where asking when a process began starts a `ps` for each', () => {
    const platform = process.platform
    let clock = 0
    let asked: string[] = []
    // How long `ps` says each process has run: 1 and 2 began before their sessions, and 3 is a program that was given the number since
    let ran: Record<string, string> = {}
    let discovery: ClaudeDiscovery
    const began = Date.now() - 60_000
    const opened = (pid: number, more: Record<string, unknown> = {}) => session(pid, { startedAt: began, procStart: undefined, ...more })
    const asking = (discovery: ClaudeDiscovery) =>
      vi.spyOn(discovery, 'output').mockImplementation(async (file, args) => {
        expect([file, ...args.slice(0, -1)]).toEqual(['ps', '-o', 'etime=', '-p'])
        asked.push(args.at(-1)!)
        return ran[args.at(-1)!]
      })
    const ids = async (keptMs?: number, on = alive) => (await openClaude(folders, on, undefined, discovery, keptMs)).map((c) => c.id)
    beforeEach(() => {
      clock = 1_000_000
      asked = []
      ran = { 1: '02:00\n', 2: '1-00:00:00\n', 3: '00:01\n' }
      vi.spyOn(performance, 'now').mockImplementation(() => clock)
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      discovery = new ClaudeDiscovery()
      asking(discovery)
    })
    afterEach(() => {
      vi.restoreAllMocks()
      Object.defineProperty(process, 'platform', { value: platform })
    })

    test('ten looks for the notice start one for each note, one left by a Claude Code whose number is another program’s now among them', async () => {
      folderWith([opened(1), opened(2), opened(3)])
      for (let i = 0; i < 10; i++) {
        expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([id(1), id(2)])
        clock += 5_000
      }
      expect(asked).toEqual(['1', '2', '3'])
    })

    test('a click goes by one no older than half a minute, and the notice by one no older than a few minutes', async () => {
      folderWith([opened(1)])
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([id(1)])
      clock += KEPT_FOR_CLICKS_MS - 1
      expect(await ids()).toEqual([id(1)])
      expect(asked).toHaveLength(1)
      // Process 1 ended without taking its note away, and its number went to another program before any scan saw it gone
      ran[1] = '00:01\n'
      clock += 1
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([id(1)])
      expect(asked).toHaveLength(1)
      expect(await ids()).toEqual([])
      expect(asked).toHaveLength(2)
      clock += KEPT_FOR_NOTICE_MS - 1
      await ids(KEPT_FOR_NOTICE_MS)
      expect(asked).toHaveLength(2)
      clock += 1
      await ids(KEPT_FOR_NOTICE_MS)
      expect(asked).toHaveLength(3)
    })

    test('a number is asked about afresh once a scan has found its process ended, or its note taken away or written for another start', async () => {
      const folder = folderWith([opened(1)])
      const note = path.join(folder, 'sessions', '1.json')
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([id(1)])
      expect(await ids(KEPT_FOR_NOTICE_MS, () => false)).toEqual([])
      // Another program has the number now
      ran[1] = '00:01\n'
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([])
      expect(asked).toHaveLength(2)
      rmSync(note)
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([])
      writeFileSync(note, JSON.stringify(opened(1)))
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([])
      expect(asked).toHaveLength(3)
      writeFileSync(note, JSON.stringify(opened(1, { startedAt: Date.now() })))
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([id(1)])
      expect(asked).toHaveLength(4)
    })

    test('an answer that could not be read is not kept, and neither is one of another connector’s discovery', async () => {
      folderWith([opened(1)])
      delete ran[1]
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([])
      ran[1] = '02:00\n'
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([id(1)])
      expect(asked).toHaveLength(2)
      discovery = new ClaudeDiscovery()
      asking(discovery)
      expect(await ids(KEPT_FOR_NOTICE_MS)).toEqual([id(1)])
      expect(asked).toHaveLength(3)
    })
  })

  test('Windows times out discovery, kills only its child PID, and passes the notes over', async () => {
    const platform = process.platform
    const run = childProcess.execFile
    let child: ReturnType<typeof run> | undefined
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      childProcess.execFile = new Proxy(run, {
        apply(_target, _self, [_file, _args, opts, callback]) {
          expect(opts.timeout).toBe(5000)
          expect(opts.killSignal).toBe('SIGKILL')
          child = run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], opts, callback)
          return child
        },
      })
      syncBuiltinESMExports()
      const folder = folderWith([session(1), session(2)])
      expect(await openClaude([folder], alive)).toEqual([])
      expect(child?.pid).toBeGreaterThan(0)
      expect(child?.killed).toBe(true)
      expect(() => process.kill(child!.pid!, 0)).toThrow()
    } finally {
      childProcess.execFile = run
      syncBuiltinESMExports()
      Object.defineProperty(process, 'platform', { value: platform })
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
        await new Promise<void>((resolve) => child!.once('close', () => resolve()))
      }
    }
  })

  test('stopping discovery kills all owned child PIDs, settles scans, and prevents later scans', async () => {
    const platform = process.platform
    const run = childProcess.execFile
    const discovery = new ClaudeDiscovery()
    const children: ReturnType<typeof run>[] = []
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      childProcess.execFile = new Proxy(run, {
        apply(_target, _self, [_file, _args, opts, callback]) {
          const child = run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...opts, timeout: 60_000 }, callback)
          children.push(child)
          return child
        },
      })
      syncBuiltinESMExports()
      const folder = folderWith([session(1), session(2)])
      const first = openClaude([folder], alive, undefined, discovery)
      const second = openClaude([folder], alive, undefined, discovery)
      expect(children).toHaveLength(2)
      await discovery.stop()
      expect(discovery.stopped).toBe(true)
      expect(await Promise.all([first, second])).toEqual([[], []])
      for (const child of children) expect(() => process.kill(child.pid!, 0)).toThrow()
      expect(await openClaude([folder], alive, undefined, discovery)).toEqual([])
      expect(await sameProcess(1, { startedAt: 1_001 }, undefined, discovery)).toBe(false)
      expect(children).toHaveLength(2)
      await discovery.stop()
    } finally {
      await discovery.stop()
      childProcess.execFile = run
      syncBuiltinESMExports()
      Object.defineProperty(process, 'platform', { value: platform })
    }
  })

  test('stopping discovery does not wait without end for a child the system would not kill', async () => {
    const platform = process.platform
    const run = childProcess.execFile
    const discovery = new ClaudeDiscovery()
    const children: ReturnType<typeof run>[] = []
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      childProcess.execFile = new Proxy(run, {
        apply(_target, _self, [_file, _args, opts, callback]) {
          const child = run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...opts, timeout: 60_000 }, callback)
          // The system refuses the kill, as with EPERM: no exit is ever said
          child.kill = () => {
            child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' }))
            return false
          }
          children.push(child)
          return child
        },
      })
      syncBuiltinESMExports()
      const scan = openClaude([folderWith([session(1)])], alive, undefined, discovery)
      expect(children).toHaveLength(1)
      const began = Date.now()
      await discovery.stop()
      expect(Date.now() - began).toBeLessThan(3_000)
      expect(await scan).toEqual([])
    } finally {
      childProcess.execFile = run
      syncBuiltinESMExports()
      Object.defineProperty(process, 'platform', { value: platform })
      for (const child of children) {
        try {
          process.kill(child.pid!, 'SIGKILL')
        } catch {}
      }
    }
  })

  test('stopping discovery waits at most a short while for a child that never says it ended', async () => {
    const platform = process.platform
    const run = childProcess.execFile
    const discovery = new ClaudeDiscovery()
    const children: ReturnType<typeof run>[] = []
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      childProcess.execFile = new Proxy(run, {
        apply(_target, _self, [_file, _args, opts, callback]) {
          const child = run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...opts, timeout: 60_000 }, callback)
          // The kill is taken, and the child goes on as if it had not been sent
          child.kill = () => true
          children.push(child)
          return child
        },
      })
      syncBuiltinESMExports()
      const scan = openClaude([folderWith([session(1)])], alive, undefined, discovery)
      const began = Date.now()
      await discovery.stop()
      expect(Date.now() - began).toBeLessThan(3_000)
      expect(await scan).toEqual([])
    } finally {
      childProcess.execFile = run
      syncBuiltinESMExports()
      Object.defineProperty(process, 'platform', { value: platform })
      for (const child of children) {
        try {
          process.kill(child.pid!, 'SIGKILL')
        } catch {}
      }
    }
  })

  test('pass over a file that is not as Claude Code writes one, and a folder that has none', async () => {
    const folder = folderWith([session(1, { sessionId: 'not an id' }), session(2, { startedAt: 'yesterday' }), session(3)])
    writeFileSync(path.join(folder, 'sessions', '4.json'), '{ cut short')
    writeFileSync(path.join(folder, 'sessions', '5.json'), JSON.stringify(session(6)))
    expect((await openClaude([folder, path.join(folder, 'no-such-folder')], alive, started)).map((c) => c.id)).toEqual([id(3)])
  })

  test('count a conversation open in two Claude Codes once, as the later of the two', async () => {
    const folder = folderWith([session(1, { sessionId: id(9) }), session(2, { sessionId: id(9) })])
    const other = folderWith([session(3, { sessionId: id(9).toUpperCase() })])
    expect(await openClaude([folder, other, folder], alive, started)).toEqual([{ id: id(9), startedAt: 1_003 }])
  })

  test('read the running process’s own start on Linux, as Claude Code writes it', async () => {
    if (process.platform !== 'linux') return
    // This test's own process, written down as Claude Code would write it
    const stat = readFileSync(`/proc/${process.pid}/stat`, 'utf8')
    const procStart = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    const folder = folderWith([session(process.pid, { sessionId: id(5), procStart })])
    expect((await openClaude([folder])).map((c) => c.id)).toEqual([id(5)])
    const wrong = folderWith([session(process.pid, { sessionId: id(5), procStart: '1' })])
    expect(await openClaude([wrong])).toEqual([])
  })
})

describe('whether a Claude Code conversation was closed, by the notes', () => {
  /** When the folder of the notes last changed. */
  const changed = (folder: string) => statSync(path.join(folder, 'sessions')).mtimeMs

  test('is not so for as long as any note names it, of whatever kind and whether or not its process is found here, and is once the note is gone', () => {
    // 9 runs nowhere here, as one in a container that shares the folder
    const folder = folderWith([session(1), session(2, { kind: 'sdk-cli' }), session(9)])
    for (const n of [1, 2, 9]) expect(claudeClosed(folder, id(n), changed(folder))).toBe(false)
    expect(claudeClosed(folder, id(1).toUpperCase(), changed(folder))).toBe(false)
    rmSync(path.join(folder, 'sessions', '2.json'))
    expect(claudeClosed(folder, id(2), changed(folder))).toBe(true)
  })

  test('is not known of one that was written to at another time than its note went, which lost its note to another Claude Code and may be at work', () => {
    const folder = folderWith([session(1)])
    expect(claudeClosed(folder, id(3), changed(folder) + 50)).toBe(true)
    expect(claudeClosed(folder, id(3), changed(folder) - 50)).toBe(true)
    // It has written since, or was silent as its note went
    expect(claudeClosed(folder, id(3), changed(folder) + 1500)).toBe(false)
    expect(claudeClosed(folder, id(3), changed(folder) - 1500)).toBe(false)
  })

  test('is not known where Claude Code keeps no notes, or one of them cannot be read just now', () => {
    const folder = folderWith([])
    const at = changed(folder)
    expect(claudeClosed(folder, id(1), at)).toBe(true)
    writeFileSync(path.join(folder, 'sessions', '4.json'), '{"pid":4,"sess')
    expect(claudeClosed(folder, id(1), changed(folder))).toBe(false)
    writeFileSync(path.join(folder, 'sessions', '4.json'), '{"pid":4}')
    expect(claudeClosed(folder, id(1), changed(folder))).toBe(false)
    rmSync(path.join(folder, 'sessions'), { recursive: true })
    expect(claudeClosed(folder, id(1), at)).toBe(false)
  })
})
