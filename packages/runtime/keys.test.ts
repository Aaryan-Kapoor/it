// The keys the small page of a call tells the site of: the three the site's window of calls goes
// by, where the page left them alone, and none that belongs to an input method.
import type { PageToSite } from '@it/protocol'
import { afterEach, expect, test, vi } from 'vitest'
import { keysLeft } from './src/keys'

afterEach(() => vi.unstubAllGlobals())

/** What is told of a key pressed by a person, which a test cannot press: the listener is given what the browser would give it. */
function pressing() {
  let heard: ((e: unknown) => void) | undefined
  vi.stubGlobal('Element', class {})
  vi.stubGlobal('addEventListener', (_: string, fn: (e: unknown) => void) => {
    heard = fn
  })
  vi.stubGlobal('removeEventListener', () => {})
  const told: PageToSite[] = []
  keysLeft((message) => told.push(message)).opened(true)
  return (key: string, more: object = {}) => {
    told.length = 0
    heard!({ key, isTrusted: true, defaultPrevented: false, isComposing: false, keyCode: 27, target: null, ...more })
    return told.map((m) => (m as { key?: string }).key)
  }
}

test('Escape and the arrows that the page left alone are told, and not one that ends a word of an input method, which Safari tells by its code alone', () => {
  const press = pressing()
  expect(press('Escape')).toEqual(['Escape'])
  expect(press('ArrowRight', { keyCode: 39 })).toEqual(['ArrowRight'])
  expect(press('Escape', { defaultPrevented: true })).toEqual([])
  expect(press('Escape', { isComposing: true })).toEqual([])
  expect(press('Escape', { keyCode: 229 })).toEqual([])
  expect(press('a', { keyCode: 65 })).toEqual([])
})
