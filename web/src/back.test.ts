// What Back does on a phone while something is open over the view, in a stand-in browser: what is
// kept in the browser's history as something opens, what is taken away as it closes, and where Back
// and Forward lead then. The same in the browsers themselves is in `back.browser.test.ts`.
import { act, createElement, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { openOver } from './back'
import { Dialog } from './dialog'
import { hearLeft, navigate, useOpener } from './lib'
import { useMenu } from './menu'
import { Pop } from './pop'
import { fillComposer, takeStartFill } from './startfill'
import { useNameField } from './workspace-data'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Whether the screen is one that a finger is used on, for the rest of a test. */
const screen = (coarse: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: coarse && q === '(pointer: coarse)', addEventListener() {} }))
/**
 * Lets the browser go where its history was asked to, and the site answer that and be on its step again where
 * anything is open. Each part of that is queued by the one before it and takes no time of its own, so it is given
 * turns, far more than it has parts, and not a time, which on a slow computer runs out in the middle.
 */
const settled = async () => {
  for (let turns = 0; turns < 20; turns++) await act(() => new Promise<void>((r) => setTimeout(r)))
}
const back = () => {
  history.back()
  return settled()
}
const forward = () => {
  history.forward()
  return settled()
}

/** Something open over the view, which closes as a dialog of the site does: by `close`, and as another address is gone to. */
function opens(name: string, { held = (): boolean => false } = {}) {
  const close = () => {
    if (!open.has(name)) return
    open.delete(name)
    deaf()
    over()
  }
  open.set(name, close)
  const over = openOver(close, held)
  const deaf = hearLeft(close)
  return close
}
const open = new Map<string, () => void>()
const isOpen = () => [...open.keys()].join(' ')

beforeEach(async () => {
  screen(true)
  history.pushState(null, '', '/machines')
  history.pushState(null, '', '/')
})
afterEach(async () => {
  for (const close of [...open.values()]) close()
  await settled()
  vi.unstubAllGlobals()
})

