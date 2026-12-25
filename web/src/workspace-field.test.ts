// The field of dots behind a workspace that has no page yet: drawn on every frame while a ripple
// runs, and left alone once none does, so that a workspace left open costs nothing.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ALIVE_EVERY_MS, Field } from './workspace-field'

let cleared: number
let fields: Field[]
const canvas = () => {
  const el = document.createElement('canvas')
  const g = { setTransform() {}, clearRect: () => void cleared++, beginPath() {}, arc() {}, fill() {} }
  el.getContext = (() => g) as never
  return el
}
/** A field in a state, and how often it was drawn in the time that `ms` takes. */
const field = (quiet: boolean, working: boolean, still = false) => {
  const f = new Field(canvas(), () => null, quiet, working, still)
  fields.push(f)
  return f
}
const drawnIn = (ms: number) => {
  cleared = 0
  vi.advanceTimersByTime(ms)
  return cleared
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  cleared = 0
  fields = []
})
afterEach(() => {
  for (const f of fields) f.stop()
  vi.useRealTimers()
})

test('after a failure it is drawn once and then left alone, and again only when it is asked to be', () => {
  const f = field(true, false)
  drawnIn(1000)
  expect(cleared).toBeLessThanOrEqual(1)
  expect(drawnIn(60_000)).toBe(0)
  f.redraw()
  expect(cleared).toBe(1)
})

test('of an agent that has finished it is drawn while the ripple it begins with runs, and then left alone', () => {
  field(false, false)
  expect(drawnIn(1000)).toBeGreaterThan(30)
  drawnIn(2000)
  expect(drawnIn(60_000)).toBe(0)
})

test('it runs again for each new line of the agent, and while the agent works for the ripple that says it is alive', () => {
  const f = field(false, false)
  drawnIn(5000)
  f.ripple()
  expect(drawnIn(1000)).toBeGreaterThan(30)
  drawnIn(2000)
  expect(drawnIn(10_000)).toBe(0)
  f.stands(false, true)
  expect(drawnIn(ALIVE_EVERY_MS + 1000)).toBeGreaterThan(30)
  // Stopped, as the agent ends its turn, once the last ripple has run out
  f.stands(false, false)
  drawnIn(3000)
  expect(drawnIn(60_000)).toBe(0)
})

test('with less motion asked for no ripple runs', () => {
  const f = field(false, true, true)
  drawnIn(1000)
  f.ripple()
  expect(drawnIn(60_000)).toBe(0)
})
