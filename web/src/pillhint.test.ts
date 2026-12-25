// The pill's first word and What's new, in a stand-in browser with a stand-in backend. The word is
// over the pill at rest for someone who has not used it, never takes the keyboard, and goes for
// good once it is closed, once Try it or What's new is pressed, or once the pill is used by any
// way; it is not drawn while a call waits. What's new shows one thing at a time, goes on and back
// by its buttons, its dots and the arrows, says a figure large where an entry has one, and closes.
import { getFunctionName } from 'convex/server'
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/** The calls that are open, as the stand-in backend lists them. */
let open: unknown[] | undefined = []
vi.mock('convex/react', () => ({
  useConvex: () => ({ mutation: async () => null, action: async () => null, query: async () => null }),
  useMutation: () => async () => null,
  useQuery: (fn: unknown) => (getFunctionName(fn as never) === 'attention:open' ? open : undefined),
}))
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  displayKey: () => 'display-key-0000000000',
  useBackendTakes: () => true,
  backendTakes: () => true,
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const settle = (ms = 20) => act(async () => new Promise((r) => setTimeout(r, ms)))
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click())
const hint = () => host.querySelector('.pl-hint')
/** The name the open dialog is known by: its title, which names it */
const dialogName = () => {
  const d = document.querySelector('[role="dialog"]')
  return d?.getAttribute('aria-label') ?? (d && document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent) ?? null
}
const composer = () => host.querySelector('.cp')
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => (b.textContent || b.getAttribute('aria-label')) === text)

/** A machine that is there and can start an agent. */
const studio = () => ({
  id: 'm1',
  name: 'studio',
  lastSeenAt: Date.now(),
  connectorVersion: '0.1.46',
  harnesses: [{ id: 'codex', version: '0.167.0', addon: 'connected' }],
  wanted: ['codex'],
  starts: ['codex'],
})
/** The pill as Pages draws it, with What's new beside it as the app draws it. */
async function shown(machines: unknown[] = [studio()]) {
  const { Pill } = await import('./pill')
  const { useWhatsNew, WhatsNew } = await import('./whatsnew')
  function Pages() {
    const [news, closeNews] = useWhatsNew()
    return createElement(
      Fragment,
      null,
      createElement(Pill, { machines: machines as never, screens: [], now: Date.now(), onStarted: () => {} }),
      news ? createElement(WhatsNew, { onClose: closeNews }) : null,
    )
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(Pages)))
  await settle()
}
const gone = async () => {
  await act(async () => root.unmount())
  host.remove()
}

beforeEach(() => {
  localStorage.clear()
  open = []
  vi.resetModules()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
})

