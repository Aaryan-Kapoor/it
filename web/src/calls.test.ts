// The calls in the pill, in a stand-in browser with a stand-in backend. The pill counts the calls
// that are open, as a second button at its end. The count pressed, the pill grows into a window
// that shows them one after another, the one that has waited longest first, each in the frame its
// small page is shown in. The window is as tall as its tallest call and never shrinks while it is
// open; an answer says Sent and brings the next call; Later puts a call at the back, in this
// browser alone; the arrows stop at the ends; a call that ends from elsewhere gives way to the
// next; a call that is its sentence alone shows its sentence and the way to its page; a call
// that has only just come takes no press; Escape closes the window, with every call still
// counted and the keys back on the count; nothing behind it is dimmed; and the composer and the
// window are never both open. And the bar of an opened page says how many other pages need the
// person, and leads to the first.
import { CALL_FRAME } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { OpenCall } from './calls-data'

const NOW = Date.now()
/** What the site asked of the backend, each with what it was asked with. */
const asked: { fn: string; args: Record<string, any> }[] = []
/** Whether It can be reached, and, while it cannot, what lets an answer through once it can. */
let online = true
let through: (() => void) | null = null
/** What the backend refuses to put a call away with, or an answer to it, where it does. */
let refuse: unknown = null
const client = {
  connectionState: () => ({ isWebSocketConnected: online }),
  query: vi.fn(async () => undefined),
  mutation: vi.fn(async (fn: unknown, args: Record<string, any>) => {
    const name = getFunctionName(fn as never)
    asked.push({ fn: name, args })
    if ((name === 'attention:answer' || name === 'attention:putAway') && !online) await new Promise<void>((r) => (through = r))
    if ((name === 'attention:putAway' || name === 'attention:answer') && refuse) throw refuse
    if (name === 'attention:putAway') return { putAway: true }
    if (name === 'attention:answer') return { actionId: 'action-1' }
    return { mountId: `mount-of-${args.call}`, version: 3 }
  }),
  action: vi.fn(async (fn: unknown, args: { mountId: string }) => {
    asked.push({ fn: getFunctionName(fn as never), args })
    return { ticket: `ticket-for-${args.mountId}` }
  }),
}
/** The calls the backend says are open, and whether it has said. */
let calls: OpenCall[] | undefined
const queried: { name: string; args: unknown }[] = []
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useMutation: (fn: unknown) => (args: Record<string, any>) => client.mutation(fn, args),
  useQuery: (fn: unknown, args: unknown) => {
    const name = getFunctionName(fn as never)
    queried.push({ name, args })
    return args === 'skip' || name !== 'attention:open' ? undefined : calls
  },
}))
const went: string[] = []
let takes = true
/** Whether the backend puts a call away, which an older one does not, though it takes calls. */
let putsAway = true
const taken = (form: string) => takes && (form !== 'attention.putAway' || putsAway)
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  displayKey: () => 'a-display-key-000001',
  useBackendTakes: taken,
  backendTakes: taken,
  navigate: (to: string) => void went.push(to),
}))
let role: 'owner' | 'screen' = 'owner'
vi.mock('./session', async (original) => ({ ...(await original<typeof import('./session')>()), useSession: () => ({ role }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const machine = {
  id: 'm1',
  name: 'studio',
  lastSeenAt: NOW,
  connectorVersion: '0.2.0',
  runsIt: true,
  harnesses: [{ id: 'claude-code', version: '2.1.4', addon: 'connected' }],
  wanted: ['claude-code'],
  starts: ['claude-code'],
  folders: [{ path: '~/code', name: 'code', at: NOW }],
}
const call = (id: string, at: number, over: Partial<OpenCall> = {}): OpenCall => ({
  id,
  at,
  sentence: `The sentence of ${id}.`,
  framed: true,
  name: `Page ${id}`,
  page: { slug: id, title: `Page ${id}` },
  workspace: null,
  ...over,
})
/** Three calls, each with a small page: the first has waited longest. */
const THREE = () => [call('b', NOW - 2000), call('a', NOW - 3000), call('c', NOW - 1000)]

let root: Root
let host: HTMLElement
const turn = () => new Promise<void>((r) => setTimeout(r, 1))
const after = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
/** The time as it is, also while a test moves the clock. By turns it was twenty seconds on one system and under two on another. */
const clock = performance.now.bind(performance)
async function arrived(what: () => boolean): Promise<void> {
  for (const end = clock() + 20_000; !what(); ) {
    if (clock() > end) throw new Error('what the test waited for did not arrive')
    await act(turn)
  }
}
/** Until the window has settled, which takes longer on a computer that is slow to draw: only the time counts in which it did. */
const settled = () => arrived(() => win() !== null && win()!.dataset.fresh === undefined)
/** The pill, drawn on Pages, with the calls the backend says are open. */
async function drawn() {
  const { Pill } = await import('./pill')
  host ??= document.body.appendChild(document.createElement('div'))
  root ??= createRoot(host)
  await act(async () => root.render(createElement(Pill, { machines: [machine] as never, screens: [], now: Date.now(), onStarted: () => {} })))
}
/** What the backend says is open changes, and the pill is drawn again with it, as a live query draws it. */
async function nowOpen(next: OpenCall[]) {
  calls = next
  await drawn()
}
const pill = () => host.querySelector('.pl') as HTMLElement
const count = () => host.querySelector<HTMLButtonElement>('.pl-need')
const win = () => host.querySelector<HTMLElement>('.cw')
const name = () => win()?.querySelector('.cw-name')?.textContent ?? null
const place = () => win()?.querySelector('.cw-place')?.textContent ?? null
const later = () => win()?.querySelector<HTMLButtonElement>('.cw-later:not(.cw-away)') ?? null
const away = () => win()?.querySelector<HTMLButtonElement>('.cw-away') ?? null
const arrows = () => [...(win()?.querySelectorAll<HTMLButtonElement>('.cw-pager button') ?? [])]
const body = () => win()!.querySelector('.cw-body') as HTMLElement
/** The frames of the window, by the call each is of, as its showing was asked for. */
const frameOf = (id: string) =>
  [...host.querySelectorAll<HTMLIFrameElement>('.cw-page iframe')].find((f) => f.src.endsWith(`/open/ticket-for-mount-of-${id}`)) ?? null
const inView = () => host.querySelector<HTMLIFrameElement>('.cw-page[data-in] iframe')
const sentAnswers = () => asked.filter((a) => a.fn === 'attention:answer')
async function opened() {
  await act(async () => count()!.click())
  await arrived(() => win() !== null)
}
/** The small page in a frame says hello, and is given its channel. */
async function greeted(frame: HTMLIFrameElement): Promise<MessagePort> {
  const given: MessagePort[] = []
  const inside = frame.contentWindow as Window
  inside.postMessage = ((_data: unknown, _to: string, ports: MessagePort[] = []) => void given.push(ports[0]!)) as never
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'it:hello', v: 1, doc: `doc-${Math.random()}` }, origin: 'null', source: inside }))
    await turn()
  })
  return given[0]!
}
const send = async (port: MessagePort, message: unknown) => {
  await act(async () => {
    port.postMessage(message)
    await turn()
    await turn()
  })
}
function heard(port: MessagePort): Record<string, any>[] {
  const got: Record<string, any>[] = []
  port.onmessage = (m) => void got.push(m.data)
  return got
}
/** The small page of a call, framed and given its channel, says how tall it is. */
async function tall(id: string, height: number): Promise<MessagePort> {
  await arrived(() => frameOf(id) !== null)
  const port = await greeted(frameOf(id)!)
  await send(port, { type: 'it:height', height })
  return port
}
const answer = (n = 1) => ({
  type: 'it:action',
  requestId: `r-${n}`,
  envelope: { v: 1, clientActionId: `click-0000000${n}`, name: 'yes', payload: {}, contentVersion: 1 },
})
const press = async (key: string, on: EventTarget = document.activeElement ?? document.body) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  await act(async () => void on.dispatchEvent(e))
  return e
}
const shows = () => asked.filter((a) => a.fn === 'attention:show').map((a) => a.args.call)

