// Files that another program has open for a moment. Windows then refuses to rename
// one. The refusals are made up here, on whichever system runs the tests; the files are real.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Problem } from './src/lib'
import { fetchProgram } from './src/serve/backend'

vi.mock('node:fs', async (original) => ({ ...(await original<typeof import('node:fs')>()) }))

const real = { renameSync: fs.renameSync, rmSync: fs.rmSync }
const refusal = (code: string) => Object.assign(new Error(`${code}: refused by the test`), { code })
const KEPT = ['IT_HOME'] as const
let before: Record<string, string | undefined>
let folder: string
beforeEach(() => {
  before = Object.fromEntries(KEPT.map((name) => [name, process.env[name]]))
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
  process.env.IT_HOME = folder
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const name of KEPT) {
    if (before[name] === undefined) delete process.env[name]
    else process.env[name] = before[name]
  }
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('the backend program that was just unpacked', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const name = 'convex-local-backend.exe'
  const made = Buffer.from('what stands for the program')
  let release: http.Server
  let file: string
  /** Fetches an archive that holds these files, as Windows would have it. */
  const fetched = async (holds: string) => {
    const archive = Buffer.from(zipSync({ [holds]: new Uint8Array(made) }))
    release = http.createServer((_, res) => res.writeHead(200).end(archive))
    await new Promise<void>((resolve) => release.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(release.address() as net.AddressInfo).port}/archive.zip`
    Object.defineProperty(process, 'platform', { value: 'win32' })
    return fetchProgram({ url, sha256: createHash('sha256').update(archive).digest('hex'), plain: true }, file)
  }
  beforeEach(() => {
    file = path.join(folder, 'backend', 'bin', 'a-release', name)
  })
  afterEach(async () => {
    Object.defineProperty(process, 'platform', platform)
    await new Promise<void>((resolve) => release.close(() => resolve()))
  })

  test.each(['EPERM', 'EACCES', 'EBUSY'])('is given its name once Windows allows it, where that was refused at first (%s)', async (code) => {
    let tries = 0
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === file && ++tries <= 2) throw refusal(code)
      real.renameSync(from, to)
    })
    await fetched(name)
    expect(tries).toBe(3)
    expect(readFileSync(file).equals(made)).toBe(true)
    expect(readdirSync(path.dirname(file))).toEqual([name])
  })

  test('is still said not to be in its archive where what was unpacked cannot be removed either', async () => {
    vi.spyOn(fs, 'rmSync').mockImplementation((of, how) => {
      if (String(of).endsWith('.part')) throw refusal('EBUSY')
      real.rmSync(of, how)
    })
    expect(((await fetched('something-else').catch((err) => err)) as Problem).code).toBe('backend_program')
  })
})