describe('the pill’s first word', () => {
  test('is over the pill at rest for someone who has not used it, takes no keys, and goes for good once dismissed', async () => {
    await shown()
    expect(hint()?.textContent).toContain('Start an agent from here')
    expect(hint()?.contains(document.activeElement)).toBe(false)
    await click(host.querySelector('[aria-label="Dismiss"]'))
    expect(hint()).toBeNull()
    expect(localStorage.getItem('it.pillHint')).toBe('seen')
    // Not again, in a tab opened afterwards
    await gone()
    await shown()
    expect(hint()).toBeNull()
  })

  test('is not drawn while there is no agent app to start, nor taken for seen, and comes once there is one', async () => {
    for (const machines of [[], [{ ...studio(), wanted: [] }], [{ ...studio(), harnesses: [], wanted: [] }]]) {
      await shown(machines)
      expect(hint()).toBeNull()
      expect(host.querySelector('.pl-words')).not.toBeNull()
      expect(localStorage.getItem('it.pillHint')).toBeNull()
      await gone()
    }
    await shown()
    expect(hint()?.textContent).toContain('Start an agent from here')
  })

  test('opens the composer with Try it, and is not drawn again once it is closed', async () => {
    await shown()
    await click(button('Try it'))
    expect(composer()).not.toBeNull()
    await act(async () => composer()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await settle()
    expect(composer()).toBeNull()
    expect(hint()).toBeNull()
  })

  test('goes for good once the pill is opened by any other way', async () => {
    await shown()
    await click(host.querySelector('.pl-words'))
    expect(composer()).not.toBeNull()
    expect(localStorage.getItem('it.pillHint')).toBe('seen')
    await gone()
    await shown()
    expect(hint()).toBeNull()
  })

  test('closes with Escape from where the keys are in it', async () => {
    await shown()
    await act(async () => button('Try it')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(hint()).toBeNull()
    expect(composer()).toBeNull()
    expect(localStorage.getItem('it.pillHint')).toBe('seen')
  })

  test('closed with the keyboard in it, it leaves the keyboard on the pill, and What’s new opened from it gives it back there', async () => {
    for (const how of ['Escape', 'Dismiss', 'What’s new']) {
      await shown()
      const b = button(how === 'Escape' ? 'Try it' : how)!
      b.focus()
      if (how === 'Escape') await act(async () => b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      else await click(b)
      if (how === 'What’s new') {
        expect(dialogName()).not.toBeNull()
        await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
        await settle(50)
      }
      expect([how, hint(), document.activeElement?.className]).toEqual([how, null, 'pl-words'])
      await gone()
      localStorage.clear()
    }
    // Closed by something else, it takes the keyboard from nothing
    await shown()
    const elsewhere = document.body.appendChild(document.createElement('input'))
    elsewhere.focus()
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: 'it.pillHint', newValue: 'seen' })))
    expect([hint(), document.activeElement === elsewhere]).toEqual([null, true])
    elsewhere.remove()
  })

  test('is not drawn while a call waits for the person', async () => {
    open = [
      { id: 'call1', sentence: 'May I go on?', at: Date.now() - 1000, framed: false, name: 'Plan', page: { slug: 'plan', title: 'Plan' }, workspace: null },
    ]
    await shown()
    expect(host.querySelector('.pl-need')).not.toBeNull()
    expect(hint()).toBeNull()
    // Nor is it taken for seen: it comes once nothing waits
    expect(localStorage.getItem('it.pillHint')).toBeNull()
  })

  test('nor before It has said whether one does, so that it does not come up and go again', async () => {
    open = undefined
    await shown()
    expect([host.querySelector('.pl') !== null, hint()]).toEqual([true, null])
  })

  test('goes from this tab too when it is closed in another tab of the same browser', async () => {
    await shown()
    expect(hint()).not.toBeNull()
    localStorage.setItem('it.pillHint', 'seen')
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: 'it.pillHint', newValue: 'seen' })))
    expect(hint()).toBeNull()
  })

  test('says how much of the foot of the screen it stands over, for as long as it is there, so that what scrolls under it keeps clear of it', async () => {
    const room = () => document.documentElement.style.getPropertyValue('--pl-note-h')
    await shown()
    // Its height, nothing in a stand-in browser, and the gap under it
    expect(room()).toBe('12px')
    await click(host.querySelector('[aria-label="Dismiss"]'))
    expect(room()).toBe('')
  })

  test('opens What’s new, which is then always at hand from the bar’s menu and not from the word', async () => {
    await shown()
    await click(button('What’s new'))
    expect(dialogName()).toBe('Start an agent from Pages')
    expect(hint()).toBeNull()
    expect(localStorage.getItem('it.pillHint')).toBe('seen')
  })
})

