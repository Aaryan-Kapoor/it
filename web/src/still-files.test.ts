// The files of the still pictures one screen holds (still-files.ts): asked for only while wanted,
// a few at a time, held within a budget, and let go of whole when the pairing ends or the display
// is locked, with what was on its way then passed over when it comes.
import { describe, expect, test, vi } from 'vitest'
import { RETRY_MOST_MS, RETRY_MS, StillFiles } from './still-files'

/** A backend that answers each asking when the test says, with the files asked for that it has. */
function backend(has: Record<string, number> = {}) {
  const asked: string[][] = []
  const answers: (() => void)[] = []
  const fetch = (files: string[]) => {
    asked.push(files)
    return new Promise<{ file: string; bytes: ArrayBuffer }[]>((resolve, reject) => {
      answers.push(() => resolve(files.filter((f) => f in has).map((file) => ({ file, bytes: new ArrayBuffer(has[file]!) }))))
      if (has.fails === -1) reject(new Error('offline'))
    })
  }
  const answer = async () => {
    await settled()
    answers.shift()?.()
    await settled()
  }
  return { fetch, asked, answer }
}
const pic = (file: string) => ({ file, type: 'image/webp' })
/** Lets what was begun a moment later begin, and what was answered be taken in. */
const settled = () => new Promise((r) => setTimeout(r, 0))

