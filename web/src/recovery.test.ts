import { act, createElement, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let host: HTMLElement | undefined
beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  localStorage.clear()
  sessionStorage.clear()
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('every ordinary reload waits for work started before or during its connection check, then resumes', async () => {
  const { holdPending } = await import('./pending')
  const { reloadWhenThere } = await import('./lib')
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  const heads: ((response: { ok: boolean }) => void)[] = []
  const fetch = vi.fn(() => new Promise((resolve) => heads.push(resolve)))
  vi.stubGlobal('fetch', fetch)
  const first = holdPending('person')
  reloadWhenThere()
  expect(fetch).not.toHaveBeenCalled()
  first()
  expect(fetch).toHaveBeenCalledTimes(1)
  const duringHead = holdPending('person')
  heads[0]!({ ok: true })
  await Promise.resolve()
  expect(reload).not.toHaveBeenCalled()
  duringHead()
  expect(fetch).toHaveBeenCalledTimes(2)
  heads[1]!({ ok: true })
  await Promise.resolve()
  expect(reload).toHaveBeenCalledTimes(1)
})

test('a load at another address keeps what the person had typed first, and has the browser ask about nothing but what is on its way', async () => {
  const { holdPending } = await import('./pending')
  const { api, beforeReload, loadAt, loads } = await import('./lib')
  const { connect } = await import('./backend')
  const did: string[] = []
  beforeReload(() => did.push('kept'))
  vi.spyOn(loads, 'at').mockImplementation((to) => void did.push(to))
  // The site's own client, over a line that opens and then carries nothing: it has the browser ask for whatever It has not answered
  const sent: string[] = []
  const deaf = class {
    onopen?: () => void
    constructor() {
      queueMicrotask(() => this.onopen?.())
    }
    close() {}
    send(message: string) {
      sent.push(message)
    }
  }
  const client = connect('http://localhost:39000', { webSocketConstructor: deaf as never })
  void client.mutation(api.displays.heartbeat, { key: 'k' })
  await vi.waitFor(() => expect(sent.join()).toContain('displays:heartbeat'))
  /** Whether the browser is to ask the person whether to leave, as the site is left now. */
  const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  expect(asks()).toBe(true)
  const done = holdPending('person')
  loadAt('/p/plan')
  expect([did, asks()]).toEqual([['kept', '/p/plan'], true])
  done()
  loadAt('/p/chess')
  expect([did.slice(2), asks()]).toEqual([['kept', '/p/chess'], false])
  // That once alone
  expect(asks()).toBe(true)
  void client.close()
})

test('revocation deliberately clears pending work and late completions cannot clear newer work', async () => {
  const { holdPending, hasPending, discardPending } = await import('./pending')
  const old = holdPending('old-person')
  discardPending('old-person')
  expect(hasPending()).toBe(false)
  const next = holdPending('next-person')
  old()
  expect(hasPending()).toBe(true)
  next()
  expect(hasPending()).toBe(false)
})

async function render(fails: () => boolean) {
  const { Guard } = await import('./app')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host, { onCaughtError: () => {} })
  function Child() {
    if (fails()) throw new Error('Temporary connection failure')
    return createElement('p', {}, 'The page recovered')
  }
  const draw = () => act(async () => root!.render(createElement(Guard, null, createElement(Child))))
  await draw()
  return draw
}

test('a failed inner view recovers without a press once its pending request settles', async () => {
  const { holdPending } = await import('./pending')
  const finish = holdPending('person')
  let broken = true
  await render(() => broken)
  broken = false
  await act(async () => vi.advanceTimersByTimeAsync(1000))
  expect(host!.textContent).toContain('That did not work')
  await act(async () => finish())
  expect(host!.textContent).toBe('The page recovered')
})

