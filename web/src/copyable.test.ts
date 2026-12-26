// The button that copies what is beside it (dialog.tsx), in a stand-in browser: how long it says
// what became of a press, and that nothing of it is left once it is gone.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Copyable } from './dialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** What the browser does as it is given something to copy. */
let writes: () => Promise<void>
let gone = () => {}
// The clock is held, and moved on by the test
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  writes = async () => {}
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => writes() } })
})
afterEach(() => {
  gone()
  vi.useRealTimers()
  Reflect.deleteProperty(navigator, 'clipboard')
})

async function drawn() {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  gone = () => {
    act(() => root.unmount())
    host.remove()
  }
  await act(async () => root.render(createElement(Copyable, { text: 'it setup' })))
  const button = host.querySelector<HTMLButtonElement>('.copyable-btn')!
  return {
    press: () => act(async () => button.click()),
    goOn: (ms: number) => act(async () => void vi.advanceTimersByTime(ms)),
    says: () => button.textContent,
  }
}

test('it says Copied for as long after a second press as after the first, however soon the second comes', async () => {
  const { press, goOn, says } = await drawn()
  await press()
  await goOn(1000)
  await press()
  await goOn(1500)
  expect(says()).toBe('Copied')
  await goOn(200)
  expect(says()).toBe('Copy')
})

test('taken away while it says Copied, it leaves nothing to go off afterwards', async () => {
  const { press, says } = await drawn()
  await press()
  expect([says(), vi.getTimerCount()]).toEqual(['Copied', 1])
  gone()
  expect(vi.getTimerCount()).toBe(0)
})

test('nor does it where it is taken away before the browser has copied', async () => {
  let copied = () => {}
  writes = () =>
    new Promise((resolve) => {
      copied = resolve
    })
  const { press } = await drawn()
  await press()
  gone()
  await act(async () => copied())
  expect(vi.getTimerCount()).toBe(0)
})
