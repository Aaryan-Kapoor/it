// What an update asked for on the site has the new program fetch before anything is replaced:
// what is made of each answer, and that nothing wrong with the asking keeps an It from being updated.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { askToFetch, backendBeforehand, type Fetched } from './src/beforehand'
import { Problem } from './src/lib'
import { serve } from './src/serve'

const stand = vi.hoisted(() => ({ program: null as string | null }))
// The program the service runs as, where a test says one: the tests run from a script
vi.mock('./src/upgrade', async (original) => {
  const real = await original<typeof import('./src/upgrade')>()
  return { ...real, standalone: () => stand.program ?? real.standalone() }
})

describe('what an update makes of the new program’s answer', () => {
  /** Runs it against these answers, one after the other, and gives what came of it: what was thrown, what was said, and how long each asking was given. */
  const made = async (answers: (Fetched | null)[], forMs = 60_000, between = 1) => {
    const said: string[] = []
    const given: number[] = []
    const refused = (await backendBeforehand('/the/new/it', '9.9.9', {
      until: performance.now() + forMs,
      say: (line) => void said.push(line),
      ask: async (_, within) => {
        given.push(within)
        return answers[given.length - 1]!
      },
      between,
    }).catch((err) => err)) as Problem | undefined
    return { refused, said, given }
  }

  test('goes on without a word where the backend program is here already, and says so where it was fetched', async () => {
    expect(await made([{ fetched: false }])).toMatchObject({ refused: undefined, said: [] })
    expect(await made([{ fetched: true }])).toMatchObject({
      refused: undefined,
      said: ['the backend program of 9.9.9 was fetched in 0 seconds, while this version went on'],
    })
  })

  test('goes on as it would without asking where the new program did not say how it went', async () => {
    const { refused, said, given } = await made([null])
    expect(refused).toBeUndefined()
    expect(said).toEqual(['whether the backend program of 9.9.9 is here could not be learned, and it is seen to as that starts'])
    expect(given).toHaveLength(1)
  })

  test('goes on the same where the system refuses to start the new program at all, which some refusals are told of by a throw', async () => {
    const said: string[] = []
    const refuses = async () => {
      throw Object.assign(new Error('spawn EUNKNOWN'), { code: 'EUNKNOWN' })
    }
    await backendBeforehand('/the/new/it', '9.9.9', { until: performance.now() + 60_000, say: (line) => void said.push(line), ask: refuses })
    expect(said).toEqual(['whether the backend program of 9.9.9 is here could not be learned, and it is seen to as that starts'])
  })

  test('ends the update where the new program says that its backend program cannot be had, with what the person can do about it', async () => {
    const full = await made([{ fetched: false, problem: 'ENOSPC' }])
    expect(full.refused).toMatchObject({
      message: 'The backend program that It 9.9.9 runs could not be fetched (ENOSPC), so nothing was changed.',
      code: 'upgrade_program',
      hint: 'It takes about 200 MB on this machine’s disk. Make room for it, then request the update again.',
    })
    expect(full.said).toEqual(['the backend program of 9.9.9 could not be fetched (ENOSPC), so nothing was changed'])
    const other = await made([{ fetched: false, problem: 'checksum' }])
    expect(other.refused).toMatchObject({ code: 'upgrade_program', hint: expect.stringContaining('`it upgrade`') })
    // Asked once only: neither gets better by itself
    expect([full.given.length, other.given.length]).toEqual([1, 1])
    // The site keeps 300 characters of why an update failed
    for (const { refused } of [full, other]) expect(`${refused!.message} ${refused!.hint}`.length).toBeLessThanOrEqual(300)
  })

  test('asks again where the place could not be reached, three times in all, and goes on as soon as it could', async () => {
    const offline = { fetched: false, problem: 'offline' }
    const never = await made([offline, offline, offline])
    expect(never.given).toHaveLength(3)
    expect(never.refused).toMatchObject({ code: 'offline', hint: expect.stringContaining('request the update again') })
    // A place that is reached, and takes longer than is waited for here, is waited for longer at a terminal
    expect(never.refused!.hint).toContain('`it upgrade`')
    expect(`${never.refused!.message} ${never.refused!.hint}`.length).toBeLessThanOrEqual(300)
    const second = await made([offline, { fetched: true }])
    expect(second.refused).toBeUndefined()
    expect(second.given).toHaveLength(2)
  })

  test('never asks past the time there is: each asking is given what is left of it, and none is begun after it', async () => {
    const offline = { fetched: false, problem: 'offline' }
    const { given, refused } = await made([offline, offline, offline], 1000, 600)
    expect(refused).toMatchObject({ code: 'offline' })
    expect(given).toHaveLength(2)
    expect(given[0]).toBeLessThanOrEqual(1000)
    expect(given[1]).toBeLessThanOrEqual(400)
  })
})

