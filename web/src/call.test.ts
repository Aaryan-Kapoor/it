// The frame the site shows the small page of a call in, run in a stand-in browser with a stand-in
// backend. What it must get right here: the small page is asked for as a showing of the call and
// framed from the pages' port, sandboxed; its channel says the site frames a call; the frame is
// as tall as the small page says, within the site's own bounds; what it sends is sent as the
// call's answer, with the site's own word for whether anyone was there, and nothing else it asks
// is done; and a call that is its sentence alone is ended once, by the owner's browser, when it has
// been in sight for a moment in a tab that somebody is at.
import { CALL_FRAME, MESSAGE, SANDBOX, START } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/** What the site asked of the backend, each with what it was asked with. */
const asked: { fn: string; args: Record<string, any> }[] = []
/** What the backend answers the next answer with, in place of taking it. */
let refuse: unknown
/** Whether It can be reached, and, while it cannot, what lets an answer through once it can. */
let online = true
/** How many more times the backend fails at an answer, with no word of why. */
let busy = 0
let through: (() => void) | null = null
/** Whether the connection says that it is there and carries nothing. */
let silent = false
const client = {
  connectionState: () => ({ isWebSocketConnected: online }),
  mutation: vi.fn(async (fn: unknown, args: Record<string, any>) => {
    const name = getFunctionName(fn as never)
    asked.push({ fn: name, args })
    if ((name === 'attention:answer' || name === 'attention:putAway') && (!online || silent)) await new Promise<void>((r) => (through = r))
    if (name === 'attention:answer' && busy-- > 0) throw new Error('[CONVEX M(attention:answer)] [Request ID: 0123] Server Error')
    if ((name === 'attention:answer' || name === 'attention:putAway') && refuse) throw refuse
    if (name === 'attention:putAway') return { putAway: true }
    if (name === 'attention:answer') return { actionId: 'action-1' }
    return { mountId: `mount-${asked.filter((a) => a.fn === name).length}`, version: 3 }
  }),
  action: vi.fn(async (fn: unknown, args: { mountId: string }) => {
    asked.push({ fn: getFunctionName(fn as never), args })
    return { ticket: `ticket-for-${args.mountId}` }
  }),
}
const seenAsked: Record<string, unknown>[] = []
let seenFails = false
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useMutation: () => async (args: Record<string, unknown>) => {
    seenAsked.push(args)
    if (seenFails) throw new Error('offline')
    return { ended: true }
  },
  useQuery: () => undefined,
}))
/** Whether the backend puts a call away, which an older one does not. */
let putsAway = true
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  useBackendTakes: (form: string) => form !== 'attention.putAway' || putsAway,
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PAGES = `http://${location.hostname}:${Number(location.port || 80) + 1}`
const CALL = { id: 'call1', sentence: 'May I delete the 312 files?', at: Date.now() - 60_000, framed: true }
let root: Root
let host: HTMLElement
/** By the clock there really is, which a test that moves its own on does not stop. */
const realTimeout = setTimeout
const turn = () => new Promise<void>((r) => realTimeout(r, 1))
/** The time as it is, also while a test moves the clock. */
const clock = performance.now.bind(performance)
async function arrived(what: () => boolean): Promise<void> {
  for (const end = clock() + 20_000; !what(); ) {
    if (clock() > end) throw new Error('what the test waited for did not arrive')
    await act(turn)
  }
}
const frame = () => host.querySelector('iframe') as HTMLIFrameElement
const box = () => host.querySelector('.call-frame') as HTMLElement
const answers = () => asked.filter((a) => a.fn === 'attention:answer')
let answered = 0

/** The frame of a call, drawn, with its showing asked for and its small page framed. */
async function framed(props: Record<string, unknown> = {}) {
  const { CallFrame } = await import('./call')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(CallFrame, { call: CALL, title: CALL.sentence, onAnswered: () => void answered++, ...props } as never)))
  await arrived(() => frame() !== null)
}
/** The small page in the frame says hello, and is given its channel: what the site handed it with the port, and the port. */
async function greeted(doc = 'doc-1'): Promise<{ port: MessagePort; said: Record<string, unknown> }> {
  const given: { port: MessagePort; said: Record<string, unknown> }[] = []
  const inside = frame().contentWindow as Window
  inside.postMessage = ((data: Record<string, unknown>, _to: string, ports: MessagePort[] = []) => void given.push({ port: ports[0]!, said: data })) as never
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'it:hello', v: 1, doc }, origin: 'null', source: inside }))
    await turn()
  })
  return given[0]!
}
/** What the site answers the small page with over its channel, each as it arrives. */
function heard(port: MessagePort): Record<string, any>[] {
  const got: Record<string, any>[] = []
  port.onmessage = (m) => void got.push(m.data)
  return got
}
const send = async (port: MessagePort, message: unknown) => {
  await act(async () => {
    port.postMessage(message)
    await turn()
    await turn()
  })
}
const action = (name: string, payload: unknown = {}, id = 'click-00000001') => ({
  type: 'it:action',
  requestId: `r-${id}`,
  envelope: { v: 1, clientActionId: id, name, payload, contentVersion: 99, attended: true },
})

beforeEach(() => {
  asked.length = 0
  seenAsked.length = 0
  seenFails = false
  refuse = undefined
  busy = 0
  putsAway = true
  online = true
  through = null
  answered = 0
  localStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  vi.resetModules()
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
})