beforeEach(() => {
  asked.length = 0
  queried.length = 0
  went.length = 0
  calls = THREE()
  takes = true
  putsAway = true
  online = true
  through = null
  role = 'owner'
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true })
  vi.resetModules()
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = undefined as never
  host = undefined as never
})

describe('the count at the pill’s end', () => {
  test('says how many pages need the person, in a second button after the pill’s own', async () => {
    await drawn()
    const buttons = [...host.querySelectorAll('.pl button')]
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Attach files', 'Make something new', '3 need you'])
    expect(count()!.textContent).toBe('3 need you')
    expect(count()!.closest('.pl-live')).not.toBeNull()
    // Reached by Tab after the pill’s words: it follows them in the document, and neither is taken out of the order
    expect(count()!.tabIndex).toBe(0)
    expect(host.querySelector<HTMLElement>('.pl-words')!.tabIndex).toBe(0)
    await nowOpen([call('a', NOW)])
    expect(count()!.textContent).toBe('1 needs you')
  })

  test('is not there while no page needs the person, or before the backend has said', async () => {
    calls = []
    await drawn()
    expect(count()).toBeNull()
    await nowOpen(undefined as never)
    expect(count()).toBeNull()
  })

  test('asks nothing of a backend that takes no calls', async () => {
    takes = false
    await drawn()
    expect(queried.filter((q) => q.name === 'attention:open').every((q) => q.args === 'skip')).toBe(true)
    expect(count()).toBeNull()
  })
})

describe('the window the pill grows into', () => {
  test('shows the call that has waited longest first, under a head with its page’s name, its place in the queue and Later', async () => {
    await drawn()
    await opened()
    expect(pill().dataset.shape).toBe('window')
    expect(name()).toBe('Page a')
    expect(place()).toBe('1 of 3')
    expect(later()!.textContent).toBe('Later')
    // The count gave way to the window, and nothing behind is dimmed
    expect(count()).toBeNull()
    expect(document.querySelector('.pl-veil')).toBeNull()
  })

  test('frames each small page once, as a showing of its call, and only the one in view can be seen or reached', async () => {
    await drawn()
    await opened()
    await arrived(() => host.querySelectorAll('.cw-page iframe').length === 3)
    expect(shows().sort()).toEqual(['a', 'b', 'c'])
    expect(inView()).toBe(frameOf('a'))
    for (const id of ['b', 'c']) {
      const page = frameOf(id)!.closest('.cw-page') as HTMLElement
      expect(page.dataset.in).toBeUndefined()
      expect(page.getAttribute('aria-hidden')).toBe('true')
      expect(page.hasAttribute('inert')).toBe(true)
    }
    // Going to another shows the frame that is there, and asks for no showing again
    await press('ArrowRight')
    expect(inView()).toBe(frameOf('b'))
    expect(shows().length).toBe(3)
  })

  test('a small page that is not in view answers nothing, and the one in view does', async () => {
    await drawn()
    await opened()
    const hidden = await tall('b', 100)
    const got = heard(hidden)
    await send(hidden, answer(1))
    expect(asked.filter((a) => a.fn === 'attention:answer')).toEqual([])
    expect(got[0]).toMatchObject({ type: 'it:result', ok: false })
    expect(name()).toBe('Page a')
    const seen = await tall('a', 100)
    await send(seen, answer(2))
    expect(asked.filter((a) => a.fn === 'attention:answer').map((a) => a.args.call)).toEqual(['a'])
  })

  test('with one call it has no place in a queue to say, and no arrows', async () => {
    calls = [call('a', NOW)]
    await drawn()
    await opened()
    expect(place()).toBeNull()
    expect(arrows()).toEqual([])
    expect(later()).not.toBeNull()
  })

  test('the page’s name opens the page, and a workspace’s call opens the workspace', async () => {
    calls = [call('a', NOW - 10), call('w', NOW, { workspace: 'wkey0000', name: 'A workspace' })]
    await drawn()
    await opened()
    await act(async () => win()!.querySelector<HTMLButtonElement>('.cw-name')!.click())
    expect(went).toEqual(['/p/a'])
    await press('ArrowRight')
    expect(name()).toBe('A workspace')
    await act(async () => win()!.querySelector<HTMLButtonElement>('.cw-name')!.click())
    expect(went).toEqual(['/p/a', '/w/wkey0000'])
  })
})

