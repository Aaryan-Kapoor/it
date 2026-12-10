// The owner's bar in a stand-in browser. What it must get right: the mark, the four tabs and the
// search and nothing else while all is well; the tab that is open lit, the grid of pages at both
// its addresses; that It being out of reach or updated under the tab is said, and only then; the
// search asked for from elsewhere; and what the stylesheet does with the bar on a phone.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { version } from '../package.json'

let connected = true
const hearers = new Set<() => void>()
vi.mock('convex/react', () => ({
  useConvex: () => ({
    subscribeToConnectionState: (fn: () => void) => {
      hearers.add(fn)
      return () => hearers.delete(fn)
    },
    connectionState: () => ({ isWebSocketConnected: connected }),
  }),
  useAction: () => async () => null,
  useMutation: () => async () => null,
  useQuery: () => undefined,
}))
const went: string[] = []
vi.mock('./lib', async (original) => ({ ...(await original<typeof import('./lib')>()), navigate: (to: string) => void went.push(to) }))
let running: string | undefined
vi.mock('./session', () => ({ useSession: () => ({ service: running ? { version: running } : undefined }) }))
vi.mock('./mount', () => ({ Mount: () => null }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const queries: string[] = []
async function framed(at: '/' | '/pages' | '/machines' | '/displays' | '/settings', query = '') {
  const { Frame } = await import('./frame')
  if (!host?.isConnected) {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  }
  await act(async () =>
    root.render(
      createElement(
        Frame,
        { at, query, onQuery: (q: string) => void queries.push(q), notices: createElement('p', { className: 'notice' }, 'A notice') } as never,
        createElement('main', { id: 'the-view' }, 'The view'),
      ),
    ),
  )
}
const tabs = () => [...host.querySelectorAll<HTMLAnchorElement>('.fr-tabs a')]
const lit = () =>
  tabs()
    .filter((a) => a.getAttribute('aria-current') === 'page')
    .map((a) => a.textContent)
const field = () => host.querySelector('.fr-find input') as HTMLInputElement

beforeEach(() => {
  connected = true
  running = undefined
  went.length = 0
  queries.length = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('the owner’s bar', () => {
  test('holds the mark, the four tabs and the search, with the view and what is said over it under it', async () => {
    await framed('/')
    expect(tabs().map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Pages', '/'],
      ['Machines', '/machines'],
      ['Screens', '/displays'],
      ['Settings', '/settings'],
    ])
    expect([...host.querySelector('.fr-bar')!.children].map((c) => c.className)).toEqual(['fr-mark', 'fr-tabs', 'fr-gap', 'fr-find', 'fr-find-open'])
    // No bell, no count, no heading that repeats the tab, and nothing of how things stand while all is well
    expect(host.querySelector('.bell, .fr-state, h1, h2')).toBeNull()
    expect(host.querySelector('.fr-find kbd')!.textContent).toMatch(/^(Ctrl K|⌘K)$/)
    expect([...host.querySelector('.fr')!.children].map((c) => c.className)).toEqual(['fr-bar', 'notice', 'fr-view'])
    expect(host.querySelector('.fr-view > #the-view')).not.toBeNull()
  })

  test('lights the tab that is open, and Pages at both addresses of the grid', async () => {
    await framed('/')
    expect(lit()).toEqual(['Pages'])
    await framed('/pages')
    expect(lit()).toEqual(['Pages'])
    await framed('/displays')
    expect(lit()).toEqual(['Screens'])
    await framed('/settings')
    expect(lit()).toEqual(['Settings'])
    await act(async () => tabs()[1]!.click())
    await act(async () => (host.querySelector('.fr-mark') as HTMLElement).click())
    expect(went).toEqual(['/machines', '/'])
  })

  test('says that It cannot be reached once that has gone on for a few seconds, and nothing of the connection while it is up', async () => {
    vi.useFakeTimers()
    await framed('/')
    expect(host.querySelector('.fr-state')).toBeNull()
    connected = false
    await act(async () => {
      for (const fn of hearers) fn()
    })
    // A moment out of reach is not said
    expect(host.querySelector('.fr-state')).toBeNull()
    await act(async () => {
      vi.advanceTimersByTime(6000)
    })
    expect(host.querySelector('.fr-state')!.textContent).toBe('Offline')
    connected = true
    await act(async () => {
      for (const fn of hearers) fn()
    })
    expect(host.querySelector('.fr-state')).toBeNull()
  })

  test('says that It was updated under this tab, with Reload, where the service runs a newer It than the site was loaded from', async () => {
    const [major, minor, patch] = version.split('.').map(Number)
    running = `${major}.${minor}.${patch! + 1}`
    await framed('/')
    const state = host.querySelector('.fr-state') as HTMLButtonElement
    expect(state.textContent).toBe('It was updated · Reload')
    expect(state.tagName).toBe('BUTTON')
    // The same It says nothing
    running = version
    await framed('/')
    expect(host.querySelector('.fr-state')).toBeNull()
  })
})

describe('the search', () => {
  test('tells what is typed, and from another tab goes to the pages', async () => {
    await framed('/machines')
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(field(), 'plan')
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(queries).toEqual(['plan'])
    expect(went).toEqual(['/'])
  })

  test('Escape takes its words away from anywhere under the bar, but not while a field or a menu has the key', async () => {
    const pressEscape = (on: EventTarget) =>
      act(async () => {
        on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
    await framed('/', 'lisbon')
    const other = host.appendChild(document.createElement('textarea'))
    other.focus()
    await pressEscape(other)
    expect(queries).toEqual([])
    other.blur()
    const open = host.appendChild(document.createElement('div'))
    open.setAttribute('role', 'menu')
    await pressEscape(document.body)
    expect(queries).toEqual([])
    open.remove()
    await pressEscape(document.body)
    expect(queries).toEqual([''])
    // With no words there is nothing to take away
    await framed('/', '')
    await pressEscape(document.body)
    expect(queries).toEqual([''])
  })

  test('is given the keyboard when it is asked for, with what is in it chosen, and is open on a phone while it has the keyboard or holds words', async () => {
    await framed('/', 'lisbon')
    const find = host.querySelector('.fr-find') as HTMLElement
    // It holds words, so a phone shows the field and not the mark
    expect(find.hasAttribute('data-open')).toBe(true)
    const { askForSearch } = await import('./frame')
    await act(async () => askForSearch())
    // At once, so that a letter typed straight after the keys lands in it
    expect(document.activeElement).toBe(field())
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r))
    })
    expect(document.activeElement).toBe(field())
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 6])
    await framed('/', '')
    expect(find.hasAttribute('data-open')).toBe(true)
    await act(async () => field().blur())
    expect(find.hasAttribute('data-open')).toBe(false)
    // The mark a phone shows in the field's place opens it
    await act(async () => {
      ;(host.querySelector('.fr-find-open') as HTMLElement).click()
      await new Promise((r) => requestAnimationFrame(r))
    })
    expect(find.hasAttribute('data-open')).toBe(true)
    expect(document.activeElement).toBe(field())
  })

  test('asked for before the bar is drawn, it is given the keyboard as soon as the bar is', async () => {
    const { askForSearch } = await import('./frame')
    askForSearch()
    await framed('/')
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r))
    })
    expect(document.activeElement).toBe(field())
  })

  test('what is typed straight after its keys stays as it was typed, and is not chosen again to be lost with the next letter', async () => {
    await framed('/', 'lisbon')
    const { askForSearch } = await import('./frame')
    await act(async () => askForSearch())
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 6])
    // A letter typed in the same moment replaces what was chosen
    await framed('/', 'z')
    field().setSelectionRange(1, 1)
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r))
    })
    expect(document.activeElement).toBe(field())
    expect([field().selectionStart, field().selectionEnd]).toEqual([1, 1])
  })

  test('letters typed after its keys and before the bar is drawn go into it, and are taken by nothing else on the way', async () => {
    const heard: string[] = []
    const hear = (e: KeyboardEvent) => void heard.push(e.key)
    document.addEventListener('keydown', hear)
    const press = (key: string, more: KeyboardEventInit = {}) => {
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
      document.body.dispatchEvent(e)
      return e.defaultPrevented
    }
    try {
      const { askForSearch } = await import('./frame')
      askForSearch()
      // Held, and heard by nothing on the site, such as Pages, which would take a letter for the start of a page
      expect([press('z'), press('e'), press('B')]).toEqual([true, true, true])
      // Keys with a modifier, and keys that are no letter, go on as they would
      expect([press('v', { ctrlKey: true }), press('Enter')]).toEqual([false, false])
      expect(heard).toEqual(['v', 'Enter'])
      await framed('/')
      expect(document.activeElement).toBe(field())
      expect(queries).toEqual(['zeB'])
      // Once the field has the keyboard, nothing more is held
      expect(press('r')).toBe(false)
      expect(heard).toEqual(['v', 'Enter', 'r'])
    } finally {
      document.removeEventListener('keydown', hear)
    }
  })

  test('letters are held for a moment only, where no bar comes to take them', async () => {
    const { askForSearch } = await import('./frame')
    const now = performance.now()
    const clock = vi.spyOn(performance, 'now')
    try {
      clock.mockReturnValue(now)
      askForSearch()
      const press = (key: string) => {
        const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        document.body.dispatchEvent(e)
        return e.defaultPrevented
      }
      expect(press('a')).toBe(true)
      clock.mockReturnValue(now + 2000)
      expect([press('b'), press('c')]).toEqual([false, false])
    } finally {
      clock.mockRestore()
    }
    // The bar drawn later still takes the keyboard, with the letter that was held
    await framed('/')
    expect(queries).toEqual(['a'])
  })
})