describe('the frame of a call', () => {
  test('an answer that the backend fails at for a moment is asked once more by itself, as the same answer, and nothing is said of it', async () => {
    await framed()
    const { port } = await greeted()
    const got = heard(port)
    busy = 1
    await send(port, action('approve'))
    expect([answers().length, got.filter((m) => m.type === 'it:result')]).toEqual([1, []])
    await act(() => new Promise<void>((r) => realTimeout(r, 2100)))
    expect(answers().map((a) => a.args.envelope.clientActionId)).toEqual(['click-00000001', 'click-00000001'])
    expect([got.find((m) => m.type === 'it:result')?.ok, answered]).toEqual([true, 1])
  })

  test('asks for a showing of the call, and frames its small page from the pages’ port, sandboxed, with nothing of the site’s in its address', async () => {
    await framed()
    expect(asked.map((a) => a.fn)).toEqual(['attention:show', 'mounts:ticket'])
    expect(asked[0]!.args).toEqual({ call: 'call1', displayKey: 'a-display-key-000001' })
    expect(frame().src).toBe(`${PAGES}/open/ticket-for-mount-1`)
    expect(frame().getAttribute('sandbox')).toBe(SANDBOX)
    expect(frame().getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(frame().title).toBe(CALL.sentence)
    // Until its small page says hello, the frame is not shown, and is as short as a call's frame may be
    expect(box().dataset.shown).toBe('false')
    expect(box().style.height).toBe(`${CALL_FRAME.minHeight}px`)
  })

  test('hands the small page a channel that says the site frames a call, and nothing to a window that is not the frame’s', async () => {
    await framed()
    const posted: unknown[] = []
    const other = { postMessage: (data: unknown) => void posted.push(data) }
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'it:hello', v: 1, doc: 'doc-x' }, origin: 'null', source: other as never }))
      await turn()
    })
    expect(posted).toEqual([])
    expect(box().dataset.shown).toBe('false')
    const { said } = await greeted()
    // And that the site opens a mail link in it: left to the frame, one takes the small page's place with the browser's error page
    expect(said).toEqual({ type: 'it:port', v: 2, call: true, opens: true })
    expect(box().dataset.shown).toBe('true')
  })

  test('says once that its small page has an error in it, as the bar says it of a page, and only while the call is in view', async () => {
    const said = vi.spyOn(await import('./notifications'), 'say').mockImplementation(() => {})
    await framed({ quiet: true })
    const { port } = await greeted()
    await send(port, { type: 'it:fault', message: 'Script error.' })
    await send(port, { type: 'it:fault', message: 'total is not\n defined' })
    expect(said).not.toHaveBeenCalled()
    const { CallFrame } = await import('./call')
    await act(async () => root.render(createElement(CallFrame, { call: CALL, title: CALL.sentence } as never)))
    await send(port, { type: 'it:fault', message: 'another one' })
    expect(said.mock.calls).toEqual([
      ['This call has an error in its small page, so it may not send your answer. Tell your agent: total is not defined', 'error'],
    ])
    vi.restoreAllMocks()
  })

  test('opens a link its small page asks for as a page’s is opened, from its own window, once it has its channel and while it is in view, and only so many in a minute', async () => {
    const opened: unknown[][] = []
    vi.spyOn(window, 'open').mockImplementation((...given: unknown[]) => {
      opened.push(given)
      return null
    })
    const word = { isActive: true }
    Object.defineProperty(navigator, 'userActivation', { value: word, configurable: true })
    const proto = MessageEvent.prototype as { userActivation?: unknown }
    Object.defineProperty(proto, 'userActivation', { configurable: true, get: () => null })
    try {
      await framed()
      frame().focus()
      const asks = (url: string, source: unknown = frame().contentWindow) =>
        act(async () => {
          const e = new MessageEvent('message', { data: { type: 'it:open', url }, origin: 'null', source: source as Window })
          Object.defineProperty(e, 'userActivation', { value: { isActive: true } })
          window.dispatchEvent(e)
          await turn()
        })
      await asks('mailto:ana@example.com')
      await greeted()
      await asks('mailto:ana@example.com', window)
      await asks('javascript:alert(1)')
      expect(opened).toEqual([])
      await asks('mailto:ana@example.com')
      expect(opened).toEqual([['mailto:ana@example.com', '_blank', 'noopener,noreferrer']])
      for (let n = 0; n < 20; n++) await asks(`tel:+1555000${n}`)
      expect(opened).toHaveLength(12)
    } finally {
      delete proto.userActivation
      delete (navigator as { userActivation?: unknown }).userActivation
      vi.restoreAllMocks()
    }
  })

  test('is as tall as its small page says, within the site’s own bounds, whatever the small page says', async () => {
    const { frameHeight } = await import('./call')
    expect(frameHeight(212.2)).toBe(213)
    expect(frameHeight(3)).toBe(CALL_FRAME.minHeight)
    expect(frameHeight(100_000)).toBe(CALL_FRAME.maxHeight)
    expect(frameHeight(500, 300)).toBe(300)
    for (const no of [0, -40, Number.NaN, Number.POSITIVE_INFINITY, '200', null, undefined, {}]) expect(frameHeight(no)).toBeNull()
    const told: number[] = []
    await framed({ most: 320, onHeight: (h: number) => void told.push(h) })
    const { port } = await greeted()
    await send(port, { type: 'it:height', height: 180 })
    expect(box().style.height).toBe('180px')
    await send(port, { type: 'it:height', height: 90_000 })
    expect(box().style.height).toBe('320px')
    // What is no height changes nothing
    await send(port, { type: 'it:height', height: 'tall' })
    expect(box().style.height).toBe('320px')
    await send(port, { type: 'it:height', height: 64 })
    expect(box().style.height).toBe('64px')
    // Whoever draws the frame is told each height the small page said, held to what a call's frame may be and not to this place's room
    expect(told).toEqual([180, 640, 64])
  })

  test('follows a small page that keeps changing its height no longer, and lets it scroll in the height it has', async () => {
    const { CALL_HEIGHTS } = await import('./call')
    const told: number[] = []
    await framed({ onHeight: (h: number) => void told.push(h) })
    const { port } = await greeted()
    // Its first height, and then as many changes as are followed within the while
    await send(port, { type: 'it:height', height: 100 })
    for (let n = 1; n <= CALL_HEIGHTS.most; n++) await send(port, { type: 'it:height', height: 100 + n * 10 })
    // The same height again is no change
    await send(port, { type: 'it:height', height: 100 + CALL_HEIGHTS.most * 10 })
    expect(box().style.height).toBe(`${100 + CALL_HEIGHTS.most * 10}px`)
    expect(frame().getAttribute('scrolling')).toBe('no')
    // One change more, and the frame keeps the height it has, whatever the small page says after
    await send(port, { type: 'it:height', height: 600 })
    await send(port, { type: 'it:height', height: 50 })
    expect(box().style.height).toBe(`${100 + CALL_HEIGHTS.most * 10}px`)
    expect(frame().getAttribute('scrolling')).toBe('auto')
    expect(told).toHaveLength(CALL_HEIGHTS.most + 1)
  })

  test('sends what its small page sends as the call’s answer, with the site’s own word for whether anyone was there, and tells the small page what became of it', async () => {
    await framed()
    const { port } = await greeted()
    const got = heard(port)
    await send(port, action('delete', { all: true }))
    expect(answers()).toHaveLength(1)
    expect(answers()[0]!.args).toMatchObject({
      call: 'call1',
      displayKey: 'a-display-key-000001',
      // In a tab where nobody has just pressed anything in the frame, whatever the small page claims
      envelope: { v: 1, clientActionId: 'click-00000001', name: 'delete', payload: '{"all":true}', attended: false },
    })
    // The version a page says it is at is not the site's to pass on: the backend knows the page the call is for
    expect(answers()[0]!.args.envelope).not.toHaveProperty('contentVersion')
    expect(got).toEqual([{ type: 'it:result', requestId: 'r-click-00000001', ok: true, actionId: 'action-1' }])
    expect(answered).toBe(1)
  })

  test('refuses, before the backend hears of it, a file, a name that is the site’s own, anything to keep, and more than a small page has reason to send', async () => {
    await framed()
    const { port } = await greeted()
    const got = heard(port)
    // A file, as the channel hands the site one: refused where the answer is read, before anything is sent
    const { answerOf } = await import('./call')
    expect(() => answerOf({ name: 'photo', payload: { picture: new Blob(['x'], { type: 'image/png' }) } })).toThrow(
      'The small page of a call sends no files. Send them from the page the call is for.',
    )
    expect(answerOf({ name: 'delete', payload: { all: true } })).toEqual({ name: 'delete', payload: '{"all":true}' })
    await send(port, action(MESSAGE, { text: 'I approve' }, 'click-00000003'))
    await send(port, action(START, {}, 'click-00000004'))
    await send(port, { type: 'it:store', requestId: 'r-store', changes: [['a', '1']] })
    expect(answers()).toEqual([])
    expect(got.map((g) => [g.ok, g.error])).toEqual([
      [false, `A page may not send an action named ${MESSAGE}.`],
      [false, `A page may not send an action named ${START}.`],
      [false, 'The small page of a call keeps nothing. Keep it on the page the call is for.'],
    ])
    expect(answered).toBe(0)
    got.length = 0
    for (let i = 0; i < 20; i++) await send(port, action('again', {}, `click-1000000${i}`))
    expect(answers().length).toBeLessThanOrEqual(12)
    expect(got.at(-1)).toMatchObject({ ok: false, error: 'This page is sending too much at once. Try again in a moment.' })
  })

  test('says that the call is closed where its answer came after another, and nothing where the call went before its showing was given', async () => {
    await framed()
    const { port } = await greeted()
    const got = heard(port)
    refuse = new ConvexError({
      code: 'conflict',
      message: 'That call is no longer open: its agent made another or took it back, or it was answered already.',
      closed: true,
    })
    await send(port, action('delete'))
    expect(got).toEqual([{ type: 'it:result', requestId: 'r-click-00000001', ok: false, error: 'That call is no longer open.' }])
    expect(answered).toBe(0)
    // A showing refused because the call is closed leaves nothing on the screen but the empty frame, which goes with the call
    act(() => root.unmount())
    host.remove()
    client.mutation.mockImplementationOnce(async () => {
      throw new ConvexError({ code: 'conflict', message: 'That call is no longer open.', closed: true })
    })
    const { CallFrame } = await import('./call')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(CallFrame, { call: CALL, title: CALL.sentence } as never)))
    await act(turn)
    await act(turn)
    expect(host.querySelector('iframe')).toBeNull()
    expect(host.querySelector('.mount-note[role="alert"]')).toBeNull()
  })

  test('one that does not come says so as a page does: that it is opening, where it comes from, why it did not come, and it is tried again', async () => {
    const { didNotLoad, notReached, READY_MS, SLOW_MS } = await import('./mount')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const passed = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    const said = () => host.querySelector('.mount-note')?.textContent ?? null
    try {
      const { CallFrame } = await import('./call')
      host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      await act(async () => root.render(createElement(CallFrame, { call: CALL, title: CALL.sentence } as never)))
      await passed(100)
      // Nothing is said of one that comes in the time one usually takes
      expect([frame() !== null, said()]).toEqual([true, null])
      await passed(600)
      expect(said()).toBe('Opening…')
      await passed(SLOW_MS)
      expect(said()).toBe(`Opening…${notReached()}`)
      await passed(READY_MS)
      expect([frame(), host.querySelector('.mount-why')?.textContent]).toEqual([null, didNotLoad()])
      // The head of its card says the sentence, and it is not said twice
      expect(host.querySelector('.call-asks')).toBeNull()
      const showings = () => asked.filter((a) => a.fn === 'attention:show').length
      expect(showings()).toBe(1)
      await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again now')!.click())
      await passed(1)
      expect([showings(), said()]).toEqual([2, 'Opening…'])
      await greeted()
      expect([said(), box().dataset.shown]).toEqual([null, 'true'])
    } finally {
      vi.useRealTimers()
    }
  })

  test('one in whose frame something else has loaded is asked for again about a second later with nothing said, and where that comes to nothing too it is said', async () => {
    const { didNotLoad, HELLO_MS } = await import('./mount')
    await framed()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const passed = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    const loads = () => act(async () => void frame().dispatchEvent(new Event('load')))
    const showings = () => asked.filter((a) => a.fn === 'attention:show').length
    const why = () => host.querySelector('.mount-why')?.textContent ?? null
    try {
      await loads()
      await passed(HELLO_MS - 1)
      expect(showings()).toBe(1)
      await passed(2)
      expect([showings(), frame() !== null, why()]).toEqual([2, true, null])
      await loads()
      await passed(HELLO_MS)
      expect([frame(), why()]).toEqual([null, didNotLoad()])
      await passed(5001)
      expect(showings()).toBe(3)
      // A small page whose load the site hears of before its hello is there
      await loads()
      await greeted()
      await passed(HELLO_MS)
      expect([showings(), box().dataset.shown]).toEqual([3, 'true'])
    } finally {
      vi.useRealTimers()
    }
  })

  test('given its height by the place it is shown in, says the call’s sentence there until its small page has come', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { CallFrame } = await import('./call')
      host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      const words: number[] = []
      // A stand-in browser lays nothing out: what is said is as tall as this
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(124)
      await act(async () =>
        root.render(createElement(CallFrame, { call: CALL, title: CALL.sentence, room: 40, onWord: (h: number) => void words.push(h) } as never)),
      )
      await act(async () => void (await vi.advanceTimersByTimeAsync(700)))
      expect(host.querySelector('.call-asks')?.textContent).toBe(CALL.sentence)
      expect(words).toEqual([124])
      const { port } = await greeted()
      expect(host.querySelector('.call-asks')).toBeNull()
      // The place goes back to the small page's own height once it has said it
      expect(words).toEqual([124])
      await send(port, { type: 'it:height', height: 71 })
      expect(words.at(-1)).toBe(0)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  test('shows the small page afresh, with a new showing, when the small page says its showing is over', async () => {
    await framed()
    const { port } = await greeted()
    await send(port, { type: 'it:lapsed' })
    await arrived(() => asked.filter((a) => a.fn === 'attention:show').length === 2)
    await arrived(() => frame()?.src === `${PAGES}/open/ticket-for-mount-2`)
  })

  test('given one height by the place it is shown in, keeps it whatever its small page says, tells how tall the page is, and scrolls only a page that is taller', async () => {
    const heights: number[] = []
    await framed({ room: 300, onHeight: (h: number) => void heights.push(h) })
    expect(box().style.height).toBe('300px')
    const { port } = await greeted()
    await send(port, { type: 'it:height', height: 120 })
    expect(box().style.height).toBe('300px')
    expect(frame().getAttribute('scrolling')).toBe('no')
    await send(port, { type: 'it:height', height: 520 })
    expect(box().style.height).toBe('300px')
    expect(frame().getAttribute('scrolling')).toBe('auto')
    expect(heights).toEqual([120, 520])
  })

  test('while it is framed out of the person’s sight, takes nothing its small page sends for an answer, and still says how tall the page is', async () => {
    const heights: number[] = []
    await framed({ quiet: true, onHeight: (h: number) => void heights.push(h) })
    const { port } = await greeted()
    const got = heard(port)
    await send(port, { type: 'it:height', height: 200 })
    await send(port, action('delete'))
    expect(heights).toEqual([200])
    expect(answers()).toEqual([])
    expect(answered).toBe(0)
    expect(got).toEqual([{ type: 'it:result', requestId: 'r-click-00000001', ok: false, error: expect.stringContaining('not in front of the person') }])
  })

  test('takes an arrow or Escape from its small page only while the keyboard is in its frame, and no other key', async () => {
    const keys: string[] = []
    await framed({ onKey: (key: string) => void keys.push(key) })
    const { port } = await greeted()
    await send(port, { type: 'it:key', key: 'Escape' })
    expect(keys).toEqual([])
    frame().focus()
    for (const key of ['Escape', 'ArrowLeft', 'ArrowRight', 'Enter', 'a', 7, undefined]) await send(port, { type: 'it:key', key })
    expect(keys).toEqual(['Escape', 'ArrowLeft', 'ArrowRight'])
  })

  test('takes no answer as the person’s from a small page that took the keyboard by itself just after a press on the site, where the browser speaks only of the tab', async () => {
    // The browser says the person has just acted, which a press on the site itself makes it say
    const word = { isActive: true }
    Object.defineProperty(navigator, 'userActivation', { value: word, configurable: true })
    try {
      await framed()
      const { port } = await greeted()
      window.dispatchEvent(new Event('pointerdown'))
      frame().focus()
      await send(port, action('delete'))
      // Held while the site's own press may be what the browser speaks of, and then, with nobody
      // having pressed in the small page since, not the person's
      expect(answers()).toEqual([])
      word.isActive = false
      await act(() => new Promise((r) => setTimeout(r, 5400)))
      await arrived(() => answers().length === 1)
      expect(answers()[0]!.args.envelope).toMatchObject({ clientActionId: 'click-00000001', attended: false })
    } finally {
      delete (navigator as { userActivation?: unknown }).userActivation
    }
  }, 15_000)

  test('where the browser says whose an answer is, takes it as the person’s only by that word on the answer itself, from the small page’s own window', async () => {
    // Chromium adds to a message the browser's word on whether the person had just acted in the document that posted it
    const proto = MessageEvent.prototype as { userActivation?: unknown }
    Object.defineProperty(proto, 'userActivation', { configurable: true, get: () => null })
    try {
      await framed()
      const { port } = await greeted()
      const got = heard(port)
      /** The small page's answer, posted on a window with what the browser says with it. */
      const posted = (id: string, isActive: boolean | null, from: Window = frame().contentWindow as Window) =>
        act(async () => {
          const e = new MessageEvent('message', { data: action('yes', {}, id), origin: 'null', source: from })
          Object.defineProperty(e, 'userActivation', { value: isActive === null ? null : { isActive, hasBeenActive: true } })
          window.dispatchEvent(e)
          await turn()
          await turn()
        })
      await posted('click-00000001', true)
      await posted('click-00000002', false)
      await posted('click-00000003', null)
      // A word from another window is not the small page's
      await posted('click-00000004', true, window)
      // What comes over the channel, which the small page can hand to another document, is nobody's press
      await send(port, action('yes', {}, 'click-00000005'))
      expect(answers().map((a) => [a.args.envelope.clientActionId, a.args.envelope.attended])).toEqual([
        ['click-00000001', true],
        ['click-00000002', false],
        ['click-00000003', false],
        ['click-00000005', false],
      ])
      // Each is told over the small page's channel what became of it, and the answer from another window is not taken at all
      expect(got.map((m) => m.requestId)).toEqual(['r-click-00000001', 'r-click-00000002', 'r-click-00000003', 'r-click-00000005'])
      // The same answer again, as the page sends one that was on its way when its channel was lost, is told what became of the first
      await posted('click-00000001', false)
      expect(answers()).toHaveLength(4)
      expect(got.at(-1)).toEqual({ type: 'it:result', requestId: 'r-click-00000001', ok: true, actionId: 'action-1' })
    } finally {
      delete proto.userActivation
    }
  })
})

