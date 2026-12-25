// The finder (finder.tsx): the arrow keys choose one result after another, whatever a pointer at
// rest over the list is over as the list scrolls under it, and a pointer that moves chooses what it
// is over. It finds a page by what the search on Pages finds it by, and with no pages it answers no
// search that nobody made.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import type { Findable } from './grid-data'

vi.mock('./lib', async (original) => ({ ...(await original<typeof import('./lib')>()), navigate: (to: string) => void went.push(to) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PAGES = Array.from({ length: 16 }, (_, i) => ({
  id: `id-${i}`,
  slug: `page-${i}`,
  title: `Page ${i}`,
  app: null,
  machine: null,
  updatedAt: 1000 - i,
  href: `/p/page-${i}`,
}))
let done = () => {}
afterEach(() => done())
/** Draws the finder that is open again, over the pages as they are now. */
let now = async (_pages: Findable[]) => {}
/** Where the finder went, and whether it closed. */
const went: string[] = []
/** Opens the finder over these pages. */
async function open(pages: Findable[], onClose: () => void = () => void went.push('closed')) {
  const { Finder } = await import('./finder')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  now = (pages) => act(async () => root.render(createElement(Finder, { pages, onClose })))
  went.length = 0
  await now(pages)
  done = () => {
    act(() => root.unmount())
    host.remove()
  }
  return host
}

test('the arrows move the choice one result at a time, though the list scrolls under a pointer at rest; a pointer that moves chooses', async () => {
  const host = await open(PAGES)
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

test('the results keep their places while an agent speaks and as a page comes or goes, and Enter opens the one that was chosen', async () => {
  const host = await open(PAGES.slice(0, 4))
  const field = host.querySelector('.finder-input') as HTMLInputElement
  const press = (key: string) => act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  const titles = () => [...host.querySelectorAll('.finder-result-title')].map((t) => t.textContent)
  const chosen = () => host.querySelector('[aria-selected="true"] .finder-result-title')?.textContent
  await press('ArrowDown')
  await press('ArrowDown')
  expect(chosen()).toBe('Page 2')
  // The last one's agent says a line, and a page is made
  const spoke = [PAGES[0]!, PAGES[1]!, PAGES[2]!, { ...PAGES[3]!, updatedAt: 2000 }, { ...PAGES[4]!, title: 'A new one', updatedAt: 3000 }]
  await now(spoke)
  expect([titles(), chosen()]).toEqual([['Page 0', 'Page 1', 'Page 2', 'Page 3', 'A new one'], 'Page 2'])
  // One before it is deleted: the choice stays on its page
  await now(spoke.slice(1))
  expect(chosen()).toBe('Page 2')
  await press('Enter')
  expect(went).toEqual(['closed', '/p/page-2'])
  // Typed anew, the newest are first again
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'page')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect([titles(), chosen()]).toEqual([['A new one', 'Page 3', 'Page 1', 'Page 2'], 'A new one'])
})

test('a result pressed with Ctrl, ⌘ or the middle button opens in a tab of its own, as a card does, and the finder stays with the keys in its field', async () => {
  const host = await open(PAGES.slice(0, 2))
  const apart = vi.spyOn(window, 'open').mockImplementation(() => null)
  const result = host.querySelectorAll('.finder-result')[1] as HTMLElement
  result.focus()
  await act(async () => void result.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })))
  await act(async () => void result.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })))
  expect([apart.mock.calls.map((c) => c[0]), went, document.activeElement === host.querySelector('.finder-input')]).toEqual([
    ['/p/page-1', '/p/page-1'],
    [],
    true,
  ])
  apart.mockRestore()
  await act(async () => result.click())
  expect(went).toEqual(['closed', '/p/page-1'])
})

test('the keys of an input method are its own: the Enter that takes a word opens nothing, the arrows leave the choice, and Escape leaves the finder open', async () => {
  let closed = 0
  const host = await open(PAGES, () => closed++)
  const field = host.querySelector('.finder-input') as HTMLInputElement
  const key = (named: string, more: KeyboardEventInit = {}) =>
    act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: named, bubbles: true, cancelable: true, ...more })))
  // As most browsers say it, and as Safari says the Enter that ended a word
  for (const own of [{ isComposing: true }, { keyCode: 229 }]) for (const named of ['ArrowDown', 'Enter', 'Escape']) await key(named, own)
  expect([closed, host.querySelector('.finder-result--active')?.textContent]).toEqual([0, host.querySelector('.finder-result')!.textContent])
  await key('Enter')
  expect(closed).toBe(1)
})

test('a page is found by its name, its id, its agent app or its machine, as the search on Pages finds it', async () => {
  const host = await open([
    { ...PAGES[0]!, slug: 'lisbon', title: 'Three days away', app: 'Codex in T3 Code', machine: 'studio' },
    { ...PAGES[1]!, slug: 'notes', title: 'Release notes', app: 'Claude Code', machine: 'laptop' },
  ])
  const field = host.querySelector('.finder-input') as HTMLInputElement
  const hits = async (words: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, words)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    return [...host.querySelectorAll('.finder-result-title')].map((t) => t.textContent)
  }
  expect(await hits('release')).toEqual(['Release notes'])
  // A long name is cut short in the list, and is whole under the pointer
  expect(host.querySelector('.finder-result-title')!.getAttribute('title')).toBe('Release notes')
  expect(await hits('lisbon')).toEqual(['Three days away'])
  expect(await hits('codex')).toEqual(['Three days away'])
  expect(await hits('Laptop')).toEqual(['Release notes'])
  expect(await hits('a chessboard')).toEqual([])
  expect(host.querySelector('.finder-empty')!.textContent).toBe('No pages match “a chessboard”')
  // The line under a result says the way its agent runs, as its card does
  await hits('codex')
  expect(host.querySelector('.finder-result-sub')!.textContent).toContain('Codex in T3 Code')
})

test('with no pages at all it says that there are none yet, and answers no search that nobody made', async () => {
  const host = await open([])
  expect(host.querySelector('.finder-empty')!.textContent).toBe('No pages yet')
  expect(host.querySelector('[role="status"]')!.textContent).toBe('No pages yet')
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
  expect(/ {2}\.finder-footer(?:,[^{}]*)? \{\s*display: none;/.test(noHover)).toBe(true)
  expect(/ {2}\.finder-close \{\s*display: flex;/.test(noHover)).toBe(true)
})

test('a name that is cut short in the list is whole in its title, and the machine is beside the app only where there are more than one', async () => {
  const long = 'Everything that came of the renovation of the kitchen and the garden, with what each part of it cost'
  const two = [
    { ...PAGES[0]!, title: long, app: 'Codex', machine: 'Laptop' },
    { ...PAGES[1]!, title: long, app: 'Codex', machine: 'Studio' },
  ]
  const host = await open(two)
  expect([...host.querySelectorAll<HTMLElement>('.finder-result-title')].map((e) => [e.title, e.dir])).toEqual([
    [long, 'auto'],
    [long, 'auto'],
  ])
  const under = () => [...document.querySelectorAll('.finder-result-sub')].map((e) => e.textContent!.split(' · ').at(-1))
  expect(under()).toEqual(['Laptop', 'Studio'])
  done()
  await open(two.map((p) => ({ ...p, machine: 'Laptop' })))
  expect(under()).not.toContain('Laptop')
})