describe('the height of the window', () => {
  test('is that of its tallest call, whichever is in view, as each small page says how tall it is', async () => {
    await drawn()
    await opened()
    expect(body().style.height).toBe(`${CALL_FRAME.minHeight}px`)
    await tall('a', 180)
    expect(body().style.height).toBe('180px')
    // One that is not in view is measured too
    await tall('c', 313)
    expect(body().style.height).toBe('313px')
    await tall('b', 240)
    expect(body().style.height).toBe('313px')
    // The frame in view is given the whole room, on its agent’s own ground
    expect((inView()!.closest('.call-frame') as HTMLElement).style.height).toBe('313px')
    await press('ArrowRight')
    await press('ArrowRight')
    expect(name()).toBe('Page c')
    expect(body().style.height).toBe('313px')
  })

  test('never shrinks while the window is open, though the tallest call has gone', async () => {
    await drawn()
    await opened()
    await tall('a', 180)
    await tall('c', 313)
    await nowOpen(THREE().filter((c) => c.id !== 'c'))
    expect(place()).toBe('1 of 2')
    expect(body().style.height).toBe('313px')
  })

  test('is held to 62% of the view, and the small page then scrolls in its frame', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true })
    await drawn()
    await opened()
    await tall('a', 500)
    expect(body().style.height).toBe('372px')
    expect(inView()!.getAttribute('scrolling')).toBe('auto')
    // A taller view gives it more, up to how tall it is
    Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true })
    await act(async () => void window.dispatchEvent(new Event('resize')))
    expect(body().style.height).toBe('500px')
    expect(inView()!.getAttribute('scrolling')).toBe('no')
  })

  test('is measured afresh the next time the window is opened', async () => {
    await drawn()
    await opened()
    await tall('a', 300)
    await press('Escape')
    await opened()
    expect(body().style.height).toBe(`${CALL_FRAME.minHeight}px`)
  })
})

describe('the arrows', () => {
  test('go from one call to the next and stop at the ends, dim where they lead nowhere', async () => {
    await drawn()
    await opened()
    const [before, next] = arrows()
    expect(before!.getAttribute('aria-label')).toBe('The one before')
    expect(next!.getAttribute('aria-label')).toBe('The next')
    expect(before!.getAttribute('aria-disabled')).toBe('true')
    expect(next!.getAttribute('aria-disabled')).toBe('false')
    await act(async () => before!.click())
    expect(place()).toBe('1 of 3')
    await act(async () => next!.click())
    expect([name(), place()]).toEqual(['Page b', '2 of 3'])
    expect(arrows().map((b) => b.getAttribute('aria-disabled'))).toEqual(['false', 'false'])
    await act(async () => arrows()[1]!.click())
    expect([name(), place()]).toEqual(['Page c', '3 of 3'])
    expect(arrows().map((b) => b.getAttribute('aria-disabled'))).toEqual(['false', 'true'])
    await act(async () => arrows()[1]!.click())
    expect(place()).toBe('3 of 3')
  })

  test('the arrow keys do the same while the keys are in the window, and are left alone on a card of the grid', async () => {
    await drawn()
    await opened()
    await press('ArrowLeft')
    expect(place()).toBe('1 of 3')
    expect((await press('ArrowRight')).defaultPrevented).toBe(true)
    await press('ArrowRight')
    await press('ArrowRight')
    expect(place()).toBe('3 of 3')
    await press('ArrowLeft')
    expect(place()).toBe('2 of 3')
    // The keys are on something else under the bar: the arrows are its own
    const card = document.body.appendChild(document.createElement('a'))
    card.href = '/p/x'
    card.focus()
    expect((await press('ArrowRight')).defaultPrevented).toBe(false)
    expect(place()).toBe('2 of 3')
    card.remove()
  })

  test('an arrow or Escape that the small page left alone is taken only while the keyboard is in its frame', async () => {
    await drawn()
    await opened()
    const port = await tall('a', 200)
    // The keyboard is in the window’s head, so no key was pressed in the small page
    await send(port, { type: 'it:key', key: 'ArrowRight' })
    expect(place()).toBe('1 of 3')
    await act(async () => inView()!.focus())
    await send(port, { type: 'it:key', key: 'Enter' })
    expect(place()).toBe('1 of 3')
    await send(port, { type: 'it:key', key: 'ArrowRight' })
    expect(place()).toBe('2 of 3')
    const second = await tall('b', 200)
    await act(async () => inView()!.focus())
    await send(second, { type: 'it:key', key: 'Escape' })
    expect(win()).toBeNull()
    expect(document.activeElement).toBe(count())
  })
})

