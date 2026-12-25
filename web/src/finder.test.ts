// The finder (finder.tsx): the arrow keys choose one result after another, whatever a pointer at
// rest over the list is over as the list scrolls under it, and a pointer that moves chooses what it
// is over.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'

vi.mock('./lib', async (original) => ({ ...(await original<typeof import('./lib')>()), navigate: () => {} }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PAGES = Array.from({ length: 16 }, (_, i) => ({ id: `id-${i}`, slug: `page-${i}`, title: `Page ${i}`, agent: null, updatedAt: 1000 - i }))
let done = () => {}
afterEach(() => done())

test('the arrows move the choice one result at a time, though the list scrolls under a pointer at rest; a pointer that moves chooses', async () => {
  const { Finder } = await import('./finder')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(createElement(Finder, { pages: PAGES, onClose: () => {} })))
  done = () => {
    act(() => root.unmount())
    host.remove()
  }
  const results = () => [...host.querySelectorAll<HTMLElement>('.finder-result')]
  const chosen = () => results().findIndex((r) => r.getAttribute('aria-selected') === 'true')
  const field = host.querySelector('.finder-input') as HTMLInputElement
  // What a browser says as the result under the pointer changes, by the pointer or by the list under it
  let under: HTMLElement | null = null
  const over = (i: number, x: number, y: number) =>
    act(async () => {
      const to = results()[i]!
      const at = { bubbles: true, clientX: x, clientY: y }
      if (to !== under) {
        under?.dispatchEvent(new MouseEvent('mouseout', { ...at, relatedTarget: to }))
        to.dispatchEvent(new MouseEvent('mouseover', { ...at, relatedTarget: under }))
        under = to
      }
      to.dispatchEvent(new MouseEvent('mousemove', at))
    })
  // The pointer rests over the third result
  await over(2, 200, 150)
  // Each arrow scrolls the list, and the browser says the pointer, which has not moved, is over another result
  let scrolled = 2
  HTMLElement.prototype.scrollIntoView = () => {
    scrolled += 1
  }
  const seen: number[] = []
  for (let n = 0; n < 6; n++) {
    await act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
    await over(Math.min(scrolled, 15), 200, 150)
    seen.push(chosen())
  }
  expect(seen).toEqual([1, 2, 3, 4, 5, 6])
  // The pointer moved: it chooses what it is over
  await over(9, 200, 170)
  expect(chosen()).toBe(9)
})

test('it is closed with the cross at the end of its field, which the sheet draws where there are no keys to close it with', async () => {
  const { Finder } = await import('./finder')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  let closed = 0
  await act(async () => root.render(createElement(Finder, { pages: PAGES, onClose: () => void closed++ })))
  done = () => {
    act(() => root.unmount())
    host.remove()
  }
  await act(async () => host.querySelector<HTMLButtonElement>('.finder-input-wrap button[aria-label="Close"]')!.click())
  expect(closed).toBe(1)
  const sheet = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8')
  expect(/\n\.finder-close \{([^}]*)\}/.exec(sheet)![1]).toContain('display: none')
  const noHover = sheet.slice(sheet.lastIndexOf('@media (hover: none) {'))
  expect(/ {2}\.finder-footer \{\s*display: none;/.test(noHover)).toBe(true)
  expect(/ {2}\.finder-close \{\s*display: flex;/.test(noHover)).toBe(true)
})
