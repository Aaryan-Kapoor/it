// What the keys of the site ask before they do anything (keys.ts): whether something is open in
// sight, whether the key is an input method's own, and whether it is the rest of what was being
// typed in a box that has gone. And what the keys that scroll a page scroll.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { composing, DIALOG_OR_MENU, guardTyping, openInSight, REST_MS, scrollByKeys, slashToType, stillTyping } from './keys'

afterEach(() => {
  document.body.innerHTML = ''
})

test('a dialog in sight is open, and one that is out of sight with the views kept under a page is not, wherever it is drawn', () => {
  expect(openInSight()).toBe(false)
  document.body.innerHTML = '<div class="site"><div role="dialog"></div></div><div class="over"><div role="dialog"></div></div>'
  expect(openInSight()).toBe(true)
  // As React puts a hidden view out of sight, and with it what the view drew in the body
  for (const at of ['.site', '.over']) document.querySelector<HTMLElement>(at)!.style.setProperty('display', 'none', 'important')
  expect(openInSight()).toBe(false)
})

test('a menu counts only where it is asked about', () => {
  document.body.innerHTML = '<div role="menu"></div>'
  expect([openInSight(), openInSight(DIALOG_OR_MENU)]).toEqual([false, true])
})

test('a slash goes to the box to type to the agent in where it is open in sight, over a page and in a workspace, and opens it where it is not', () => {
  const open = vi.fn()
  for (const at of ['page-talk--open', 'ws-seat--open']) {
    open.mockClear()
    document.body.innerHTML = `<section class="${at}"><button></button><textarea></textarea></section>`
    slashToType(open)
    expect([document.activeElement, open.mock.calls.length]).toEqual([document.querySelector('textarea'), 0])
    document.querySelector<HTMLElement>('section')!.style.display = 'none'
    slashToType(open)
    expect(open).toHaveBeenCalledOnce()
  }
})

test('a key is an input method’s own while a word is composed, and so is the Enter with which Safari says a moment later that the word was ended', () => {
  const key = (more: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: 'Enter', ...more })
  expect(composing(key())).toBe(false)
  expect(composing(key({ keyCode: 13 }))).toBe(false)
  expect(composing(key({ isComposing: true }))).toBe(true)
  expect(composing(key({ keyCode: 229 }))).toBe(true)
  expect(composing({ nativeEvent: key({ keyCode: 229 }) })).toBe(true)
})

describe('what is typed on once its box has gone', () => {
  let stop: () => void
  let box: HTMLInputElement
  beforeEach(() => {
    vi.useFakeTimers()
    stop = guardTyping()
    document.body.innerHTML = '<input><button></button>'
    box = document.querySelector('input')!
  })
  afterEach(() => {
    stop()
    vi.useRealTimers()
  })
  /** Presses a key on what is given, or on nothing, and says whether the site's own keys may take it. */
  const free = (key: string, on: Element = document.body, more: KeyboardEventInit = {}) =>
    on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
  const rest = (ms = REST_MS) => vi.advanceTimersByTime(ms)

  test('is nobody’s until the keyboard has rested, with the Enter that ends it, and a letter is the site’s again after that', () => {
    expect(free('/')).toBe(true)
    // In the box itself every key is the box's, and none is taken from it
    expect([free('a', box), free('/', box), free('Backspace', box)]).toEqual([true, true, true])
    box.remove()
    // However long it goes on, for as long as no letter waits a second for the next
    for (let n = 0; n < 5; n++) {
      rest(REST_MS - 1)
      expect([free('f'), free('/'), free('Shift'), free(' ', document.querySelector('button')!)]).toEqual([false, false, true, false])
    }
    expect(free('Enter')).toBe(false)
    expect(free('/')).toBe(true)
    stillTyping()
    expect(free('f')).toBe(false)
    rest()
    expect(free('f')).toBe(true)
  })

  test('is no such thing where the person left the box themselves, and a shortcut is never held back', () => {
    for (const leave of [
      () => free('Escape', box),
      () => free('Enter', box),
      () => free('Tab', box),
      () => free('ArrowDown', box),
      () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })),
      () => window.dispatchEvent(new PopStateEvent('popstate')),
    ]) {
      free('a', box)
      leave()
      expect(free('/')).toBe(true)
    }
    free('a', box)
    expect([free('k', document.body, { ctrlKey: true }), free('k', document.body, { metaKey: true }), free('Escape')]).toEqual([true, true, true])
    expect(free('f')).toBe(true)
    // A new line in the box is typing as any letter is, and AltGr types one
    free('Enter', box, { shiftKey: true })
    expect(free('{', document.body, { ctrlKey: true, altKey: true })).toBe(false)
  })
})

describe('the keys that scroll a page', () => {
  let stop: () => void
  beforeEach(() => {
    stop = scrollByKeys()
    document.body.innerHTML =
      '<div class="site" style="display: none"></div><h1 tabindex="-1">Plan</h1><div class="site"><button>Pages</button><p>words</p></div>'
  })
  afterEach(() => stop())
  const at = (what: string) => document.querySelector<HTMLElement>(what)!
  const site = () => at('.site:not([style])')
  /** What has the keyboard while a key is down, which is what the browser scrolls from, and what has it once the key is let go. */
  const pressed = (key: string, more: KeyboardEventInit = {}) => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
    const down = document.activeElement
    document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }))
    return [down, document.activeElement]
  }

  test('scroll the view in sight with the keyboard on nothing or on a name, which has it again once the key is let go', () => {
    for (const key of ['PageDown', 'PageUp', ' ', 'End', 'Home', 'ArrowDown', 'ArrowUp']) expect(pressed(key)).toEqual([site(), document.body])
    at('h1').focus()
    expect(pressed('PageDown')).toEqual([site(), at('h1')])
    // Nothing of it is left: a press in the view gives the keyboard to nothing, as before
    expect(site().hasAttribute('tabindex')).toBe(false)
  })

  test('are left alone with the keyboard on anything of its own, with a modifier held, under a dialog or a menu, and where something of the site took the key', () => {
    expect(pressed('ArrowRight')[0]).toBe(document.body)
    expect(pressed('ArrowDown', { altKey: true })[0]).toBe(document.body)
    at('button').focus()
    expect(pressed(' ')[0]).toBe(at('button'))
    at('button').blur()
    const over = document.body.appendChild(document.createElement('div'))
    for (const role of ['dialog', 'menu']) {
      over.setAttribute('role', role)
      expect(pressed('PageDown')[0]).toBe(document.body)
    }
    over.remove()
    const take = (e: Event) => e.preventDefault()
    document.addEventListener('keydown', take)
    expect(pressed('ArrowDown')[0]).toBe(document.body)
    document.removeEventListener('keydown', take)
    expect(pressed('ArrowDown')[0]).toBe(site())
  })

  test('are the browser’s own where the person pressed in the view last, so that Tab goes on from there', () => {
    const press = (what: string) => at(what).dispatchEvent(new Event('pointerdown', { bubbles: true }))
    press('.site p')
    expect(pressed('PageDown')[0]).toBe(document.body)
    press('h1')
    expect(pressed('PageDown')[0]).toBe(site())
  })
})