describe('answering', () => {
  test('says Sent for most of a second, with the small page dimmed and Later and the arrows hidden, and then brings the next call', async () => {
    await drawn()
    await opened()
    const port = await tall('a', 200)
    await send(port, answer())
    expect(win()!.dataset.sent).toBe('true')
    expect(win()!.querySelector('.cw-sent')!.textContent).toBe('Sent')
    expect(name()).toBe('Page a')
    expect(later()).toBeNull()
    expect(arrows()).toEqual([])
    // The call is open no more, and stays in view until Sent has been said
    await nowOpen(THREE().filter((c) => c.id !== 'a'))
    expect(name()).toBe('Page a')
    expect(win()!.dataset.sent).toBe('true')
    await after(500)
    expect(name()).toBe('Page a')
    await after(400)
    expect(win()!.dataset.sent).toBeUndefined()
    expect([name(), place()]).toEqual(['Page b', '1 of 2'])
    expect(later()).not.toBeNull()
    expect(frameOf('a')).toBeNull()
  })

  test('sent while It cannot be reached, says so in the head and to a screen reader until It is, and then says Sent', async () => {
    const { CALL_WAITS } = await import('./call')
    await drawn()
    await opened()
    const port = await tall('a', 200)
    online = false
    await send(port, answer())
    expect(win()!.querySelector('.cw-wait')!.textContent).toBe(CALL_WAITS)
    expect(win()!.querySelector('[role="status"]')!.textContent).toBe(CALL_WAITS)
    expect(win()!.dataset.sent).toBeUndefined()
    online = true
    await act(async () => through?.())
    await arrived(() => win()?.dataset.sent === 'true')
    expect(win()!.querySelector('.cw-wait')).toBeNull()
    expect(win()!.querySelector('.cw-sent')!.textContent).toBe('Sent')
  })

  test('pressed just after a press on the site and then put off with Later, is sent all the same, and the window goes on from where the person is', async () => {
    // A browser that says only that the person has just acted somewhere in the tab, as Safari and Firefox do
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: true }, configurable: true })
    try {
      await drawn()
      await opened()
      const port = await tall('a', 200)
      window.dispatchEvent(new Event('pointerdown'))
      inView()!.focus()
      await send(port, answer())
      expect(sentAnswers()).toEqual([])
      expect(win()!.querySelector('.cw-wait')!.textContent).toBe('Sending…')
      await after(700)
      await act(async () => later()!.click())
      expect(name()).toBe('Page b')
      await arrived(() => sentAnswers().length === 1)
      expect(sentAnswers()[0]!.args).toMatchObject({ call: 'a', envelope: { attended: false } })
      // Taken, it moves nothing here: the person is at another call
      await after(1000)
      expect([name(), win()!.dataset.sent]).toEqual(['Page b', undefined])
    } finally {
      delete (navigator as { userActivation?: unknown }).userActivation
    }
  })

  test('that It refuses says why in the head, and is sent again from there', async () => {
    await drawn()
    await opened()
    const port = await tall('a', 200)
    refuse = new ConvexError({ code: 'rate_limited', message: 'Too many answers at once.' })
    await send(port, answer())
    await arrived(() => win()!.querySelector('.cw-wait') !== null)
    expect(win()!.querySelector('.cw-wait')!.textContent).toBe('Not sent: Too many answers at once.')
    refuse = null
    await after(700)
    await act(async () => [...win()!.querySelectorAll('button')].find((b) => b.textContent === 'Send again')!.click())
    await arrived(() => win()?.dataset.sent === 'true')
    expect(sentAnswers().map((a) => a.args.envelope.clientActionId)).toEqual([answer().envelope.clientActionId, answer().envelope.clientActionId])
  })

  test('the call after an answer is the one after it, and not one the person passed over, and after the last it is the first', async () => {
    await drawn()
    await opened()
    await press('ArrowRight')
    await send(await tall('b', 200), answer())
    await nowOpen(THREE().filter((c) => c.id !== 'b'))
    await after(900)
    expect([name(), place()]).toEqual(['Page c', '2 of 2'])
    calls = THREE()
    await drawn()
    const port = await tall('c', 200)
    await send(port, answer())
    await nowOpen(THREE().filter((c) => c.id !== 'c'))
    await after(900)
    expect([name(), place()]).toEqual(['Page a', '1 of 2'])
  })

  test('the keys stay in the window as the next call takes the place of the one answered', async () => {
    await drawn()
    await opened()
    expect(document.activeElement).toBe(win())
    const port = await tall('a', 200)
    // The person answers in the small page, where the keys then are
    act(() => frameOf('a')!.focus())
    expect(document.activeElement).toBe(frameOf('a'))
    await send(port, answer())
    await nowOpen(THREE().filter((c) => c.id !== 'a'))
    await after(900)
    expect(name()).toBe('Page b')
    expect(document.activeElement).toBe(win())
  })

  test('with none left the window closes into the pill, which counts nothing', async () => {
    calls = [call('a', NOW)]
    await drawn()
    await opened()
    const port = await tall('a', 200)
    await send(port, answer())
    await nowOpen([])
    expect(win()).not.toBeNull()
    await after(900)
    expect(win()).toBeNull()
    expect(pill().dataset.shape).toBe('rest')
    expect(count()).toBeNull()
  })

  test('once every other call was put off, the window closes after an answer and they stay counted', async () => {
    calls = [call('a', NOW - 10), call('b', NOW)]
    await drawn()
    await opened()
    await act(async () => later()!.click())
    expect(name()).toBe('Page b')
    const port = await tall('b', 200)
    await send(port, answer())
    await nowOpen([call('a', NOW - 10)])
    await after(900)
    expect(win()).toBeNull()
    expect(count()!.textContent).toBe('1 needs you')
  })
})

describe('a call that takes another’s place', () => {
  test('takes no press for the first moments, and the window does not either as it opens', async () => {
    const { CALL_STILL_MS } = await import('./call')
    await drawn()
    await opened()
    expect(win()!.dataset.fresh).toBe('true')
    await settled()
    expect(win()!.dataset.fresh).toBeUndefined()
    await press('ArrowRight')
    expect(win()!.dataset.fresh).toBe('true')
    await after(CALL_STILL_MS - 250)
    expect(win()!.dataset.fresh).toBe('true')
    await settled()
    expect(win()!.dataset.fresh).toBeUndefined()
  })

  test('the one that comes after an answer takes none either', async () => {
    await drawn()
    await opened()
    await settled()
    const port = await tall('a', 200)
    await send(port, answer())
    await nowOpen(THREE().filter((c) => c.id !== 'a'))
    await arrived(() => name() === 'Page b')
    expect(win()!.dataset.fresh).toBe('true')
    await settled()
    expect(win()!.dataset.fresh).toBeUndefined()
  })
})