describe('on a phone', () => {
  test('Back closes what is open and stays at the view, and only the next one leaves it', async () => {
    opens('the composer')
    await back()
    expect([isOpen(), location.pathname]).toEqual(['', '/'])
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('Back closes one thing at a time, the last opened first, and makes no new step for what stays open', async () => {
    opens('the composer')
    opens('a sheet')
    opens('a question')
    const made = vi.spyOn(history, 'pushState')
    await back()
    expect([isOpen(), location.pathname]).toEqual(['the composer a sheet', '/'])
    await back()
    expect([isOpen(), location.pathname]).toEqual(['the composer', '/'])
    await back()
    expect([isOpen(), location.pathname]).toEqual(['', '/'])
    // A browser passes over steps that were made with no press since the last Back, and would leave the site with something still open
    expect(made).not.toHaveBeenCalled()
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('closed another way, nothing is left in the history: the next Back leaves the view', async () => {
    const close = opens('the tray')
    close()
    await settled()
    expect(location.pathname).toBe('/')
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('Forward, after something was closed, opens nothing and goes nowhere, and Back still leaves the view', async () => {
    opens('the finder')
    await back()
    await forward()
    expect([isOpen(), location.pathname]).toEqual(['', '/'])
    await back()
    expect(location.pathname).toBe('/machines')
    // And the view is still there to go forward to
    await forward()
    expect(location.pathname).toBe('/')
  })

  test('a link pressed in what is open goes where it leads, and Back from there is the view it was pressed on', async () => {
    const close = opens('the finder')
    // As the finder does: it closes, and goes to the page that was chosen
    close()
    navigate('/p/groceries')
    await settled()
    expect(location.pathname).toBe('/p/groceries')
    await back()
    expect([isOpen(), location.pathname]).toEqual(['', '/'])
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('a page that an agent brings up over what is open closes it, and Back from the page is the view', async () => {
    opens('the composer')
    opens('a sheet')
    navigate('/w/wabcdefghijklmnopqrstu')
    await settled()
    expect([isOpen(), location.pathname]).toEqual(['', '/w/wabcdefghijklmnopqrstu'])
    await back()
    expect(location.pathname).toBe('/')
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('a page that comes up in the very moment something closes is gone to all the same', async () => {
    const close = opens('the tray')
    close()
    // The site is on its way over its own step when the page comes
    await new Promise<void>((r) => {
      const go = vi.spyOn(history, 'go').mockImplementation((by) => {
        go.mockRestore()
        history.go(by)
        navigate('/p/groceries')
        r()
      })
    })
    await settled()
    expect(location.pathname).toBe('/p/groceries')
    await back()
    expect(location.pathname).toBe('/')
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('what cannot be closed for a moment stays, and so does the view, however often Back is pressed; and it is closed by it once it can be', async () => {
    let held = true
    opens('a question', { held: () => held })
    await back()
    await back()
    expect([isOpen(), location.pathname]).toEqual(['a question', '/'])
    held = false
    await back()
    expect([isOpen(), location.pathname]).toEqual(['', '/'])
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('a menu whose row opens a question hands its place on: one Back closes the question, and the next leaves', async () => {
    const close = opens('a menu')
    close()
    opens('a question')
    await settled()
    await back()
    expect([isOpen(), location.pathname]).toEqual(['', '/'])
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('something opened as soon as something else was closed is closed by Back like any other', async () => {
    opens('the tray')()
    await new Promise((r) => setTimeout(r))
    opens('the composer')
    await settled()
    expect(isOpen()).toBe('the composer')
    await back()
    expect([isOpen(), location.pathname]).toEqual(['', '/'])
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('a step that the page took in its own frame meanwhile is not undone as the box over it is closed', async () => {
    const close = opens('the box to its agent')
    // A frame's own steps are in the one history: the site's own state stays, and the history is longer
    history.pushState(history.state, '')
    const went = vi.spyOn(history, 'go')
    close()
    await settled()
    expect(went).not.toHaveBeenCalled()
  })

  test('what the composer is to be filled in with is still taken once, with something open or not', async () => {
    opens('the composer')
    fillComposer({ prompt: 'Again' })
    expect(takeStartFill()?.prompt).toBe('Again')
    expect(takeStartFill()).toBeNull()
    await back()
    expect([isOpen(), location.pathname]).toEqual(['', '/'])
  })

  test('nothing but the address is told to the rest of the site: a Back that closes something moves no view', async () => {
    let left = 0
    const deaf = hearLeft(() => left++)
    opens('the composer')
    await back()
    opens('the composer')()
    await settled()
    expect(left).toBe(0)
    deaf()
  })

  test('a tab that was put away with something open and is loaded anew has no step too many', async () => {
    history.pushState({ itOpen: true }, '')
    vi.resetModules()
    await import('./back')
    await settled()
    expect(history.state).toBeNull()
    await back()
    expect(location.pathname).toBe('/machines')
  })
})

test('on a desk nothing is put in the history, and Back is what it always was, with something open or not', async () => {
  screen(false)
  const long = history.length
  const close = opens('the composer')
  expect([history.length, history.state]).toEqual([long, null])
  await back()
  // What is open goes with the view that is left
  expect([isOpen(), location.pathname]).toEqual(['', '/machines'])
  await forward()
  opens('a menu')()
  close()
  await settled()
  expect([history.length, location.pathname]).toEqual([long, '/'])
})

describe('what the site is made of', () => {
  let root: Root
  let host: HTMLElement
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  test('a dialog, a menu and a sheet of the composer are each closed by Back, and one that is held is not', async () => {
    let held = true
    function Site() {
      const [at, setAt] = useState(['dialog'])
      const menu = useRef<HTMLDivElement>(null)
      const has = (name: string) => at.includes(name)
      const less = () => setAt((was) => was.slice(0, -1))
      useMenu(menu, has('menu'), less)
      return createElement(
        'div',
        null,
        createElement('button', { type: 'button', id: 'more', onClick: () => setAt((was) => [...was, was.length === 1 ? 'menu' : 'sheet']) }, 'More'),
        has('dialog') && createElement(Dialog, { title: 'Delete?', onClose: less, held } as unknown as Parameters<typeof Dialog>[0]),
        has('menu') && createElement('div', { ref: menu, role: 'menu' }),
        has('sheet') && createElement(Pop, { anchor: null, label: 'Folder', onClose: less } as unknown as Parameters<typeof Pop>[0]),
      )
    }
    const seen = () => [...document.querySelectorAll('[role]')].map((el) => el.getAttribute('aria-label') ?? el.getAttribute('role')).join(' ')
    await act(async () => root.render(createElement(Site)))
    const more = () => act(async () => host.querySelector<HTMLElement>('#more')!.click())
    await more()
    await more()
    expect(seen().split(' ').sort()).toEqual(['Folder', 'dialog', 'menu'])
    await back()
    expect(seen().split(' ').sort()).toEqual(['dialog', 'menu'])
    await back()
    expect(seen()).toBe('dialog')
    await back()
    expect([seen(), location.pathname]).toEqual(['dialog', '/'])
    held = false
    await act(async () => root.render(createElement(Site, { key: 'answered' })))
    await settled()
    await back()
    expect([seen(), location.pathname]).toEqual(['', '/'])
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('a field that a name is typed in is closed by Back as by Escape, with the name as it was, whether it has buttons of its own or is the name itself', async () => {
    const ended: string[] = []
    // As on a machine, a display and in the bar: the field and its Rename come and go in one place
    function Machine() {
      const [name, setName] = useState<string | null>(null)
      const rename = useOpener<HTMLButtonElement>(name !== null, () => setName(null))
      return name === null
        ? createElement('button', { type: 'button', ref: rename, onClick: () => setName('Laptop') }, 'Rename')
        : createElement('input', { value: name, onChange: () => {} })
    }
    // As on a card and in the bar over a workspace: the field is there for as long as the name is changed
    function Card({ onDone }: { onDone: () => void }) {
      const [name] = useNameField('Trip plan', () => {
        ended.push('given up')
        onDone()
      })
      return createElement('input', { value: name, onChange: () => {} })
    }
    function Cards() {
      const [open, setOpen] = useState(true)
      return open ? createElement(Card, { onDone: () => setOpen(false) }) : null
    }
    const field = () => host.querySelector('input')
    await act(async () => root.render(createElement(Machine)))
    await act(async () => host.querySelector('button')!.click())
    expect(field()).not.toBeNull()
    await back()
    expect([field(), location.pathname]).toEqual([null, '/'])
    expect(document.activeElement).toBe(host.querySelector('button'))

    await act(async () => root.render(createElement(Cards)))
    expect(field()).not.toBeNull()
    await back()
    expect([field(), location.pathname, ended]).toEqual([null, '/', ['given up']])
    await back()
    expect(location.pathname).toBe('/machines')
  })
})
