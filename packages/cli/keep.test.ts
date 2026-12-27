// A run of an agent app, as It starts one with nobody there (`carryOn`), and its keeper, which is
// It's native program (`packages/it/src/keep`). What is told here is one and the
// same on Linux, macOS and Windows, under Node and under Bun, which the installed program runs on:
// CI runs this file on Windows with `bun test ./packages/cli/keep.test.ts` as well.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FIRST_WORDS } from '@it/protocol'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { nativeAt } from './src/native'
import { carryOn, endRun, STOPPED } from './src/wake'

const windows = process.platform === 'win32'
// A stand-in for an agent app. It says what it was given, starts something apart from itself that
// runs until it is ended, as a command left in the background does, and ends as it is told
const AGENT = `const fs = require('fs'), path = require('path'), { spawn } = require('child_process')
const [dir, how, ...words] = process.argv.slice(2)
let input = ''
process.stdin.setEncoding('utf8').on('data', (piece) => { input += piece }).on('end', () => {
  const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, detached: true })
  left.unref()
  fs.appendFileSync(path.join(dir, 'times'), 'x')
  fs.writeFileSync(path.join(dir, 'part'), JSON.stringify({ input, words, pid: process.pid, left: left.pid, cwd: process.cwd(), env: process.env }))
  fs.renameSync(path.join(dir, 'part'), path.join(dir, 'ran.json'))
  if (how === 'wait') return void setInterval(() => {}, 1000)
  console.log('first'); console.error('the last line, Ünï 文')
  setTimeout(() => how === 'killed' ? process.kill(process.pid, 'SIGKILL') : process.exit(Number(how)), 50)
})
`
interface Ran {
  input: string
  words: string[]
  pid: number
  left: number
  cwd: string
  env: Record<string, string>
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (ok: () => boolean, ms = 60_000) => {
  for (const by = Date.now() + ms; !ok(); await pause(10)) if (Date.now() > by) throw new Error('it did not come to be in time')
}

let folder: string
const left: number[] = []
beforeEach(() => {
  // A name as a person's own may be
  folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'it keep Ünï 文 ')))
})
afterEach(async () => {
  for (const pid of left.splice(0))
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  // Windows lets a folder go a moment after the last program that ran in it has ended
  await until(() => {
    try {
      rmSync(folder, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }, 15_000)
}, 40_000)

const ranIn = async (dir: string): Promise<Ran> => {
  await until(() => existsSync(path.join(dir, 'ran.json')))
  const ran = JSON.parse(readFileSync(path.join(dir, 'ran.json'), 'utf8')) as Ran
  left.push(ran.pid, ran.left)
  return ran
}
/** One run of the stand-in, in a folder of its own. */
function agent(how: string | number, words: string[] = [], env: NodeJS.ProcessEnv = process.env) {
  const dir = path.join(folder, randomUUID())
  mkdirSync(dir)
  writeFileSync(path.join(dir, 'agent.js'), AGENT)
  const stop = new AbortController()
  const run = randomUUID()
  const kept = { said: [] as string[], began: 0, brokeOff: 0, unsure: 0 }
  const ended = carryOn(
    { argv: [process.execPath, path.join(dir, 'agent.js'), dir, String(how), ...words], input: 'what was done, Ünï 文', app: 'Stand-in' },
    dir,
    { harness: 'pi', session: 's-1', run },
    {
      signal: stop.signal,
      env,
      keepIn: path.join(dir, 'logs'),
      said: (said) => kept.said.push(said),
      began: () => kept.began++,
      brokeOff: () => kept.brokeOff++,
      unsure: () => kept.unsure++,
    },
  )
  const times = () => (existsSync(path.join(dir, 'times')) ? readFileSync(path.join(dir, 'times'), 'utf8').length : 0)
  return { dir, run, ended, stop, kept, times, ran: () => ranIn(dir) }
}
/** The keepers there are of runs in a folder, by their command line. */
const keepersIn = (dir: string): number[] => {
  const listed = windows
    ? spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like \'*keep-run*\' } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }',
        ],
        { encoding: 'utf8' },
      )
    : spawnSync('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8' })
  // Without the letters that a console of Windows' would write in its own way
  const id = path.basename(dir)
  return String(listed.stdout)
    .split(/\r?\n/)
    .filter((line) => line.includes('keep-run') && line.includes(id))
    .map((line) => Number.parseInt(line, 10))
}

