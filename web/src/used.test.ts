// What the site says of its own controls being used, for the counts of how It is used: said at
// once or not at all, only where the backend takes it and has told this display that counts are
// being sent and under which generation, never held for later, never more than one of the fixed
// words, each word once in a while from one browser, and how long a tab's first page took once a
// tab as a band. Then the pill, its first word and What's new as the person uses them, where each
// control says its one word once, and nothing at all is said while counts are off.
import { SITE_FEATURES, TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement, Fragment, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/** What was said to the stand-in backend, by name. */
const said: { fn: string; args: Record<string, unknown> }[] = []
let connected = true
const client = {
  connectionState: () => ({ isWebSocketConnected: connected }),
  mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
    said.push({ fn: getFunctionName(fn as never), args })
    return null
  }),
}
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useMutation: () => async () => null,
  useQuery: (fn: unknown) => (getFunctionName(fn as never) === 'attention:open' ? [] : undefined),
}))
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  displayKey: () => 'display-key-0000000000',
  useBackendTakes: () => true,
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const words = () => said.filter((s) => s.fn === 'displays:used').map((s) => s.args.feature)

let root: Root | null = null
let host: HTMLElement | null = null
/** Tells the module what the display was told, as the shell does with `useUsedSender`. */
async function tell(counting: number | null | undefined, takes = true) {
  const lib = await import('./lib')
  lib.learnTakes(takes ? [TAKES.siteUsed] : [])
  const { useUsedSender } = await import('./used')
  function Sender() {
    useUsedSender(client as never, counting)
    return null
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root!.render(createElement(Sender)))
}

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  sessionStorage.clear()
  said.length = 0
  connected = true
})
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = null
  host = null
  vi.useRealTimers()
})

describe('saying what was used', () => {
  test('is said at once with the display, the word and the generation it was told, and nothing else', async () => {
    await tell(3)
    const { used } = await import('./used')
    used('hint_try')
    expect(said).toEqual([{ fn: 'displays:used', args: { key: 'display-key-0000000000', feature: 'hint_try', generation: 3 } }])
  })

  test('is not said while counts are off, before the display is told, where the backend does not take it, or where It cannot be reached, and is never said later', async () => {
    // Counts off, as the backend says
    await tell(null)
    let m = await import('./used')
    m.used('hint_try')
    // An older backend gives no word of the counts at all
    await act(async () => root!.unmount())
    await tell(undefined)
    m.used('hint_try')
    // An older backend that does not take it
    await act(async () => root!.unmount())
    await tell(0, false)
    m.used('hint_try')
    expect(said).toEqual([])
    // Not told at all
    vi.resetModules()
    m = await import('./used')
    m.used('hint_try')
    expect(said).toEqual([])
    // Offline: not held for later, and said afresh once It can be reached and something is used again
    await tell(0)
    connected = false
    m = await import('./used')
    m.used('start_pressed')
    connected = true
    expect(said).toEqual([])
    m.used('calls_open')
    expect(words()).toEqual(['calls_open'])
  })

  test('nothing is said once counts are turned off, or once the display has gone, as when the browser signs out', async () => {
    await tell(0)
    const { useUsedSender, used } = await import('./used')
    function Sender({ counting }: { counting: number | null }) {
      useUsedSender(client as never, counting)
      return null
    }
    await act(async () => root!.render(createElement(Sender, { counting: null })))
    used('hint_try')
    await act(async () => root!.unmount())
    root = null
    used('hint_dismiss')
    expect(said).toEqual([])
  })

  test('only one of the fixed words', async () => {
    await tell(0)
    const { used } = await import('./used')
    used('Plan the launch' as never)
    used('page_1234ms' as never)
    expect(said).toEqual([])
    for (const f of SITE_FEATURES) used(f)
    expect(words()).toEqual([...SITE_FEATURES])
  })

  test('each word once in ten minutes from this browser, its tabs together, and a thing shown once a day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000_000_000)
    await tell(0)
    let m = await import('./used')
    m.used('composer_click')
    m.used('composer_click')
    m.used('pill_hint')
    // Another tab of the same browser
    vi.resetModules()
    m = await import('./used')
    await tell(0)
    m.used('composer_click')
    m.used('pill_hint')
    expect(words()).toEqual(['composer_click', 'pill_hint'])
    vi.advanceTimersByTime(10 * 60_000)
    m.used('composer_click')
    m.used('pill_hint')
    expect(words()).toEqual(['composer_click', 'pill_hint', 'composer_click'])
    vi.advanceTimersByTime(24 * 3_600_000)
    m.used('pill_hint')
    expect(words()).toEqual(['composer_click', 'pill_hint', 'composer_click', 'pill_hint'])
    // What is kept says when, of the fixed words, and nothing else
    expect(Object.keys(JSON.parse(localStorage.getItem('it.used')!)).sort()).toEqual(['composer_click', 'pill_hint'])
  })

  test('what this browser keeps of it, broken or written by something else, is not believed', async () => {
    localStorage.setItem('it.used', '{"hint_try": "soon", "anything": 1, "__proto__": {"x": 1}')
    await tell(0)
    const { used } = await import('./used')
    used('hint_try')
    localStorage.setItem('it.used', JSON.stringify({ hint_dismiss: 'never', other: 'x' }))
    used('hint_dismiss')
    expect(words()).toEqual(['hint_try', 'hint_dismiss'])
    // A time ahead of now, as a clock set back leaves, is long ago
    localStorage.setItem('it.used', JSON.stringify({ news_open: Date.now() + 3_600_000 }))
    used('news_open')
    expect(words()).toEqual(['hint_try', 'hint_dismiss', 'news_open'])
  })
})

