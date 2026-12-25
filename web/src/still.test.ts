import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DRAWN_MS, onceDrawnFor } from './still'

describe('a while in which something is drawn', () => {
  let drawing = true
  let done: number[] = []
  let began = 0
  // The browser draws sixty frames a second, but for as long as the test has it stand still
  let next: (() => void) | null = null
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    drawing = true
    done = []
    next = null
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => {
      next = fn
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', () => {
      next = null
    })
    began = performance.now()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const pass = (ms: number) => {
    for (let n = 0; n < ms; n += 10) {
      vi.advanceTimersByTime(10)
      const fn = next
      if (drawing && fn) {
        next = null
        fn()
      }
    }
  }
  const begin = () => onceDrawnFor(600, () => done.push(Math.round(performance.now() - began)))

  test('is as long as it is said to be where the browser draws all the while', () => {
    begin()
    pass(590)
    expect(done).toEqual([])
    pass(1000)
    expect(done).toEqual([600])
    // And nothing goes on after it
    expect(next).toBeNull()
  })

  test('is longer by what the browser stood still in it, at its beginning and again in what was added', () => {
    drawing = false
    begin()
    pass(450)
    drawing = true
    pass(300)
    drawing = false
    pass(300)
    drawing = true
    pass(2000)
    // All but the tenth of a second that may pass from one frame to the next, each time it stood still
    expect(done).toHaveLength(1)
    expect(done[0]).toBeGreaterThanOrEqual(600 + 450 + 300 - 2 * DRAWN_MS - 20)
    expect(done[0]).toBeLessThanOrEqual(600 + 450 + 300 + 20)
  })

  test('is not over in a tab that nobody has in front of them, however long, and is once somebody has', () => {
    drawing = false
    begin()
    pass(60_000)
    expect(done).toEqual([])
    drawing = true
    pass(1200)
    expect(done).toHaveLength(1)
    expect(done[0]).toBeGreaterThanOrEqual(60_000 + 400)
  })

  test('is not over at all once it was called off', () => {
    const off = begin()
    pass(300)
    off()
    pass(2000)
    expect(done).toEqual([])
    expect(next).toBeNull()
  })
})