describe('a call that ends from elsewhere', () => {
  test('gives way to the next while it is in view, at the same height and with nothing said of an answer', async () => {
    await drawn()
    await opened()
    await tall('a', 180)
    await tall('b', 260)
    // Its agent took it back, or another browser answered it
    await nowOpen(THREE().filter((c) => c.id !== 'a'))
    expect([name(), place()]).toEqual(['Page b', '1 of 2'])
    expect(win()!.querySelector('.cw-sent')).toBeNull()
    expect(body().style.height).toBe('260px')
    expect(win()!.dataset.fresh).toBe('true')
    expect(frameOf('a')).toBeNull()
  })

  test('stays while the person is at its small page, for the head to say that their answer was not sent, and gives way once that can have been read', async () => {
    const { CALL_OVER } = await import('./call')
    const { OVER_MS } = await import('./calls')
    await drawn()
    await opened()
    await tall('a', 180)
    await act(async () => inView()!.focus())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await nowOpen(THREE().filter((c) => c.id !== 'a'))
      const ms = (n: number) => act(async () => void vi.advanceTimersByTime(n))
      await ms(OVER_MS - 100)
      expect([name(), win()!.querySelector('.cw-wait')!.textContent, win()!.querySelector('[role="status"]')!.textContent]).toEqual([
        'Page a',
        CALL_OVER,
        CALL_OVER,
      ])
      // Its small page is there still, and it is not said to have been sent
      expect([frameOf('a') !== null, win()!.querySelector('.cw-sent'), later()]).toEqual([true, null, null])
      await ms(200)
      expect([name(), place(), win()!.querySelector('.cw-wait')]).toEqual(['Page b', '1 of 2', null])
    } finally {
      vi.useRealTimers()
    }
  })

  const typed = (now: string) => ({ type: 'it:carry', carry: { typed: { fields: [{ name: '#f', at: null, was: '', now, text: true }] } } })
  /** What copies the person's words, in the head of the window. */
  const copies = () => win()?.querySelector<HTMLButtonElement>('.cw-again') ?? null

  test('with words of the person’s in it stays for the head to say so, wherever the keyboard is, with those words to copy, and goes once they are', async () => {
    const { CALL_OVER } = await import('./call')
    const { SENT_MS } = await import('./calls')
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void written.push(t) }, configurable: true })
    await drawn()
    await opened()
    await send(await tall('a', 180), typed('Only the ones from 2019'))
    expect(document.activeElement).toBe(win())
    await nowOpen(THREE().filter((c) => c.id !== 'a'))
    expect([name(), win()!.querySelector('.cw-wait')!.textContent, copies()?.textContent]).toEqual(['Page a', CALL_OVER, 'Copy what you typed'])
    await arrived(() => !win()!.hasAttribute('data-fresh'))
    await act(async () => copies()!.click())
    expect([written, copies()?.textContent]).toEqual([['Only the ones from 2019'], 'Copied'])
    await after(SENT_MS + 50)
    expect([name(), copies()]).toEqual(['Page b', null])
  })

  test('while another is in view, or once the window is closed, is said over the screen where the person had typed in it, and not where they had not', async () => {
    const { CALL_OVER } = await import('./call')
    const over = vi.spyOn(await import('./notifications'), 'sayWithWords').mockImplementation(() => {})
    await drawn()
    await opened()
    await send(await tall('a', 180), typed('Only the ones from 2019'))
    await act(async () => arrows()[1]!.click())
    await send(await tall('b', 180), typed('The second one'))
    await nowOpen(THREE().filter((c) => c.id !== 'a'))
    expect([name(), over.mock.calls]).toEqual(['Page b', [[CALL_OVER, 'Only the ones from 2019', 'error']]])
    await act(async () => void win()!.querySelector<HTMLButtonElement>('.cw-close')!.click())
    await arrived(() => win() === null)
    await nowOpen(THREE().filter((c) => c.id === 'c'))
    await nowOpen([])
    expect(over.mock.calls.slice(1)).toEqual([[CALL_OVER, 'The second one', 'error']])
    vi.restoreAllMocks()
  })

  test('answered here while It could not be reached, waits for word of that answer, and says that it was not sent where another screen’s was taken first', async () => {
    const { CALL_OVER, CALL_WAITS } = await import('./call')
    await drawn()
    await opened()
    const port = await tall('a', 200)
    await act(async () => inView()!.focus())
    online = false
    await send(port, answer())
    // Back again, the site hears that the call is over before it hears what became of the answer
    refuse = new ConvexError({ code: 'conflict', message: 'That call is no longer open.', closed: true })
    try {
      await nowOpen(THREE().filter((c) => c.id !== 'a'))
      expect([name(), win()!.querySelector('.cw-wait')!.textContent]).toEqual(['Page a', CALL_WAITS])
      online = true
      await act(async () => through?.())
      await arrived(() => win()!.querySelector('.cw-wait')!.textContent === CALL_OVER)
      expect([name(), win()!.querySelector('.cw-sent')]).toEqual(['Page a', null])
    } finally {
      refuse = null
    }
  })

  test('that its small page has an error in it is said in the head while it is in view, since a notice waits behind the window', async () => {
    const said = vi.spyOn(await import('./notifications'), 'say').mockImplementation(() => {})
    calls = THREE()
    await drawn()
    await opened()
    await arrived(() => frameOf('b') !== null)
    const b = await greeted(frameOf('b')!)
    const a = await greeted(frameOf('a')!)
    const head = () => win()!.querySelector('.cw-wait[data-tone="bad"]')?.textContent ?? null
    await send(b, { type: 'it:fault', message: 'total is not defined' })
    expect(head()).toBeNull()
    await send(a, { type: 'it:fault', message: 'rows is not defined' })
    expect(head()).toBe('This call has an error in its small page, so it may not send your answer. Tell your agent: rows is not defined')
    await act(async () => arrows()[1]!.click())
    expect(name()).toBe('Page b')
    expect(head()).toBe('This call has an error in its small page, so it may not send your answer. Tell your agent: total is not defined')
    // It stands there as long as a notice does, and is said again as the call comes back into view
    const { FAULT_MS } = await import('./calls')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await act(async () => arrows()[0]!.click())
      expect(head()).toContain('rows is not defined')
      await act(async () => void (await vi.advanceTimersByTimeAsync(FAULT_MS)))
      expect([name(), head()]).toEqual(['Page a', null])
    } finally {
      vi.useRealTimers()
    }
    expect(said).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  test('that its small page asks to open a link the person is to be asked about is asked in the head, with Open beside it, since a notice waits behind the window', async () => {
    const said = vi.spyOn(await import('./notifications'), 'say').mockImplementation(() => {})
    const went = vi.spyOn(window, 'open').mockImplementation(() => null)
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: true }, configurable: true })
    const { FAULT_MS } = await import('./calls')
    const { NOT_SENT } = await import('./call')
    calls = THREE()
    await drawn()
    // The press on the count, a moment before, is one on the site itself
    window.dispatchEvent(new Event('pointerdown'))
    await opened()
    const port = await tall('a', 200)
    const asks = async (url: string) => {
      await act(async () => inView()!.focus())
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'it:open', url }, origin: 'null', source: inView()!.contentWindow as Window }))
        await turn()
      })
    }
    const head = () => win()!.querySelector('.cw-wait')?.textContent ?? null
    const open = () => [...win()!.querySelectorAll<HTMLButtonElement>('.cw-head button')].find((b) => b.textContent === 'Open')
    try {
      await arrived(() => !win()!.hasAttribute('data-fresh'))
      await asks('mailto:ana@example.com')
      expect([head(), open() !== undefined]).toEqual(['This page asks to open a mail link', true])
      expect(went).not.toHaveBeenCalled()
      await act(async () => open()!.click())
      expect(went.mock.calls).toEqual([['mailto:ana@example.com', '_blank', 'noopener,noreferrer']])
      expect([head(), open(), document.activeElement]).toEqual([null, undefined, win()])
      // Asked again and left alone, it goes as a notice would, and what was said of an answer before it is there again
      refuse = new ConvexError({ code: 'rate_limited', message: 'Too many at once.' })
      await act(async () => inView()!.focus())
      await send(port, answer())
      await arrived(() => head()?.startsWith(NOT_SENT) === true)
      window.dispatchEvent(new Event('pointerdown'))
      vi.useFakeTimers({ shouldAdvanceTime: true })
      await asks('tel:+15551234567')
      expect(head()).toBe('This page asks to open a phone link')
      await act(async () => void (await vi.advanceTimersByTimeAsync(FAULT_MS)))
      expect([head()?.startsWith(NOT_SENT), open()]).toEqual([true, undefined])
      expect(said).not.toHaveBeenCalled()
    } finally {
      refuse = null
      vi.useRealTimers()
      delete (navigator as { userActivation?: unknown }).userActivation
      vi.restoreAllMocks()
    }
  })

  test('one that is not in view goes from the queue, and the one in view stays', async () => {
    await drawn()
    await opened()
    await nowOpen(THREE().filter((c) => c.id !== 'c'))
    expect([name(), place()]).toEqual(['Page a', '1 of 2'])
  })

  test('the last one ending closes the window', async () => {
    calls = [call('a', NOW)]
    await drawn()
    await opened()
    await nowOpen([])
    expect(win()).toBeNull()
    expect(count()).toBeNull()
  })

  test('a call that comes while the window is open joins the queue, and the one in view stays', async () => {
    await drawn()
    await opened()
    await nowOpen([...THREE(), call('d', NOW)])
    expect([name(), place()]).toEqual(['Page a', '1 of 4'])
    await arrived(() => frameOf('d') !== null)
  })
})