describe('how long the first page in a tab took', () => {
  test('is said as a band, once for the tab, a reload of it included', async () => {
    await tell(0)
    let m = await import('./used')
    expect([0, 249, 250, 999, 1000, 2999, 3000, 60_000].map(m.pageBand)).toEqual([
      'page_under_250ms',
      'page_under_250ms',
      'page_250ms_to_1s',
      'page_250ms_to_1s',
      'page_1s_to_3s',
      'page_1s_to_3s',
      'page_over_3s',
      'page_over_3s',
    ])
    m.pageOpened(420, 0)
    m.pageOpened(5000, 0)
    // The tab loaded again
    vi.resetModules()
    m = await import('./used')
    await tell(0)
    m.pageOpened(100, 0)
    expect(words()).toEqual(['page_250ms_to_1s'])
    // Another tab says its own
    sessionStorage.clear()
    vi.resetModules()
    m = await import('./used')
    await tell(0)
    m.pageOpened(100, 0)
    expect(words()).toEqual(['page_250ms_to_1s', 'page_under_250ms'])
  })

  test('is not said for a page begun under another generation, or that could not be said, which leaves the next page to be', async () => {
    await tell(2)
    const { pageOpened } = await import('./used')
    pageOpened(300, 1)
    connected = false
    pageOpened(300, 2)
    connected = true
    pageOpened(Number.NaN, 2)
    pageOpened(-5, 2)
    expect(said).toEqual([])
    pageOpened(1200, 2)
    expect(said.map((s) => s.args)).toEqual([{ key: 'display-key-0000000000', feature: 'page_1s_to_3s', generation: 2 }])
  })
})

