// A file that is made once and has one name from the start. The standalone program moves it to its
// name on Windows, where nothing has that name, and does not give it a second one for a moment, in
// which another program's look can have Windows refuse for good that the file be replaced.
//
// Under vitest these run on Node, with a stand-in for what Windows does. CI also runs this file
// on Windows with `bun test ./packages/cli/one-name.test.ts`, under the Bun that the standalone
// program is built with, which is where the last group runs.
import { spawn } from 'node:child_process'
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
// Before what it is imported by, as everywhere in the program: the two need each other
import './src/lib'
import { makeOnce } from './src/serve/config'
import { asksWindows, movedToFree } from './src/win32'

const bun = 'Bun' in globalThis
const native = process.platform === 'win32' && bun
let folder: string
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-one-name-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  if (!bun) syncBuiltinESMExports()
  rmSync(folder, { recursive: true, force: true })
})
const at = (name: string) => path.join(folder, name)
const refusal = (code: string) => Object.assign(new Error(code), { code })
/** What Windows' own call does: moves a file where nothing has the name, and says whether it did. */
const moves = (from: string, to: string): boolean => {
  if (existsSync(to)) return false
  renameSync(from, to)
  return true
}

// Bun does not let a test stand in for the calls of a module that has imported them
describe.skipIf(bun)('a file that is made once, where the system can move it to a free name', () => {
  /** Has the waits between two tries over at once. */
  const atOnce = () => vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
  const whole = (text = 'first') => {
    writeFileSync(at('whole'), text)
    return at('whole')
  }

  test('is moved, and never has two names; where the name is taken, the one that has it is kept', () => {
    const link = vi.spyOn(fs, 'linkSync')
    syncBuiltinESMExports()
    expect(makeOnce(whole(), at('file'), moves)).toBe(true)
    expect(makeOnce(whole('second'), at('file'), moves)).toBe(false)
    expect([readdirSync(folder), readFileSync(at('file'), 'utf8')]).toEqual([['file'], 'first'])
    expect(link.mock.calls.filter(([from]) => from === at('whole'))).toEqual([])
  })

  test('is tried again where the system refuses and nothing has the name, and is held only once the system says it was moved', () => {
    atOnce()
    let refused = 3
    expect(makeOnce(whole(), at('file'), (from, to) => refused-- <= 0 && moves(from, to))).toBe(true)
    expect(refused).toBe(-1)
    // One that comes to have the name while it is tried again is another's
    rmSync(at('file'))
    let tries = 0
    const other = () => {
      if (++tries === 3) writeFileSync(at('file'), 'theirs')
      return false
    }
    expect(makeOnce(whole(), at('file'), other)).toBe(false)
    expect([readdirSync(folder), readFileSync(at('file'), 'utf8')]).toEqual([['file'], 'theirs'])
  })

  test.each([
    ['refuses it for good', () => false],
    ['cannot be asked after all', () => undefined],
  ])('is given its name the way it was before where the system %s', (_, move) => {
    atOnce()
    expect(makeOnce(whole(), at('file'), move)).toBe(true)
    expect(makeOnce(whole('second'), at('file'), move)).toBe(false)
    expect([readdirSync(folder), readFileSync(at('file'), 'utf8')]).toEqual([['file'], 'first'])
  })

  test('is not made on a disk that cannot give a file a second name, though it could be moved there: an older It makes its lock by one', () => {
    vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw refusal('EPERM')
    })
    syncBuiltinESMExports()
    expect(() => makeOnce(whole(), at('file'), moves)).toThrow(expect.objectContaining({ code: 'home_unfit', message: expect.stringContaining('(EPERM)') }))
    expect(readdirSync(folder)).toEqual([])
  })

  test('is made all the same where the file the disk was asked with cannot be taken away', () => {
    const remove = fs.rmSync
    vi.spyOn(fs, 'rmSync').mockImplementation((name, options) => {
      if (path.basename(String(name)).startsWith('.names.')) throw refusal('EBUSY')
      remove(name, options)
    })
    syncBuiltinESMExports()
    expect(makeOnce(whole(), at('file'), moves)).toBe(true)
    expect(readFileSync(at('file'), 'utf8')).toBe('first')
  })
})