describe('Put away', () => {
  test('beside Later, ends the call for every browser: It is asked to put it away, the head says so for most of a second as it says Sent, and the next call comes', async () => {
    await drawn()
    await opened()
    expect([later()!.textContent, away()!.textContent]).toEqual(['Later', 'Put away'])
    // The two say how they differ, to the pointer and to a screen reader
    expect(later()!.title).toBe('Show it after the others, in this browser. The page still needs you')
    expect(away()!.getAttribute('aria-description')).toBe('Close it unanswered. Its agent is told you put it away')
    await act(async () => away()!.click())
    expect(asked.filter((a) => a.fn === 'attention:putAway').map((a) => a.args.call)).toEqual(['a'])
    await arrived(() => win()?.dataset.sent === 'true')
    expect(win()!.querySelector('.cw-sent')!.textContent).toBe('Put away')
    expect(win()!.querySelector('[role="status"]')!.textContent).toBe('Put away')
    expect([later(), away()]).toEqual([null, null])
    // Nothing is kept of it in this browser, as Later keeps what it put off
    expect(localStorage.getItem('it.calls.later')).toBeNull()
    await nowOpen(THREE().filter((c) => c.id !== 'a'))
    await after(900)
    expect([name(), place()]).toEqual(['Page b', '1 of 2'])
    expect(away()).not.toBeNull()
  })

  test('pressed while It cannot be reached and the window closed, the pill counts the others alone, and the window opened again still says that it waits', async () => {
    const { PUT_AWAY_WAITS } = await import('./call')
    await drawn()
    await opened()
    online = false
    await act(async () => away()!.click())
    await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(count()!.textContent).toBe('2 need you')
    await opened()
    expect([name(), win()!.querySelector('.cw-wait')!.textContent, away()]).toEqual(['Page a', PUT_AWAY_WAITS, null])
    // Taken, it goes from the calls that are open, and the next takes its place
    online = true
    await act(async () => through?.())
    await nowOpen(THREE().filter((c) => c.id !== 'a'))
    await arrived(() => name() === 'Page b')
    expect(asked.filter((a) => a.fn === 'attention:putAway')).toHaveLength(1)
  })

  test('says that it was put away also where the call has left the queue before It answers, as it does, and then the next call comes', async () => {
    calls = THREE()
    await drawn()
    await opened()
    online = false
    try {
      await act(async () => away()!.click())
      // The live query is without it as the answer comes
      await nowOpen(THREE().filter((c) => c.id !== 'a'))
      expect(name()).toBe('Page a')
      await act(async () => through?.())
      expect([name(), win()!.querySelector('.cw-sent')?.textContent]).toEqual(['Page a', 'Put away'])
      await arrived(() => name() === 'Page b')
    } finally {
      online = true
    }
  })

  test('pressed while It cannot be reached, says so in the head and to a screen reader until It is, keeps the call in view, and then says Put away', async () => {
    const { PUT_AWAY_WAITS } = await import('./call')
    await drawn()
    await opened()
    online = false
    await act(async () => away()!.click())
    expect(win()!.querySelector('.cw-wait')!.textContent).toBe(PUT_AWAY_WAITS)
    expect(win()!.querySelector('[role="status"]')!.textContent).toBe(PUT_AWAY_WAITS)
    expect([name(), win()!.dataset.sent, away()]).toEqual(['Page a', undefined, null])
    online = true
    await act(async () => through?.())
    await arrived(() => win()?.dataset.sent === 'true')
    expect(win()!.querySelector('.cw-wait')).toBeNull()
    expect(win()!.querySelector('.cw-sent')!.textContent).toBe('Put away')
  })

  test('refused, keeps the call in view and says why in the head, until it is pressed again or another call is in view', async () => {
    refuse = new ConvexError({ code: 'limit', message: 'Too many at once.' })
    try {
      await drawn()
      await opened()
      const said = () => win()!.querySelector('.cw-head [role="alert"]')?.textContent ?? null
      await act(async () => away()!.click())
      await arrived(() => said() !== null)
      expect([said(), name(), win()!.dataset.sent]).toEqual(['Too many at once.', 'Page a', undefined])
      expect(away()).not.toBeNull()
      await act(async () => win()!.querySelector<HTMLButtonElement>('[aria-label="The next"]')!.click())
      expect([said(), name()]).toEqual([null, 'Page b'])
    } finally {
      refuse = null
    }
  })

  test('says what became of a call on that call alone, where another has come into view before It answered, and leaves the person at the other', async () => {
    const { PUT_AWAY_WAITS } = await import('./call')
    await drawn()
    await opened()
    const said = () => win()!.querySelector('.cw-head [role="alert"]')?.textContent ?? null
    const waits = () => win()!.querySelector('.cw-wait')?.textContent ?? null
    online = false
    await act(async () => away()!.click())
    const first = through!
    await press('ArrowRight')
    // Another put away meanwhile takes nothing from what is said of the first
    await act(async () => away()!.click())
    const second = through!
    await press('ArrowLeft')
    expect([name(), waits(), away()]).toEqual(['Page a', PUT_AWAY_WAITS, null])
    await press('ArrowRight')
    await press('ArrowRight')
    online = true
    refuse = new ConvexError({ code: 'limit', message: 'Too many at once.' })
    try {
      await act(async () => first())
      await act(turn)
    } finally {
      refuse = null
    }
    expect([name(), said(), away() !== null]).toEqual(['Page c', null, true])
    await act(async () => second())
    await act(turn)
    expect([name(), win()!.dataset.sent, away() !== null]).toEqual(['Page c', undefined, true])
    await nowOpen(THREE().filter((c) => c.id !== 'b'))
    await after(900)
    expect([name(), place()]).toEqual(['Page c', '2 of 2'])
    await press('ArrowLeft')
    expect([name(), said()]).toEqual(['Page a', 'Too many at once.'])
    // Gone on from while its head says that it was put away, the next is not said to be, and stays
    await act(async () => away()!.click())
    await arrived(() => win()?.dataset.sent === 'true')
    await press('ArrowRight')
    expect([name(), win()!.dataset.sent, away() !== null]).toEqual(['Page c', undefined, true])
  })

  test('is not offered by a backend that puts no call away, where Later is as it was', async () => {
    putsAway = false
    await drawn()
    await opened()
    expect([later()!.textContent, away()]).toEqual(['Later', null])
  })
})