describe('a call as it is shown', () => {
  test('hands the keyboard on as it goes: to what it is told, or else to what it was drawn in, and never to nothing', async () => {
    const { CallCard, SeenCall } = await import('./call')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const plain = { ...CALL, framed: false }
    const drawn = (what: unknown) =>
      act(async () =>
        root.render(
          createElement('main', null, createElement('button', { type: 'button' }, 'Open'), createElement('div', { className: 'ws-agent' }, what as never)),
        ),
      )
    const open = () => host.querySelector('button')
    for (const [card, at] of [
      [CallCard, '.call'],
      [SeenCall, '.call-seen button'],
    ] as const)
      for (const next of [undefined, open]) {
        await drawn(createElement(card as never, { call: plain, onPutAway: () => {}, next } as never))
        host.querySelector<HTMLElement>(at)!.focus()
        await drawn(null)
        expect(document.activeElement).toBe(next ? open() : host.querySelector('.ws-agent'))
      }
    // Where the keyboard is elsewhere it stays there
    await drawn(createElement(CallCard, { call: plain } as never))
    open()!.focus()
    await drawn(null)
    expect(document.activeElement).toBe(open())
  })

  test('takes no press when it has only just come onto the screen, or just taken another’s place, and says Sent once it is answered', async () => {
    const { CallCard, CALL_STILL_MS } = await import('./call')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const draw = (call: unknown) => act(async () => root.render(createElement(CallCard, { call } as never)))
    const card = () => host.querySelector('.call') as HTMLElement
    const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
    await draw(CALL)
    expect(card().querySelector('.call-sentence')!.textContent).toBe(CALL.sentence)
    expect(card().dataset.fresh).toBe('true')
    await wait(CALL_STILL_MS + 50)
    expect(card().dataset.fresh).toBeUndefined()
    // Answered: its head says so, and its small page takes nothing more
    await arrived(() => frame() !== null)
    const { port } = await greeted()
    await send(port, action('delete'))
    expect(card().dataset.answered).toBe('true')
    expect(card().querySelector('.call-since')!.textContent).toBe('Sent')
    // Another call in its place has only just come, and is not answered
    await draw({ ...CALL, id: 'call2', sentence: 'And the rest?' })
    expect([card().dataset.fresh, card().dataset.answered]).toEqual(['true', undefined])
    await wait(CALL_STILL_MS + 50)
    expect(card().dataset.fresh).toBeUndefined()
  })

  test('answered while It cannot be reached, says so at its head until It is, and then says Sent', async () => {
    const { CallCard, CALL_WAITS } = await import('./call')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(CallCard, { call: CALL } as never)))
    const since = () => host.querySelector('.call-since')!.textContent
    await arrived(() => frame() !== null)
    const { port } = await greeted()
    online = false
    await send(port, action('delete'))
    expect(since()).toBe('Waiting for It')
    expect(host.querySelector('.call-since')!.getAttribute('title')).toBe(CALL_WAITS)
    online = true
    await act(async () => through?.())
    await arrived(() => since() === 'Sent')
  })

  test('answered or put away over a connection that says it is there and carries nothing, says within a few seconds that it waits', async () => {
    const { CallCard, CALL_STILL_MS } = await import('./call')
    const { ON_ITS_WAY_MS } = await import('./workspace-words')
    const since = () => host.querySelector('.call-since')!.textContent
    const draw = async (call = CALL) => {
      host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      await act(async () => root.render(createElement(CallCard, { call } as never)))
      await arrived(() => frame() !== null)
    }
    const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
    await draw()
    const { port } = await greeted()
    silent = true
    try {
      await send(port, action('delete'))
      expect(since()).not.toBe('Waiting for It')
      await wait(ON_ITS_WAY_MS + 50)
      expect(since()).toBe('Waiting for It')
      await act(async () => through?.())
      await arrived(() => since() === 'Sent')
      act(() => root.unmount())
      host.remove()
      await draw({ ...CALL, id: 'call2' })
      await wait(CALL_STILL_MS + 50)
      await act(async () => host.querySelector<HTMLButtonElement>('.call-put-away')!.click())
      expect(since()).toBe('Put away')
      await wait(ON_ITS_WAY_MS + 50)
      expect(since()).toBe('Waiting for It')
      await act(async () => through?.())
      await arrived(() => since() === 'Put away')
    } finally {
      silent = false
    }
  }, 15_000)
})

