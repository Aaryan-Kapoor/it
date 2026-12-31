// What is said by the time now (dated.ts): drawn again as it changes and at no other time, with one
// timer for all of it, that stands still while the tab is not seen, and looks at everything again
// when the time itself is found to be another.
import { Activity, act, createElement, Fragment, type FunctionComponent, Profiler, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useAgo, useHeardAt, useWithin, whenPast } from './dated'
import { connectionIs, learnClock, serverNow } from './lib'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const NOW = new Date(2026, 11, 5, 18, 42).getTime()
const [S, M, H] = [1000, 60_000, 3_600_000]

const Ago = ({ at }: { at: number }) => useAgo(at)
let root: Root
let host: HTMLElement
let hidden = false
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const see = (is: boolean) =>
  act(async () => {
    hidden = !is
    document.dispatchEvent(new Event('visibilitychange'))
  })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(NOW)
  learnClock(NOW)
  hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  // The time was hours later in the test before: it is looked at anew, as it is when a tab comes into sight
  document.dispatchEvent(new Event('visibilitychange'))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  // With nothing said there is nothing to wait for
  expect(vi.getTimerCount()).toBe(0)
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('how long ago', () => {
  test('is said again as it changes, each by itself, and hundreds that hold wait for one timer', async () => {
    const drawn: string[] = []
    const ages = [20 * S, 290 * S, 3 * H, ...Array.from({ length: 300 }, (_, i) => (i + 30) * H)]
    await act(async () =>
      root.render(
        createElement(
          Fragment,
          null,
          ages.map((age) =>
            createElement(
              Profiler,
              { key: age, id: String(age), onRender: (id: string) => void drawn.push(id) },
              createElement('p', null, createElement(Ago, { at: NOW - age })),
            ),
          ),
        ),
      ),
    )
    const said = () => [...host.querySelectorAll('p')].slice(0, 3).map((p) => p.textContent)
    expect(said()).toEqual(['just now', '5 min ago', '3 h ago'])
    expect(vi.getTimerCount()).toBe(1)
    drawn.length = 0
    await pass(24 * S)
    expect(drawn).toEqual([])
    await pass(6 * S)
    expect([said(), drawn]).toEqual([['1 min ago', '5 min ago', '3 h ago'], [String(20 * S)]])
    await pass(10 * M)
    expect(said()).toEqual(['11 min ago', '15 min ago', '3 h ago'])
    // Two lines that change once a minute, over ten minutes, and nothing of the rest
    expect(drawn.length).toBeLessThanOrEqual(22)
    expect(new Set(drawn)).toEqual(new Set([String(20 * S), String(290 * S)]))
  })

  test('waits for nothing while the tab is not seen, and is right the moment it is seen again', async () => {
    await act(async () => root.render(createElement('p', null, createElement(Ago, { at: NOW - 5 * M }))))
    await see(false)
    expect(vi.getTimerCount()).toBe(0)
    await pass(H)
    expect(host.textContent).toBe('5 min ago')
    await see(true)
    expect(host.textContent).toBe('1 h ago')
  })

  test('is right within half a minute of a machine that slept, whose timers go on with what they had left', async () => {
    await act(async () => root.render(createElement('p', null, createElement(Ago, { at: NOW - 3 * H }))))
    await pass(M)
    // Asleep for two hours: the time is another, and no timer went off meanwhile
    vi.setSystemTime(Date.now() + 2 * H)
    await pass(30 * S)
    expect(host.textContent).toBe('5 h ago')
  })

  test('is right within half a minute of this browser’s clock being set back, and goes on as it changes', async () => {
    await act(async () => root.render(createElement('p', null, createElement(Ago, { at: NOW - 3 * M }))))
    await pass(10 * M)
    expect(host.textContent).toBe('13 min ago')
    vi.setSystemTime(NOW)
    await pass(30 * S)
    expect(host.textContent).toBe('4 min ago')
    await pass(M)
    expect(host.textContent).toBe('5 min ago')
  })

  test('is right the moment what it is drawn in is shown again, as Pages is once a page over it is closed, with nothing else drawing it', async () => {
    const Kept = Activity as FunctionComponent<{ mode: 'visible' | 'hidden'; children?: ReactNode }>
    // As a card is, which is drawn again for what it says alone
    const line = createElement('p', null, createElement(Ago, { at: NOW - 5 * M }))
    const draw = (mode: 'visible' | 'hidden') => act(async () => root.render(createElement(Kept, { mode }, line)))
    await draw('visible')
    await draw('hidden')
    expect(vi.getTimerCount()).toBe(0)
    await pass(20 * M)
    expect(host.textContent).toBe('5 min ago')
    await draw('visible')
    expect(host.textContent).toBe('25 min ago')
  })

  test('is by the backend’s time, and is said again when that is found to be another', async () => {
    await act(async () => root.render(createElement('p', null, createElement(Ago, { at: NOW - 40 * 24 * H }), createElement(Ago, { at: NOW - 5 * M }))))
    const day = new Date(NOW - 40 * 24 * H).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    expect(host.textContent).toBe(`${day}5 min ago`)
    // This browser's clock ran twenty days ahead
    await act(async () => learnClock(NOW - 20 * 24 * H))
    expect(host.textContent).toBe('20 d agojust now')
    await act(async () => learnClock(Date.now()))
  })
})