describe('the cross in the head', () => {
  test('closes the window, as Escape does, with every call still counted and the keys back on the count', async () => {
    await drawn()
    await opened()
    const cross = win()!.querySelector<HTMLButtonElement>('.cw-close')!
    expect(cross.getAttribute('aria-label')).toBe('Close')
    await act(async () => cross.click())
    expect(win()).toBeNull()
    expect(count()!.textContent).toBe('3 need you')
    expect(document.activeElement).toBe(count())
    expect(asked.filter((a) => a.fn === 'attention:putAway')).toEqual([])
  })
})

test('where a finger is used, Back closes the window as its cross does, and Pages stays', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }))
  await drawn()
  await opened()
  const at = location.pathname
  await act(async () => {
    history.back()
    await new Promise((r) => setTimeout(r, 40))
  })
  expect([win(), location.pathname, count()!.textContent]).toEqual([null, at, '3 need you'])
})

describe('Later', () => {
  test('goes on from where the person is, past the calls they had passed over', async () => {
    calls = [...THREE(), call('d', NOW)]
    await drawn()
    await opened()
    await press('ArrowRight')
    await act(async () => later()!.click())
    expect([name(), place()]).toEqual(['Page c', '2 of 4'])
    // Its agent takes that one back: on again, and not back to the first
    await nowOpen([call('a', NOW - 3000), call('b', NOW - 2000), call('d', NOW)])
    expect([name(), place()]).toEqual(['Page d', '2 of 3'])
  })

  test('puts the call at the back and shows the next, in this browser alone', async () => {
    await drawn()
    await opened()
    const before = asked.length
    await act(async () => later()!.click())
    expect([name(), place()]).toEqual(['Page b', '1 of 3'])
    expect(JSON.parse(localStorage.getItem('it.calls.later')!)).toEqual(['a'])
    // Nothing was asked of the backend for it
    expect(asked.slice(before).filter((a) => !['attention:show', 'mounts:ticket'].includes(a.fn))).toEqual([])
    await press('ArrowRight')
    await press('ArrowRight')
    expect([name(), place()]).toEqual(['Page a', '3 of 3'])
  })

  test('with none left that was not put off, the window closes, and every call is still counted', async () => {
    calls = [call('a', NOW - 10), call('b', NOW)]
    await drawn()
    await opened()
    await act(async () => later()!.click())
    expect(name()).toBe('Page b')
    await act(async () => later()!.click())
    expect(win()).toBeNull()
    expect(count()!.textContent).toBe('2 need you')
    // Opened again, the one put off first is first
    await opened()
    expect([name(), place()]).toEqual(['Page a', '1 of 2'])
  })

  test('what was put off before is last when the pill is next drawn', async () => {
    localStorage.setItem('it.calls.later', JSON.stringify(['a']))
    await drawn()
    await opened()
    expect([name(), place()]).toEqual(['Page b', '1 of 3'])
  })
})

describe('a call that is its sentence alone', () => {
  const plain = () => [call('s', NOW - 10, { framed: false, sentence: 'The numbers are ready to check.' }), call('a', NOW)]

  test('shows its sentence plainly, with the way to its page, and frames nothing for it', async () => {
    calls = plain()
    await drawn()
    await opened()
    expect(name()).toBe('Page s')
    expect(win()!.querySelector('.cw-plain p')!.textContent).toBe('The numbers are ready to check.')
    expect(win()!.querySelector('.cw-open')!.textContent).toBe('Open the page')
    expect(host.querySelector('.cw-page[data-in]')).toBeNull()
    await arrived(() => shows().length === 1)
    expect(shows()).toEqual(['a'])
  })

  test('is ended by opening its page, which the window leads to and does not do itself', async () => {
    calls = plain()
    await drawn()
    await opened()
    await act(async () => win()!.querySelector<HTMLButtonElement>('.cw-open')!.click())
    expect(went).toEqual(['/p/s'])
    expect(asked.filter((a) => a.fn === 'attention:seen' || a.fn === 'attention:answer')).toEqual([])
  })

  test('has room to be read in, and is put off and stepped past as any call is', async () => {
    calls = plain()
    await drawn()
    await opened()
    expect(Number.parseInt(body().style.height, 10)).toBeGreaterThanOrEqual(120)
    await press('ArrowRight')
    expect(name()).toBe('Page a')
    expect(win()!.querySelector('.cw-plain')).toBeNull()
    await press('ArrowLeft')
    await act(async () => later()!.click())
    expect([name(), place()]).toEqual(['Page a', '1 of 2'])
  })
})

describe('the keys, and where they are', () => {
  test('go into the window as it opens, and back to the count when Escape closes it, with every call still counted', async () => {
    await drawn()
    await act(async () => count()!.focus())
    await opened()
    expect(document.activeElement).toBe(win())
    const pressed = await press('Escape')
    // The key was taken: a search that has words keeps them
    expect(pressed.defaultPrevented).toBe(true)
    expect(win()).toBeNull()
    expect(pill().dataset.shape).toBe('rest')
    expect(count()!.textContent).toBe('3 need you')
    expect(document.activeElement).toBe(count())
  })

  test('a letter typed on the count, where Escape leaves them, opens the composer with that letter, as it does on the pill’s words', async () => {
    await drawn()
    await opened()
    await press('Escape')
    expect(document.activeElement).toBe(count())
    const typed = await press('h')
    expect(typed.defaultPrevented).toBe(true)
    await after(0)
    expect(pill().dataset.shape).toBe('composer')
    expect(host.querySelector<HTMLTextAreaElement>('.cp-words')!.value).toBe('h')
  })

  test('Escape closes it from wherever under the bar the keys are, but not from a field, which keeps the key', async () => {
    await drawn()
    await opened()
    const field = document.body.appendChild(document.createElement('input'))
    field.focus()
    expect((await press('Escape')).defaultPrevented).toBe(false)
    expect(win()).not.toBeNull()
    field.remove()
    await act(async () => (document.activeElement as HTMLElement | null)?.blur())
    await press('Escape', document.body)
    expect(win()).toBeNull()
  })

  test('a menu that is open closes first', async () => {
    await drawn()
    await opened()
    const menu = document.body.appendChild(document.createElement('div'))
    menu.setAttribute('role', 'menu')
    await press('Escape')
    expect(win()).not.toBeNull()
    menu.remove()
    await press('Escape')
    expect(win()).toBeNull()
  })

  test('stay on the arrow that was pressed, also where it now leads nowhere', async () => {
    calls = [call('a', NOW - 10), call('b', NOW)]
    await drawn()
    await opened()
    const next = arrows()[1]!
    next.focus()
    await act(async () => next.click())
    expect(place()).toBe('2 of 2')
    expect(document.activeElement).toBe(arrows()[1])
    expect(arrows()[1]!.disabled).toBe(false)
  })

  test('a screen reader hears how many need the person and which call is in view, and that an answer was sent', async () => {
    await drawn()
    await opened()
    const status = () => win()!.querySelector('[role="status"]')!.textContent
    expect(win()!.getAttribute('aria-label')).toBe('Needs you')
    expect(status()).toBe('3 need you. 1 of 3: Page a. The sentence of a.')
    await press('ArrowRight')
    expect(status()).toBe('3 need you. 2 of 3: Page b. The sentence of b.')
    const port = await tall('b', 200)
    await send(port, answer())
    expect(status()).toBe('Sent')
  })
})