describe('the files of still pictures', () => {
  test('are asked for a few at a time, once each, and a card that waits for one is told when it comes', async () => {
    const b = backend({ a: 10, b: 20, c: 30 })
    const files = new StillFiles(b.fetch, 2)
    const heard = vi.fn()
    files.subscribe('c', heard)
    for (const f of ['a', 'b', 'c', 'a']) files.want(pic(f))
    await settled()
    expect(b.asked).toEqual([['a', 'b']])
    await b.answer()
    expect([files.get('a')?.size, files.get('b')?.size, heard.mock.calls.length]).toEqual([10, 20, 0])
    expect(b.asked).toEqual([['a', 'b'], ['c']])
    await b.answer()
    expect([files.get('c')?.size, heard.mock.calls.length]).toEqual([30, 1])
    // Held: never asked for again
    files.want(pic('c'))
    await settled()
    expect(b.asked).toHaveLength(2)
  })

  test('one no longer wanted before it is asked for is not asked for', async () => {
    const b = backend({ a: 1, b: 1, c: 1 })
    const files = new StillFiles(b.fetch, 1)
    files.want(pic('a'))
    files.want(pic('b'))
    files.want(pic('c'))
    files.forgo('b')
    await b.answer()
    await b.answer()
    expect(b.asked).toEqual([['a'], ['c']])
  })

  test('one the backend does not give is not asked for again for a while', async () => {
    let now = 1_000
    const b = backend({})
    const files = new StillFiles(b.fetch, 4, undefined, () => now)
    files.want(pic('gone'))
    await b.answer()
    files.want(pic('gone'))
    await settled()
    expect(b.asked).toHaveLength(1)
    now += 61_000
    files.want(pic('gone'))
    await settled()
    expect(b.asked).toHaveLength(2)
  })

  test('what was on its way when everything was let go of, as at a sign-out or a lock, is passed over when it comes', async () => {
    const b = backend({ a: 5, b: 5 })
    const files = new StillFiles(b.fetch, 1)
    const heard = vi.fn()
    files.subscribe('a', heard)
    files.want(pic('a'))
    files.want(pic('b'))
    await settled()
    files.clear()
    await b.answer()
    await b.answer()
    expect([files.get('a'), files.get('b'), files.size, heard.mock.calls.length]).toEqual([undefined, undefined, 0, 0])
    // And what is wanted afresh is asked for afresh
    files.want(pic('a'))
    await b.answer()
    expect(files.get('a')?.size).toBe(5)
  })

  test('a picture that is of its page no more is let go of, and one on its way passed over', async () => {
    const b = backend({ old: 5, now: 5, coming: 5 })
    const files = new StillFiles(b.fetch, 1)
    files.want(pic('old'))
    await b.answer()
    const heard = vi.fn()
    files.subscribe('old', heard)
    files.want(pic('coming'))
    await settled()
    files.keepOnly(new Set(['now']))
    expect([files.get('old'), heard.mock.calls.length]).toEqual([undefined, 1])
    await b.answer()
    expect(files.get('coming')).toBeUndefined()
  })

  test('past the budget, the files no card shows go first, oldest use first, and the ones on the screen stay', async () => {
    const b = backend({ a: 40, b: 40, c: 40, d: 40 })
    const files = new StillFiles(b.fetch, 1, 100)
    files.subscribe('a', () => {})
    for (const f of ['a', 'b', 'c', 'd']) {
      files.want(pic(f))
      await b.answer()
    }
    // a is shown on the screen; b and c went, oldest first, so that what is held is within the budget again
    expect(['a', 'b', 'c', 'd'].map((f) => files.get(f) !== undefined)).toEqual([true, false, false, true])
    expect(files.size).toBe(80)
  })

  test('a fault in asking is a miss, and the asking goes on with the rest', async () => {
    let calls = 0
    const files = new StillFiles(async (ids) => {
      calls += 1
      if (calls === 1) throw new Error('offline')
      return ids.map((file) => ({ file, bytes: new ArrayBuffer(3) }))
    }, 1)
    files.want(pic('a'))
    files.want(pic('b'))
    await vi.waitFor(() => expect(files.get('b')?.size).toBe(3))
    expect(files.get('a')).toBeUndefined()
  })

  test('one missed while a card near the screen still shows it is asked for again by itself, and drawn once it comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1_000_000 })
    try {
      let fails = true
      const asked: string[][] = []
      const files = new StillFiles(async (ids) => {
        asked.push(ids)
        if (fails) throw new Error('not reached')
        return ids.map((file) => ({ file, bytes: new ArrayBuffer(7) }))
      }, 4)
      const heard = vi.fn()
      files.subscribe('a', heard)
      files.want(pic('a'))
      await vi.advanceTimersByTimeAsync(0)
      expect([asked.length, files.get('a')]).toEqual([1, undefined])
      // Not asked again before its time, and then by itself, with the card where it was
      await vi.advanceTimersByTimeAsync(RETRY_MS - 10)
      expect(asked).toHaveLength(1)
      fails = false
      await vi.advanceTimersByTimeAsync(20)
      expect([asked.length, files.get('a')?.size, heard.mock.calls.length]).toEqual([2, 7, 1])
    } finally {
      vi.useRealTimers()
    }
  })

  test('returning during a retry wait keeps its original deadline even if the card then stays still', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1_000_000 })
    try {
      let calls = 0
      const files = new StillFiles(async () => (++calls < 3 ? [] : [{ file: 'a', bytes: new ArrayBuffer(7) }]), 1)
      const leave = files.subscribe('a', () => {})
      files.want(pic('a'))
      await vi.advanceTimersByTimeAsync(RETRY_MS)
      expect(calls).toBe(2)
      leave()
      await vi.advanceTimersByTimeAsync(RETRY_MS / 2)
      files.subscribe('a', () => {})
      files.want(pic('a'))
      await vi.advanceTimersByTimeAsync((RETRY_MS * 3) / 2 - 1)
      expect(calls).toBe(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(files.get('a')?.size).toBe(7)
    } finally {
      vi.useRealTimers()
    }
  })

  test('missed again, it waits longer each time, up to the most', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1_000_000 })
    try {
      const at: number[] = []
      const files = new StillFiles(async () => {
        at.push(Date.now())
        throw new Error('not reached')
      }, 4)
      files.subscribe('a', () => {})
      files.want(pic('a'))
      await vi.advanceTimersByTimeAsync(RETRY_MOST_MS * 4)
      const waits = at.slice(1).map((t, i) => t - at[i]!)
      expect(waits.slice(0, 4)).toEqual([RETRY_MS, RETRY_MS * 2, RETRY_MS * 4, RETRY_MOST_MS])
    } finally {
      vi.useRealTimers()
    }
  })

  test('nothing is asked for again by itself once no card shows it, or once everything is let go of', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1_000_000 })
    try {
      const asked: string[][] = []
      const files = new StillFiles(async (ids) => {
        asked.push(ids)
        throw new Error('not reached')
      }, 4)
      const stop = files.subscribe('a', () => {})
      files.subscribe('b', () => {})
      files.want(pic('a'))
      files.want(pic('b'))
      await vi.advanceTimersByTimeAsync(0)
      expect(asked).toEqual([['a', 'b']])
      // The card of `a` leaves the screen, and then everything is let go of, as at a sign-out
      stop()
      files.clear()
      await vi.advanceTimersByTimeAsync(RETRY_MOST_MS * 2)
      expect(asked).toEqual([['a', 'b']])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
