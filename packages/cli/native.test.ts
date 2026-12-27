// The two programs It is, and the one rule by which a whole program put at `it` becomes the two
// (`src/native.ts`). What stands for the native one here is a program that starts and ends well,
// and for the whole one a file as large as one. That a real one starts over as the other, with its
// words and its input, is tried where real ones are built (`e2e/install.mjs`).
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FIRST_WORDS } from '@it/protocol'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { INSTALLATION, INSTALLATION_FILE } from './src/installation'
import { address, FULL, IT, installationHome, itself, placeOf, WHOLE_LEAST } from './src/installation-home'
import { beside, layOut, settle, startOver, written } from './src/native'
import { command } from './src/service'
import { shim } from './src/setup'
import { removeInstallationFiles, stepOutOf } from './src/uninstall-files'

// One word is the native program's here, and this program carries one
vi.mock('@it/protocol', async (original) => ({ ...(await original<typeof import('@it/protocol')>()), NATIVE_COMMANDS: ['state'] }))
vi.mock('./src/native.generated', () => ({ NATIVE: '' }))

const windows = process.platform === 'win32'
/** A program that ends with a code, whatever it is asked: a script, and on Windows one made by the compiler every Windows has. */
function program(code: number, does = ''): Buffer {
  if (!windows) return Buffer.from(`#!/bin/sh\nexit ${code}\n`)
  const at = mkdtempSync(path.join(os.tmpdir(), 'it-made-'))
  writeFileSync(path.join(at, 'a.cs'), `class A { static int Main(string[] a) { ${does} return ${code}; } }`)
  const made = spawnSync('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', ['-nologo', '-out:a.exe', 'a.cs'], { cwd: at, encoding: 'utf8' })
  if (made.status !== 0) throw new Error(made.stdout)
  const bytes = readFileSync(path.join(at, 'a.exe'))
  rmSync(at, { recursive: true, force: true })
  return bytes
}
let native: Buffer
let broken: Buffer
beforeAll(() => {
  native = program(0)
  broken = program(1)
})

let folder: string
let bin: string
let it: string
let full: string
/** Writes what stands for a whole program, and says which one a file is. */
const whole = (file: string, name: string) => {
  writeFileSync(file, name)
  truncateSync(file, WHOLE_LEAST)
}
const says = (file: string) => {
  const at = openSync(file, 'r')
  try {
    const start = Buffer.alloc(40)
    readSync(at, start, 0, 40, 0)
    return statSync(file).size < WHOLE_LEAST ? 'native' : start.toString('utf8').replace(/\0+$/, '')
  } finally {
    closeSync(at)
  }
}
const holds = () =>
  Object.fromEntries(
    readdirSync(bin)
      .filter((name) => !/^it\.old\.\d+\.exe$/.test(name))
      .map((name) => [name, says(path.join(bin, name))]),
  )
const was = { home: process.env.IT_HOME, program: process.execPath, script: process.argv[1]! }
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'it-native-')))
  bin = path.join(folder, 'bin')
  it = path.join(bin, IT)
  full = path.join(bin, FULL)
  mkdirSync(bin)
  writeFileSync(path.join(folder, INSTALLATION_FILE), INSTALLATION)
  whole(it, 'this one')
  process.env.IT_HOME = folder
})
afterEach(() => {
  process.execPath = was.program
  process.argv[1] = was.script
  if (was.home === undefined) delete process.env.IT_HOME
  else process.env.IT_HOME = was.home
  rmSync(folder, { recursive: true, force: true })
})