describe('how the window moves', () => {
  afterEach(() => {
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>
    delete proto.animate
    delete proto.getAnimations
    vi.restoreAllMocks()
  })
  test('the pill grows into the window, grows again as its tallest call is known, and shrinks back into itself', async () => {
    const grown: string[] = []
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>
    proto.animate = function (this: Element, frames: Keyframe[]) {
      if (this.classList.contains('pl') && frames[0]?.height) grown.push(`${frames[0].width} ${frames[0].height} to ${frames[1]!.width} ${frames[1]!.height}`)
      return { id: '', cancel() {} }
    }
    proto.getAnimations = () => []
    // The pill is as tall as what it holds: at rest its row, and as the window its head and its body
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('pl')) return new DOMRect(0, 0, 0, 0)
      const body = this.querySelector<HTMLElement>('.cw-body')
      return this.dataset.shape === 'window' ? new DOMRect(0, 0, 760, 46 + Number.parseFloat(body?.style.height ?? '0')) : new DOMRect(0, 0, 700, 58)
    })
    await drawn()
    await opened()
    await tall('a', 300)
    await press('Escape')
    expect(grown).toEqual([
      `700px 58px to 760px ${46 + CALL_FRAME.minHeight}px`,
      `760px ${46 + CALL_FRAME.minHeight}px to 760px 346px`,
      '760px 346px to 700px 58px',
    ])
  })
})

describe('the composer and the window', () => {
  test('are never both open: opening the composer closes the window, and the window opens over a draft that is kept', async () => {
    const { openPill } = await import('./pill')
    await drawn()
    await opened()
    await act(async () => openPill({ typed: 'h' }))
    expect(win()).toBeNull()
    expect(pill().dataset.shape).toBe('composer')
    expect(document.querySelector('.pl-veil')).not.toBeNull()
    const words = host.querySelector<HTMLTextAreaElement>('.cp-words')!
    expect(words.value).toBe('h')
    // Escape closes the composer and keeps the draft, and the count is there again beside it
    await press('Escape', words)
    expect(pill().dataset.shape).toBe('rest')
    expect(host.querySelector('.pl-words')!.getAttribute('aria-label')).toBe('Draft: h')
    await opened()
    expect(host.querySelector('.cp')).toBeNull()
    expect(document.querySelector('.pl-veil')).toBeNull()
    await press('Escape')
    expect(host.querySelector('.pl-words')!.getAttribute('aria-label')).toBe('Draft: h')
    expect(count()!.textContent).toBe('3 need you')
  })
})

describe('the bar of an opened page', () => {
  async function bar(mine: (c: OpenCall) => boolean) {
    const { OthersNeed } = await import('./calls')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(OthersNeed, { mine })))
    return host.querySelector<HTMLButtonElement>('.need-others')
  }

  test('says how many pages need the person on a page that has no call, and leads to the one that has waited longest', async () => {
    const said = await bar((c) => c.page?.slug === 'here')
    expect(said!.getAttribute('aria-label')).toBe('3 need you')
    expect(said!.textContent).toBe('3need you')
    await act(async () => said!.click())
    expect(went).toEqual(['/p/a'])
  })

  test('says how many more do on a page that has a call itself, and does not count its own', async () => {
    calls = [call('here', NOW - 5000), call('w', NOW, { workspace: 'wkey0000' })]
    const said = await bar((c) => c.page?.slug === 'here')
    expect(said!.getAttribute('aria-label')).toBe('1 more needs you')
    // The number by itself is what a phone shows beside the dot
    expect(said!.querySelector('b')!.textContent).toBe('1')
    await act(async () => said!.click())
    expect(went).toEqual(['/w/wkey0000'])
  })

  test('in a workspace’s view, counts the call of a page its conversation made and it does not show, which names no workspace, and leads to that page itself', async () => {
    calls = [call('face', NOW, { workspace: 'wkey0000' }), call('older', NOW - 5000)]
    const said = await bar((c) => c.workspace === 'wkey0000')
    expect(said!.getAttribute('aria-label')).toBe('1 more needs you')
    await act(async () => said!.click())
    expect(went).toEqual(['/p/older'])
  })

  test('is left out where the backend fails to say which calls are open, and the page beside it stays', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    calls = new Proxy([], {
      get: () => {
        throw new Error('Server Error')
      },
    })
    try {
      const { OthersNeed } = await import('./calls')
      host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      await act(async () => root.render(createElement('main', null, 'The page', createElement(OthersNeed, { mine: () => false }))))
      expect(host.querySelector('main')!.textContent).toBe('The page')
    } finally {
      calls = THREE()
      quiet.mockRestore()
    }
  })

  test('says nothing where no other page needs the person, and nothing on a screen, which is told of no calls', async () => {
    calls = [call('here', NOW)]
    expect(await bar((c) => c.page?.slug === 'here')).toBeNull()
    act(() => root.unmount())
    host.remove()
    calls = THREE()
    role = 'screen'
    queried.length = 0
    expect(await bar(() => false)).toBeNull()
    expect(queried.filter((q) => q.name === 'attention:open').every((q) => q.args === 'skip')).toBe(true)
  })
})
