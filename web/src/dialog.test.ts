// The site's one dialog (dialog.tsx), in a stand-in browser: where it is drawn, where it opens, and
// the question asked in it.
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Dialog, useAsk } from './dialog'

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