// Windows has more to do as the service starts, and cleared the program's folder there before
test.skipIf(process.platform === 'win32')('what an update that was ended had fetched is cleared from beside the program as the service starts', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'it-beforehand-start-'))
  const was = { IT_HOME: process.env.IT_HOME, DO_NOT_TRACK: process.env.DO_NOT_TRACK }
  try {
    Object.assign(process.env, { IT_HOME: path.join(folder, 'home'), DO_NOT_TRACK: '1' })
    stand.program = path.join(folder, 'bin', 'it')
    mkdirSync(path.dirname(stand.program))
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    for (const name of ['it', `.it-upgrade-${gone}`, `.it-upgrade-${process.pid}`]) writeFileSync(path.join(folder, 'bin', name), '')
    // It is not set up in that folder, so the service ends there once it has cleared
    await expect(serve(() => {})).rejects.toBeInstanceOf(Problem)
    expect(readdirSync(path.join(folder, 'bin')).sort()).toEqual([`.it-upgrade-${process.pid}`, 'it'])
  } finally {
    stand.program = null
    for (const [name, value] of Object.entries(was))
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    rmSync(folder, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('asking the new program', () => {
  let folder = ''
  const was = process.env.IT_HOME
  beforeEach(() => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-beforehand-'))
    process.env.IT_HOME = folder
  })
  afterEach(() => {
    if (was === undefined) delete process.env.IT_HOME
    else process.env.IT_HOME = was
    rmSync(folder, { recursive: true, force: true })
  })
  const program = (script: string) => {
    const file = path.join(folder, 'it')
    writeFileSync(file, `#!/bin/sh\necho "$* $IT_HOME" >> '${folder}/asked'\n${script}\n`, { mode: 0o755 })
    return file
  }

  test('is by its own command, for this It’s folder, and its answer is read also where it ends as a failure', async () => {
    expect(await askToFetch(program(`echo '{"fetched": true}'`), 10_000)).toEqual({ fetched: true })
    expect(readFileSync(path.join(folder, 'asked'), 'utf8')).toBe(`service fetch ${folder}\n`)
    expect(await askToFetch(program(`echo '{"fetched": false, "problem": "offline"}'; exit 1`), 10_000)).toEqual({ fetched: false, problem: 'offline' })
  })

  test('gives nothing where the program knows no such command, says something else, is not there, or has not answered in time', async () => {
    expect(await askToFetch(program(`echo '{"error":{"code":"invalid"}}' >&2; exit 1`), 10_000)).toBeNull()
    for (const other of ['', 'echo fetched', 'echo null', `echo '{"fetched": "yes"}'`]) expect(await askToFetch(program(other), 10_000), other).toBeNull()
    expect(await askToFetch(path.join(folder, 'missing'), 10_000)).toBeNull()
    const began = performance.now()
    expect(await askToFetch(program(`exec sleep 30`), 300)).toBeNull()
    expect(performance.now() - began).toBeLessThan(5000)
    // And a time that is over already is no time without end
    expect(await askToFetch(program(`exec sleep 30`), -5)).toBeNull()
    // What a program gives as its reason is a code, or it is not taken for one
    expect(await askToFetch(program(`echo '{"fetched": false, "problem": "no /home/ana"}'`), 10_000)).toEqual({ fetched: false })
  })
})