describe('whether something was lately', () => {
  test('is so until it is not, and is said once', async () => {
    let drawn = 0
    const Lately = ({ at }: { at: number }) => {
      drawn++
      return useWithin(at, M) ? 'live' : 'not'
    }
    await act(async () => root.render(createElement(Lately, { at: NOW - 30 * S })))
    expect([host.textContent, drawn]).toEqual(['live', 1])
    await pass(29 * S)
    expect([host.textContent, drawn]).toEqual(['live', 1])
    await pass(6 * S)
    expect([host.textContent, drawn]).toEqual(['not', 2])
    await pass(H)
    expect(drawn).toBe(2)
    // It changed again
    await act(async () => root.render(createElement(Lately, { at: serverNow() })))
    expect(host.textContent).toBe('live')
  })
})

describe('the time that something is judged by', () => {
  test('is the same until one of its moments has passed, or they are others', async () => {
    const got: number[] = []
    const Judge = ({ times }: { times: () => readonly number[] }) => {
      got.push(useHeardAt(times))
      return null
    }
    const times = () => [NOW + 40 * S, NOW + 2 * M, NOW - S]
    await act(async () => root.render(createElement(Judge, { times })))
    await pass(35 * S)
    await act(async () => root.render(createElement(Judge, { times })))
    expect(new Set(got)).toEqual(new Set([NOW]))
    await pass(10 * S)
    const second = got.at(-1)!
    expect(second).toBeGreaterThanOrEqual(NOW + 40 * S)
    await pass(60 * S)
    expect(got.at(-1)).toBe(second)
    await pass(25 * S)
    expect(got.at(-1)).toBeGreaterThanOrEqual(NOW + 2 * M)
    const drawn = got.length
    await pass(H)
    expect(got).toHaveLength(drawn)
    await act(async () => root.render(createElement(Judge, { times: () => [] })))
    expect(got.at(-1)).toBe(serverNow())
  })

  test('is by its moments as they are when they are looked at, which move with nothing drawn', async () => {
    const got: number[] = []
    const Judge = ({ times }: { times: () => readonly number[] }) => {
      got.push(useHeardAt(times))
      return null
    }
    let quiet = NOW + 100 * S
    const times = () => [quiet]
    await act(async () => root.render(createElement(Judge, { times })))
    // Heard from every half minute for five minutes, and then no more
    for (let i = 0; i < 10; i++) {
      await pass(30 * S)
      quiet += 30 * S
    }
    expect(got).toEqual([NOW])
    await pass(95 * S)
    expect(got).toEqual([NOW])
    await pass(10 * S)
    expect(got).toHaveLength(2)
    expect(got[1]).toBeGreaterThanOrEqual(quiet)
  })
})

describe('the time that something is judged by while It cannot be reached', () => {
  test('stands still, so that no machine falls quiet for it, and goes on once the machines have had the time to be heard from again', async () => {
    const got: number[] = []
    const times = () => [NOW + 60 * S]
    const Judge = () => {
      got.push(useHeardAt(times))
      return null
    }
    connectionIs(true)
    await act(async () => root.render(createElement(Judge)))
    await pass(20 * S)
    await act(async () => connectionIs(false))
    await pass(10 * M)
    expect(got).toEqual([NOW])
    await act(async () => connectionIs(true))
    await pass(30 * S)
    expect(got).toEqual([NOW])
    await pass(11 * S)
    // None of them was heard from: it has been quiet for that long
    expect(got).toHaveLength(2)
    expect(got[1]).toBeGreaterThanOrEqual(NOW + 10 * M + 55 * S)
  })

  test('goes on where the line dropped by a clock that was an hour fast, as the site was opened, and is right by now', async () => {
    // The line is there, then not, then again, all before the first answer that says what the time is
    learnClock(NOW + H)
    connectionIs(true)
    connectionIs(false)
    await pass(300)
    connectionIs(true)
    learnClock(NOW)
    const got: number[] = []
    const quiet = NOW + 60 * S
    const times = () => [quiet]
    const Judge = () => {
      got.push(useHeardAt(times))
      return null
    }
    await act(async () => root.render(createElement(Judge)))
    await pass(50 * S)
    expect(got).toHaveLength(1)
    await pass(15 * S)
    expect(got).toHaveLength(2)
    expect(got[1]).toBeGreaterThanOrEqual(quiet)
  })
})

describe('what waits for a moment', () => {
  test('is told once for each, however many come one after another, and no oftener than every few seconds', async () => {
    const told: number[] = []
    const stops = Array.from({ length: 20 }, (_, i) => {
      const at = NOW + 10 * S + i * 400
      return whenPast(
        () => (serverNow() < at ? at : Number.POSITIVE_INFINITY),
        () => void told.push(i),
      )
    })
    await pass(10 * S)
    expect(told.length).toBeLessThanOrEqual(1)
    await pass(10 * S)
    expect(told.sort((a, b) => a - b)).toEqual(stops.map((_, i) => i))
    for (const stop of stops) stop()
  })
})
