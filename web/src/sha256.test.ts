// The checksum the site takes a file by, held to the one every other part of It computes.
import { createHash, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Sha256, sha256Of } from './sha256'

afterEach(() => vi.unstubAllGlobals())
const theirs = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('the checksum of a file', () => {
  test('is SHA-256, for every length a block can end at, given whole or a piece at a time', () => {
    for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 4096 + 7]) {
      const bytes = new Uint8Array(randomBytes(n))
      expect([n, new Sha256().update(bytes).hex()]).toEqual([n, theirs(bytes)])
      const pieces = new Sha256()
      for (let at = 0; at < n; at += 13) pieces.update(bytes.subarray(at, at + 13))
      expect([n, pieces.hex()]).toEqual([n, theirs(bytes)])
    }
    expect(new Sha256().update(new TextEncoder().encode('abc')).hex()).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  const bytes = new Uint8Array(randomBytes(2 * 1024 * 1024 + 3))
  /** The browser's own, counted, and a file whose reading whole is counted too. */
  const watched = (digest?: (of: string, bytes: ArrayBuffer) => Promise<ArrayBuffer>) => {
    const asked = vi.fn(digest)
    const subtle = { digest: asked }
    const file = new Blob([bytes])
    const whole = vi.spyOn(file, 'arrayBuffer')
    return { asked, subtle, file, whole }
  }

  test('is made by the browser where it can, and comes to the same', async () => {
    const real = crypto.subtle
    const { asked, subtle, file } = watched((of, b) => real.digest(of, b))
    vi.stubGlobal('crypto', { subtle })
    expect(await sha256Of(file)).toBe(theirs(bytes))
    expect(await sha256Of(new Blob([]))).toBe(theirs(new Uint8Array(0)))
    expect(asked).toHaveBeenCalledTimes(2)
  })

  test('is read from a file a piece at a time, across the places the pieces meet, where the site was reached over plain http', async () => {
    vi.stubGlobal('crypto', {})
    const { file, whole } = watched()
    expect(await sha256Of(file)).toBe(theirs(bytes))
    expect(await sha256Of(new Blob([]))).toBe(theirs(new Uint8Array(0)))
    expect(whole).not.toHaveBeenCalled()
  })

  test('is read a piece at a time where the browser has no room for the whole, and of a file too large to be asked it of', async () => {
    const { asked, subtle, file, whole } = watched(async () => {
      throw new DOMException('Out of memory', 'OperationError')
    })
    vi.stubGlobal('crypto', { subtle })
    expect(await sha256Of(file)).toBe(theirs(bytes))
    whole.mockRejectedValueOnce(new RangeError('Array buffer allocation failed'))
    expect(await sha256Of(file)).toBe(theirs(bytes))
    expect(asked).toHaveBeenCalledTimes(1)
    // One byte more than 64 MB, all of which is nothing
    const large = {
      size: 64 * 1024 * 1024 + 1,
      slice: (from: number, to: number) => new Blob([new Uint8Array(Math.min(to, 64 * 1024 * 1024 + 1) - from)]),
      arrayBuffer: vi.fn(),
    }
    expect(await sha256Of(large as unknown as Blob)).toBe(theirs(new Uint8Array(64 * 1024 * 1024 + 1)))
    expect(large.arrayBuffer).not.toHaveBeenCalled()
    expect(asked).toHaveBeenCalledTimes(1)
  }, 30_000)

  test('of many files asked for at once has the browser hold no more than 64 MB of them, and reads the rest a piece at a time without waiting', async () => {
    let held = 0
    let most = 0
    const answers: (() => void)[] = []
    const subtle = {
      // As long as a checksum is being made, its file is in memory
      digest: (_: string, of: ArrayBuffer) =>
        new Promise((done) => {
          answers.push(() => {
            held -= of.byteLength
            done(createHash('sha256').update(new Uint8Array(of)).digest().buffer)
          })
        }),
    }
    vi.stubGlobal('crypto', { subtle })
    const MB = 1024 * 1024
    const files = Array.from({ length: 5 }, (_, i) => {
      const file = new Blob([new Uint8Array(20 * MB).fill(i)])
      const read = file.arrayBuffer.bind(file)
      file.arrayBuffer = () => {
        held += file.size
        most = Math.max(most, held)
        return read()
      }
      return file
    })
    const made = files.map((f) => sha256Of(f))
    // Three are with the browser, which has not answered, and the two that found no room are made all the same
    await Promise.all(made.slice(3))
    expect([answers.length, most]).toEqual([3, 60 * MB])
    for (const answer of answers) answer()
    expect(await Promise.all(made)).toEqual(files.map((_, i) => theirs(new Uint8Array(20 * MB).fill(i))))
    // And there is room again
    const again = sha256Of(files[0]!)
    await vi.waitFor(() => expect(answers).toHaveLength(4))
    answers[3]!()
    expect(await again).toBe(await made[0])
  }, 30_000)

  test('of a file that can no longer be read fails with the browser’s own reason', async () => {
    const gone = () => Promise.reject(new DOMException('The file could not be read', 'NotReadableError'))
    const file = { size: 3, arrayBuffer: gone, slice: () => ({ arrayBuffer: gone }) }
    await expect(sha256Of(file as unknown as Blob)).rejects.toThrow('The file could not be read')
  })
})
