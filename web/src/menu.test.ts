// How every menu of the site takes the keyboard, closes and gives the keyboard back, in a stand-in
// browser: the bar's, a card's, a workspace's and the one that chooses a screen are all this.
import { act, createElement, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { navigate } from './lib'
import { closeMenus, Menu, useAway, useMenu } from './menu'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
/** A menu and the button that opens it, with a field, a page's frame and nothing in particular beside them. `chosen` is the row that is chosen, of rows that are a choice. */
function Site({ chosen }: { chosen?: string }) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const shut = useMenu(menu, open, () => setOpen(false))
  const row = (name: string, disabled = false) =>
    createElement(
      'button',
      {
        key: name,
        type: 'button',
        disabled,
        role: chosen ? 'menuitemradio' : 'menuitem',
        'aria-checked': chosen ? chosen === name : undefined,
        onClick: shut,
      },
      name,
    )
  return createElement(
    'div',
    null,
    createElement(
      'span',
      null,
      createElement('button', { type: 'button', id: 'more', 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => setOpen(!open) }, 'More'),
      open && createElement('div', { ref: menu, role: 'menu', 'aria-label': 'More' }, row('One'), row('Two', true), row('Three'), row('Four')),
    ),
    createElement('input', { id: 'field' }),
    createElement('p', { id: 'words' }, 'Words'),
    createElement('iframe', { title: 'A page' }),
  )
}
const more = () => document.getElementById('more') as HTMLButtonElement
const menu = () => host.querySelector('[role="menu"]')
const at = () => document.activeElement?.textContent
async function opened(chosen?: string) {
  await act(async () => root.render(createElement(Site, { chosen })))
  more().focus()
  if (!menu()) await act(async () => more().click())
  expect(menu()).not.toBeNull()
}
async function key(k: string, on: EventTarget = document.activeElement!) {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
  await act(async () => void on.dispatchEvent(e))
  return e
}
const pressed = (on: Element) => act(async () => void on.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
/** The window loses the keyboard, to what has it now, and what the site makes of that has been made. */
const left = () =>
  act(async () => {
    window.dispatchEvent(new Event('blur'))
    await new Promise((r) => setTimeout(r, 5))
  })

beforeEach(() => {
  history.replaceState(null, '', '/')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

test('the keyboard goes to its first row, or to the one that is chosen, and the arrows, Home and End go round the rows that can be chosen', async () => {
  await opened()
  const went = [at()]
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
    await key(k)
    went.push(at())
  }
  expect(went).toEqual(['One', 'Three', 'Four', 'One', 'Four', 'One', 'Four'])
  await key('Escape')
  await opened('Three')
  expect(at()).toBe('Three')
})

test('Escape, Tab and a choice each close it with the keyboard back on what opened it, and nothing under it hears the key', async () => {
  const heard: string[] = []
  const under = (e: KeyboardEvent) => void heard.push(e.key)
  document.addEventListener('keydown', under)
  try {
    for (const how of ['Escape', 'Tab', 'a choice']) {
      await opened()
      if (how === 'a choice') await act(async () => (document.activeElement as HTMLElement).click())
      else expect((await key(how)).defaultPrevented).toBe(true)
      expect([how, menu(), document.activeElement === more()]).toEqual([how, null, true])
    }
    expect(heard).toEqual([])
  } finally {
    document.removeEventListener('keydown', under)
  }
})

test('a press anywhere else closes it, one in it or on its button does not, and the keyboard is left to a field that has it', async () => {
  await opened()
  await pressed(host.querySelectorAll('[role="menuitem"]')[2]!)
  await pressed(more())
  expect(menu()).not.toBeNull()
  await pressed(host.querySelector('#words')!)
  expect(menu()).toBeNull()
  await opened()
  // The keyboard has gone to a field of the site: its keys are its own, and closing takes them from nothing
  const field = host.querySelector<HTMLInputElement>('#field')!
  field.focus()
  expect([(await key('ArrowDown')).defaultPrevented, (await key('Tab')).defaultPrevented, document.activeElement === field]).toEqual([false, false, true])
  await key('Escape')
  expect([menu(), document.activeElement === field]).toEqual([null, true])
})

test('a press in the page under it closes it, which the site hears of only as the page’s frame taking the keyboard, and another window being taken up does not', async () => {
  await opened()
  await left()
  expect(menu()).not.toBeNull()
  const frame = host.querySelector('iframe')!
  frame.focus()
  await left()
  expect([menu(), document.activeElement === frame]).toEqual([null, true])
})

test('it closes as another address is gone to, by the site or by the browser’s own way back, and not where the address stays', async () => {
  await opened()
  await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')))
  expect(menu()).not.toBeNull()
  await act(async () => navigate('/machines'))
  expect(menu()).toBeNull()
  await opened()
  await act(async () => {
    history.replaceState(null, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  expect(menu()).toBeNull()
})

test('what opens over the whole site closes it first, with the keyboard on what opened it at once, to be given back there', async () => {
  await opened()
  await act(async () => {
    closeMenus()
    expect(document.activeElement).toBe(more())
  })
  expect(menu()).toBeNull()
})

test('what is open and no menu, as the notifications, closes on the same presses and addresses, and leaves the keys alone', async () => {
  const closed: string[] = []
  function Tray({ open }: { open: boolean }) {
    useAway(
      open,
      (el) => el.id === 'tray',
      () => void closed.push(location.pathname),
    )
    return createElement('div', null, createElement('div', { id: 'tray' }), createElement('p', { id: 'words' }))
  }
  await act(async () => root.render(createElement(Tray, { open: true })))
  await pressed(host.querySelector('#tray')!)
  await key('Escape', document)
  expect(closed).toEqual([])
  await pressed(host.querySelector('#words')!)
  await act(async () => navigate('/displays'))
  expect(closed).toEqual(['/', '/displays'])
  await act(async () => root.render(createElement(Tray, { open: false })))
  await pressed(host.querySelector('#words')!)
  expect(closed).toHaveLength(2)
})

test('it closes as the page’s frame takes the keyboard in a browser that says nothing of it to the window, as Firefox', async () => {
  await opened()
  const drawn = () => act(async () => new Promise((r) => setTimeout(r, 50)))
  await drawn()
  expect(menu()).not.toBeNull()
  host.querySelector('iframe')!.focus()
  await drawn()
  expect(menu()).toBeNull()
  expect(document.activeElement?.tagName).toBe('IFRAME')
  // A frame that has the keyboard as something opens closes nothing: it closes at the next turn to one
  let went = 0
  const { hearFrame } = await import('./keyboard')
  const deaf = hearFrame(() => went++)
  await drawn()
  expect(went).toBe(0)
  more().focus()
  await drawn()
  host.querySelector('iframe')!.focus()
  await drawn()
  expect(went).toBe(1)
  // And nothing is looked at once nobody goes by it
  deaf()
  more().focus()
  await drawn()
  host.querySelector('iframe')!.focus()
  await drawn()
  expect(went).toBe(1)
})

test('a menu at a point closes as the window gets another width, as a phone that is turned does, and stays in the window as its height alone changes', async () => {
  let open = true
  const { innerWidth: wide, innerHeight: high } = window
  const sized = async (width: number, height: number) => {
    Object.assign(window, { innerWidth: width, innerHeight: height })
    await act(async () => void window.dispatchEvent(new Event('resize')))
  }
  try {
    Object.assign(window, { innerWidth: 390, innerHeight: 844 })
    const close = () => {
      open = false
    }
    await act(async () =>
      root.render(createElement(Menu, { at: { x: 20, y: 700 }, rows: [{ label: 'Pin', run: () => {} }], label: 'A card', opener: () => null, onClose: close })),
    )
    const top = () => (menu() as HTMLElement).style.top
    expect(top()).toBe('700px')
    await sized(390, 500)
    expect([open, top()]).toEqual([true, '492px'])
    await sized(844, 390)
    expect(open).toBe(false)
  } finally {
    Object.assign(window, { innerWidth: wide, innerHeight: high })
  }
})