describe('a whole program at `it`', () => {
  test('gives the name to the native one and stays beside it, over the one of the version before too, and a second time changes nothing', () => {
    whole(full, 'the one before')
    expect(layOut(it, () => native)).toBe(true)
    expect(holds()).toEqual({ [IT]: 'native', [FULL]: 'this one' })
    if (!windows) expect(statSync(it).mode & 0o777).toBe(0o755)
    expect(layOut(it, () => native)).toBe(true)
    expect(holds()).toEqual({ [IT]: 'native', [FULL]: 'this one' })
  })

  // An update may fetch only what is new and put the rest together from this file, which it holds to the release's checksum
  test('is byte for byte what was put there, and `itself` names it, whichever of the two is running', () => {
    const sum = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
    const released = sum(it)
    expect(layOut(it, () => native)).toBe(true)
    expect([sum(full), sum(itself(it)), sum(itself(full))]).toEqual([released, released, released])
  })

  test('keeps the name where the native one does not run here, or cannot be written, and goes on as it was', () => {
    expect(layOut(it, () => broken)).toBe(false)
    expect(says(it)).toBe('this one')
    expect(
      layOut(it, () => {
        throw new Error('the disk is full')
      }),
    ).toBe(false)
    expect(says(it)).toBe('this one')
    expect(layOut(it, () => native)).toBe(true)
  })

  // As whatever looks into every new program there does, or the system itself just after one has ended: the file has no other name for that long
  test.skipIf(!windows)('waits a moment for a new program that somebody still has open after it was tried', () => {
    const held = program(
      0,
      `var own = System.Reflection.Assembly.GetEntryAssembly().Location;
       if (a[0] == "hold") using (System.IO.File.Open(own, System.IO.FileMode.Open, System.IO.FileAccess.Read, System.IO.FileShare.Read)) System.Threading.Thread.Sleep(900);
       else { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(own, "hold") { UseShellExecute = false }); System.Threading.Thread.Sleep(400); }`,
    )
    // But for a hook, which an agent app waits for after every tool
    expect(layOut(it, () => held, false)).toBe(false)
    expect([says(it), says(full)]).toEqual(['this one', 'this one'])
    expect(layOut(it, () => held)).toBe(true)
    expect([says(it), says(full)]).toEqual(['native', 'this one'])
    // The one it was had a second name in `it-full`, and was given no third
    expect(readdirSync(bin).filter((name) => name.startsWith('it.old.'))).toEqual([])
  })

  test('leaves one alone that an update put there in the meantime', () => {
    const put = () => {
      const next = path.join(folder, 'next')
      whole(next, 'the next one')
      rmSync(it)
      linkSync(next, it)
      return native
    }
    expect(layOut(it, put)).toBe(false)
    expect(says(it)).toBe('the next one')
    // Which then does the same for itself
    expect(layOut(it, () => native)).toBe(true)
    expect(holds()).toEqual({ [IT]: 'native', [FULL]: 'the next one' })
  })

  // By its number and not by a time: what is on its way to `it-full` is a second name of `it`, and is as old as the download
  test('clears away what one that has ended left in the middle of it, and nothing of one that is at it or of anyone else', () => {
    const ended = spawnSync(process.execPath, ['-e', '']).pid
    const parts = (pid: number) => [FULL, IT].map((name) => `${name}.${pid}.0123456789abcdef.part${path.extname(IT)}`)
    for (const name of [...parts(ended), ...parts(process.ppid), 'it-here.part']) {
      writeFileSync(path.join(bin, name), '')
      utimesSync(path.join(bin, name), 1, 1)
    }
    // And the folder of one that wrote the native program for its own run alone
    for (const pid of [ended, process.ppid]) mkdirSync(path.join(bin, `.it-${pid}-aB3dE9`))
    layOut(it, () => native)
    expect(
      readdirSync(bin)
        .filter((name) => !name.startsWith('it.old.'))
        .sort(),
    ).toEqual([IT, FULL, ...parts(process.ppid), 'it-here.part', `.it-${process.ppid}-aB3dE9`].sort())
  })
})

describe('a word that is the native program’s', () => {
  test('is done by the native program beside this one only where this one is `it-full`: a new version that an update asks what it is has another beside it', () => {
    layOut(it, () => native)
    whole(path.join(bin, '.it-upgrade-77'), 'the next one')
    expect([beside(full), beside(it), beside(path.join(bin, '.it-upgrade-77'))]).toEqual([it, undefined, undefined])
    rmSync(it)
    expect(beside(full)).toBeUndefined()
  })

  test('is not sent round where that one has sent it here, which it says in the place of its name, and every other word is this one’s', async () => {
    layOut(it, () => native)
    await expect(startOver('state', full, FIRST_WORDS.handed)).rejects.toThrow('do not agree on whose `state` is')
    await expect(startOver('setup', full, FIRST_WORDS.handed)).resolves.toBeUndefined()
    await expect(startOver('', full, FIRST_WORDS.handed)).resolves.toBeUndefined()
  })
})

// What the system says of a file with two names is another of them on a Mac, by when each was given
describe('the name a program is known by', () => {
  test('is the one it was asked for by, in its real folder and behind every link that leads to it, whatever other name the file has', () => {
    linkSync(it, full)
    expect([placeOf(it), placeOf(full)]).toEqual([it, full])
    if (!windows) {
      const links = path.join(folder, 'links')
      mkdirSync(links)
      symlinkSync(bin, path.join(folder, 'to-bin'))
      symlinkSync(path.join('..', 'to-bin', IT), path.join(links, 'one'))
      symlinkSync('one', path.join(links, 'two'))
      expect([placeOf(path.join(folder, 'to-bin', IT)), placeOf(path.join(links, 'two'))]).toEqual([it, it])
    }
    expect(() => placeOf(path.join(bin, 'none'))).toThrow('ENOENT')
  })
})