describe('What’s new', () => {
  async function opened(news?: unknown) {
    const { WhatsNew } = await import('./whatsnew')
    let closed = 0
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(WhatsNew, { onClose: () => void closed++, ...(news ? { news: news as never } : {}) })))
    return { closed: () => closed }
  }
  const title = dialogName
  const line = () => document.querySelector('.wn-line')?.textContent
  const current = () => document.querySelector('.wn-dot[aria-current]')?.getAttribute('aria-label')

  test('shows one thing at a time, with its picture, and goes on and back by its buttons, its dots and the arrows', async () => {
    const { NEWS } = await import('./whatsnew')
    const { closed } = await opened()
    expect(NEWS.map((n) => n.id)).toEqual(['pill', 'calls', 'look', 'speed', 'clicks'])
    expect(title()).toBe('Start an agent from Pages')
    expect(line()).toBe('Tap the pill, pick an agent and say what you need.')
    expect(document.querySelector('.wn-stage .cp')).not.toBeNull()
    // The picture is no part of what is pressed or read aloud
    expect(document.querySelector('.wn-stage')?.getAttribute('aria-hidden')).toBe('true')
    expect(button('Back')).toBeUndefined()
    await click(button('Next'))
    expect(title()).toBe('Your agent can ask you')
    expect(document.querySelector('.wn-stage .cw-head')).not.toBeNull()
    expect(current()).toBe('2 of 5: Your agent can ask you')
    await act(async () => button('Next')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    // The new look, drawn on pure black, on light grey and on a phone
    expect(title()).toBe('A new look')
    expect(document.querySelectorAll('.wn-stage .wn-look-screen')).toHaveLength(3)
    await click(button('Next'))
    expect(title()).toBe('Smoother scrolling')
    expect(line()).toBe('Cards show a still picture of each page, opened or not; a page drawn by its scripts needs a browser on the computer It runs on.')
    // Each card a picture of its page, with its name under it and not in its place
    expect(document.querySelectorAll('.wn-speed .wn-speed-page')).toHaveLength(9)
    expect([...document.querySelectorAll('.wn-speed-page')].every((p) => p.textContent === '')).toBe(true)
    await click(button('Next'))
    expect(title()).toBe('More reliable clicks')
    expect(button('Done')).not.toBeUndefined()
    await act(async () => button('Done')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(title()).toBe('Smoother scrolling')
    await click(document.querySelector('.wn-dot'))
    expect(title()).toBe('Start an agent from Pages')
    await click(document.querySelectorAll('.wn-dot')[4])
    await click(button('Done'))
    expect(closed()).toBe(1)
  })

  test('begins each thing at its top, however far down the one before it was read', async () => {
    await opened()
    const panel = document.querySelector('.modal-panel')!
    for (const go of [() => click(button('Next')), () => click(button('Back')), () => click(document.querySelectorAll('.wn-dot')[3])]) {
      // Next is at the foot, so on a phone held on its side the panel is scrolled down to it
      panel.scrollTop = 85
      await go()
      expect(panel.scrollTop).toBe(0)
    }
  })

  test('holds in the call’s panel a question that can be answered: its scrubber moves the scene and lights its frame, its arrows scrub and do not turn the panel, and the frame used goes on the page as its cover', async () => {
    await opened()
    // The other panels' pictures are no part of what is pressed or read aloud; this one is
    await click(button('Next'))
    const stage = document.querySelector('.wn-stage')!
    expect(stage.hasAttribute('inert')).toBe(false)
    expect(stage.getAttribute('aria-hidden')).toBeNull()
    expect(stage.querySelector('.cw-head')?.textContent).toContain('Afterglow premiere')
    expect(stage.querySelector('.wn-cut-ask')?.textContent).toContain('Which frame should be the cover?')
    const scrub = document.querySelector('input.wn-cut-scrub') as HTMLInputElement
    expect(scrub.getAttribute('aria-label')).toBe('Scrub the trailer')
    expect(scrub.getAttribute('aria-valuetext')).toBe('00:02:10')
    const sun = () => Number(document.querySelector('.wn-cut-view svg circle:nth-of-type(2)')?.getAttribute('cy'))
    const lit = () => [...document.querySelectorAll('.wn-cut-frame')].findIndex((f) => f.hasAttribute('data-on'))
    const before = sun()
    expect(lit()).toBe(2)
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(scrub, '192')
      scrub.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(scrub.getAttribute('aria-valuetext')).toBe('00:08:00')
    expect(document.querySelector('.wn-cut-time')?.textContent).toBe('00:08:00')
    // The sun has set lower, behind the mountains, and the last frame is the one lit
    expect(sun()).toBeGreaterThan(before)
    expect(lit()).toBe(7)
    await act(async () => scrub.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(title()).toBe('Your agent can ask you')
    // Used, the frame is the premiere page's cover, drawn small, and that is said, with a way to choose again
    const chosen = sun()
    await click(button('Use this frame'))
    expect(document.querySelector('.wn-cut-done')?.textContent).toContain('Cover applied')
    expect(document.querySelector('.wn-cut-done')?.textContent).toContain('00:08:00')
    expect(Number(document.querySelector('.wn-premiere-cover svg circle:nth-of-type(2)')?.getAttribute('cy'))).toBe(chosen)
    expect(document.querySelector('input.wn-cut-scrub')).toBeNull()
    await click(button('Choose again'))
    expect(document.querySelector('input.wn-cut-scrub')).not.toBeNull()
    expect(document.querySelector('.wn-cut-done')).toBeNull()
  })

  test('says a figure large where an entry has one in place of a picture', async () => {
    await opened([{ id: 'speed', headline: 'Pages open faster', sentence: 'The grid of pages draws at once.', figure: '12×' }])
    expect(document.querySelector('.wn-figure')?.textContent).toBe('12×')
    expect(button('Done')).not.toBeUndefined()
    expect(document.querySelector('.wn-dots')?.children).toHaveLength(1)
  })
})
