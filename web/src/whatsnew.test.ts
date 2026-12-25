// What's new (whatsnew.tsx), opened from the bar's More menu as the site opens it: closed, the keys
// go back to the button that opened the menu, which has closed meanwhile; and a screen, which has
// no pill and answers no agent, is told only what is new for it.
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const titles = () => [...document.querySelectorAll('.wn-dot')].map((d) => d.getAttribute('aria-label'))
const frame = () => act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))))

/** The bar's More menu and What's new beside it, as the site draws them. */
async function bar(owner = true) {
  const { useState } = await import('react')
  const { openWhatsNew, useWhatsNew, WhatsNew } = await import('./whatsnew')
  function Bar() {
    const [menu, setMenu] = useState(false)
    const [news, closeNews] = useWhatsNew()
    return createElement(
      Fragment,
      null,
      createElement(
        'div',
        { className: 'menu' },
        createElement('button', { type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'More', onClick: () => setMenu(!menu) }),
        menu &&
          createElement(
            'div',
            { role: 'menu', onClick: () => setMenu(false) },
            createElement('button', { type: 'button', role: 'menuitem', onClick: openWhatsNew }, 'What’s new'),
          ),
      ),
      news ? createElement(WhatsNew, { onClose: closeNews, owner }) : null,
    )
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(Bar)))
  const more = host.querySelector('[aria-label="More"]') as HTMLButtonElement
  await act(async () => more.click())
  const item = host.querySelector('[role="menuitem"]') as HTMLButtonElement
  item.focus()
  await act(async () => item.click())
  return more
}

test('closed with Escape or its own button, it gives the keys back to the More button, the menu row that opened it being gone', async () => {
  const more = await bar()
  expect(host.querySelector('[role="menu"]')).toBeNull()
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await frame()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(more)
  // And again, closed with its Close
  await act(async () => more.click())
  const item = host.querySelector('[role="menuitem"]') as HTMLButtonElement
  item.focus()
  await act(async () => item.click())
  await act(async () => (document.querySelector('.modal-close') as HTMLButtonElement).click())
  await frame()
  expect(document.activeElement).toBe(more)
})

test('each thing after the first is said aloud as it comes, since the keyboard stays on Next', async () => {
  await bar()
  const region = document.querySelector('.wn [role="status"]')!
  expect(region.textContent).toBe('')
  await act(async () => (document.querySelector('.wn-next') as HTMLButtonElement).click())
  expect(region.isConnected && region.textContent).toBe(
    `${document.querySelector('.modal-title, .wn h2')!.textContent}. ${document.querySelector('.wn-line')!.textContent}`,
  )
})

test('a screen is told only what is new for it, and not of the pill or of answering an agent', async () => {
  await bar(false)
  expect(titles()).toEqual(['1 of 3: A new look', '2 of 3: Smoother scrolling', '3 of 3: More reliable clicks'])
})

test('gone back to the first thing with the keys, which has no Back, the keyboard is on Next, and the arrows go on from there', async () => {
  await bar()
  const first = document.querySelector('.wn-line')!.textContent
  const press = (what: string) => {
    const button = document.querySelector<HTMLButtonElement>(what)!
    button.focus()
    return act(async () => button.click())
  }
  await press('.wn-next')
  await press('.wn-back')
  expect([document.querySelector('.wn-line')!.textContent, document.querySelector('.wn-back')]).toEqual([first, null])
  expect(document.activeElement).toBe(document.querySelector('.wn-next'))
  await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
  expect(document.querySelector('.wn-line')!.textContent).not.toBe(first)
})
