// The site's one dialog (dialog.tsx), in a stand-in browser: where it is drawn, where it opens, and
// the question asked in it.
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { type Asker, Unanswered } from './backend'
import { Dialog, type Now, useAsk } from './dialog'
import { navigate } from './lib'

/** What was said over the screen. */
const over: string[] = []
vi.mock('./notifications', async (original) => ({ ...(await original<typeof import('./notifications')>()), say: (words: string) => void over.push(words) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let done = () => {}
afterEach(() => done())
/** Draws something in a bar, as what is said over a page is. */
async function inABar(what: ReactNode): Promise<HTMLElement> {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  done = () => {
    act(() => root.unmount())
    host.remove()
  }
  await act(async () => root.render(createElement('header', { className: 'page-bar page-nav' }, what)))
  return host
}

test('a question asked from the bar over a page is drawn in the body, over the whole window, and answered from there', async () => {
  const answers: boolean[] = []
  function Said() {
    const [ask, asking] = useAsk()
    const wake = async () => void answers.push(await ask({ title: 'Turn on Auto-wake?', said: 'It then runs there.', act: 'Turn on Auto-wake' }))
    return createElement('span', null, createElement('button', { type: 'button', onClick: wake }, 'Wake it'), asking)
  }
  const host = await inABar(createElement(Said))
  const wake = host.querySelector('button')!
  wake.focus()
  await act(async () => wake.click())
  // In the bar it was laid in the bar, whose blur holds what is fixed inside it
  expect(host.querySelector('.modal-overlay')).toBeNull()
  expect(document.querySelector('.modal-overlay')!.parentElement).toBe(document.body)
  expect(document.activeElement?.textContent).toBe('Cancel')
  await act(async () => document.querySelector<HTMLButtonElement>('.modal-actions .primary')!.click())
  expect(answers).toEqual([true])
  expect(document.querySelector('.modal-overlay')).toBeNull()
  // And the keys go back to what asked
  expect(document.activeElement).toBe(wake)
})

/** A question with a step that cannot be undone, drawn and pressed: the step as it is taken, and what ends it. */
async function stepTaken() {
  const answers: boolean[] = []
  let asker!: Asker
  let ends!: { done: () => void; fails: (err: unknown) => void }
  const now: Now = {
    what: 'this page',
    was: 'deleted',
    take: (given) => {
      asker = given
      return new Promise<void>((done, fails) => {
        ends = { done, fails }
      })
    },
  }
  function Said() {
    const [ask, asking] = useAsk()
    const remove = async () => void answers.push(await ask({ title: 'Delete “Plan”?', said: 'It will leave every display.', act: 'Delete', danger: true, now }))
    return createElement('span', null, createElement('button', { type: 'button', onClick: remove }, 'Delete it'), asking)
  }
  over.length = 0
  const host = await inABar(createElement(Said))
  const opener = host.querySelector('button')!
  opener.focus()
  await act(async () => opener.click())
  const press = (words: string) =>
    act(async () => [...document.querySelectorAll<HTMLButtonElement>('.modal-actions button')].find((b) => b.textContent === words)!.click())
  await press('Delete')
  return { answers, asker: () => asker, ends: () => ends, press, opener }
}
const open = () => document.querySelector('.modal-panel') !== null
const alerted = () => document.querySelector('.modal-panel [role="alert"]')?.textContent

test('a step that cannot be undone is taken with its question still open, which closes once it is done, and says why where it was not', async () => {
  const q = await stepTaken()
  expect([open(), q.answers]).toEqual([true, []])
  // Pressed again meanwhile it is not taken a second time
  const first = q.asker()
  await q.press('Delete')
  expect(q.asker()).toBe(first)
  await act(async () => q.ends().fails(new Unanswered(false)))
  expect([alerted(), q.answers]).toEqual(['Can’t reach It, so nothing was deleted. Try again when It is back.', []])
  await q.press('Delete')
  expect(q.asker()).not.toBe(first)
  expect(alerted()).toBeUndefined()
  await act(async () => q.ends().done())
  expect([open(), q.answers, document.activeElement]).toEqual([false, [true], q.opener])
  expect(over).toEqual([])
})

test('closed before the step has gone to It, a question wants it no more, and nothing is said of it', async () => {
  const q = await stepTaken()
  expect(q.asker().wanted()).toBe(true)
  await q.press('Cancel')
  expect([open(), q.answers, q.asker().wanted()]).toEqual([false, [false], false])
  await act(async () => q.ends().fails(new Unanswered(false)))
  expect(over).toEqual([])
})

test('once the step has gone to It, neither Cancel, Escape, the cross nor a press beside it closes the question, until It has answered', async () => {
  const q = await stepTaken()
  await act(async () => q.asker().gone())
  await q.press('Cancel')
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await act(async () => document.querySelector<HTMLButtonElement>('.modal-close')!.click())
  await act(async () => document.querySelector<HTMLElement>('.modal-overlay')!.click())
  expect([open(), q.answers]).toEqual([true, []])
  await act(async () => new Promise((r) => setTimeout(r, 750)))
  expect(document.querySelector('.modal-panel [role="status"]')?.textContent).toBe('Asked of It, which has not answered yet. This can no longer be stopped.')
  await act(async () => q.ends().fails(new Unanswered(true)))
  expect(alerted()).toBe('It stopped answering, so it is not known whether this page was deleted. Look again when It is back.')
  await q.press('Cancel')
  expect(open()).toBe(false)
})

test('a question left behind by going to another address with its step gone says over the screen what is not known of it', async () => {
  const q = await stepTaken()
  await act(async () => q.asker().gone())
  await act(async () => navigate('/settings'))
  expect(open()).toBe(false)
  await act(async () => q.ends().fails(new Unanswered(true)))
  expect(over).toEqual(['It stopped answering, so it is not known whether this page was deleted. Look again when It is back.'])
})

test('it opens at its top, though the button that has the keyboard is at its foot', async () => {
  const focus = HTMLElement.prototype.focus
  // A browser scrolls to what it gives the keyboard to
  HTMLElement.prototype.focus = function (this: HTMLElement, how?: FocusOptions) {
    focus.call(this, how)
    const panel = this.closest<HTMLElement>('.modal-panel')
    if (panel && panel !== this) panel.scrollTop = 201
  }
  try {
    const next = createElement('button', { type: 'button', autoFocus: true }, 'Next')
    // biome-ignore lint/correctness/noChildrenProp: this is no JSX
    await inABar(createElement(Dialog, { title: 'Something new', onClose: () => {}, children: next }))
  } finally {
    HTMLElement.prototype.focus = focus
  }
  expect(document.activeElement?.textContent).toBe('Next')
  expect(document.querySelector<HTMLElement>('.modal-panel')!.scrollTop).toBe(0)
})