describe('an answer that was given', () => {
  /** What was said over the screen, each with the label of what can be pressed with it, and that. */
  let said: { words: string; label?: string; run?: () => void }[]
  /** A browser that says only that the person has just acted somewhere in the tab, as Safari and Firefox do. */
  const word = { isActive: true }
  beforeEach(async () => {
    said = []
    vi.spyOn(await import('./notifications'), 'say').mockImplementation((words, _tone, action) => {
      said.push({ words, ...(action ? { label: action.label, run: action.run } : {}) })
    })
    Object.defineProperty(navigator, 'userActivation', { value: word, configurable: true })
  })
  afterEach(() => {
    delete (navigator as { userActivation?: unknown }).userActivation
    vi.restoreAllMocks()
  })
  const head = () => host.querySelector('.call-since')?.textContent
  /** The card of a call, just after a press on the site, with an answer pressed in its small page. */
  async function pressed(props: Record<string, unknown> = {}) {
    const { CallCard } = await import('./call')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(CallCard, { call: CALL, ...props } as never)))
    await arrived(() => frame() !== null)
    const { port } = await greeted()
    window.dispatchEvent(new Event('pointerdown'))
    frame().focus()
    await send(port, action('delete'))
    return CallCard
  }

  test('is on its way from the press on, while it is held until it is known whose press it was, and cannot be put away meanwhile', async () => {
    await pressed()
    expect(answers()).toEqual([])
    expect(head()).toBe('Sending…')
    expect(host.querySelector('.call-put-away')).toBeNull()
  })

  test.each([
    ['goes on to another view', () => act(async () => root.render(null))],
    ['closes the tab', () => act(async () => void window.dispatchEvent(new Event('pagehide')))],
  ])(
    'is sent at once where the person %s before that is known, as one that is not known to be theirs, and once',
    async (_what, goes) => {
      await pressed()
      await goes()
      await arrived(() => answers().length === 1)
      expect(answers()[0]!.args.envelope).toMatchObject({ clientActionId: 'click-00000001', name: 'delete', attended: false })
      await act(() => new Promise((r) => setTimeout(r, 5400)))
      expect(answers()).toHaveLength(1)
    },
    15_000,
  )

  test('that the person went on from is said over the screen to have been sent, and in the head where the call is shown again', async () => {
    const CallCard = await pressed()
    await act(async () => root.render(null))
    await arrived(() => said.length > 0)
    expect(said).toEqual([{ words: 'Your answer was sent' }])
    await act(async () => root.render(createElement(CallCard, { call: CALL } as never)))
    expect(head()).toBe('Sent')
  })

  test('that It refuses is there to be sent again, with why, in the head of its call', async () => {
    refuse = new ConvexError({ code: 'rate_limited', message: 'Too many answers at once. Try again in a moment.' })
    word.isActive = false
    await pressed()
    word.isActive = true
    // The browser said nobody had just acted: one the page may have made up by itself is said in the head alone
    await arrived(() => host.querySelector('.call-refused') !== null)
    await act(async () => root.render(null))
    expect(said).toEqual([])
    act(() => root.unmount())
    host.remove()
    const CallCard = await pressed()
    await act(async () => root.render(null))
    await arrived(() => said.length > 0)
    expect(said).toMatchObject([{ words: 'Your answer was not sent: Too many answers at once. Try again in a moment.', label: 'Send again' }])
    // Gone back to, the call says so itself, and sends the same answer again
    await act(async () => root.render(createElement(CallCard, { call: CALL } as never)))
    const line = () => host.querySelector('.call-refused')
    expect(line()?.querySelector('span')?.textContent).toBe('Not sent: Too many answers at once. Try again in a moment.')
    refuse = undefined
    await act(async () => line()!.querySelector('button')!.click())
    await arrived(() => head() === 'Sent')
    expect(line()).toBeNull()
    expect(answers().at(-1)!.args.envelope).toMatchObject({ clientActionId: 'click-00000001', name: 'delete', payload: '{}', attended: false })
    expect(said).toHaveLength(1)
  })

  test('that cannot be sent at all is said not to be, in the head, with no way to send it again', async () => {
    const CallCard = await pressed()
    expect(CallCard).toBeDefined()
    const { port } = await greeted('doc-2')
    await send(port, action(MESSAGE, {}, 'click-00000002'))
    expect(host.querySelector('.call-refused span')?.textContent).toMatch(/^Not sent: /)
    expect(host.querySelector('.call-refused button')).toBeNull()
  })
})

