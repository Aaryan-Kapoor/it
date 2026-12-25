// What stands beside the rest of the site and is left out while the backend fails to answer it, as
// the bell is: it is asked for again, also where what holds it was out of sight meanwhile.
import { Activity, type ActivityProps, act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Quietly } from './quietly'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('what failed for a moment is there again half a minute on, and at once where a page was opened over it and closed again meanwhile', async () => {
  vi.useFakeTimers()
  let fails = true
  const Bell = () => {
    if (fails) throw new Error('trouble of the backend’s')
    return createElement('b', null, 'Bell')
  }
  const host = document.createElement('div')
  const root = createRoot(host, { onCaughtError: () => {} })
  /** The bar with the bell in it, in sight or, while a page is open over it, not. */
  const bar = (mode: 'visible' | 'hidden') =>
    act(async () => root.render(createElement(Activity, { mode } as ActivityProps, createElement(Quietly, null, createElement(Bell)))))
  try {
    await bar('visible')
    expect(host.textContent).toBe('')
    fails = false
    await act(async () => void vi.advanceTimersByTime(30_000))
    expect(host.textContent).toBe('Bell')
    fails = true
    await bar('visible')
    expect(host.textContent).toBe('')
    await bar('hidden')
    fails = false
    await act(async () => void vi.advanceTimersByTime(60_000))
    await bar('visible')
    expect(host.textContent).toBe('Bell')
  } finally {
    await act(async () => root.unmount())
    vi.useRealTimers()
  }
})
