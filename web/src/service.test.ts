import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { ServiceNotice } from './service'

let session: { role: string; service?: { functions: string; behindUntil?: number } } = { role: 'owner' }
vi.mock('./session', () => ({ useSession: () => session }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host = document.createElement('div')
const root = createRoot(host)
afterEach(async () => {
  await act(async () => root.render(null))
})

test('the owner sees recovery advice and a screen gets only the safe explanation', async () => {
  session = { role: 'owner', service: { functions: 'retained' } }
  await act(async () => root.render(createElement(ServiceNotice)))
  expect(host.textContent).toContain('Part of It is still from an older version')
  expect(host.textContent).toContain('it status')
  expect(host.textContent).toContain('it service logs')
  session = { role: 'screen', service: { functions: 'retained' } }
  await act(async () => root.render(createElement(ServiceNotice)))
  expect(host.textContent).toContain('Part of It is still from an older version')
  expect(host.textContent).toContain('in a browser paired as yours')
  expect(host.textContent).not.toContain('it service logs')
  for (const service of [undefined, { functions: 'current' }]) {
    session = { role: 'owner', service }
    await act(async () => root.render(createElement(ServiceNotice)))
    expect(host.textContent).toBe('')
  }
})

test('a clock that was set back is said with the moment it is over, until then', async () => {
  const until = Date.now() + 40 * 60_000
  for (const role of ['owner', 'screen']) {
    session = { role, service: { functions: 'current', behindUntil: until } }
    await act(async () => root.render(createElement(ServiceNotice)))
    expect(host.textContent).toContain('was set back')
    expect(host.textContent).toContain(new Date(until).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))
    expect(host.textContent).toContain('set it right')
  }
  session = { role: 'owner', service: { functions: 'current', behindUntil: Date.now() - 1 } }
  await act(async () => root.render(createElement(ServiceNotice)))
  expect(host.textContent).toBe('')
  // In a tab that stays open it goes at that moment, with nothing asked of It
  vi.useFakeTimers()
  try {
    session = { role: 'owner', service: { functions: 'current', behindUntil: Date.now() + 60_000 } }
    await act(async () => root.render(createElement(ServiceNotice)))
    await act(async () => vi.advanceTimersByTime(59_000))
    expect(host.textContent).toContain('was set back')
    await act(async () => vi.advanceTimersByTime(1_000))
    expect(host.textContent).toBe('')
  } finally {
    vi.useRealTimers()
  }
})
