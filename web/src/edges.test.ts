// How much of the window's foot a keyboard lies over, which the composer and a workspace's box are lifted by.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { keepKeyboardEdge } from './edges'

/** The part of the window that is in view, as a phone's browser says it. */
function inView(height: number, scale = 1, offsetTop = 0) {
  const view = Object.assign(new EventTarget(), { height, scale, offsetTop })
  vi.stubGlobal('visualViewport', view)
  return (to: Partial<{ height: number; scale: number; offsetTop: number }>) => {
    Object.assign(view, to)
    view.dispatchEvent(new Event('resize'))
  }
}
const kept = () => document.documentElement.style.getPropertyValue('--kb')

describe('a keyboard that lies over the window', () => {
  afterEach(() => vi.unstubAllGlobals())

  test('is kept as its height for as long as it is there, and is gone once nothing keeps it', () => {
    vi.stubGlobal('innerHeight', 844)
    const change = inView(844)
    const stop = keepKeyboardEdge()!
    expect(kept()).toBe('0px')
    change({ height: 544 })
    expect(kept()).toBe('300px')
    // The browser moved what is in view up by some of it, to bring the field into it
    change({ offsetTop: 120 })
    expect(kept()).toBe('180px')
    change({ height: 844, offsetTop: 0 })
    expect(kept()).toBe('0px')
    stop()
    expect(kept()).toBe('')
    change({ height: 544 })
    expect(kept()).toBe('')
  })

  test('is not taken for one where a page drawn larger by two fingers shows less of the window', () => {
    vi.stubGlobal('innerHeight', 800)
    const change = inView(800)
    const stop = keepKeyboardEdge()!
    change({ height: 400, scale: 2, offsetTop: 150 })
    expect(kept()).toBe('0px')
    stop()
  })
})