test.skipIf(native)('where Windows cannot be asked, a file is not moved to a free name', () => {
  writeFileSync(at('whole'), 'first')
  expect([asksWindows(), movedToFree(at('whole'), at('file'))]).toEqual([false, undefined])
  expect(readdirSync(folder)).toEqual(['whole'])
})

describe.skipIf(!native)('Windows, moving a file to a free name', () => {
  test('does so once, and leaves what has the name', () => {
    for (const text of ['first', 'second']) {
      writeFileSync(at(text), text)
      expect(movedToFree(at(text), at('file'))).toBe(text === 'first')
    }
    expect([readdirSync(folder).sort(), readFileSync(at('file'), 'utf8')]).toEqual([['file', 'second'], 'first'])
    expect(movedToFree(at('none'), at('other'))).toBe(false)
  })

  test('in a folder with a long name, spaces and letters of other alphabets', () => {
    const deep = path.join(folder, 'ein Ordner mit ümläuten и пробелами', ...Array(6).fill('x'.repeat(40)))
    mkdirSync(deep, { recursive: true })
    const [from, to] = [path.join(deep, 'whole'), path.join(deep, 'file')]
    writeFileSync(from, 'first')
    expect(makeOnce(from, to)).toBe(true)
    expect([to.length > 260, readdirSync(deep), readFileSync(to, 'utf8')]).toEqual([true, ['file'], 'first'])
  })

  // An older It, and It under Node, make theirs by a second name: no two of them may ever have the same one
  test('gives a name to one program alone, whichever of the two ways each of them tries', async () => {
    const rounds = 400
    const begin = Date.now() + 4000
    const program = at('racer.ts')
    writeFileSync(
      program,
      `import { linkSync, unlinkSync, writeFileSync } from 'node:fs'
      import path from 'node:path'
      import ${JSON.stringify(path.resolve(import.meta.dirname, 'src/lib.ts'))}
      import { makeOnce } from ${JSON.stringify(path.resolve(import.meta.dirname, 'src/serve/config.ts'))}
      const [me, how] = process.argv.slice(2)
      const won = []
      for (let n = 0; n < ${rounds}; n++) {
        const [whole, file] = [path.join(${JSON.stringify(folder)}, 'round-' + n + '.' + me), path.join(${JSON.stringify(folder)}, 'round-' + n)]
        writeFileSync(whole, me)
        while (Date.now() < ${begin} + n * 15);
        let mine
        if (how === 'moved') mine = makeOnce(whole, file)
        else {
          try { linkSync(whole, file); mine = true } catch (err) { if (err.code !== 'EEXIST') throw err; mine = false }
          unlinkSync(whole)
        }
        if (mine) won.push(n)
      }
      console.log(JSON.stringify(won))`,
    )
    const ways = { a: 'moved', b: 'moved', c: 'linked', d: 'linked' }
    const won = await Promise.all(
      Object.entries(ways).map(
        ([me, how]) =>
          new Promise<{ me: string; won: number[] }>((done, failed) => {
            const child = spawn(process.execPath, [program, me, how], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
            let said = ''
            child.stdout.on('data', (bytes) => {
              said += bytes
            })
            // Once all it said is here as well, which may be after it has ended
            child.on('close', (code) => (code === 0 ? done({ me, won: JSON.parse(said) }) : failed(new Error(`a racer ended with ${code}`))))
          }),
      ),
    )
    for (let n = 0; n < rounds; n++)
      expect([n, won.filter((one) => one.won.includes(n)).map((one) => one.me)]).toEqual([n, [readFileSync(at(`round-${n}`), 'utf8')]])
  }, 60_000)
})
