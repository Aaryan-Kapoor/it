// The backend program is unpacked by the zlib of the runtime this program runs on, and by the
// archive's own reader wherever that one does not give the program. What is put in place is the
// same byte for byte, and where nothing can be, nothing is left of the trying.
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Problem } from './src/lib'

/** What the runtime's zlib does, how often it was asked for, and what the disk says of a write, and of a new file. */
const stand = vi.hoisted(() => ({ zlib: 'works', asked: 0, disk: '', opens: '' }))
vi.mock('node:zlib', async (original) => {
  const real = await original<typeof import('node:zlib')>()
  const createInflateRaw: typeof real.createInflateRaw = (options) => {
    stand.asked++
    if (stand.zlib === 'cannot be made') throw new Error('no zlib here')
    const inflate = real.createInflateRaw(options)
    if (stand.zlib === 'fails half way') {
      let pieces = 0
      inflate.on('data', () => ++pieces === 2 && inflate.destroy(new Error('it went wrong')))
    }
    /** What stands in for the inflating, where the real one is not to be heard itself. */
    const instead = (end: (last?: Uint8Array) => void) =>
      Object.assign(new EventEmitter(), { write: (piece: Uint8Array) => inflate.write(piece), end, destroy: () => inflate.destroy() })
    if (stand.zlib === 'gives too little') {
      // Ends as if all were well, a piece short
      const short = instead((last) => inflate.end(last))
      let held: Buffer | undefined
      inflate.on('data', (piece: Buffer) => {
        if (held) short.emit('data', held)
        held = piece
      })
      inflate.on('end', () => short.emit('end'))
      return short as never
    }
    if (stand.zlib === 'falls silent') return instead(() => void setImmediate(() => vi.advanceTimersByTime(60_000))) as never
    return inflate
  }
  return { ...real, createInflateRaw, default: { ...real, createInflateRaw } }
})
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const writeSync = ((to: number, bytes: Uint8Array, ...rest: [number, number]) => {
    if (stand.disk && bytes.length > 60_000) throw Object.assign(new Error(`${stand.disk}: no such luck`), { code: stand.disk })
    return real.writeSync(to, bytes, ...rest)
  }) as typeof real.writeSync
  const openSync = ((file: string, ...rest: [string, number]) => {
    if (stand.opens && String(file).endsWith('.part'))
      throw Object.assign(new Error(`${stand.opens}: not now`), { code: stand.opens, syscall: 'open', path: file })
    return real.openSync(file, ...rest)
  }) as typeof real.openSync
  return { ...real, writeSync, openSync, default: { ...real, writeSync, openSync } }
})

const { fetchProgram } = await import('./src/serve/backend')

/** Three megabytes that a packer makes something of and that are not the same from one place to the next. */
const program = Buffer.from(Array.from({ length: 3 * 1024 * 1024 }, (_, n) => (n * n * 31 + (n >> 9)) & (n & 1024 ? 15 : 255)))
const sum = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

describe('unpacking the backend program', () => {
  let folder = ''
  beforeEach(() => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-unpacking-'))
    stand.zlib = 'works'
    stand.asked = 0
    stand.disk = ''
    stand.opens = ''
  })
  afterEach(() => {
    vi.useRealTimers()
    rmSync(folder, { recursive: true, force: true })
  })
  /** Fetches an archive from a place on this machine, with the checksum it has, and says what came of it. */
  const fetched = async (archive: Uint8Array): Promise<{ file: string; problem?: Problem }> => {
    const server = http.createServer((_, res) => res.writeHead(200).end(archive))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const file = path.join(folder, 'a-release', 'convex-local-backend')
    try {
      await fetchProgram({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/an-archive.zip`, sha256: sum(archive), plain: true }, file)
      return { file }
    } catch (problem) {
      return { file, problem: problem as Problem }
    } finally {
      server.closeAllConnections()
      server.close()
    }
  }
  const left = () => (existsSync(path.join(folder, 'a-release')) ? readdirSync(path.join(folder, 'a-release')) : [])

  test.each(['works', 'cannot be made', 'fails half way', 'gives too little', 'falls silent'])(
    'the program is put in place whole where the runtime’s zlib %s',
    async (how) => {
      stand.zlib = how
      if (how === 'falls silent') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { file, problem } = await fetched(zipSync({ 'convex-local-backend': new Uint8Array(program) }))
      expect(problem).toBeUndefined()
      expect(sum(readFileSync(file))).toBe(sum(program))
      expect(left()).toEqual(['convex-local-backend'])
      expect(stand.asked).toBe(1)
    },
    30_000,
  )

  test('a program that its archive holds as it is, with another file before it, is put in place too', async () => {
    const { file, problem } = await fetched(
      zipSync({ 'read-me': [new Uint8Array(program).slice(0, 90_000), { level: 6 }], 'convex-local-backend': [new Uint8Array(program), { level: 0 }] }),
    )
    expect(problem).toBeUndefined()
    expect(sum(readFileSync(file))).toBe(sum(program))
  }, 30_000)

  test('an archive that is cut short, is damaged or does not hold the program is said to be one that could not be unpacked, and leaves nothing', async () => {
    const whole = zipSync({ 'convex-local-backend': new Uint8Array(program) })
    const damaged = Uint8Array.from(whole)
    damaged.fill(0xff, 40_000, 90_000)
    for (const archive of [whole.slice(0, whole.length >> 1), damaged, zipSync({ 'another-program': new Uint8Array(program) }), new Uint8Array(50_000)]) {
      const { problem } = await fetched(archive)
      expect([problem?.code, problem?.message]).toEqual(['backend_program', 'The archive of the backend program could not be unpacked.'])
      expect(left()).toEqual([])
    }
  }, 60_000)

  test('a disk that is full is said to be that, with what to do, and is not tried a second time', async () => {
    const archive = zipSync({ 'convex-local-backend': new Uint8Array(program) })
    stand.disk = 'ENOSPC'
    const full = await fetched(archive)
    expect([full.problem?.code, full.problem?.message, full.problem?.hint]).toEqual([
      'ENOSPC',
      'There is no room on this disk for the backend program.',
      'It takes about 200 MB. Make room for it, then try again.',
    ])
    expect(stand.asked).toBe(1)
    expect(left()).toEqual([])
    stand.disk = 'EIO'
    const refused = (await fetched(archive)).problem
    expect([refused?.code, refused?.message]).toEqual(['EIO', 'The backend program could not be written to the disk (EIO).'])
    expect(left()).toEqual([])
    // With room made, the same goes through
    stand.disk = ''
    expect((await fetched(archive)).problem).toBeUndefined()
  }, 30_000)

  test('where the file cannot be made just now, as while something else holds it, the system’s own reason goes up, by which a service tries again', async () => {
    const archive = zipSync({ 'convex-local-backend': new Uint8Array(program) })
    stand.opens = 'EPERM'
    expect((await fetched(archive)).problem).toMatchObject({ code: 'EPERM', syscall: 'open' })
    stand.opens = ''
    expect((await fetched(archive)).problem).toBeUndefined()
  }, 30_000)
})