test('a persistently failing inner view is tried again less and less often, never given up, and retains manual Retry', async () => {
  let attempted = 0
  await render(() => {
    attempted++
    return true
  })
  const first = attempted
  await act(async () => vi.advanceTimersByTimeAsync(999))
  expect(attempted).toBe(first)
  for (const wait of [1, 5000, 15_000, 60_000]) {
    const before = attempted
    await act(async () => vi.advanceTimersByTimeAsync(wait))
    expect(attempted).toBeGreaterThan(before)
  }
  const stopped = attempted
  await act(async () => vi.advanceTimersByTimeAsync(299_000))
  expect(attempted).toBe(stopped)
  for (let n = 0; n < 3; n++) {
    const before = attempted
    await act(async () => vi.advanceTimersByTimeAsync(300_000))
    expect(attempted).toBeGreaterThan(before)
  }
  const retry = [...host!.querySelectorAll('button')].find((button) => button.textContent === 'Try again')!
  await act(async () => retry.click())
  expect(attempted).toBeGreaterThan(stopped)
})

/** The guard round a view that loads for a moment, as one with a live query does, and fails so many milliseconds after it came, at once, or never. */
async function loading(failsAfter: () => number | null) {
  const { Guard } = await import('./app')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host, { onCaughtError: () => {} })
  const mounted: number[] = []
  function Child() {
    const [is, setIs] = useState<'loading' | 'there' | 'failed'>('loading')
    useEffect(() => {
      mounted.push(Date.now())
      const after = failsAfter()
      const loaded = setTimeout(() => setIs(after === 0 ? 'failed' : 'there'), 20)
      const failed = after ? setTimeout(() => setIs('failed'), after) : undefined
      return () => {
        clearTimeout(loaded)
        clearTimeout(failed)
      }
    }, [])
    if (is === 'failed') throw new Error('The function failed')
    return createElement('p', {}, is === 'there' ? 'The page is there' : 'Loading')
  }
  await act(async () => root!.render(createElement(Guard, null, createElement(Child))))
  return mounted
}

/** Time going by a second at a time, with what it brings drawn as it comes. */
async function pass(seconds: number) {
  for (let n = 0; n < seconds; n++) await act(async () => vi.advanceTimersByTimeAsync(1000))
}

test('one that loads for a moment before it fails is tried again less and less often, and then every five minutes', async () => {
  const mounted = await loading(() => 0)
  await act(async () => vi.advanceTimersByTimeAsync(20))
  for (const [tries, wait] of [1000, 5000, 15_000, 60_000, 300_000, 300_000, 300_000].entries()) {
    expect(host!.textContent).toContain('That did not work')
    await act(async () => vi.advanceTimersByTimeAsync(wait - 1))
    expect(mounted.length, `tried again within ${wait} ms`).toBe(tries + 1)
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(mounted.length).toBe(tries + 2)
    await act(async () => vi.advanceTimersByTimeAsync(20))
  }
})

test('a screen with nobody at it has its page back by itself where what the page asks failed for 100 seconds and then worked', async () => {
  const began = Date.now()
  await loading(() => (Date.now() - began < 100_000 ? 0 : null))
  await pass(100)
  expect(host!.textContent).toContain('That did not work')
  await pass(301)
  expect(host!.textContent).toBe('The page is there')
})

test('one that works for 20 seconds between its failures is never left for longer than five minutes', async () => {
  const mounted = await loading(() => 20_000)
  await pass(3600)
  const left = mounted.slice(1).map((at, i) => at - (mounted[i]! + 20_000))
  expect(left.slice(0, 5)).toEqual([1000, 5000, 15_000, 60_000, 300_000])
  expect(Math.max(...left)).toBe(300_000)
  // To the end of the hour
  expect(Date.now() - mounted.at(-1)!).toBeLessThanOrEqual(320_000)
})

test('each recovered view gets a fresh retry budget for a later failure on the same path', async () => {
  let broken = true
  const draw = await render(() => broken)
  for (let episode = 0; episode < 6; episode++) {
    expect(host!.textContent).toContain('That did not work')
    broken = false
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(host!.textContent).toBe('The page recovered')
    // It has stood for a while, and what fails then is another failure
    await act(async () => vi.advanceTimersByTimeAsync(30_000))
    broken = true
    await draw()
  }
})