test('an app is given its message, its words, its folder and its environment as they are, and says how it went in full', async () => {
  const words = ['two words', '', 'a "quote"\\', "it's %PATH% ^&|<>!`$x", 'line\nend', '文 😀', '--', '--help', 'back\\\\slash\\']
  const env = { ...process.env, KEY: 'Ünï 文 "x"', EMPTY: '', lower_Case: 'as it is' }
  const one = agent(3, words, env)
  expect(await one.ended).toBe('Stand-in exited with 3')
  const ran = await one.ran()
  expect(ran).toMatchObject({ input: 'what was done, Ünï 文', words, cwd: one.dir })
  const own = ({ IT_HARNESS: _a, IT_SESSION: _b, IT_RUN: _c, PWD: _d, OLDPWD: _e, ...rest }: NodeJS.ProcessEnv) => rest
  expect(own(ran.env)).toEqual(own(env))
  expect(ran.env).toMatchObject({ IT_HARNESS: 'pi', IT_SESSION: 's-1', IT_RUN: one.run, PWD: one.dir })
  expect({ ...one.kept, times: one.times() }).toEqual({ said: ['the last line, Ünï 文'], began: 1, brokeOff: 1, unsure: 0, times: 1 })
  // Nothing that was kept of it is left behind
  expect(readdirSync(path.join(one.dir, 'logs'))).toEqual([])
}, 60_000)

test('an app’s own code is told whole, only 0 is a run that ended well, and what a run left running is let be after that alone', async () => {
  for (const code of [1, 2, 126, 127, 255]) {
    const one = agent(code)
    expect([code, await one.ended, one.kept.brokeOff]).toEqual([code, `Stand-in exited with ${code}`, 1])
    // Ended with it, by the time that is said
    expect([code, alive((await one.ran()).left)]).toEqual([code, false])
  }
  // And past what a byte holds, by a program that ends so whatever runs these tests: 256 would else read as 0
  if (windows)
    for (const code of [256, 1060, 3_221_225_477]) {
      const argv = [path.join(process.env.SystemRoot!, 'System32', 'cmd.exe'), '/d', '/c', `exit ${code | 0}`]
      expect(await carryOn({ argv, input: '', app: 'Stand-in' }, folder, { harness: 'pi', session: 's-1' })).toBe(`Stand-in exited with ${code}`)
    }
  const well = agent(0)
  expect([await well.ended, well.kept.brokeOff, well.kept.said]).toEqual([null, 0, []])
  const ran = await well.ran()
  await pause(300)
  expect([alive(ran.pid), alive(ran.left)]).toEqual([false, true])
}, 120_000)

test.skipIf(windows)(
  'an app that a signal ended is said to have ended with it',
  async () => {
    const one = agent('killed')
    expect([await one.ended, one.kept.brokeOff]).toEqual(['Stand-in exited with SIGKILL', 1])
    expect(alive((await one.ran()).left)).toBe(false)
  },
  60_000,
)

test('a program that is not there, or that the system will not start, says so and is no run that broke off, and no shell is given it to read', async () => {
  const [not, mark] = [path.join(folder, 'not-a-program.exe'), path.join(folder, 'read')]
  writeFileSync(not, `echo read > "${mark}"\n`, { mode: 0o755 })
  let brokeOff = 0
  const start = (program: string) =>
    carryOn({ argv: [program, '--print'], input: 'x', app: 'Stand-in' }, folder, { harness: 'pi', session: 's-1' }, { brokeOff: () => brokeOff++ })
  expect(await start(path.join(folder, 'nowhere.exe'))).toBe('Stand-in was not found')
  expect(await start('no-program-of-this-name')).toBe(windows ? 'Stand-in could not be started: Windows would not start its program' : 'Stand-in was not found')
  expect(await start(not)).toBe(`Stand-in could not be started${windows ? ': Windows would not start its program' : ''}`)
  expect([existsSync(mark), brokeOff]).toEqual([false, 0])
}, 60_000)