describe('the pill, its first word and What’s new, as the person uses them', () => {
  /** A machine that can start an agent, without which the first word is not drawn. */
  const STUDIO = {
    id: 'm1',
    name: 'studio',
    lastSeenAt: Date.now(),
    connectorVersion: '0.1.46',
    harnesses: [{ id: 'codex', addon: 'connected' }],
    wanted: ['codex'],
    starts: ['codex'],
  }
  const settle = (ms = 20) => act(async () => new Promise((r) => setTimeout(r, ms)))
  const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click())
  let pages: Root | null = null
  let place: HTMLElement | null = null
  const q = (s: string) => document.querySelector(s)
  const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)
  async function drawn(strict = false) {
    const { Pill } = await import('./pill')
    const { useWhatsNew, WhatsNew } = await import('./whatsnew')
    function Pages() {
      const [news, closeNews] = useWhatsNew()
      return createElement(
        Fragment,
        null,
        createElement(Pill, { machines: [STUDIO], screens: [], now: Date.now(), onStarted: () => {} }),
        news ? createElement(WhatsNew, { onClose: closeNews }) : null,
      )
    }
    place = document.body.appendChild(document.createElement('div'))
    pages = createRoot(place)
    await act(async () => pages!.render(strict ? createElement(StrictMode, null, createElement(Pages)) : createElement(Pages)))
    await settle()
  }
  afterEach(async () => {
    await act(async () => pages?.unmount())
    place?.remove()
    pages = null
    place = null
  })

  test('the first word is counted once as shown, drawn twice over as React does to test it, and its Try it once, which is not counted again as opening the composer', async () => {
    await tell(0)
    await drawn(true)
    expect(words()).toEqual(['pill_hint'])
    await click(button('Try it'))
    expect(q('.cp')).not.toBeNull()
    expect(words()).toEqual(['pill_hint', 'hint_try'])
  })

  test('put away with its ×, it is dismissed', async () => {
    await tell(0)
    await drawn()
    await click(q('[aria-label="Dismiss"]'))
    expect(words()).toEqual(['pill_hint', 'hint_dismiss'])
  })

  test('put away with Escape, it is dismissed', async () => {
    await tell(0)
    await drawn()
    await act(async () => q('.pl-hint')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(q('.pl-hint')).toBeNull()
    expect(words()).toEqual(['pill_hint', 'hint_dismiss'])
  })

  test('What’s new is counted as opened and as read to its end, and nothing it shows says anything of its own', async () => {
    await tell(0)
    await drawn()
    await click(button('What’s new'))
    expect(q('[role="dialog"]')).not.toBeNull()
    // Every picture, its live one included, gone through and used
    for (let i = 0; i < 8 && button('Next'); i++) {
      for (const el of q('.wn-stage')?.querySelectorAll('button, [role="slider"], input') ?? []) await click(el)
      await click(button('Next'))
    }
    expect(words()).toEqual(['pill_hint', 'news_open'])
    await click(button('Done'))
    expect(q('[role="dialog"]')).toBeNull()
    expect(words()).toEqual(['pill_hint', 'news_open', 'news_done'])
  })

  test('closed before its end, What’s new is not read to its end', async () => {
    await tell(0)
    const { openWhatsNew } = await import('./whatsnew')
    await drawn()
    await act(async () => openWhatsNew())
    await click(q('[role="dialog"] [aria-label="Close"]') ?? button('Done'))
    expect(words()).toEqual(['pill_hint', 'news_open'])
  })

  test('the composer is counted by how it was opened, and not again while it is open', async () => {
    localStorage.setItem('it.pillHint', 'seen')
    await tell(0)
    await drawn()
    await click(q('.pl-words'))
    expect(q('.cp')).not.toBeNull()
    // Words handed over from a search that found nothing, while it is open: not opened again
    const { openPill } = await import('./pill')
    await act(async () => openPill({ words: 'a chart of sales' }))
    expect(words()).toEqual(['composer_click'])
    // What was typed is never said
    expect(JSON.stringify(said)).not.toContain('chart')
  })

  test('a key typed on the pill at rest opens the composer by the keyboard, and what was typed is not said', async () => {
    localStorage.setItem('it.pillHint', 'seen')
    await tell(0)
    await drawn()
    await act(async () => q('.pl-words')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true })))
    await settle()
    expect(q('.cp')).not.toBeNull()
    expect(words()).toEqual(['composer_keyboard'])
    expect(said.every((s) => Object.keys(s.args).sort().join() === 'feature,generation,key')).toBe(true)
  })

  test('words handed over from a search open the composer another way', async () => {
    localStorage.setItem('it.pillHint', 'seen')
    await tell(0)
    await drawn()
    const { openPill } = await import('./pill')
    await act(async () => openPill({ words: 'a chart of sales' }))
    expect(q('.cp')).not.toBeNull()
    expect(words()).toEqual(['composer_other'])
  })

  test('with counts off, nothing is said whatever is used', async () => {
    await tell(null)
    await drawn()
    await click(button('What’s new'))
    await click(button('Next'))
    await act(async () => (q('[role="dialog"]') ? (button('Done') ?? button('Next'))?.click() : undefined))
    await click(q('.pl-words'))
    expect(said).toEqual([])
    expect(localStorage.getItem('it.used')).toBeNull()
  })
})