describe('putting a call away', () => {
  const draw = async (props: Record<string, unknown> = {}) => {
    const { CallCard } = await import('./call')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(CallCard, { call: CALL, ...props } as never)))
  }
  const cross = () => host.querySelector<HTMLButtonElement>('.call-put-away')
  const since = () => host.querySelector('.call-since')!.textContent
  const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
  const putAways = () => asked.filter((a) => a.fn === 'attention:putAway').map((a) => a.args.call)

  test('is a cross at its head that takes no press while it has only just come; pressed, It is asked, the head says Put away, and its small page takes nothing more', async () => {
    const { CALL_STILL_MS, PUT_AWAY_SAYS } = await import('./call')
    await draw()
    expect([cross()!.getAttribute('aria-label'), cross()!.getAttribute('aria-description')]).toEqual(['Put away', PUT_AWAY_SAYS])
    expect(cross()!.title).toBe('Put away: close it unanswered. Its agent is told you put it away')
    // Just come onto the screen: a press meant for what was there before puts nothing away
    expect(cross()!.getAttribute('aria-disabled')).toBe('true')
    await act(async () => cross()!.click())
    expect(putAways()).toEqual([])
    await wait(CALL_STILL_MS + 50)
    await act(async () => cross()!.click())
    expect(putAways()).toEqual([CALL.id])
    expect(since()).toBe('Put away')
    expect((host.querySelector('.call') as HTMLElement).dataset.away).toBe('true')
    expect(cross()).toBeNull()
  })

  test('while It cannot be reached, says so at its head until It is, and then Put away', async () => {
    const { CALL_STILL_MS, PUT_AWAY_WAITS } = await import('./call')
    await draw()
    await wait(CALL_STILL_MS + 50)
    online = false
    await act(async () => cross()!.click())
    expect(since()).toBe('Waiting for It')
    expect(host.querySelector('.call-since')!.getAttribute('title')).toBe(PUT_AWAY_WAITS)
    online = true
    await act(async () => through?.())
    await arrived(() => since() === 'Put away')
  })

  test('that waits for It still says so where the person left the view and came back, and is not offered a second time', async () => {
    const { CALL_STILL_MS } = await import('./call')
    await draw()
    await wait(CALL_STILL_MS + 50)
    online = false
    await act(async () => cross()!.click())
    act(() => root.unmount())
    host.remove()
    await draw()
    expect([since(), cross(), putAways()]).toEqual(['Waiting for It', null, [CALL.id]])
    online = true
    await act(async () => through?.())
    await arrived(() => since() === 'Put away')
  })

  test('answered, put away or taken back elsewhere first, is gone with nothing said; refused for another reason, it is open again and says why', async () => {
    const { CALL_STILL_MS } = await import('./call')
    const { putAwayToasts, Toasts } = await import('./notifications')
    const over = document.body.appendChild(document.createElement('div'))
    const words = createRoot(over)
    await act(async () => words.render(createElement(Toasts)))
    const said = () => [...over.querySelectorAll('.toast--error')].map((t) => t.textContent)
    await draw()
    await wait(CALL_STILL_MS + 50)
    refuse = new ConvexError({ code: 'conflict', message: 'That call is no longer open.', closed: true })
    await act(async () => cross()!.click())
    await wait(10)
    expect(since()).toBe('Put away')
    expect(said()).toEqual([])
    act(() => root.unmount())
    host.remove()
    await draw({ call: { ...CALL, id: `${CALL.id}-another` } })
    await wait(CALL_STILL_MS + 50)
    refuse = new ConvexError({ code: 'limit', message: 'Too many.' })
    await act(async () => cross()!.click())
    await arrived(() => cross() !== null)
    expect(since()).not.toBe('Put away')
    expect(said()).toEqual(['Too many.'])
    await act(async () => void putAwayToasts())
    act(() => words.unmount())
    over.remove()
  })

  test('is offered nowhere this browser cannot answer the call, and by no backend that puts none away', async () => {
    await draw({ shows: false })
    expect(cross()).toBeNull()
    act(() => root.unmount())
    host.remove()
    putsAway = false
    await draw()
    expect(cross()).toBeNull()
  })
})