test('a run that is stopped is ended with everything it started, beside another that goes on, and by the time that is said nothing of it is left', async () => {
  const [one, other] = [agent('wait'), agent('wait')]
  const [ran, others] = await Promise.all([one.ran(), other.ran()])
  expect([ran.pid, ran.left, others.pid, others.left].map(alive)).toEqual([true, true, true, true])
  // Where the system tells it: the keeper is not in the folder the app was started in
  if (process.platform === 'linux') expect([one, other].flatMap(({ dir }) => keepersIn(dir)).map((pid) => readlinkSync(`/proc/${pid}/cwd`))).toEqual(['/', '/'])
  one.stop.abort()
  expect(await one.ended).toBe(STOPPED)
  expect([ran.pid, ran.left].map(alive)).toEqual([false, false])
  expect(await endRun(one.run)).toBe(true)
  expect([others.pid, others.left].map(alive)).toEqual([true, true])
  // As a connector that started again ends what it finds noted: by the run's name alone
  expect(await endRun(other.run)).toBe(true)
  expect([others.pid, others.left].map(alive)).toEqual([false, false])
  expect(await other.ended).toMatch(/^Stand-in exited with /)
  expect([one.kept, other.kept].map(({ unsure, brokeOff }) => [unsure, brokeOff])).toEqual([
    [0, 0],
    [0, 1],
  ])
}, 60_000)

test('the folder a run was held in can be removed the moment the run is said to be over, however it went, and before that by an app that has gone elsewhere', async () => {
  // Windows removes no folder that a program is in, and the keeper is a program too
  const went = await Promise.all(
    Array.from({ length: 24 }, async (_, n) => {
      const dir = path.join(folder, String(n))
      mkdirSync(dir)
      const stop = new AbortController()
      const [file, does] = [
        [process.execPath, ''],
        [process.execPath, 'setInterval(() => {}, 1000)'],
        [path.join(folder, 'not there'), ''],
        [process.execPath, `process.chdir('..'); require('fs').rmdirSync(${JSON.stringify(dir)})`],
      ][n % 4]!
      const ended = carryOn(
        { argv: [file!, '-e', does!], input: '', app: 'Stand-in' },
        dir,
        { harness: 'pi', session: 's-1' },
        { signal: stop.signal, keepIn: path.join(folder, 'logs') },
      )
      if (n % 4 === 1) setTimeout(() => stop.abort(), 300)
      const why = await ended
      if (n % 4 !== 3) rmdirSync(dir)
      return why
    }),
  )
  expect(went).toEqual(went.map((_, n) => [null, STOPPED, 'Stand-in was not found', null][n % 4]))
}, 60_000)

test('a run whose keeper is ended by force ends as well, has broken off, and is not started again', async () => {
  const one = agent('wait')
  const ran = await one.ran()
  const keepers = keepersIn(one.dir)
  expect(keepers.length).toBe(1)
  process.kill(keepers[0]!, 'SIGKILL')
  expect(await one.ended).toMatch(/^Stand-in exited with /)
  await until(() => !alive(ran.pid) && !alive(ran.left), 5_000)
  expect([one.times(), one.kept]).toEqual([1, { said: [], began: 1, brokeOff: 1, unsure: 0 }])
}, 60_000)

test('a run ends with It, where that is ended by force, and so does what an app that ended well had left running on Windows', async () => {
  // A stand-in for the service, which starts a keeper as `carryOn` does and then waits until it is ended
  const service = path.join(folder, 'service.js')
  writeFileSync(
    service,
    `const [it, ...words] = process.argv.slice(2)
const keeper = require('child_process').spawn(it, words, { argv0: '${FIRST_WORDS.keep}', stdio: ['pipe', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true, detached: ${!windows} })
keeper.stdin.end('hello')
setInterval(() => {}, 1000)
`,
  )
  for (const how of ['wait', '0']) {
    const dir = path.join(folder, how)
    mkdirSync(dir)
    writeFileSync(path.join(dir, 'agent.js'), AGENT)
    const words = [service, nativeAt(), process.execPath, path.join(dir, 'agent.js'), dir, how]
    const it: ChildProcess = spawn(process.execPath, words, { cwd: dir, env: { ...process.env, IT_RUN: randomUUID() }, stdio: 'ignore', windowsHide: true })
    left.push(it.pid!)
    const ran = await ranIn(dir)
    expect(ran.input).toBe('hello')
    await until(() => how === 'wait' || !alive(ran.pid))
    expect(alive(ran.left)).toBe(true)
    it.kill('SIGKILL')
    await until(() => !alive(ran.pid), 15_000)
    if (how === 'wait' || windows) await until(() => !alive(ran.left), 15_000)
    else expect(alive(ran.left)).toBe(true)
  }
}, 60_000)

