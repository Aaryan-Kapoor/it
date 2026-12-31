// The site's one dialog (dialog.tsx), in a stand-in browser: where it is drawn, where it opens, and
// the question asked in it.
import { act, createElement, type ReactNode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { type Asker, Unanswered } from './backend'
import { breakable, Dialog, type Now, useAsk } from './dialog'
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

test('the buttons of a question stay where they are as its words come to take another line, and it begins in its own place the next time', async () => {
  let say!: (words: string[]) => void
  let ask!: () => void
  function Said() {
    const [words, set] = useState(['One.'])
    const [asks, asking] = useAsk(words)
    say = set
    ask = () => void asks({ title: 'End?', said: (now) => now, act: 'End' })
    return asking
  }
  // Laid out as a wide screen does it: the box hangs 100 px from the top, and each sentence takes a line of 20 px
  const laid = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.modal-panel')) return 100 + (Number.parseFloat(this.style.marginTop) || 0)
    return this.matches('.modal-actions') ? 50 + 20 * document.querySelectorAll('.modal-lede span').length : 0
  })
  const at = () => {
    const [box, foot] = ['.modal-panel', '.modal-actions'].map((of) => document.querySelector<HTMLElement>(of)!.offsetTop)
    return { box, buttons: box! + foot! }
  }
  await inABar(createElement(Said))
  await act(async () => ask())
  expect(at()).toEqual({ box: 100, buttons: 170 })
  await act(async () => say(['One.', 'Two.', 'Three.']))
  expect(at()).toEqual({ box: 60, buttons: 170 })
  await act(async () => say(['One.', 'Two.']))
  expect(at()).toEqual({ box: 80, buttons: 170 })
  // Never past the top of the window, where its title could not be read
  await act(async () => say(Array(9).fill('More.')))
  expect(at().box).toBe(8)
  // Another question asked in its place hangs where every one does
  await act(async () => ask())
  expect(at().box).toBe(100)
  laid.mockRestore()
})

/** A dialog with something in it. */
const drawnDialog = (title: string, onClose: () => void, what: ReactNode) => createElement(Dialog, { title, onClose } as Parameters<typeof Dialog>[0], what)
const Tour = ({ onClose }: { onClose: () => void }) => drawnDialog('The tour', onClose, createElement('p', null, 'Welcome'))

test('a dialog gives the keyboard back to the button that was pressed for it, also where the browser gives no button the keyboard as it is pressed, as Safari does', async () => {
  let open!: (is: boolean) => void
  function Opens() {
    const [is, set] = useState(false)
    open = set
    return createElement(
      'span',
      null,
      createElement('button', { type: 'button', onClick: () => set(true) }, 'Take the tour'),
      is && createElement(Tour, { onClose: () => set(false) }),
    )
  }
  const host = await inABar(createElement(Opens))
  const tour = host.querySelector('button')!
  await act(async () => {
    tour.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    tour.click()
  })
  expect(document.querySelector('.modal-overlay')).not.toBeNull()
  await act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect([document.querySelector('.modal-overlay'), document.activeElement === tour]).toEqual([null, true])
  // One that opened by itself long after a press is not taken for opened by it
  tour.blur()
  vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000)
  await act(async () => open(true))
  await act(async () => open(false))
  expect(document.activeElement).toBe(document.body)
  vi.restoreAllMocks()
})

test('Tab goes round what is in a dialog by the dialog’s own steps, so that a browser that passes over buttons does not leave it', async () => {
  const fields = createElement('span', null, createElement('input', { defaultValue: 'plan' }), createElement('button', { type: 'button' }, 'Save'))
  await inABar(drawnDialog('Name it', () => {}, fields))
  const seen: string[] = []
  for (const shiftKey of [false, false, false, false, true, true]) {
    const tab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
    await act(async () => void document.activeElement!.dispatchEvent(tab))
    seen.push(
      `${document.activeElement!.getAttribute('aria-label') ?? (document.activeElement!.textContent || 'the field')}${tab.defaultPrevented ? '' : ' by the browser'}`,
    )
  }
  expect(seen).toEqual(['Close', 'the field', 'Save', 'Close', 'Save', 'the field'])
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

test('a command’s words may break after a slash, a mark of a query and a dot with more after it, and nowhere else', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  /** The words as they are drawn, with `|` where they may break and what may not break in brackets. */
  const drawn = async (text: string) => {
    await act(async () => root.render(breakable(text)))
    expect(host.textContent).toBe(text)
    return host.innerHTML
      .replaceAll('<wbr>', '|')
      .replace(/<span class="nobr">(.*?)<\/span>/g, '[$1]')
      .replaceAll('&amp;', '&')
  }
  const cases = [
    ['it network on', 'it network on'],
    ['https://it.example.com/pair?code=AB12&on=1.5', 'https://|it.|example.|com/|pair?|code=|AB12&|on=|1.5'],
    ['curl -fsSL https://a-b.dev/install.sh | sh', 'curl [-fsSL] https://|[a-b.]|dev/|install.|sh | sh'],
    ['cd ~/a  &&\nls ../b/', 'cd ~/|a  &|&\nls ../|b/'],
    ['http://192.168.1.20:4700/', 'http://|192.168.1.20:4700/'],
    ['a?/b //c. d.. e.f', 'a?/|b //|c. d.. e.|f'],
    ['', ''],
  ]
  for (const [text, parts] of cases) expect(await drawn(text!), text).toBe(parts)
  await act(async () => root.unmount())
})