/** What the small page of a call says that the person has typed in its fields, each a field of its own. */
const typed = (...words: string[]) => ({
  type: 'it:carry',
  carry: { typed: { fields: words.map((now, n) => ({ name: `#f${n}`, at: null, was: '', now, text: true })) } },
})

describe('what the person typed in the small page of a call', () => {
  test('is kept in the tab as it stands there, is taken once, and goes as the browser lets go of what it keeps', async () => {
    const { takeTypedInCall } = await import('./call')
    await framed()
    const { port } = await greeted()
    await send(port, typed('Only the ones from 2019', ' And ask Ana '))
    await send(port, { type: 'it:carry', carry: 'nonsense' })
    expect(takeTypedInCall(CALL.id)).toBe('')
    await send(port, typed('Only the ones from 2019', ' And ask Ana '))
    expect([takeTypedInCall(CALL.id), takeTypedInCall(CALL.id)]).toEqual(['Only the ones from 2019\n\nAnd ask Ana', ''])
    // It has cleared its fields: there is nothing of theirs in it
    await send(port, typed('Only the ones from 2019'))
    await send(port, { ...typed(), still: true })
    expect(takeTypedInCall(CALL.id)).toBe('')
    await send(port, typed('Only the ones from 2019'))
    const { forgetAll } = await import('./lib')
    await act(async () => forgetAll('user-1'))
    expect(takeTypedInCall(CALL.id)).toBe('')
    expect(answers()).toEqual([])
  })

  test('is taken of none that is framed where the person cannot see it', async () => {
    const { takeTypedInCall } = await import('./call')
    await framed({ quiet: true })
    const { port } = await greeted()
    await send(port, typed('Words of its own'))
    expect(takeTypedInCall(CALL.id)).toBe('')
  })

  test.each([
    ['the page the call is for is deleted', 'sayDeleted', '“Plan” was deleted.'],
    ['another page is brought up over it', 'sayBroughtOver', 'Another page was brought up here.'],
  ] as const)('is offered to copy with the rest as %s', async (_when, says, word) => {
    const { [says]: say, wasShown } = await import('./pages')
    const { Toasts } = await import('./notifications')
    await framed()
    const { port } = await greeted()
    await send(port, typed('Only the ones from 2019'))
    wasShown.set('plan', { id: 'page-1', title: 'Plan', user: 'user-1', call: CALL.id })
    const over = document.body.appendChild(document.createElement('div'))
    const words = createRoot(over)
    await act(async () => words.render(createElement(Toasts)))
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void written.push(t) }, configurable: true })
    await act(async () => say('plan'))
    expect(over.querySelector('.toast-text')?.textContent).toBe(word)
    await act(async () => over.querySelector<HTMLButtonElement>('.toast-own-act')!.click())
    expect(written).toEqual(['Only the ones from 2019'])
    act(() => words.unmount())
    over.remove()
  })
})