describe('the bar’s stylesheet', () => {
  const sheet = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'frame.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const phone = sheet.slice(sheet.indexOf('@media (max-width: 720px)'))
  const rule = (within: string, selector: string) => {
    const at = within.indexOf(`${selector} {`)
    return at === -1 ? null : within.slice(at, within.indexOf('}', at))
  }

  test('on a phone the tabs are a row of their own under the mark, and the search is a mark until it is opened', () => {
    expect(rule(phone, '.fr-bar')).toContain('flex-wrap: wrap')
    expect(rule(phone, '.fr-tabs')).toMatch(/order: 3;[\s\S]*flex: 0 0 calc\(100% \+ 12px\)/)
    expect(rule(phone, '.fr-find')).toContain('display: none')
    expect(rule(phone, '.fr-find[data-open]')).toContain('display: flex')
    expect(rule(phone, '.fr-find-open')).toContain('display: grid')
    // The mark is as large as a finger needs
    expect(rule(phone, '.fr-find-open')).toMatch(/width: 44px;\s*height: 44px/)
    // And on a desk there is no such mark
    expect(rule(sheet.slice(0, sheet.indexOf('@media (max-width: 720px)')), '.fr-find-open')).toContain('display: none')
  })

  test('takes its colours from the site’s own tokens, so that it is right in dark and in light', () => {
    expect(sheet).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(sheet).not.toMatch(/prefers-color-scheme/)
  })
})
