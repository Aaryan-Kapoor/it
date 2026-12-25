// What the keys of the site ask before they do anything (keys.ts): whether something is open in
// sight, and whether the key is an input method's own.
import { afterEach, expect, test } from 'vitest'
import { composing, DIALOG_OR_MENU, openInSight } from './keys'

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

test('a key is an input method’s own while a word is composed, and so is the Enter with which Safari says a moment later that the word was ended', () => {
  const key = (more: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: 'Enter', ...more })
  expect(composing(key())).toBe(false)
  expect(composing(key({ keyCode: 13 }))).toBe(false)
  expect(composing(key({ isComposing: true }))).toBe(true)
  expect(composing(key({ keyCode: 229 }))).toBe(true)
  expect(composing({ nativeEvent: key({ keyCode: 229 }) })).toBe(true)
})