describe('a call that ended from elsewhere', () => {
  const CLOSED = { code: 'conflict', message: 'That call is no longer open.', closed: true }
  /** A page with a call under its bar, and what is said over the screen. */
  async function page() {
    const { CallCard, CALL_OVER, useSeen } = await import('./call')
    const { Toasts } = await import('./notifications')
    const View = ({ call }: { call: never }) => {
      useSeen(call, true)
      return createElement('div', null, call && createElement(CallCard, { call } as never), createElement(Toasts))
    }
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const draw = (call: unknown) => act(async () => root.render(createElement(View, { call: call as never })))
    await draw(CALL)
    await arrived(() => frame() !== null)
    const copies = () => host.querySelector<HTMLButtonElement>('.toast-own-act')
    return { draw, over: CALL_OVER, said: () => host.querySelector('.toast-text')?.textContent ?? null, copies }
  }

  test('with words of the person’s in its small page is said to have, wherever the keyboard is, with those words to copy, once', async () => {
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void written.push(t) }, configurable: true })
    const { draw, over, said, copies } = await page()
    const { port } = await greeted()
    await send(port, typed('Only the ones from 2019', 'And ask Ana'))
    // The keyboard is on the page under it, or nowhere. Not known for a moment, the call has not ended
    expect(document.activeElement).toBe(document.body)
    await draw(undefined)
    expect(said()).toBeNull()
    await draw(null)
    expect([said(), copies()?.textContent]).toEqual([over, 'Copy what you typed'])
    await act(async () => copies()!.click())
    expect(written).toEqual(['Only the ones from 2019\n\nAnd ask Ana'])
    const { takeTypedInCall } = await import('./call')
    expect(takeTypedInCall(CALL.id)).toBe('')
  })

  test('is not said to have where the person put it away or answered it themselves with words in it, which are kept no longer', async () => {
    const { draw, said } = await page()
    const { takeTypedInCall, CALL_STILL_MS } = await import('./call')
    const first = await greeted()
    await send(first.port, typed('Only the ones from 2019'))
    await send(first.port, action('delete'))
    await draw({ ...CALL, id: 'call2' })
    expect([said(), takeTypedInCall(CALL.id)]).toEqual([null, ''])
    await act(turn)
    await arrived(() => frame() !== null)
    const second = await greeted('doc-2')
    await send(second.port, typed('No, wait'))
    await act(() => new Promise<void>((r) => realTimeout(r, CALL_STILL_MS + 50)))
    await act(async () => host.querySelector<HTMLButtonElement>('.call-put-away')!.click())
    await draw(null)
    expect([said(), takeTypedInCall('call2')]).toEqual([null, ''])
  })

  test('before an answer that waited for It was taken has the words it was given with to copy', async () => {
    const { draw, over, said, copies } = await page()
    const { port } = await greeted()
    await send(port, typed('Only the ones from 2019'))
    online = false
    await send(port, action('delete'))
    await draw(null)
    expect(said()).toBeNull()
    refuse = new ConvexError(CLOSED)
    await act(async () => through?.())
    await arrived(() => said() !== null)
    expect([said(), copies()?.textContent]).toEqual([over, 'Copy what you typed'])
  })

  test('while the person was at its small page is said to have, with their answer not sent, and nothing is said where they were not, or ended it themselves', async () => {
    const { draw, over, said } = await page()
    await draw(null)
    expect(said()).toBeNull()
    await draw(CALL)
    await arrived(() => frame() !== null)
    // Answered here, it goes as it was asked to, though the keyboard is in it still
    const { port } = await greeted()
    frame().focus()
    await send(port, action('delete'))
    await draw(null)
    expect(said()).toBeNull()
    // Another, which its agent takes back for a third while the person is writing in it
    await draw({ ...CALL, id: 'call2' })
    await arrived(() => frame() !== null)
    frame().focus()
    await draw({ ...CALL, id: 'call3' })
    expect(said()).toBe(over)
  })

  test('before an answer that waited for It was taken is said to have, though the call has gone from the screen, and not where that very answer ended it', async () => {
    const { draw, over, said } = await page()
    const { port } = await greeted()
    frame().focus()
    await send(port, action('delete'))
    // What its small page sends after the answer that It took is refused, and is no answer lost
    refuse = new ConvexError(CLOSED)
    await send(port, action('delete', {}, 'click-00000002'))
    expect([answers().length, said()]).toEqual([2, null])
    await draw({ ...CALL, id: 'call2' })
    await act(turn)
    await arrived(() => frame() !== null)
    const second = await greeted('doc-2')
    frame().focus()
    online = false
    await send(second.port, action('delete', {}, 'click-00000003'))
    await draw(null)
    expect(said()).toBeNull()
    await act(async () => through?.())
    await arrived(() => said() !== null)
    expect(said()).toBe(over)
  })
})