test('what a run leaves in no group, no family and no environment of its own is ended with it where the system has a way to know it, and what carries another run’s name never is', async () => {
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: { ...process.env, IT_RUN: randomUUID() } })
  left.push(other.pid!)
  const mark = path.join(folder, 'apart.pid')
  // Twice removed from the app, in a session of its own, with nothing handed on to it
  const last = 'setInterval(() => {}, 1000)'
  const middle = `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(last)}], { env: { SystemRoot: process.env.SystemRoot }, detached: true, stdio: 'ignore', windowsHide: true }); require('fs').writeFileSync(${JSON.stringify(mark)}, String(c.pid)); c.unref()`
  const app = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(middle)}], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); setInterval(() => {}, 1000)`
  const stop = new AbortController()
  const ended = carryOn({ argv: [process.execPath, '-e', app], input: '', app: 'Stand-in' }, folder, { harness: 'pi', session: 's-1' }, { signal: stop.signal })
  await until(() => existsSync(mark) && readFileSync(mark, 'utf8') !== '')
  const apart = Number(readFileSync(mark, 'utf8'))
  left.push(apart)
  await pause(200)
  stop.abort()
  expect(await ended).toBe(STOPPED)
  // On macOS nothing says any more whose it was
  if (process.platform !== 'darwin') expect(alive(apart)).toBe(false)
  expect(alive(other.pid!)).toBe(true)
}, 60_000)

test('a run goes on while an update puts another program in the place of its keeper’s, and lets go of the one moved aside as it ends', async () => {
  const bin = path.join(folder, 'bin')
  mkdirSync(bin)
  const [program, aside] = [path.join(bin, windows ? 'it.exe' : 'it'), path.join(bin, 'it.old.1.exe')]
  copyFileSync(nativeAt(), program)
  const was = process.env.IT_NATIVE
  process.env.IT_NATIVE = program
  try {
    const one = agent('wait')
    const ran = await one.ran()
    // As an update does it (`upgrade.ts`), and the install script
    renameSync(program, aside)
    writeFileSync(program, 'another')
    await pause(200)
    expect([alive(ran.pid), alive(ran.left)]).toEqual([true, true])
    // What is there now starts nothing, which is a start that failed, and is tried again as any is
    const next = agent('wait')
    expect([await next.ended, next.times(), next.kept.brokeOff]).toEqual(['Stand-in could not be started', 0, 0])
    one.stop.abort()
    expect(await one.ended).toBe(STOPPED)
    expect([alive(ran.pid), alive(ran.left)]).toEqual([false, false])
    await until(() => {
      try {
        rmSync(aside)
        return true
      } catch {
        return false
      }
    }, 10_000)
    // And one that is not there at all, as for a moment of an update
    rmSync(program)
    expect(await agent('wait').ended).toBe('Stand-in could not be started')
  } finally {
    if (was === undefined) delete process.env.IT_NATIVE
    else process.env.IT_NATIVE = was
  }
}, 60_000)

test('a run is ended before it is given anything to do where it cannot be written down', async () => {
  const mark = path.join(folder, 'read')
  const app = `process.stdin.resume().on('end', () => require('fs').writeFileSync(${JSON.stringify(mark)}, ''))`
  const ended = await carryOn(
    { argv: [process.execPath, '-e', app], input: 'x', app: 'Stand-in' },
    folder,
    { harness: 'pi', session: 's-1' },
    {
      began: () => {
        throw new Error('the disk is full')
      },
    },
  )
  expect(ended).toBe('Stand-in was started and could not be noted down, so it was ended before it was given anything to do')
  await pause(200)
  expect(existsSync(mark)).toBe(false)
}, 60_000)

test('no word given to `it` has it start anything, in the environment of a run and with all that a keeper is given', async () => {
  const app = [process.execPath, '-e', "require('fs').writeFileSync(process.env.MARK, '')"]
  const env = { ...process.env, IT_HOME: path.join(folder, 'it'), DO_NOT_TRACK: '1' }
  /** What came of starting the program with these words, by this name for it or its own path. */
  const started = async (words: string[], argv0?: string, name: string | undefined = randomUUID(), hold: 'pipe' | number = 'pipe') => {
    const mark = path.join(folder, randomUUID())
    const given = { ...env, MARK: mark, ...(name ? { IT_RUN: name } : {}) }
    const it = spawn(nativeAt(), words, { env: given, stdio: ['pipe', 'pipe', 'pipe', hold, 'pipe'], windowsHide: true, ...(argv0 ? { argv0 } : {}) })
    let [said, word] = ['', '']
    for (const pipe of it.stdio) pipe?.on('error', () => {})
    it.stderr!.on('data', (piece) => {
      said += piece
    })
    it.stdio[4]!.on('data', (piece) => {
      word += piece
    })
    const code = await new Promise((resolve) => it.once('close', resolve))
    return { did: existsSync(mark), code, said, word }
  }
  // What its service says does, by the very name for it
  expect(await started(app, FIRST_WORDS.keep)).toMatchObject({ did: true, code: 0, word: 'ran 0' })
  // Any word after the name is a word of `it`'s, and one it does not know is for the larger program, which is not here
  const typed = ['keep-run', 'KEEP-RUN', 'keep', 'it', FIRST_WORDS.keep, `"${FIRST_WORDS.keep}"`, FIRST_WORDS.end, 'hook', '--', '-', '']
  const lines = typed.flatMap((word) => [
    [word, ...app],
    ['--%', word, ...app],
    ['--', word, ...app],
    [word, '--', ...app],
    [`${word} ${app[0]}`, ...app.slice(1)],
  ])
  const tried = await Promise.all(lines.map(async (words) => ({ words, ...(await started(words)) })))
  expect(tried.filter(({ did, word }) => did || word)).toEqual([])
  expect(tried[0]).toMatchObject({ code: 1, said: expect.stringContaining('backend_program') })
  // And neither does a name that is another, however near: a path to it, another case, a part of it
  const near = [`./${FIRST_WORDS.keep}`, path.join(folder, FIRST_WORDS.keep), FIRST_WORDS.keep.toUpperCase(), 'keep-run', 'it  keep-run', 'it keep-run.exe']
  const named = await Promise.all(near.map(async (name) => ({ name, ...(await started(app, name)) })))
  expect(named.filter(({ did, word }) => did || word)).toEqual([])
  // Nor the service's word where the run has no name or one that can be none, or is let go of before it
  // began: what stands in the hold's place is then at its end from the first
  for (const name of ['', 'a b', 'x\\y', 'r'.repeat(65)])
    expect(await started(app, FIRST_WORDS.keep, name)).toEqual({ did: false, code: 2, said: '', word: '' })
  const none = openSync(os.devNull, 'r')
  expect(await started(app, FIRST_WORDS.keep, randomUUID(), none)).toMatchObject({ did: false, word: 'ended' })
  closeSync(none)
  expect((await started(['a b'], FIRST_WORDS.end)).code).toBe(2)
}, 120_000)

test.skipIf(!windows)(
  'on Windows a run whose name another run has is not started, and neither is a command script or a program not named in full',
  async () => {
    const one = agent('wait')
    const ran = await one.ran()
    const mark = path.join(folder, 'started')
    const start = (argv: string[], run?: string) =>
      carryOn({ argv, input: '', app: 'Stand-in' }, folder, { harness: 'pi', session: 's-1', ...(run ? { run } : {}) }, {})
    expect(await start([process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(mark)}, '')`], one.run)).toBe(
      'Stand-in could not be started: Windows would not keep it in a job of its own, which It needs to be able to end it',
    )
    expect(alive(ran.pid)).toBe(true)
    writeFileSync(path.join(folder, 'app.cmd'), `@echo x> "${mark}"\r\n`)
    copyFileSync(process.execPath, path.join(folder, 'here.exe'))
    for (const program of [path.join(folder, 'app.cmd'), path.join(folder, 'app.cmd.'), 'here.exe', '.\\here.exe'])
      expect([program, await start([program, 'x'])]).toEqual([program, 'Stand-in could not be started: Windows would not start its program'])
    expect(existsSync(mark)).toBe(false)
  },
  60_000,
)

// Node has no way to ask Windows for the window
test.skipIf(!windows || !('Bun' in globalThis))(
  'on Windows a run shows no window, and neither does what it starts',
  async () => {
    const [script, out] = [path.join(folder, 'window.ts'), path.join(folder, 'said')]
    appendFileSync(
      script,
      `import { dlopen } from 'bun:ffi'
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(out)}, String(dlopen('kernel32.dll', { GetConsoleWindow: { args: [], returns: 'u64' } }).symbols.GetConsoleWindow()) + ' ')
if (process.argv[2] === 'first') spawnSync(process.execPath, [${JSON.stringify(script)}, 'second'])
`,
    )
    expect(await carryOn({ argv: [process.execPath, script, 'first'], input: '', app: 'Stand-in' }, folder, { harness: 'pi', session: 's-1' })).toBeNull()
    expect(readFileSync(out, 'utf8')).toBe('0 0 ')
  },
  60_000,
)