// Agent apps let the commands they shut in write in the system's folder for temporary files, and
// what is started from there could be theirs by then. This runs under Node, which has no way to
// ask Linux for a file in memory, so it takes the folder on every system
describe('the native program that is written for one run alone', () => {
  test('is in a new folder beside the whole one, which is kept to this person, and nothing of it is in the system’s temporary one', () => {
    const tmp = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP }
    const temporary = path.join(folder, 'temporary')
    mkdirSync(temporary)
    for (const name of Object.keys(tmp)) process.env[name] = temporary
    try {
      const at = written(it, () => native)
      expect(path.dirname(path.dirname(at))).toBe(bin)
      expect(readFileSync(at).equals(native)).toBe(true)
      expect(readdirSync(temporary)).toEqual([])
      if (!windows) expect(statSync(path.dirname(at)).mode & 0o777).toBe(0o700)
      // Every right in it is its own: none is taken from the folder above, to which others may have been added
      else expect(spawnSync('icacls.exe', [path.dirname(at)], { encoding: 'utf8' }).stdout).not.toContain('(I)')
    } finally {
      for (const [name, value] of Object.entries(tmp))
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
    }
  })

  test('is not written, and not started, where that folder cannot be made: it is said what to do', () => {
    expect(() => written(path.join(folder, 'not there', IT), () => native)).toThrow(
      expect.objectContaining({ code: 'blocked', hint: expect.stringContaining('outside that sandbox') }),
    )
  })
})

describe('the whole program beside the native one', () => {
  test('puts the native one it carries at `it` where another version’s is there, and leaves one alone that does not run or is a whole program', () => {
    layOut(it, () => native)
    const other = Buffer.concat([native, Buffer.from('\n')])
    const left = `${IT}.${spawnSync(process.execPath, ['-e', '']).pid}.0123456789abcdef.part${path.extname(IT)}`
    writeFileSync(path.join(bin, left), '')
    settle(full, () => other)
    expect(readFileSync(it).equals(other)).toBe(true)
    expect(readdirSync(bin)).not.toContain(left)
    settle(full, () => broken)
    expect(readFileSync(it).equals(other)).toBe(true)
    rmSync(it)
    whole(it, 'the next one')
    settle(full, () => native)
    expect(holds()).toEqual({ [IT]: 'the next one', [FULL]: 'this one' })
  })

  test('belongs to the folder it is installed in, is named to everything outside as `it`, and writes nothing over that', () => {
    layOut(it, () => native)
    expect([address(full), address(it), address('/usr/bin/node')]).toEqual([it, it, '/usr/bin/node'])
    expect(installationHome(full)).toBe(folder)
    process.execPath = full
    process.argv[1] = 'serve'
    expect(command()[0]).toBe(it)
    delete process.env.IT_HOME
    expect(shim()).toBe(it)
    process.env.IT_HOME = folder
    expect(readFileSync(shim(), 'utf8')).not.toContain(FULL)
    expect(says(it)).toBe('native')
  })

  // The native one has no runtime inside it, and would be asked for one by a program that gave it its own name while it ran
  test('starts itself, as the runtime inside it, from the file that has one, whichever name it was started by', () => {
    expect(itself(it)).toBe(it)
    layOut(it, () => native)
    expect([itself(it), itself(full)]).toEqual([full, full])
    process.execPath = it
    expect(statSync(itself()).size).toBeGreaterThanOrEqual(WHOLE_LEAST)
  })

  test('is asked for that file by every part of the source that starts it as that runtime', () => {
    const starts = (readdirSync(path.join(__dirname, 'src'), { recursive: true }) as string[])
      .filter((file) => /(?<!\.generated)\.ts$/.test(file))
      .flatMap((file) => {
        const text = readFileSync(path.join(__dirname, 'src', file), 'utf8')
        // From the start of the function it is in, which is where the program is named
        return [...text.matchAll(/BUN_BE_BUN: /g)].map((m) => [file, text.slice(text.lastIndexOf('\n}', m.index), m.index)] as const)
      })
    expect(starts.length).toBeGreaterThanOrEqual(2)
    for (const [file, before] of starts) {
      expect(before, file).toContain('itself()')
      expect(before, file).not.toMatch(/process\.execPath|address\(\)/)
    }
  })

  test('goes with the native one when It is taken off: both step out of the folder on Windows, and nothing is left', () => {
    layOut(it, () => native)
    const to = path.join(folder, 'aside')
    mkdirSync(to)
    if (windows) for (const program of [full, it]) expect(stepOutOf(bin, { program, places: [to], ask: () => true })).toHaveProperty('said')
    expect(readdirSync(to)).toHaveLength(windows ? 2 : 0)
    rmSync(to, { recursive: true })
    removeInstallationFiles(folder, false)
    expect(readdirSync(path.dirname(folder))).not.toContain(path.basename(folder))
  })
})