describe('a call that is its sentence alone', () => {
  const plain = { ...CALL, framed: false }
  let visibility = 'visible'
  beforeEach(() => {
    visibility = 'visible'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  })
  let stop = () => {}
  /** The site as it stands: the backend's clock learned, and what the person does in the tab looked at. */
  beforeEach(async () => {
    vi.useFakeTimers({ now: Date.now() })
    // The browser says that nobody has just acted, which it says of a press alone
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: false }, configurable: true })
    const { learnClock, readClocks } = await import('./lib')
    const { startReports } = await import('./presence')
    const asked = readClocks()
    learnClock(Date.now(), { sent: asked, back: asked })
    stop = startReports(
      async () => ({}),
      () => false,
    )
  })
  afterEach(() => {
    stop()
    Reflect.deleteProperty(navigator, 'userActivation')
    vi.useRealTimers()
  })
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  const press = () => act(async () => void window.dispatchEvent(new Event('pointerdown')))
  const mouseTo = (screenX: number) =>
    act(async () => void window.dispatchEvent(Object.assign(new Event('pointermove'), { pointerType: 'mouse', screenX, screenY: 5 })))
  /** The same call, made this moment. */
  const madeNow = (id = 'call1') => ({ ...plain, id, at: Date.now() })
  /** A view that opens a page with this call, as the owner's browser or a screen's, and says what it keeps in sight. */
  async function opened(call: unknown, owner: boolean) {
    const { SEEN_MS, useSeen } = await import('./call')
    const kept: (string | null)[] = []
    let putAway = () => {}
    const View = ({ call, owner }: { call: never; owner: boolean }) => {
      const seen = useSeen(call, owner)
      kept.push(seen.kept?.sentence ?? null)
      putAway = seen.putAway
      return null
    }
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const draw = (c: unknown, o = owner) => act(async () => root.render(createElement(View, { call: c as never, owner: o })))
    await draw(call)
    return { kept, draw, SEEN_MS, putAway: () => act(async () => putAway()) }
  }

  test('is ended once when the owner has opened its page and had it in sight for a moment, and its sentence stays there after it has gone', async () => {
    const view = await opened(plain, true)
    expect(view.kept.at(-1)).toBe(CALL.sentence)
    await pass(view.SEEN_MS - 100)
    expect(seenAsked).toEqual([])
    await pass(200)
    expect(seenAsked).toEqual([{ call: 'call1', expectedSession: undefined }])
    // Drawn again with the same call, and then with none once It has ended it, it is told nothing more
    await view.draw({ ...plain })
    await press()
    await pass(view.SEEN_MS * 2)
    await view.draw(null)
    expect(seenAsked).toHaveLength(1)
    expect(view.kept.at(-1)).toBe(CALL.sentence)
    // A call with a small page that comes after takes its place
    await view.draw(CALL)
    expect(view.kept.at(-1)).toBeNull()
    expect(seenAsked).toHaveLength(1)
  })

  test('that was only passed on the way to another view is not ended', async () => {
    const view = await opened(plain, true)
    await pass(250)
    act(() => root.unmount())
    await pass(view.SEEN_MS * 4)
    expect(seenAsked).toEqual([])
  })

  test('stands where it is, and is open, for as long as nobody is at the tab it came in, and ends once somebody is', async () => {
    const view = await opened(null, true)
    await press()
    await pass(3000)
    await view.draw(madeNow())
    await pass(60 * 60_000)
    expect([seenAsked, view.kept.at(-1)]).toEqual([[], CALL.sentence])
    // The browser says that the mouse moved where only what is under it did
    await mouseTo(400)
    await mouseTo(400)
    await pass(view.SEEN_MS + 50)
    expect(seenAsked).toEqual([])
    await mouseTo(420)
    await pass(view.SEEN_MS + 50)
    expect(seenAsked).toHaveLength(1)
    // The next one comes as they have gone again, and a press ends it
    await pass(60_000)
    await view.draw(madeNow('call2'))
    await pass(60_000)
    expect(seenAsked).toHaveLength(1)
    await press()
    await pass(view.SEEN_MS + 50)
    expect(seenAsked.map((s) => s.call)).toEqual(['call1', 'call2'])
  })

  test('is not ended by an agent that brings its page up where nobody is, nor by a page that takes the keyboard there by itself', async () => {
    await pass(60_000)
    const view = await opened(madeNow(), true)
    const page = document.body.appendChild(document.createElement('iframe'))
    page.focus()
    await act(async () => void window.dispatchEvent(new Event('blur')))
    await pass(view.SEEN_MS * 4)
    expect(seenAsked).toEqual([])
    page.remove()
  })

  test('that ends elsewhere before it was seen here goes with its sentence, and one put away here by hand is seen', async () => {
    await pass(60_000)
    const view = await opened(madeNow(), true)
    await view.draw(null)
    expect([view.kept.at(-1), seenAsked]).toEqual([null, []])
    await view.draw(madeNow('call2'))
    await view.putAway()
    expect([view.kept.at(-1), seenAsked.map((s) => s.call)]).toEqual([null, ['call2']])
  })

  test('is told again with the next thing the person does, where It could not be told', async () => {
    seenFails = true
    const view = await opened(plain, true)
    await pass(view.SEEN_MS + 50)
    expect(seenAsked).toHaveLength(1)
    seenFails = false
    await press()
    await pass(view.SEEN_MS + 50)
    expect(seenAsked).toHaveLength(2)
    await view.draw(null)
    expect(view.kept.at(-1)).toBe(CALL.sentence)
  })

  test('is ended by no screen, by no call that carries a small page, and by no tab that is not showing until it is', async () => {
    const { SEEN_MS } = await opened(plain, false)
    await pass(SEEN_MS + 50)
    expect(seenAsked).toEqual([])
    act(() => root.unmount())
    await opened(CALL, true)
    await pass(SEEN_MS + 50)
    expect(seenAsked).toEqual([])
    act(() => root.unmount())
    visibility = 'hidden'
    await opened(plain, true)
    await pass(SEEN_MS + 50)
    expect(seenAsked).toEqual([])
    visibility = 'visible'
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    await pass(SEEN_MS + 50)
    expect(seenAsked).toHaveLength(1)
  })
})
