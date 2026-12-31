// The script inside every page, as it is built and served, run in a stand-in for a browser:
// a fresh page for every test. The site that frames the page is stood in for by hand: it
// receives the hello, hands over a port, and answers on it.

import { CHANNEL_VERSION, STORE_EVERY_MS } from '@it/protocol'
import { JSDOM } from 'jsdom'
import { describe, expect, test } from 'vitest'
import { RUNTIME } from '../content/src/runtime.generated'

interface Port {
  sent: any[]
  postMessage: (m: unknown) => void
  onmessage: ((e: { data: unknown }) => void) | null
  close: () => void
}
const APP = 'http://app.test'
/** Where the page is told to ask to keep its showing going. */
const KEEP = '/s/a-token/__it/keep'
/** Has the stand-in go by the name Chromium goes by. It goes by none of its own, as Firefox and Safari do not. */
const inChromium = (w: any) =>
  Object.defineProperty(w.navigator, 'userAgent', {
    value: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
  })

/** Loads the script into a fresh page, with a clock the test moves by hand. `before` is done to the page first, as a browser would have. */
function load(html = '', before: (w: any) => void = () => {}) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    url: 'http://content.test/s/a-token/v/3/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  const w = dom.window as any
  // Nothing scrolls in the stand-in, which has no way to ask an element to
  w.Element.prototype.scrollTo = () => {}
  // A browser names a frame's window after the frame, which the stand-in does not
  for (const frame of w.document.querySelectorAll('iframe[name]')) frame.contentWindow.name = frame.getAttribute('name')
  const hellos: any[] = []
  const fetched: { url: string; init: unknown }[] = []
  const page = { keepStatus: 204, port: null as Port | null }
  let now = 0
  let timers: { at: number; every?: number; fn: () => void }[] = []
  w.setTimeout = (fn: () => void, ms: number) => timers.push({ at: now + ms, fn })
  w.setInterval = (fn: () => void, ms: number) => timers.push({ at: now + ms, every: ms, fn })
  w.__IT__ = { app: APP, id: 'plan', version: 3, keep: KEEP }
  w.parent.postMessage = (m: unknown, origin: string) => origin === APP && hellos.push(m)
  w.fetch = async (url: string, init: unknown) => {
    // Written down as the address a browser would ask at: what it is given, read against what the page says its addresses begin with
    fetched.push({ url: new w.URL(url, w.document.baseURI).href, init })
    return { status: page.keepStatus }
  }
  before(w)
  w.eval(RUNTIME)
  return {
    It: w.It,
    w,
    hellos,
    fetched,
    page,
    /** Moves the clock on, running whatever comes due, and lets promises settle. */
    async advance(ms: number) {
      const until = now + ms
      for (;;) {
        const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        now = due.at
        if (due.every) due.at += due.every
        else timers = timers.filter((t) => t !== due)
        due.fn()
        await new Promise((r) => setImmediate(r))
      }
      now = until
    },
    /**
     * The site answers the hello, as mount.tsx does: from the window that framed the page. A site
     * whose channel says no version (`null`) is one from before it said any. `says` is what the
     * site says it does, as a current one says it: one from before It opened the microphone, the
     * camera or links for a page, as 0.1.38 was, says nothing of any (`{}`).
     */
    answer(
      origin = APP,
      source: unknown = w.parent,
      v: number | null = CHANNEL_VERSION,
      says: Record<string, unknown> = { media: true, sound: true, opens: true },
    ) {
      // A port sends a copy of what it is given, and refuses what cannot be copied: the stand-in does as a real one does
      const port: Port = { sent: [], postMessage: (m) => port.sent.push(structuredClone(m)), onmessage: null, close: () => {} }
      page.port = port
      const data = v === null ? { type: 'it:port' } : { type: 'it:port', v, ...says }
      w.dispatchEvent(Object.assign(new w.Event('message'), { origin, source, data, ports: [port] }))
      return port
    },
    fromSite: (data: unknown) => page.port?.onmessage?.({ data }),
  }
}

describe('the script inside a page', () => {
  test('it says hello to the site that framed it, as one named document, until it is answered', async () => {
    const p = load()
    await p.advance(600)
    expect(p.hellos.length).toBeGreaterThanOrEqual(3)
    expect(new Set(p.hellos.map((h) => h.doc)).size).toBe(1)
    expect(p.hellos[0]).toMatchObject({ type: 'it:hello', v: 1 })
    expect(p.hellos[0].doc.length).toBeGreaterThan(8)
    p.answer()
    const before = p.hellos.length
    await p.advance(2000)
    expect(p.hellos.length).toBe(before)
    // Another page is another document
    expect(load().hellos[0].doc).not.toBe(p.hellos[0].doc)
  })

  test('asked by the site which document is in its frame, it answers with its own name and the value it was asked with, to the site alone, and to nobody else who asks', async () => {
    const p = load()
    await p.advance(10)
    const named = p.hellos[0].doc
    const ask = (origin: string, source: unknown, data: unknown) =>
      p.w.dispatchEvent(Object.assign(new p.w.Event('message'), { origin, source, data, ports: [] }))
    ask(APP, p.w.parent, { type: 'it:who', nonce: 'asked-1' })
    expect(p.hellos.filter((m) => m.type === 'it:here')).toEqual([{ type: 'it:here', nonce: 'asked-1', doc: named, acted: false }])
    // Asked from another window, or by the window above with something other than the site in it, it says nothing
    const elsewhere = new JSDOM('', { url: APP }).window
    ask(APP, elsewhere, { type: 'it:who', nonce: 'asked-2' })
    ask('https://evil.example', p.w.parent, { type: 'it:who', nonce: 'asked-3' })
    expect(p.hellos.filter((m) => m.type === 'it:here').length).toBe(1)
  })

  test('a port is taken only from the window that framed the page, and only while the site is what is in it', async () => {
    const p = load()
    void p.It.action('approve', {})
    // From the window above, with something other than the site in it: a sandboxed page has no origin to give
    for (const origin of ['https://evil.example', 'null', 'http://content.test']) expect([origin, p.answer(origin).sent]).toEqual([origin, []])
    // From the site's origin, in any other window: one the page opened, one it framed, or itself
    const elsewhere = new JSDOM('', { url: APP }).window
    for (const source of [elsewhere, null, {}]) expect(p.answer(APP, source).sent).toEqual([])
    expect(p.answer().sent).toHaveLength(1)
  })

  test('an action resolves when the site says It accepted it, and rejects when it was refused', async () => {
    const p = load()
    // Sent before the port arrives: held, then sent
    const accepted = p.It.action('approve', { plan: 'B' })
    const port = p.answer()
    const sent = port.sent[0]
    expect(sent).toMatchObject({ type: 'it:action', envelope: { v: 1, name: 'approve', payload: { plan: 'B' }, contentVersion: 3 } })
    expect(sent.envelope.clientActionId.length).toBeGreaterThanOrEqual(8)
    p.fromSite({ type: 'it:result', requestId: sent.requestId, ok: true, actionId: 'a1' })
    await expect(accepted).resolves.toEqual({ ok: true, id: 'a1' })
    const refused = p.It.action('approve')
    p.fromSite({ type: 'it:result', requestId: port.sent[1].requestId, ok: false, error: 'Too many requests.' })
    await expect(refused).rejects.toThrow('Too many requests.')
    await expect(p.It.action('')).rejects.toThrow()
  })

  test('something that cannot be sent is refused by itself, and what was asked beside it is still sent', async () => {
    const p = load()
    // Asked before the site has answered, and so held: one that holds a function, which no port can send, between two that can be sent
    const first = p.It.action('first', { n: 1 })
    const bad = p.It.action('bad', { fn() {} })
    const stored = p.It.store.set('draft', 'kept')
    const port = p.answer()
    expect(port.sent.map((m) => m.envelope?.name ?? m.changes?.[0]?.[0])).toEqual(['first', 'draft'])
    await expect(bad).rejects.toThrow(/could not be sent/)
    // The two that were sent are answered as any are
    p.fromSite({ type: 'it:result', requestId: port.sent[0].requestId, ok: true, actionId: 'a1' })
    p.fromSite({ type: 'it:result', requestId: port.sent[1].requestId, ok: true })
    await expect(first).resolves.toEqual({ ok: true, id: 'a1' })
    await expect(stored).resolves.toMatchObject({ ok: true })
    // Asked once the port is there, it is refused in the same way, and the next thing asked goes
    await expect(p.It.action('bad again', { fn() {} })).rejects.toThrow(/could not be sent/)
    void p.It.action('after', {})
    expect(port.sent.map((m) => m.envelope?.name ?? m.changes?.[0]?.[0])).toEqual(['first', 'draft', 'after'])
  })

  describe('a file in what an action carries', () => {
    /** The site's end of the channel, holding what it is given as it is: the file a page sends crosses as the file it is. */
    const raw = (p: ReturnType<typeof load>) => {
      const port: Port = { sent: [], postMessage: (m) => port.sent.push(m), onmessage: null, close: () => {} }
      p.page.port = port
      p.w.dispatchEvent(Object.assign(new p.w.Event('message'), { origin: APP, source: p.w.parent, data: { type: 'it:port' }, ports: [port] }))
      return port
    }
    const settle = () => new Promise((r) => setImmediate(r))

    test('goes to the site as the file it is, wherever the page put it, beside the rest of what the action carries', async () => {
      const p = load()
      const port = raw(p)
      const photo = new p.w.File([new Uint8Array([1, 2, 3])], 'receipt.jpg', { type: 'image/jpeg' })
      const notes = new p.w.Blob(['a,b'], { type: 'text/csv' })
      const sent = p.It.action('receipt', { photo, more: [{ notes }], table: 4 })
      await settle()
      const payload = port.sent[0].envelope.payload
      // A browser that cannot read the picture here sends it as it is, which this stand-in for one is
      expect(payload.table).toBe(4)
      expect(payload.photo).toBe(photo)
      expect(payload.more[0].notes).toBe(notes)
      p.fromSite({ type: 'it:result', requestId: port.sent[0].requestId, ok: true, actionId: 'a1' })
      await expect(sent).resolves.toEqual({ ok: true, id: 'a1' })
    })

    test('is waited for by the actions made after it, which reach the site in the order they were made, and a click with none made while none is waits for nothing', async () => {
      const p = load()
      const port = raw(p)
      // With no file anywhere, sent before the call has even returned, as it always was
      void p.It.action('first', { n: 1 })
      expect(port.sent.map((m) => m.envelope.name)).toEqual(['first'])
      void p.It.action('photo', { photo: new p.w.File([new Uint8Array(10)], 'a.png', { type: 'image/png' }) })
      void p.It.action('after', { n: 2 })
      // The click made after the picture does not overtake it
      expect(port.sent.map((m) => m.envelope.name)).toEqual(['first'])
      await settle()
      expect(port.sent.map((m) => m.envelope.name)).toEqual(['first', 'photo', 'after'])
      // And with nothing being made smaller any more, a click is sent at once again
      void p.It.action('later', {})
      expect(port.sent.map((m) => m.envelope.name)).toEqual(['first', 'photo', 'after', 'later'])
    })

    test('is sent as it is, at once, where the page asks for the original, and a commit takes the same', async () => {
      const p = load()
      const port = raw(p)
      const scan = new p.w.File([new Uint8Array(10)], 'scan.png', { type: 'image/png' })
      void p.It.action('scan', { scan }, { original: true })
      expect(port.sent[0].envelope.payload.scan).toBe(scan)
      p.It.stage('page', scan)
      void p.It.commit('pages', { count: 1 }, { original: true })
      expect(port.sent[1].envelope.payload).toEqual({ page: scan, count: 1 })
    })

    test('sends what it carries as it was when the page sent it, and so does an action that waits behind it, whatever the page changes meanwhile', async () => {
      const p = load()
      const port = raw(p)
      const answer = { choice: 'A', more: ['x'] }
      const counter = { n: 1 }
      void p.It.action('photo', { photo: new p.w.File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' }), answer })
      void p.It.action('count', { counter })
      p.It.stage('pick', answer)
      void p.It.commit('picked')
      // The page goes on, and changes what it sent
      answer.choice = 'B'
      answer.more.push('y')
      counter.n = 2
      await settle()
      expect(port.sent.map((m) => m.envelope.payload.answer ?? m.envelope.payload.counter ?? m.envelope.payload.pick)).toEqual([
        { choice: 'A', more: ['x'] },
        { n: 1 },
        { choice: 'A', more: ['x'] },
      ])
    })

    test('is drawn one at a time, across actions sent at once as within one, so that a phone holds one photo drawn whole at a time', async () => {
      let drawing = 0
      let most = 0
      const p = load('', (w) => {
        // A browser that takes its time drawing a picture, and is watched for how many it draws at once
        w.createImageBitmap = async () => {
          most = Math.max(most, ++drawing)
          await new Promise((r) => setImmediate(r))
          drawing--
          return { width: 100, height: 100, close() {} }
        }
      })
      const port = raw(p)
      const photo = (name: string) => new p.w.File([new Uint8Array(10)], name, { type: 'image/jpeg' })
      void p.It.action('first', { a: photo('a.jpg'), b: photo('b.jpg') })
      void p.It.action('second', { c: photo('c.jpg') })
      for (let i = 0; i < 20; i++) await settle()
      expect(port.sent.map((m) => m.envelope.name)).toEqual(['first', 'second'])
      expect(most).toBe(1)
    })

    test('keeps what the person was looking at as it was when they acted, not when the file was ready', async () => {
      const p = load()
      const port = raw(p)
      p.fromSite({ type: 'it:state', state: { a: 1 }, revision: 7 })
      void p.It.action('photo', { photo: new p.w.File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' }) })
      p.fromSite({ type: 'it:state', state: { a: 2 }, revision: 8 })
      await settle()
      expect(port.sent[0].envelope.baseStateRevision).toBe(7)
    })
  })

  test('whether the agent is at work, and where the things done on the page have got to, is heard as the site says it, by the id each action was answered with', async () => {
    const p = load()
    p.answer()
    const settle = () => new Promise((r) => setTimeout(r, 5))
    const heard: unknown[] = []
    const off = p.It.onProgress((said: unknown) => heard.push(said))
    // The site has said nothing yet: nothing is heard
    p.fromSite({ type: 'it:state', state: {}, revision: 1 })
    await settle()
    expect(heard).toEqual([])
    // A page nothing was done on hears that its agent is at work all the same
    p.fromSite({ type: 'it:progress', working: true, actions: [] })
    expect(heard).toEqual([{ working: true, actions: [] }])
    p.fromSite({
      type: 'it:progress',
      working: true,
      actions: [
        { id: 'a1', handed: true, turn: 'running' },
        { id: 'a0', handed: false, turn: null },
      ],
    })
    expect(heard[1]).toEqual({
      working: true,
      actions: [
        { id: 'a1', handed: true, turn: 'running' },
        { id: 'a0', handed: false, turn: null },
      ],
    })
    // Whatever is not shaped as it is to be is left out or said as not known, so that a page need check nothing
    p.fromSite({ type: 'it:progress', working: 'yes', actions: [{ id: 'a2', handed: 'yes', turn: 'thinking', more: 1 }, { handed: true }, null, 'a3'] })
    await settle()
    expect(heard[2]).toEqual({ working: false, actions: [{ id: 'a2', handed: false, turn: null }] })
    p.fromSite({ type: 'it:progress', working: true, actions: 'all of them' })
    await settle()
    expect(heard).toHaveLength(3)
    // One that begins to listen later is told what was said last, and one that throws keeps nobody else from hearing
    const late: unknown[] = []
    p.It.onProgress(() => {
      throw new Error('a page’s own fault')
    })
    p.It.onProgress((said: unknown) => late.push(said))
    await settle()
    expect(late).toEqual([heard[2]])
    off()
    p.fromSite({ type: 'it:progress', working: false, actions: [{ id: 'a4', handed: true, turn: 'ended' }] })
    await settle()
    expect(heard).toHaveLength(3)
    expect(late[1]).toEqual({ working: false, actions: [{ id: 'a4', handed: true, turn: 'ended' }] })
    // Whether the conversation has not loaded It's add-on is heard where the site says it, and only as true or false
    p.fromSite({ type: 'it:progress', working: false, actions: [], notLoaded: true })
    await settle()
    expect(late[2]).toEqual({ working: false, actions: [], notLoaded: true })
    p.fromSite({ type: 'it:progress', working: false, actions: [], notLoaded: false })
    await settle()
    expect(late[3]).toEqual({ working: false, actions: [], notLoaded: false })
    p.fromSite({ type: 'it:progress', working: false, actions: [], notLoaded: 'yes' })
    await settle()
    expect(late[4]).toEqual({ working: false, actions: [] })
  })

  test('a commit sends what was staged, and clears only that: choices made while it was on its way stay', async () => {
    const p = load()
    const port = p.answer()
    p.It.stage('region', 'eu')
    p.It.stage('size', 'large')
    const done = p.It.commit('configure', { note: 'x' })
    expect(port.sent[0].envelope).toMatchObject({ name: 'configure', payload: { region: 'eu', size: 'large', note: 'x' } })
    // While the answer is on its way the person changes one choice and adds another
    p.It.stage('region', 'us')
    p.It.stage('extra', true)
    p.fromSite({ type: 'it:result', requestId: port.sent[0].requestId, ok: true })
    await done
    expect(p.It.staged()).toEqual({ region: 'us', extra: true })
    // The same holds for an object changed in place and staged again while a commit is on its way
    const choice = { answer: 'A' }
    p.It.clearStaged()
    p.It.stage('choice', choice)
    const second = p.It.commit('answer')
    choice.answer = 'B'
    p.It.stage('choice', choice)
    p.fromSite({ type: 'it:result', requestId: port.sent[1].requestId, ok: true })
    await second
    expect(p.It.staged()).toEqual({ choice: { answer: 'B' } })
    p.It.clearStaged()
    p.It.stage('region', 'us')
    p.It.stage('extra', true)
    // A refused commit clears nothing
    const again = p.It.commit('configure')
    p.fromSite({ type: 'it:result', requestId: port.sent[2].requestId, ok: false, error: 'no' })
    await expect(again).rejects.toThrow()
    expect(p.It.staged()).toEqual({ region: 'us', extra: true })
  })

  test('state from the site fills bound elements, shows and hides, and reaches listeners', async () => {
    const p = load(
      '<b id="s" data-it-bind="status"></b><i id="d" data-it-show="done"></i><u id="n" data-it-show="!done"></u><input id="i" data-it-bind="steps.count">',
    )
    p.answer()
    const heard: unknown[] = []
    p.It.onState((s: unknown) => heard.push(s))
    p.fromSite({ type: 'it:state', state: { status: 'Deploying', done: true, steps: { count: 3 } }, revision: 4 })
    const el = (id: string) => p.w.document.getElementById(id)
    expect(el('s').textContent).toBe('Deploying')
    expect(el('i').value).toBe('3')
    expect(el('d').style.display).toBe('')
    expect(el('n').style.display).toBe('none')
    expect(heard).toEqual([{ status: 'Deploying', done: true, steps: { count: 3 } }])
    expect(p.It.revision).toBe(4)
  })

  test('a listener given after the state has arrived is called with it, an empty state that nothing has changed yet included', async () => {
    const p = load()
    p.answer()
    const heard: unknown[] = []
    // Before anything has arrived there is nothing to call it with
    p.It.onState((s: unknown) => heard.push(['early', s]))
    await new Promise((r) => setTimeout(r, 5))
    expect(heard).toEqual([])
    // A page made with no state is sent an empty one, at revision zero, and that is its state having arrived
    p.fromSite({ type: 'it:state', state: {}, revision: 0 })
    expect(heard).toEqual([['early', {}]])
    // A script that loads later, or one that waits for something first, gives its listener only now
    p.It.onState((s: unknown) => heard.push(['late', s]))
    await new Promise((r) => setTimeout(r, 5))
    expect(heard).toEqual([
      ['early', {}],
      ['late', {}],
    ])
    expect(p.It.revision).toBe(0)
  })

  test('a bound element shows a value no longer once it has been taken out of the state, and what the page wrote in one itself stays until a value comes', async () => {
    const p = load(
      '<b id="s" data-it-bind="status">as the page wrote it</b><input id="i" data-it-bind="answer"><input id="c" type="checkbox" data-it-bind="agreed"><img id="p" data-it-bind="picture"><progress id="g" max="10" data-it-bind="done"></progress><em id="w" data-it-bind="never">placeholder</em>',
    )
    p.answer()
    const el = (id: string) => p.w.document.getElementById(id)
    // Before any value, the page's own words stand
    p.fromSite({ type: 'it:state', state: {}, revision: 1 })
    expect([el('s').textContent, el('w').textContent]).toEqual(['as the page wrote it', 'placeholder'])
    p.fromSite({
      type: 'it:state',
      state: { status: 'Working', answer: 'old answer', agreed: true, picture: 'https://example.com/a.png', done: 7 },
      revision: 2,
    })
    expect([el('s').textContent, el('i').value, el('c').checked, el('p').getAttribute('src'), el('g').value]).toEqual([
      'Working',
      'old answer',
      true,
      'https://example.com/a.png',
      7,
    ])
    // The agent takes them out, as `it patch` does with null and `it set --replace` by leaving them out
    p.fromSite({ type: 'it:state', state: {}, revision: 3 })
    expect([el('s').textContent, el('i').value, el('c').checked, el('p').getAttribute('src'), el('g').value]).toEqual(['', '', false, null, 0])
    // And what was never given a value is as the page wrote it still
    expect(el('w').textContent).toBe('placeholder')
  })

  test('a bound dropdown keeps its options, and an unedited text box and dropdown follow changes to their values', async () => {
    const p = load(
      '<select id="r" data-it-bind="region"><option value="">Choose</option><option value="us">United States</option><option value="eu">Europe</option></select><textarea id="t" data-it-bind="reply">as the page wrote it</textarea>',
    )
    p.answer()
    const el = (id: string) => p.w.document.getElementById(id)
    const shown = () => [el('r').options.length, el('r').value, el('t').value]
    p.fromSite({ type: 'it:state', state: { region: 'eu', reply: 'first answer' }, revision: 1 })
    expect(shown()).toEqual([3, 'eu', 'first answer'])
    p.fromSite({ type: 'it:state', state: { region: 'us', reply: 'second answer' }, revision: 2 })
    expect(shown()).toEqual([3, 'us', 'second answer'])
    // Taken out of the state, an unedited field is cleared.
    p.fromSite({ type: 'it:state', state: {}, revision: 3 })
    expect(shown()).toEqual([3, '', ''])
  })

  describe.each([
    ['text area', '<textarea data-it-bind="reply"></textarea>'],
    ['text input', '<input data-it-bind="reply">'],
    ['dropdown', '<select data-it-bind="reply"><option value=""></option><option>first</option><option>edited</option><option>second</option></select>'],
  ])('a bound %s', (_name, markup) => {
    test.each([false, true])('follows later state after a matching snapshot confirms an edit made before first state: %s', (early) => {
      const p = load(markup)
      p.answer()
      const field = p.w.document.querySelector('[data-it-bind]')
      if (!early) p.fromSite({ type: 'it:state', state: { reply: 'first' }, revision: 1 })
      field.value = 'edited'
      field.dispatchEvent(new p.w.Event('input', { bubbles: true }))
      p.fromSite({ type: 'it:state', state: { reply: 'edited' }, revision: 2 })
      expect(field.value).toBe('edited')
      p.fromSite({ type: 'it:state', state: { reply: 'second' }, revision: 3 })
      expect(field.value).toBe('second')
      p.fromSite({ type: 'it:state', state: {}, revision: 4 })
      expect(field.value).toBe('')
    })

    test('keeps an unsent edit when another key changes, its own key changes, or its value is removed', () => {
      const p = load(markup)
      p.answer()
      const field = p.w.document.querySelector('[data-it-bind]')
      const send = (state: unknown) => p.fromSite({ type: 'it:state', state, revision: 1 })
      send({ reply: 'first', status: 'Ready' })
      expect(field.value).toBe('first')
      field.value = 'edited'
      field.dispatchEvent(new p.w.Event('input', { bubbles: true }))
      send({ reply: 'first', status: 'Working' })
      expect(field.value).toBe('edited')
      send({ reply: 'first', status: 'Working', _page: { draft: 'stored' } })
      expect(field.value).toBe('edited')
      send({ reply: 'second' })
      expect(field.value).toBe('edited')
      send({})
      expect(field.value).toBe('edited')
      // Returning to what the binding wrote lets a later change fill the field again.
      field.value = 'first'
      send({ reply: 'second' })
      expect(field.value).toBe('second')
      send({})
      expect(field.value).toBe('')
    })

    test('keeps an edit made before the first state arrives', () => {
      const p = load(markup)
      p.answer()
      const field = p.w.document.querySelector('[data-it-bind]')
      field.value = 'edited'
      field.dispatchEvent(new p.w.Event('change', { bubbles: true }))
      p.fromSite({ type: 'it:state', state: { reply: 'first' }, revision: 1 })
      expect(field.value).toBe('edited')
      p.fromSite({ type: 'it:state', state: { reply: 'second' }, revision: 2 })
      expect(field.value).toBe('edited')
    })
  })

  test('what the page stores for itself is read back by its exact name', async () => {
    const p = load()
    const port = p.answer()
    p.fromSite({ type: 'it:state', state: { _page: { draft: 'hello', 'a.b': 'dotted' }, a: { b: 'not this' } }, revision: 1 })
    expect(p.It.store.get('draft')).toBe('hello')
    expect(p.It.store.get('a.b')).toBe('dotted')
    expect(p.It.store.get('missing')).toBeUndefined()
    void p.It.store.set('draft', { text: 'new' })
    await settled()
    expect(port.sent[0]).toMatchObject({ type: 'it:store', changes: [['draft', '{"text":"new"}']] })
    // A name that reaches into what every object has is neither read nor sent
    expect(p.It.store.get('constructor')).toBeUndefined()
    expect(p.It.store.get('__proto__')).toBeUndefined()
    for (const bad of ['__proto__', 'constructor', 'prototype', 'a.b', '', 'x'.repeat(65)]) await expect(p.It.store.set(bad, 1)).rejects.toThrow(/store key/)
    expect(port.sent.length).toBe(1)
  })

  test('a page cannot replace It with something of its own', async () => {
    const p = load()
    p.w.eval('try { window.It = { action: () => "fake" } } catch {}')
    expect(typeof p.w.It.commit).toBe('function')
  })

  test('a page that sits still keeps its showing by asking, hidden or not, and tells the site once when it is over', async () => {
    const p = load()
    const port = p.answer()
    Object.defineProperty(p.w.document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await p.advance(180_000)
    // At the address it was told, which holds its showing's token, and with nothing of the browser's sent along
    expect(p.fetched).toEqual([{ url: `http://content.test${KEEP}`, init: { cache: 'no-store' } }])
    expect(port.sent).toEqual([])
    p.page.keepStatus = 401
    await p.advance(180_000)
    await p.advance(180_000)
    expect(port.sent).toEqual([{ type: 'it:lapsed' }])
  })

  test('a page whose computer slept for longer than its showing lasts finds that out as it is looked at again, or the network is back, and not minutes later', async () => {
    for (const wakes of [(w: Window) => w.document.dispatchEvent(new Event('visibilitychange')), (w: Window) => w.dispatchEvent(new Event('online'))]) {
      const p = load()
      const port = p.answer()
      p.page.keepStatus = 401
      wakes(p.w as never)
      await p.advance(100)
      expect(port.sent).toEqual([{ type: 'it:lapsed' }])
    }
  })

  test('a page that names another site as where its addresses begin still asks at its own, where its showing is', async () => {
    // The address it asks at holds the showing's token, which is for the service that showed the page and for nobody else
    const p = load('<base href="https://elsewhere.invalid/assets/">')
    expect(p.w.document.baseURI).toBe('https://elsewhere.invalid/assets/')
    p.w.document.dispatchEvent(new p.w.Event('visibilitychange'))
    p.w.dispatchEvent(new p.w.Event('online'))
    await p.advance(180_000)
    expect(p.fetched.map((f) => f.url)).toEqual(Array(3).fill(`http://content.test${KEEP}`))
  })

  test('a link has its auditing attribute removed, whether it is already there, added later, or changed later', async () => {
    const p = load('<a ping="https://elsewhere.invalid/ping" href="#end">go</a><map><area ping="https://elsewhere.invalid/ping" href="#end"></map>')
    const doc = p.w.document
    expect(doc.querySelectorAll('[ping]').length).toBe(0)
    doc.body.insertAdjacentHTML('beforeend', '<div><a ping="https://elsewhere.invalid/ping" href="#end">later</a></div>')
    await new Promise((r) => setTimeout(r, 5))
    expect(doc.querySelectorAll('[ping]').length).toBe(0)
    for (const link of doc.querySelectorAll('a, area')) link.setAttribute('ping', 'https://elsewhere.invalid/ping')
    await new Promise((r) => setTimeout(r, 5))
    expect(doc.querySelectorAll('[ping]').length).toBe(0)
    expect([...doc.querySelectorAll('a, area')].map((link: any) => link.getAttribute('href'))).toEqual(['#end', '#end', '#end'])
  })

  test('what a page says of telling other sites its address is put back to telling nothing, when it is said and again before a window is opened', async () => {
    // What the page had said at the moment its script opened a window
    const saidWhenOpened: unknown[] = []
    const p = load('', (w) => {
      w.open = (url: string) => {
        saidWhenOpened.push([url, w.document.querySelector('meta[name="Referrer"]')?.getAttribute('content')])
        return null
      }
    })
    const doc = p.w.document
    const settled = () => new Promise((r) => setTimeout(r, 5))
    // As the page's markup is read, which is after this script has run
    doc.head.insertAdjacentHTML('beforeend', '<meta name="Referrer" content="unsafe-url"><meta name="viewport" content="width=device-width">')
    doc.body.insertAdjacentHTML(
      'beforeend',
      '<p><a id="a" referrerpolicy="unsafe-url" href="https://elsewhere.invalid/">out</a></p><img id="i" referrerpolicy="origin"><a id="b">plain</a>',
    )
    await settled()
    const said = () => [
      doc.querySelector('meta[name="Referrer"]').getAttribute('content'),
      doc.getElementById('a').getAttribute('referrerpolicy'),
      doc.getElementById('i').getAttribute('referrerpolicy'),
    ]
    expect(said()).toEqual(['no-referrer', 'no-referrer', 'no-referrer'])
    // Nothing else of the page's is touched
    expect([doc.querySelector('meta[name="viewport"]').getAttribute('content'), doc.getElementById('b').hasAttribute('referrerpolicy')]).toEqual([
      'width=device-width',
      false,
    ])
    // Said again later by the page's script, on what is already there
    doc.querySelector('meta[name="Referrer"]').setAttribute('content', 'no-referrer-when-downgrade')
    doc.getElementById('a').setAttribute('referrerpolicy', 'unsafe-url')
    doc.getElementById('b').setAttribute('referrerpolicy', 'unsafe-url')
    await settled()
    expect([...said(), doc.getElementById('b').getAttribute('referrerpolicy')]).toEqual(Array(4).fill('no-referrer'))
    // And said in the very moment before a window is opened: it is put back before the window is
    doc.querySelector('meta[name="Referrer"]').setAttribute('content', 'unsafe-url')
    p.w.open('https://elsewhere.invalid/next')
    expect(saidWhenOpened).toEqual([['https://elsewhere.invalid/next', 'no-referrer']])
  })

  describe('a way out of the page', () => {
    const settled = () => new Promise((r) => setTimeout(r, 5))
    /** What the page asked the site to open, in order. */
    const openedFor = (p: ReturnType<typeof load>) => p.hellos.filter((m) => m.type === 'it:open').map((m) => m.url)
    /** Clicks an element as a person would, and keeps the page's frame where it is, as the page itself would have done nothing to: the stand-in browser follows no link. */
    const click = (p: ReturnType<typeof load>, el: Element, init: MouseEventInit = {}) => {
      const seen: { target: string | null; rel: string | null }[] = []
      const note = (e: Event) => {
        seen.push({ target: el.getAttribute('target'), rel: el.getAttribute('rel') })
        e.preventDefault()
      }
      el.addEventListener('click', note, { once: true })
      const followed = el.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
      return { followed, seen: seen[0] }
    }

    test('a link to another site opens in a tab of its own with no hold either way, and a link within the page or to its own files goes where the page aims it, with no hold either', async () => {
      const p = load(
        [
          '<a id="plain" href="https://elsewhere.invalid/a">plain</a>',
          '<a id="self" href="https://elsewhere.invalid/b" target="_SELF">self</a>',
          '<a id="top" href="https://elsewhere.invalid/c" target="_top">top</a>',
          '<a id="named" href="https://elsewhere.invalid/d" target="_new">a window by a name</a>',
          '<a id="opener" href="https://elsewhere.invalid/e" target="_blank" rel="opener External">with an opener</a>',
          '<a id="port" href="http://content.test:8080/">another port of the same machine</a>',
          '<map><area id="area" href="https://elsewhere.invalid/f"></map>',
          '<svg><a id="drawn" href="https://elsewhere.invalid/g"><text>drawn</text></a></svg>',
          '<a id="fragment" href="#end">within the page</a>',
          '<a id="own" href="other.html">another of its own files</a>',
          '<a id="whole" href="http://content.test/s/a-token/v/3/b.html">the same, written whole</a>',
          '<a id="ownTab" href="other.html" target="_blank" rel="opener">its own file in a tab</a>',
          '<iframe name="inside"></iframe><a id="inside" href="https://elsewhere.invalid/h" target="inside">in a frame of the page</a>',
          '<a id="mail" href="mailto:someone@example.com">mail</a>',
          '<a id="none">no address</a>',
        ].join(''),
      )
      const doc = p.w.document
      const said = (id: string) => [doc.getElementById(id).getAttribute('target'), doc.getElementById(id).getAttribute('rel')]
      const OUT = ['_blank', 'noopener noreferrer']
      for (const id of ['plain', 'self', 'top', 'named', 'port', 'area', 'drawn']) expect([id, said(id)]).toEqual([id, OUT])
      expect(said('opener')).toEqual(['_blank', 'External noopener noreferrer'])
      for (const id of ['fragment', 'own', 'whole', 'inside', 'mail', 'none'])
        expect([id, said(id)]).toEqual([id, [doc.getElementById(id).getAttribute('target'), 'noopener noreferrer']])
      expect(said('inside')).toEqual(['inside', 'noopener noreferrer'])
      expect(said('ownTab')).toEqual(['_blank', 'noopener noreferrer'])
      // Added later, and changed later by the page's own script
      doc.body.insertAdjacentHTML('beforeend', '<div><a id="later" href="https://elsewhere.invalid/later">later</a></div>')
      doc.getElementById('fragment').setAttribute('href', 'https://elsewhere.invalid/now')
      doc.getElementById('plain').setAttribute('target', '_self')
      doc.getElementById('opener').setAttribute('rel', 'opener')
      await settled()
      for (const id of ['later', 'fragment', 'plain', 'opener']) expect([id, said(id)]).toEqual([id, OUT])
      // Each address as the page means it, read against where it says its addresses begin
      doc.head.insertAdjacentHTML('beforeend', '<base href="https://elsewhere.invalid/assets/">')
      doc.body.insertAdjacentHTML('beforeend', '<a id="based" href="next.html">next</a>')
      await settled()
      expect(said('based')).toEqual(OUT)
    })

    test('a link is set right on its way to a click too, before anything else has seen the change', async () => {
      const p = load('<a id="a" href="#top">go</a><a id="b" href="other.html">own</a>')
      const doc = p.w.document
      // Changed by the page and clicked at once, before the document's watcher has run
      const a = doc.getElementById('a')
      a.setAttribute('href', 'https://elsewhere.invalid/')
      expect(click(p, a).seen).toEqual({ target: '_blank', rel: 'noopener noreferrer' })
      const b = doc.getElementById('b')
      b.setAttribute('rel', 'opener')
      b.setAttribute('target', '_blank')
      expect(click(p, b, { button: 1 }).seen).toEqual({ target: '_blank', rel: 'noopener noreferrer' })
      // And from the keyboard, on its way to the click a key gives
      const c = doc.createElement('a')
      doc.body.append(c)
      c.setAttribute('href', 'https://elsewhere.invalid/key')
      c.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      expect([c.getAttribute('target'), c.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer'])
      // A link the page made and never put in the document is set right on its way as well
      const loose = doc.createElement('a')
      loose.href = 'https://elsewhere.invalid/loose'
      loose.addEventListener('click', (e: Event) => e.preventDefault())
      loose.click()
      expect([loose.getAttribute('target'), loose.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer'])
    })

    test('a mail, phone or messages link is opened by the site from the click, and not followed in the frame, unless the page took the click for itself', async () => {
      const p = load(
        '<a id="mail" href="mailto:someone@example.com?subject=Hi">mail</a><a id="tel" href="tel:+15551234567"><b id="inner">call</b></a><a id="sms" href="sms:+15551234567">text</a><a id="kept" href="mailto:kept@example.com">kept</a>',
      )
      const doc = p.w.document
      const follow = (el: Element) => el.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true }))
      expect([follow(doc.getElementById('mail')), follow(doc.getElementById('inner')), follow(doc.getElementById('sms'))]).toEqual([false, false, false])
      // The page's own handler took this one, and it is left to the page
      doc.getElementById('kept').addEventListener('click', (e: Event) => e.preventDefault())
      follow(doc.getElementById('kept'))
      // And a link the page made and never put in the document, and a window it asked for
      const loose = doc.createElement('a')
      loose.href = 'mailto:loose@example.com'
      loose.click()
      expect(p.w.open('tel:+15550000000')).toBeNull()
      expect(openedFor(p)).toEqual([
        'mailto:someone@example.com?subject=Hi',
        'tel:+15551234567',
        'sms:+15551234567',
        'mailto:loose@example.com',
        'tel:+15550000000',
      ])
    })

    test('a link that would open a window holding what the page made is not followed, and one followed in the frame is', async () => {
      const p = load(
        '<a id="script" href="javascript:void(0)" target="_blank">script</a><a id="data" href="data:text/html,hi" target="w">data</a><a id="blob" href="blob:http://content.test/0f0" target="_top">blob</a><a id="here" href="javascript:void(0)">here</a><a id="saved" href="blob:http://content.test/0f1" target="_blank" download="notes.txt">saved</a>',
        inChromium,
      )
      const doc = p.w.document
      // Whether the click was to be followed once It had seen it: a handler of the page's own, after It's, says, and then keeps the stand-in browser from following it
      const followed: boolean[] = []
      p.w.addEventListener('click', (e: Event) => {
        followed.push(!e.defaultPrevented)
        e.preventDefault()
      })
      for (const id of ['script', 'data', 'blob', 'here', 'saved'])
        doc.getElementById(id).dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true }))
      // In the frame, `javascript:` is the page's own script, and a download opens no window
      expect(followed).toEqual([false, false, false, true, true])
      expect(openedFor(p)).toEqual([])
    })

    test('a link to one of the page’s own files that asks to be downloaded is downloaded from the page, which stays as it was; one to another site is left to the browser', async () => {
      const given: { href: string; download: string }[] = []
      const p = load(
        '<a id="notes" href="notes.txt" download>notes</a><a id="named" href="data/sales.json" download="June sales.json">sales</a><a id="away" href="https://elsewhere.invalid/x.pdf" download>away</a>',
        (w) => {
          inChromium(w)
          w.fetch = async (url: string) => ({ ok: true, status: 200, blob: async () => new w.Blob([`the file at ${url}`]) })
          w.URL.createObjectURL = () => 'blob:http://content.test/kept'
          w.URL.revokeObjectURL = () => {}
          w.HTMLAnchorElement.prototype.click = function (this: { href: string; download: string }) {
            given.push({ href: this.href, download: this.download })
          }
        },
      )
      const followed: boolean[] = []
      p.w.addEventListener('click', (e: Event) => {
        followed.push(!e.defaultPrevented)
        e.preventDefault()
      })
      for (const id of ['notes', 'named', 'away'])
        p.w.document.getElementById(id).dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 20))
      expect(followed).toEqual([false, false, true])
      expect(given).toEqual([
        { href: 'blob:http://content.test/kept', download: 'notes.txt' },
        { href: 'blob:http://content.test/kept', download: 'June sales.json' },
      ])
    })

    /** A page whose files answer, with what is handed to each frame it downloads from, which the stand-in browser does not run: what is `refused` by name is not taken there. */
    const saving = (html: string, { before, refused }: { before?: (w: any) => void; refused?: string } = {}) => {
      const handed: { name: string; file: string; origin: string }[] = []
      const p = load(html, (w) => {
        w.MessageChannel = MessageChannel
        w.fetch = async (url: string) =>
          url.endsWith('gone.csv') ? { ok: false, status: 404 } : { ok: true, status: 200, blob: async () => `what is at ${url.slice(0, 40)}` }
        const root = w.document.documentElement
        const append = root.append
        root.append = (frame: HTMLElement) => {
          const postMessage = ({ file, name }: { file: string; name: string }, origin: string, [port]: MessagePort[]) => {
            if (name === refused) return
            handed.push({ name, file, origin })
            port!.postMessage(1)
          }
          Object.defineProperty(frame, 'contentWindow', { value: { postMessage } })
          append.call(root, frame)
        }
        before?.(w)
      })
      const taken = async () => {
        await new Promise((r) => setTimeout(r, 50))
        return handed
      }
      return { ...p, taken }
    }

    test('where the browser downloads nothing that a page holds from its frame, as Firefox and Safari do not, a file is downloaded from a frame inside the page: one of its own, one its script made, and one written into its address', async () => {
      const p = saving(
        '<a id="own" href="notes.txt" download>own</a><a id="made" href="blob:null/0f1" download="made.csv">made</a><a id="data" href="data:text/csv,a%2Cb" download>data</a><a id="kept" href="blob:null/0f2" download="kept.csv">kept</a>',
      )
      const doc = p.w.document
      doc.getElementById('kept').addEventListener('click', (e: Event) => e.preventDefault())
      const went = ['own', 'made', 'data', 'kept'].map((id) =>
        doc.getElementById(id).dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true })),
      )
      expect(went).toEqual([false, false, false, false])
      // Most scripts that save a file never put the link they follow in the document, and follow it by either of these
      const loose = (name: string) => Object.assign(doc.createElement('a'), { href: `blob:null/${name}`, download: `${name}.png` })
      loose('clicked').click()
      loose('sent').dispatchEvent(new p.w.MouseEvent('click', { cancelable: true }))
      // One that cannot be kept from being followed finds the link leading nowhere, and leaves it as it was
      const plain = loose('plain')
      plain.dispatchEvent(new p.w.MouseEvent('click'))
      expect(plain.href).toBe('blob:null/plain')
      const taken = loose('taken')
      taken.addEventListener('click', (e: Event) => e.preventDefault())
      taken.click()
      expect(await p.taken()).toEqual([
        { name: 'notes.txt', file: 'what is at http://content.test/s/a-token/v/3/notes.', origin: '*' },
        { name: 'made.csv', file: 'what is at blob:null/0f1', origin: '*' },
        { name: 'download', file: 'what is at data:text/csv,a%2Cb', origin: '*' },
        { name: 'clicked.png', file: 'what is at blob:null/clicked', origin: '*' },
        { name: 'sent.png', file: 'what is at blob:null/sent', origin: '*' },
        { name: 'plain.png', file: 'what is at blob:null/plain', origin: '*' },
      ])
    })

    test('Chromium downloads what a page holds by itself, and is left to', async () => {
      const p = saving('<a id="made" href="blob:null/0f1" download="made.csv">made</a>', { before: inChromium })
      let followed = false
      p.w.addEventListener('click', (e: Event) => {
        followed = !e.defaultPrevented
        e.preventDefault()
      })
      p.w.document.getElementById('made').dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true }))
      expect([followed, await p.taken()]).toEqual([true, []])
    })

    test('a file that could not be downloaded is said to the site, which says it above the page: one the page has not got, and one the browser did not take', async () => {
      const p = saving('<a id="gone" href="gone.csv" download>gone</a><a id="made" href="blob:null/0f1" download="made.csv">made</a>', { refused: 'made.csv' })
      const port = p.answer()
      for (const id of ['gone', 'made']) p.w.document.getElementById(id).dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 5))
      await p.advance(6000)
      expect(port.sent.filter((m) => m.type === 'it:fault').map((m) => m.message)).toEqual([
        'gone.csv could not be downloaded: the file answered 404',
        'made.csv could not be downloaded: this browser did not take it',
      ])
      expect(p.w.document.querySelector('html > iframe[hidden]')).toBeNull()
    })

    test('a window the page opens is given no opener and no referrer, one to another site opens in a tab of its own, and one of what the page made is not opened', async () => {
      const asked: unknown[][] = []
      const p = load('<iframe name="inside"></iframe>', (w) => {
        w.open = (...given: unknown[]) => {
          asked.push(given)
          return null
        }
      })
      const w = p.w
      w.open('https://elsewhere.invalid/a')
      w.open('https://elsewhere.invalid/b', '_self', 'popup')
      w.open(new w.URL('https://elsewhere.invalid/c'), 'help', 'noopener=0, noreferrer=no')
      w.open('other.html', '_self')
      w.open('other.html', 'help')
      w.open()
      w.open('https://elsewhere.invalid/d', 'inside')
      for (const refused of [
        'javascript:alert(1)',
        ' JAVA\tSCRIPT:alert(1)',
        'data:text/html,<p>hi',
        'blob:http://content.test/0f0',
        'BLOB:http://content.test/0f1',
      ])
        expect([refused, w.open(refused)]).toEqual([refused, null])
      expect(asked.map(([url, ...rest]) => [url === undefined ? url : String(url), ...rest])).toEqual([
        ['https://elsewhere.invalid/a', '_blank', 'noopener,noreferrer'],
        ['https://elsewhere.invalid/b', '_blank', 'popup,noopener,noreferrer'],
        ['https://elsewhere.invalid/c', '_blank', 'noopener=0, noreferrer=no,noopener,noreferrer'],
        ['other.html', '_self', 'noopener,noreferrer'],
        ['other.html', 'help', 'noopener,noreferrer'],
        [undefined, '_blank', 'noopener,noreferrer'],
        // A frame inside the page is the page's own, and the link is followed there as it asked
        ['https://elsewhere.invalid/d', 'inside', undefined],
      ])
      expect(openedFor(p)).toEqual([])
    })

    test('a form leaves no hold either way, wherever its answer opens, as it appears and on its way out', async () => {
      const p = load(
        '<form id="out" target="_blank" action="https://elsewhere.invalid/"></form><form id="opener" target="_blank" rel="opener"></form><form id="here"><button id="send" formtarget="_blank">send</button></form>',
      )
      const doc = p.w.document
      expect(['out', 'opener', 'here'].map((id) => doc.getElementById(id).getAttribute('rel'))).toEqual([
        'noopener noreferrer',
        'noopener noreferrer',
        'noopener noreferrer',
      ])
      // Sent by a button that names a window of its own
      const here = doc.getElementById('here')
      let relWhenSent: string | null = 'not sent'
      here.addEventListener('submit', (e: Event) => {
        relWhenSent = here.getAttribute('rel')
        e.preventDefault()
      })
      here.requestSubmit(doc.getElementById('send'))
      expect(relWhenSent).toBe('noopener noreferrer')
      // Changed later by the page's script
      doc.getElementById('opener').setAttribute('rel', 'opener')
      await settled()
      expect(doc.getElementById('opener').getAttribute('rel')).toBe('noopener noreferrer')
    })

    test('It.open asks the site to open an address, read as a link would be, and refuses an address of any other kind', async () => {
      const p = load()
      p.It.open('https://elsewhere.invalid/a?b=c#d')
      p.It.open('next.html')
      p.It.open(new p.w.URL('mailto:someone@example.com'))
      p.It.open('tel:+15551234567')
      p.It.open('sms:+15551234567')
      for (const refused of [
        'javascript:alert(1)',
        'data:text/html,hi',
        'blob:http://content.test/0f0',
        'file:///etc/hosts',
        'ftp://elsewhere.invalid/',
        'http://[not an address',
      ])
        expect(() => p.It.open(refused)).toThrow('It.open opens an address of one of these kinds: http, https, mailto, tel, sms.')
      // Sent to the site alone: the stand-in hears only what is posted to the site's origin
      expect(openedFor(p)).toEqual([
        'https://elsewhere.invalid/a?b=c#d',
        'http://content.test/s/a-token/v/3/next.html',
        'mailto:someone@example.com',
        'tel:+15551234567',
        'sms:+15551234567',
      ])
    })

    /** A page whose browser writes down each window it is asked for, followed by what It decided of each click on a link: whether the browser was to follow it. */
    function asking(html: string) {
      const asked: unknown[][] = []
      const p = load(html, (w) => {
        w.open = (...given: unknown[]) => {
          asked.push(given)
          return null
        }
      })
      const followed: boolean[] = []
      p.w.addEventListener('click', (e: Event) => {
        followed.push(!e.defaultPrevented)
        e.preventDefault()
      })
      const click = (id: string) => p.w.document.getElementById(id).dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true }))
      return { p, asked, followed, click }
    }

    test('a site from before It opened links for a page, as 0.1.38 was, says nothing of it and drops what it is sent: a mail, phone or messages link is left to the browser there, and a window or It.open is opened as a tab with no hold', async () => {
      const { p, asked, followed, click } = asking('<a id="mail" href="mailto:someone@example.com">mail</a>')
      p.answer(APP, p.w.parent, CHANNEL_VERSION, {})
      click('mail')
      expect(p.w.open('tel:+15550000000')).toBeNull()
      p.It.open('sms:+15551234567')
      p.It.open('https://elsewhere.invalid/a')
      expect(followed).toEqual([true])
      expect(openedFor(p)).toEqual([])
      expect(asked).toEqual([
        ['tel:+15550000000', '_blank', 'noopener,noreferrer'],
        ['sms:+15551234567', '_blank', 'noopener,noreferrer'],
        ['https://elsewhere.invalid/a', '_blank', 'noopener,noreferrer'],
      ])
    })

    test('a site that says it opens links for the page is asked to open them, as before, and the browser opens none itself', async () => {
      const { p, asked, followed, click } = asking('<a id="mail" href="mailto:someone@example.com">mail</a>')
      p.answer()
      click('mail')
      expect(p.w.open('tel:+15550000000')).toBeNull()
      p.It.open('sms:+15551234567')
      expect(followed).toEqual([false])
      expect(openedFor(p)).toEqual(['mailto:someone@example.com', 'tel:+15550000000', 'sms:+15551234567'])
      expect(asked).toEqual([])
    })

    test('a link aimed at a name that holds no document, such as an embed or an object that shows a picture, opens a tab of its own with no hold either way, and one aimed at a frame that holds a document is followed there', async () => {
      const asked: unknown[][] = []
      const p = load(
        [
          '<embed name="help" type="image/png"><object name="picture" type="image/png"></object><iframe name="inside"></iframe>',
          '<a id="embed" href="https://elsewhere.invalid/a" target="help">a named embed</a>',
          '<a id="picture" href="https://elsewhere.invalid/b" target="picture">a picture in an object</a>',
          '<a id="own" href="other.html" target="help">its own file, at a named embed</a>',
          '<a id="global" href="https://elsewhere.invalid/c" target="lookalike">a name the page’s script gave something of its own</a>',
          '<a id="inside" href="https://elsewhere.invalid/d" target="inside">a frame of the page</a>',
        ].join(''),
        (w) => {
          w.open = (...given: unknown[]) => {
            asked.push(given)
            return null
          }
          // Something of the page's own under a name, made to look like a frame's window
          w.lookalike = { parent: w }
        },
      )
      const doc = p.w.document
      const said = (id: string) => [doc.getElementById(id).getAttribute('target'), doc.getElementById(id).getAttribute('rel')]
      for (const id of ['embed', 'picture', 'global']) expect([id, said(id)]).toEqual([id, ['_blank', 'noopener noreferrer']])
      // Its own file opens in a window by that name, with no hold either way
      expect(said('own')).toEqual(['help', 'noopener noreferrer'])
      expect(said('inside')).toEqual(['inside', 'noopener noreferrer'])
      // And a window the page's script opens at such a name is held to the same
      p.w.open('other.html', 'help')
      p.w.open('https://elsewhere.invalid/e', 'picture')
      p.w.open('https://elsewhere.invalid/f', 'inside')
      expect(asked).toEqual([
        ['other.html', 'help', 'noopener,noreferrer'],
        ['https://elsewhere.invalid/e', '_blank', 'noopener,noreferrer'],
        ['https://elsewhere.invalid/f', 'inside', undefined],
      ])
    })

    test('a link that led to another site and leads within the page now, or to one of its files, is followed as the page wrote it', async () => {
      const p = load(
        '<a id="a" href="https://elsewhere.invalid/a">a</a><a id="b" href="https://elsewhere.invalid/b" target="_self" rel="author">b</a><a id="c" href="https://elsewhere.invalid/c">c</a><a id="d" href="https://elsewhere.invalid/d" target="_blank" rel="external">d</a>',
      )
      const doc = p.w.document
      const said = (id: string) => [doc.getElementById(id).getAttribute('target'), doc.getElementById(id).getAttribute('rel')]
      expect(['a', 'b', 'c'].map(said)).toEqual([
        ['_blank', 'noopener noreferrer'],
        ['_blank', 'author noopener noreferrer'],
        ['_blank', 'noopener noreferrer'],
      ])
      doc.getElementById('a').setAttribute('href', '#end')
      doc.getElementById('b').setAttribute('href', 'other.html')
      // The page's own `_blank` is the page's, and stays
      doc.getElementById('d').setAttribute('href', 'other.html')
      await settled()
      expect(['a', 'b', 'd'].map(said)).toEqual([
        [null, 'noopener noreferrer'],
        ['_self', 'author noopener noreferrer'],
        ['_blank', 'external noopener noreferrer'],
      ])
      expect(click(p, doc.getElementById('a')).seen).toEqual({ target: null, rel: 'noopener noreferrer' })
      // Changed and clicked at once, before the document's watcher has run
      const c = doc.getElementById('c')
      c.setAttribute('href', '#top')
      expect(click(p, c).seen).toEqual({ target: null, rel: 'noopener noreferrer' })
      // And sent out again once it leads to another site once more
      c.setAttribute('href', 'https://elsewhere.invalid/again')
      expect(click(p, c).seen).toEqual({ target: '_blank', rel: 'noopener noreferrer' })
    })

    test('a link to a data: or blob: address opens no window of its own by any way: the middle button, a click with a key that asks for a new tab or window, its menu, or dragging it out', async () => {
      const p = load(
        [
          '<a id="blob" href="blob:http://content.test/0f0" target="_blank">blob</a>',
          '<a id="data" href="data:text/html,<script>alert(1)</script>">data</a>',
          '<a id="script" href="javascript:void(0)">script</a>',
          '<a id="saved" href="blob:http://content.test/0f1" download="notes.txt">saved</a>',
          '<a id="out" href="https://elsewhere.invalid/">elsewhere</a>',
        ].join(''),
        inChromium,
      )
      const doc = p.w.document
      // Whether the way was still open by the time the page's own handler on the link heard of it, and once It had seen it after the page's handlers
      const before: boolean[] = []
      const after: boolean[] = []
      for (const type of ['click', 'auxclick', 'contextmenu', 'dragstart']) {
        for (const link of doc.querySelectorAll('a')) link.addEventListener(type, (e: Event) => before.push(!e.defaultPrevented))
        p.w.addEventListener(type, (e: Event) => {
          after.push(!e.defaultPrevented)
          // The stand-in browser follows no link
          e.preventDefault()
        })
      }
      const follow = (id: string, type: string, init: MouseEventInit = {}) =>
        doc.getElementById(id).dispatchEvent(new p.w.MouseEvent(type, { bubbles: true, cancelable: true, ...init }))
      follow('blob', 'auxclick', { button: 1 })
      follow('data', 'click', { ctrlKey: true })
      follow('data', 'click', { metaKey: true })
      follow('data', 'click', { shiftKey: true })
      follow('data', 'auxclick', { button: 1 })
      follow('blob', 'contextmenu', { button: 2 })
      follow('data', 'dragstart')
      expect([before, after]).toEqual([Array(7).fill(false), Array(7).fill(false)])
      // Left as they were: a `javascript:` link's menu and middle button, a download, and a link to another site
      before.length = 0
      after.length = 0
      follow('script', 'contextmenu', { button: 2 })
      follow('script', 'auxclick', { button: 1 })
      follow('saved', 'auxclick', { button: 1 })
      follow('saved', 'click', { ctrlKey: true })
      follow('out', 'auxclick', { button: 1 })
      follow('out', 'dragstart')
      expect([before, after]).toEqual([Array(6).fill(true), Array(6).fill(true)])
    })

    test('a link aimed at a name that no frame of the page goes by now opens a tab of its own with no hold either way, whatever of the page’s leads to a frame by that name, and one aimed at the name a frame goes by now is followed there', async () => {
      const asked: unknown[][] = []
      const p = load(
        [
          '<iframe></iframe><iframe name="inside"></iframe><iframe name="before"></iframe>',
          '<a id="index" href="https://elsewhere.invalid/a" target="0">by the number of an unnamed frame</a>',
          '<a id="lookalike" href="https://elsewhere.invalid/b" target="lookalike">by a property of the page’s that leads to a frame</a>',
          '<a id="old" href="https://elsewhere.invalid/c" target="before">by the name a frame went by before</a>',
          '<a id="new" href="https://elsewhere.invalid/d" target="after">by the name that frame goes by now</a>',
          '<a id="inside" href="https://elsewhere.invalid/e" target="inside">by a frame’s name</a>',
        ].join(''),
        (w) => {
          w.open = (...given: unknown[]) => {
            asked.push(given)
            return null
          }
          w.lookalike = w[0]
          // The document in the frame gives itself another name
          w.document.querySelector('iframe[name="before"]').contentWindow.name = 'after'
        },
      )
      const doc = p.w.document
      const said = (id: string) => [doc.getElementById(id).getAttribute('target'), doc.getElementById(id).getAttribute('rel')]
      for (const id of ['index', 'lookalike', 'old']) expect([id, said(id)]).toEqual([id, ['_blank', 'noopener noreferrer']])
      expect(said('new')).toEqual(['after', 'noopener noreferrer'])
      expect(said('inside')).toEqual(['inside', 'noopener noreferrer'])
      // A frame in a closed shadow root a script made is found by its name too, as a browser finds it
      const root = doc.body.appendChild(doc.createElement('div')).attachShadow({ mode: 'closed' })
      root.innerHTML = '<iframe name="shadowed"></iframe>'
      root.querySelector('iframe').contentWindow.name = 'shadowed'
      doc.body.insertAdjacentHTML('beforeend', '<a id="shadowed" href="https://elsewhere.invalid/f" target="shadowed">in a shadow root</a>')
      await settled()
      expect(said('shadowed')).toEqual(['shadowed', 'noopener noreferrer'])
      // A window the page's script asks for by such a name is opened with no hold, so the page is
      // given no handle on it, and nothing of a window of its own, such as its functions, to use
      p.w.open('', '0')
      p.w.open('', 'lookalike')
      p.w.open('', 'before')
      p.w.open('https://elsewhere.invalid/g', 'after')
      // And so is one asked of the document, which opens a window as `window.open` does when given an address, a name and features
      doc.open('', 'lookalike', '')
      doc.open('https://elsewhere.invalid/h', 'before', 'popup')
      expect(asked).toEqual([
        ['', '0', 'noopener,noreferrer'],
        ['', 'lookalike', 'noopener,noreferrer'],
        ['', 'before', 'noopener,noreferrer'],
        ['https://elsewhere.invalid/g', 'after', undefined],
        ['', 'lookalike', 'noopener,noreferrer'],
        ['https://elsewhere.invalid/h', '_blank', 'popup,noopener,noreferrer'],
      ])
    })

    test('what `window.open` is given is made a string once, and that string is what the browser is given', () => {
      const asked: unknown[][] = []
      const p = load('<iframe name="inside"></iframe>', (w) => {
        w.open = (...given: unknown[]) => {
          asked.push(given)
          return null
        }
      })
      // A name that says a frame's name to It and `_blank` to whatever reads it next
      let reads = 0
      const shifty = { toString: () => (reads++ === 0 ? 'inside' : '_blank') }
      let urlReads = 0
      const address = { toString: () => (urlReads++ === 0 ? 'other.html' : 'https://elsewhere.invalid/x') }
      p.w.open(address, shifty)
      expect(asked).toEqual([['other.html', 'inside', undefined]])
    })

    test('a target is taken as the browser takes it, with nothing trimmed: a name with spaces around a frame’s name, or around a keyword, opens a tab of its own with no hold', () => {
      const asked: unknown[][] = []
      const p = load(
        [
          '<iframe name="inside"></iframe>',
          '<a id="spaced" href="https://elsewhere.invalid/a" target=" inside ">a frame’s name with spaces around it</a>',
          '<a id="self" href="https://elsewhere.invalid/b" target=" _self ">a keyword with spaces around it</a>',
          '<a id="local" href="other.html" target=" inside ">a file of the page’s, at a name no frame goes by</a>',
          '<a id="inside" href="https://elsewhere.invalid/c" target="inside">the frame’s own name</a>',
          '<a id="SELF" href="other.html" target="_SELF">a keyword in capitals</a>',
        ].join(''),
        (w) => {
          w.open = (...given: unknown[]) => {
            asked.push(given)
            return null
          }
        },
      )
      const doc = p.w.document
      const said = (id: string) => [doc.getElementById(id).getAttribute('target'), doc.getElementById(id).getAttribute('rel')]
      expect(said('spaced')).toEqual(['_blank', 'noopener noreferrer'])
      expect(said('self')).toEqual(['_blank', 'noopener noreferrer'])
      expect(said('local')).toEqual([' inside ', 'noopener noreferrer'])
      expect(said('inside')).toEqual(['inside', 'noopener noreferrer'])
      expect(said('SELF')).toEqual(['_SELF', 'noopener noreferrer'])
      p.w.open('', ' inside ')
      doc.open('', ' inside ', '')
      p.w.open('', 'inside')
      expect(asked).toEqual([
        ['', ' inside ', 'noopener,noreferrer'],
        ['', ' inside ', 'noopener,noreferrer'],
        ['', 'inside', undefined],
      ])
    })

    test('a link or a form with no target of its own is followed in the page’s `<base target>`, and is given no hold where that opens a window, even when the base comes later', async () => {
      const p = load(
        [
          '<base target="fresh">',
          '<a id="out" href="https://elsewhere.invalid/a">another site</a>',
          '<a id="file" href="other.html">a file of the page’s</a>',
          '<a id="here" href="other.html" target="">its own empty target, which the base does not stand in for</a>',
          '<form id="form" action="https://elsewhere.invalid/f"></form>',
        ].join(''),
      )
      const doc = p.w.document
      const said = (id: string) => [doc.getElementById(id).getAttribute('target'), doc.getElementById(id).getAttribute('rel')]
      expect(said('out')).toEqual(['_blank', 'noopener noreferrer'])
      expect(said('file')).toEqual([null, 'noopener noreferrer'])
      expect(said('here')).toEqual(['', 'noopener noreferrer'])
      expect(said('form')).toEqual([null, 'noopener noreferrer'])
      // A base that a script adds, or whose target it changes, sets the page's links right at once
      const q = load('<a id="file" href="other.html">a file of the page’s</a><form id="form"></form>')
      const qdoc = q.w.document
      const base = qdoc.head.appendChild(qdoc.createElement('base'))
      base.setAttribute('target', 'fresh')
      expect([qdoc.getElementById('file').getAttribute('rel'), qdoc.getElementById('form').getAttribute('rel')]).toEqual([
        'noopener noreferrer',
        'noopener noreferrer',
      ])
      await settled()
    })

    test('the `<base target>` a link goes by is the one the browser goes by at that moment: come late, taken away, after one that has none, and never one the browser does not take for the document’s', async () => {
      const p = load('<div id="old"></div><iframe name="inside"></iframe>')
      const doc = p.w.document
      const old = doc.getElementById('old')
      /** Whether a link to another site, put in now, is left to be followed in the page's frame, as the base says. */
      const inFrame = async () => {
        old.insertAdjacentHTML('beforeend', '<a href="https://elsewhere.invalid/">out</a>')
        await settled()
        expect(old.lastElementChild.getAttribute('rel')).toBe('noopener noreferrer')
        return old.lastElementChild.getAttribute('target') === null
      }
      const base = (target: string | null, ns = 'http://www.w3.org/1999/xhtml') => {
        const el = doc.createElementNS(ns, 'base')
        if (target !== null) el.setAttribute('target', target)
        return el
      }
      expect(await inFrame()).toBe(false)
      // Drawn, in a shadow root, or in a template
      const drawn = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
      drawn.append(base('inside', 'http://www.w3.org/2000/svg'))
      const host = doc.createElement('div')
      host.attachShadow({ mode: 'open' }).append(base('inside'))
      const kept = doc.createElement('template')
      kept.content.append(base('inside'))
      old.append(drawn, host, kept)
      expect(await inFrame()).toBe(false)
      // One that has no target is passed over for the next that has
      const late = base('inside')
      doc.head.append(base(null))
      old.append(late)
      expect(await inFrame()).toBe(true)
      // The first that has one is the one, though it came last
      const first = base('_self')
      doc.head.prepend(first)
      expect(await inFrame()).toBe(false)
      first.remove()
      expect(await inFrame()).toBe(true)
      late.remove()
      expect(await inFrame()).toBe(false)
    })

    test('a page of links is not searched for its `<base>` at each of them, and each goes where it did, one that is changed as it is put in too', async () => {
      const p = load('<div id="old"></div>')
      const doc = p.w.document
      const old = doc.getElementById('old')
      let searched = 0
      const one = doc.querySelector
      p.w.Document.prototype.querySelector = function (said: string) {
        searched++
        return one.call(this, said)
      }
      old.innerHTML = '<a href="#end">here</a><a href="other.html">a file</a><a href="https://elsewhere.invalid/">out</a>'.repeat(20)
      const changed = old.appendChild(doc.createElement('a'))
      changed.setAttribute('href', '#end')
      changed.setAttribute('href', 'https://elsewhere.invalid/')
      await settled()
      expect(searched).toBe(0)
      const links = [...old.children].map((el: Element) => [el.getAttribute('target'), el.getAttribute('rel')])
      const [here, out] = [
        [null, 'noopener noreferrer'],
        ['_blank', 'noopener noreferrer'],
      ]
      expect(links).toEqual([...Array.from({ length: 20 }, () => [here, here, out]).flat(), out])
    })

    test('what a handler of the page’s writes to a link or a form is set right at once, before the browser follows it, by whatever way it is written and though the event goes no further', () => {
      const p = load(
        [
          '<a id="a" href="https://elsewhere.invalid/a">a</a><a id="b" href="other.html">b</a><a id="c" href="other.html" rel="noopener">c</a>',
          '<a id="d" href="other.html">d</a><a id="e" href="#below">e</a>',
          '<form id="form" action="other.html"><button id="send">Send</button></form>',
        ].join(''),
      )
      const doc = p.w.document
      const el = (id: string) => doc.getElementById(id)
      const said = (id: string) => [el(id).getAttribute('target'), el(id).getAttribute('rel')]
      const seen: Record<string, unknown> = {}
      const rewrites: Record<string, (link: any) => void> = {
        a: (link) => {
          link.setAttribute('target', 'fresh')
          link.setAttribute('rel', 'opener')
        },
        b: (link) => {
          link.target = 'fresh'
          link.rel = 'opener'
        },
        c: (link) => {
          link.target = 'fresh'
          link.relList.remove('noopener')
          link.relList.add('opener')
        },
        d: (link) => {
          link.setAttribute('target', 'x')
          link.getAttributeNode('target').value = 'fresh'
          const rel = doc.createAttribute('rel')
          rel.value = 'opener'
          link.attributes.setNamedItem(rel)
        },
        // Within the page, then to another site, as the handler runs
        e: (link) => {
          link.href = 'https://elsewhere.invalid/e'
        },
      }
      for (const [id, rewrite] of Object.entries(rewrites))
        el(id).addEventListener('click', (e: any) => {
          rewrite(el(id))
          e.stopPropagation()
          e.preventDefault()
          seen[id] = said(id)
        })
      for (const id of Object.keys(rewrites)) el(id).click()
      // Another site's opens in a tab of its own; a file of the page's opens where the page says, with no hold
      expect(seen).toEqual({
        a: ['_blank', 'noopener noreferrer'],
        b: ['fresh', 'noopener noreferrer'],
        c: ['fresh', 'noreferrer noopener'],
        d: ['fresh', 'noopener noreferrer'],
        e: ['_blank', 'noopener noreferrer'],
      })
      // A form whose submit handler aims it at a window and asks for a hold
      const form = el('form')
      form.addEventListener('submit', (e: any) => {
        form.target = 'fresh'
        form.setAttribute('rel', 'opener')
        e.stopPropagation()
        e.preventDefault()
        seen.form = said('form')
      })
      form.requestSubmit()
      expect(seen.form).toEqual(['fresh', 'noopener noreferrer'])
      // And a button whose own target a handler changes
      el('send').addEventListener('click', () => {
        el('send').formTarget = 'other'
        seen.button = form.getAttribute('rel')
      })
      form.removeAttribute('target')
      form.setAttribute('rel', '')
      el('send').click()
      expect(seen.button).toBe('noopener noreferrer')
    })

    test('a form in a shadow root a script made, filled and sent at once, and an attribute named by something that only turns into its name, are set right before the browser has them', () => {
      const p = load('<div id="host"></div><a id="link" href="other.html" target="fresh">a file of the page’s</a>')
      const doc = p.w.document
      const seen: Record<string, unknown> = {}
      // A form written into a closed root and sent before any observer has run: the root hears it go
      const root = doc.getElementById('host').attachShadow({ mode: 'closed' })
      root.innerHTML = '<form action="https://elsewhere.invalid/f" target="fresh" rel="opener"></form>'
      const form = root.querySelector('form')
      form.addEventListener('submit', (e: any) => {
        seen.form = form.getAttribute('rel')
        e.preventDefault()
      })
      form.requestSubmit()
      // A name that turns into `rel` only when the browser makes it a string
      const link = doc.getElementById('link')
      link.setAttribute({ toString: () => 'rel' }, 'opener')
      seen.link = link.getAttribute('rel')
      // And a `<base>` put in or taken out by a handler changes nothing: every link already leaves no hold
      doc.head.insertAdjacentHTML('beforeend', '<base target="other">')
      seen.base = link.getAttribute('rel')
      expect(seen).toEqual({ form: 'noopener noreferrer', link: 'noopener noreferrer', base: 'noopener noreferrer' })
    })

    test('a link in a closed shadow root that a handler of the page’s changes is set right again after the handler, where the window cannot see it and where the event goes no further than the root', async () => {
      const p = load()
      const doc = p.w.document
      const host = doc.body.appendChild(doc.createElement('div'))
      const root = host.attachShadow({ mode: 'closed' })
      root.innerHTML =
        '<a id="out" href="https://elsewhere.invalid/a">out</a><a id="in" href="#here">in</a><a id="late" href="https://elsewhere.invalid/d">late</a><a id="kept" href="https://elsewhere.invalid/b">kept</a>'
      await settled()
      expect([root.getElementById('out').getAttribute('target'), root.getElementById('out').getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer'])
      // The stand-in browser follows no link
      p.w.addEventListener('click', (e: Event) => e.preventDefault())
      /** Follows a link as a person does, and gives what it says once every handler has run: what the browser follows it by. */
      const follow = (link: Element) => {
        link.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
        return [link.getAttribute('target'), link.getAttribute('rel'), link.getAttribute('ping'), link.getAttribute('href')]
      }
      const out = root.getElementById('out')
      out.addEventListener('click', () => {
        out.setAttribute('target', 'fresh')
        out.setAttribute('rel', 'opener')
        out.setAttribute('ping', 'https://elsewhere.invalid/ping')
      })
      expect(follow(out)).toEqual(['_blank', 'noopener noreferrer', null, 'https://elsewhere.invalid/a'])
      // A link within the page that its handler sends to another site
      const inside = root.getElementById('in')
      inside.addEventListener('click', () => inside.setAttribute('href', 'https://elsewhere.invalid/c'))
      expect(follow(inside)).toEqual(['_blank', 'noopener noreferrer', null, 'https://elsewhere.invalid/c'])
      // Changed by a handler outside the root, after the root has heard the event go by
      const late = root.getElementById('late')
      const changesLate = () => late.setAttribute('target', 'fresh')
      doc.addEventListener('click', changesLate)
      expect(follow(late)).toEqual(['_blank', 'noopener noreferrer', null, 'https://elsewhere.invalid/d'])
      doc.removeEventListener('click', changesLate)
      // And where a handler outside the root keeps the event from reaching the window
      const kept = root.getElementById('kept')
      kept.addEventListener('click', () => kept.setAttribute('target', 'fresh'))
      host.addEventListener('click', (e: Event) => {
        e.stopPropagation()
        e.preventDefault()
      })
      expect(follow(kept)).toEqual(['_blank', 'noopener noreferrer', null, 'https://elsewhere.invalid/b'])
    })

    test('a link in a shadow root a script makes, open or closed, is set right as it appears and on its way to a click, and one that would open a window of what the page made, or a mail link, is held as any other', async () => {
      const p = load()
      const doc = p.w.document
      const roots = (['open', 'closed'] as const).map((mode) => {
        const host = doc.body.appendChild(doc.createElement('div'))
        const root = host.attachShadow({ mode })
        root.innerHTML = `<a id="out" href="https://elsewhere.invalid/${mode}">out</a><a id="blob" href="blob:http://content.test/${mode}" target="_blank">blob</a><a id="mail" href="mailto:${mode}@example.com">mail</a><a id="later" href="#here">later</a>`
        return root
      })
      await settled()
      for (const root of roots)
        expect([root.mode, root.getElementById('out').getAttribute('target'), root.getElementById('out').getAttribute('rel')]).toEqual([
          root.mode,
          '_blank',
          'noopener noreferrer',
        ])
      for (const root of roots) {
        // Changed by the page and clicked at once, before the root's watcher has run
        const later = root.getElementById('later')
        later.setAttribute('href', `https://elsewhere.invalid/later-${root.mode}`)
        expect([root.mode, click(p, later).seen]).toEqual([root.mode, { target: '_blank', rel: 'noopener noreferrer' }])
        // Followed as a person follows them, with nothing of the page's in the way
        const follow = (id: string) => root.getElementById(id).dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
        expect([root.mode, follow('blob'), follow('mail')]).toEqual([root.mode, false, false])
      }
      expect(openedFor(p)).toEqual(['mailto:open@example.com', 'mailto:closed@example.com'])
    })
  })

  test('what the page’s own script fails with is said to the site, the first few times, and a picture that did not load is not', async () => {
    const p = load()
    const port = p.answer()
    const fails = (message: string) => p.w.dispatchEvent(new p.w.ErrorEvent('error', { message }))
    fails('ReferenceError: yes is not defined')
    expect(port.sent).toEqual([{ type: 'it:fault', message: 'ReferenceError: yes is not defined' }])
    // Something that did not load raises an event with no message: no script failed
    p.w.dispatchEvent(new p.w.Event('error'))
    expect(port.sent.length).toBe(1)
    // A promise nobody caught, with the error it was refused with
    p.w.dispatchEvent(Object.assign(new p.w.Event('unhandledrejection'), { reason: new p.w.TypeError('move is not a function') }))
    expect(port.sent[1]).toEqual({ type: 'it:fault', message: 'TypeError: move is not a function' })
    // A script that fails over and over says so three times in all, and no message is longer than a line
    for (let n = 0; n < 10; n++) fails('x'.repeat(1000))
    expect(port.sent.length).toBe(3)
    expect((port.sent[2] as { message: string }).message.length).toBe(300)
    // And again over the next channel, where the site lets this one go: it does for a document's load, as a script fails that runs as it loads
    p.w.dispatchEvent(Object.assign(new p.w.Event('message'), { origin: APP, source: p.w.parent, data: { type: 'it:gone' }, ports: [] }))
    expect(p.answer().sent.filter((m) => m.type === 'it:fault')).toEqual(port.sent)
  })

  test('a document the page frames inside itself has the page above it and not the site, and is given no port', async () => {
    // Its hello is for the site and reaches nobody: the page above it is a sandboxed document, with no origin for a message to be sent to
    const inner = load()
    expect(inner.hellos.length).toBeGreaterThan(0)
    // Whatever the page above it posts back is not the site's
    expect(inner.answer('null').sent).toEqual([])
    void inner.It.action('approve', {})
    expect(inner.page.port!.sent).toEqual([])
  })
})

describe('what the page keeps for itself', () => {
  /** The writes the page sent the site of what it keeps, each as its names and values. */
  const writes = (port: Port) =>
    port.sent.filter((m) => m.type === 'it:store').map((m) => Object.fromEntries(m.changes.map(([k, v]: string[]) => [k, JSON.parse(v!)])))
  const lastWrite = (port: Port) => port.sent.filter((m) => m.type === 'it:store').at(-1)
  /** Until the page's document has been read to its end, as which its bindings are filled once more. */
  const read = async ({ w }: { w: any }) => {
    while (w.document.readyState === 'loading') await new Promise((r) => setImmediate(r))
  }

  test('what is set together goes as one write, with the last value under each name, and the next waits for it and for a moment after', async () => {
    const p = load()
    const port = p.answer()
    p.fromSite({ type: 'it:state', state: {}, revision: 1 })
    const answers = [p.It.store.set('a', 1), p.It.store.set('b', 2), p.It.store.set('a', 3)]
    await settled()
    expect(writes(port)).toEqual([{ a: 3, b: 2 }])
    // Set while that one is on its way: held, and gathered
    void p.It.store.set('c', 4)
    void p.It.store.set('c', 5)
    void p.It.store.set('a', 6)
    await settled()
    expect(writes(port)).toHaveLength(1)
    p.fromSite({ type: 'it:result', requestId: port.sent[0].requestId, ok: true, revision: 2 })
    await settled()
    for (const answer of answers) await expect(answer).resolves.toEqual({ ok: true })
    // Answered at once, it is still sent no sooner than a moment after the one before
    expect(writes(port)).toHaveLength(1)
    await p.advance(STORE_EVERY_MS)
    expect(writes(port)).toEqual([
      { a: 3, b: 2 },
      { c: 5, a: 6 },
    ])
    // Once a moment has passed with nothing on its way, what is set goes at once
    p.fromSite({ type: 'it:result', requestId: lastWrite(port).requestId, ok: true, revision: 3 })
    await p.advance(STORE_EVERY_MS * 2)
    void p.It.store.set('d', 7)
    await settled()
    expect(writes(port).at(-1)).toEqual({ d: 7 })
  })

  test('the page sees what it set at once, over any state that does not have it yet, and no handler of its is called for it', async () => {
    const p = load('<p data-it-bind="_page.draft"></p>')
    const port = p.answer()
    const told: unknown[] = []
    p.It.onState((s: any) => told.push(s._page?.draft))
    p.fromSite({ type: 'it:state', state: { status: 'open', _page: { draft: 'old', other: 'o' } }, revision: 1 })
    expect(told).toEqual(['old'])
    void p.It.store.set('draft', 'new')
    void p.It.store.set('other', null)
    // Seen in It.store.get and in It.state at once, and nothing was called for it
    expect(p.It.store.get('draft')).toBe('new')
    expect(p.It.store.get('other')).toBeUndefined()
    expect(p.It.state).toEqual({ status: 'open', _page: { draft: 'new' } })
    expect(told).toEqual(['old'])
    await settled()
    // A state that does not have it yet, from someone else's change, is shown with it
    p.fromSite({ type: 'it:changed', revision: 2, state: { status: 'busy' }, kept: [] })
    expect(told).toEqual(['old', 'new'])
    expect(p.w.document.querySelector('p').textContent).toBe('new')
    expect(p.It.state.status).toBe('busy')
    // Kept, at revision 3: shown as it is until the state of revision 3 arrives, which has it
    p.fromSite({ type: 'it:result', requestId: lastWrite(port).requestId, ok: true, revision: 3 })
    await settled()
    p.fromSite({ type: 'it:changed', revision: 2, kept: [['draft', 'stale']] })
    expect(p.It.store.get('draft')).toBe('new')
    p.fromSite({
      type: 'it:changed',
      revision: 3,
      kept: [
        ['draft', 'new'],
        ['other', null],
      ],
    })
    expect(p.It.state).toEqual({ status: 'busy', _page: { draft: 'new' } })
    expect(p.It.revision).toBe(3)
    // And from then on it shows what It sends, another display's change included
    p.fromSite({ type: 'it:changed', revision: 4, kept: [['draft', 'theirs']] })
    expect(p.It.store.get('draft')).toBe('theirs')
    expect(told.at(-1)).toBe('theirs')
  })

  test('what is bound to a value the page keeps shows it at the next frame, with no handler called, and a field, a picture and what is bound to the agent’s part are left until It sends it', async () => {
    const p = load(
      `<b id="v" data-it-bind="_page.v">0</b><i id="open" data-it-show="_page.open"></i><u id="shut" data-it-show="!_page.open"></u>
       <input id="field" data-it-bind="_page.v"><img id="pic" data-it-bind="_page.v"><s id="status" data-it-bind="status"></s>`,
    )
    await read(p)
    const port = p.answer()
    const told: unknown[] = []
    p.It.onState((s: any) => told.push(s._page))
    p.fromSite({ type: 'it:state', state: { status: 'open' }, revision: 1 })
    const $ = (id: string) => p.w.document.getElementById(id)
    const frame = () => new Promise((r) => p.w.requestAnimationFrame(() => r(undefined)))
    expect([$('v').textContent, $('open').style.display, $('shut').style.display]).toEqual(['0', 'none', ''])
    $('status').textContent = 'written over'
    void p.It.store.set('v', 6)
    void p.It.store.set('v', 7)
    void p.It.store.set('open', true)
    await frame()
    expect([$('v').textContent, $('open').style.display, $('shut').style.display]).toEqual(['7', '', 'none'])
    expect([$('field').value, $('pic').getAttribute('src'), $('status').textContent]).toEqual(['', null, 'written over'])
    expect(told).toEqual([undefined])
    // As It sends it back, everything has it, and the handler is told
    p.fromSite({ type: 'it:result', requestId: lastWrite(port).requestId, ok: true, revision: 2 })
    p.fromSite({
      type: 'it:changed',
      revision: 2,
      kept: [
        ['v', 7],
        ['open', true],
      ],
    })
    expect([$('v').textContent, $('field').value, $('status').textContent]).toEqual(['7', '7', 'open'])
    expect(told).toHaveLength(2)
  })

  test('where It refuses the value for good, what showed it shows what it did before, the page’s own words too', async () => {
    const p = load('<b id="first" data-it-bind="_page.a">Nothing yet</b><b id="had" data-it-bind="_page.b"></b>')
    await read(p)
    const port = p.answer()
    p.fromSite({ type: 'it:state', state: { _page: { b: 'old' } }, revision: 1 })
    const shows = () => ['first', 'had'].map((id) => p.w.document.getElementById(id).textContent)
    const refused = [p.It.store.set('a', 'new'), p.It.store.set('b', 'new')]
    await new Promise((r) => p.w.requestAnimationFrame(() => r(undefined)))
    expect(shows()).toEqual(['new', 'new'])
    p.fromSite({ type: 'it:result', requestId: lastWrite(port).requestId, ok: false, error: "A page's state is at most 512 KB." })
    for (const each of refused) await expect(each).rejects.toThrow('at most 512 KB')
    expect(shows()).toEqual(['Nothing yet', 'old'])
  })

  test('a value the page takes away again is shown no longer at the next frame: what stood there before is, or nothing, and what It sent where It refuses that', async () => {
    const p = load('<b id="own" data-it-bind="_page.a">Nothing yet</b><b id="part" data-it-bind="_page.o.name"></b><b id="had" data-it-bind="_page.b"></b>')
    await read(p)
    const port = p.answer()
    p.fromSite({ type: 'it:state', state: { _page: { b: 'old' } }, revision: 1 })
    const shows = () => ['own', 'part', 'had'].map((id) => p.w.document.getElementById(id).textContent)
    const frame = () => new Promise((r) => p.w.requestAnimationFrame(() => r(undefined)))
    const kept: Promise<unknown>[] = [p.It.store.set('a', 'new'), p.It.store.set('o', { name: 'Ada' })]
    await frame()
    expect(shows()).toEqual(['new', 'Ada', 'old'])
    kept.push(p.It.store.set('a', null), p.It.store.set('o', {}), p.It.store.set('b', null))
    await frame()
    expect(shows()).toEqual(['Nothing yet', '', ''])
    // Both writes are refused, the second of which is sent a moment after the first
    const ends = Promise.allSettled(kept)
    const refuse = () => p.fromSite({ type: 'it:result', requestId: lastWrite(port).requestId, ok: false, error: "A page's state is at most 512 KB." })
    refuse()
    await p.advance(STORE_EVERY_MS)
    refuse()
    expect((await ends).map((end) => end.status)).toEqual(Array(5).fill('rejected'))
    expect(shows()).toEqual(['Nothing yet', '', 'old'])
  })

  test('an element under the person’s press does not go before It sends the value, and words that are typed in are left as they are', async () => {
    const p = load('<button id="b" data-it-show="!_page.gone">Go</button><p id="p" contenteditable data-it-bind="_page.note">typed here</p>')
    await read(p)
    p.answer()
    p.fromSite({ type: 'it:state', state: {}, revision: 1 })
    const { document } = p.w
    Object.defineProperty(document.getElementById('p'), 'isContentEditable', { value: true })
    const frame = () => new Promise((r) => p.w.requestAnimationFrame(() => r(undefined)))
    document.getElementById('b').dispatchEvent(new p.w.Event('pointerdown', { bubbles: true }))
    void p.It.store.set('gone', true)
    void p.It.store.set('note', 'typed')
    await frame()
    expect([document.getElementById('b').style.display, document.getElementById('p').textContent]).toEqual(['', 'typed here'])
    document.getElementById('b').dispatchEvent(new p.w.Event('pointerup', { bubbles: true }))
    void p.It.store.set('other', 1)
    await frame()
    expect(document.getElementById('b').style.display).toBe('none')
  })

  test('a write refused for coming too fast is sent again when It says, with what was set meanwhile, and nothing set is lost', async () => {
    const p = load()
    const port = p.answer()
    p.fromSite({ type: 'it:state', state: {}, revision: 1 })
    const first = p.It.store.set('a', 1)
    const second = p.It.store.set('b', 1)
    await settled()
    void p.It.store.set('b', 2)
    p.fromSite({ type: 'it:result', requestId: lastWrite(port).requestId, ok: false, error: 'Too many requests.', retryAfterMs: 900 })
    await settled()
    // Still shown, still waiting, and not sent again before the wait is over
    expect(p.It.store.get('a')).toBe(1)
    expect(p.It.store.get('b')).toBe(2)
    await p.advance(800)
    expect(writes(port)).toHaveLength(1)
    await p.advance(100)
    expect(writes(port).at(-1)).toEqual({ b: 2, a: 1 })
    p.fromSite({ type: 'it:result', requestId: lastWrite(port).requestId, ok: true, revision: 2 })
    await expect(first).resolves.toEqual({ ok: true })
    await expect(second).resolves.toEqual({ ok: true })
  })

  test('a write refused for good is not kept: its promises reject, and the page sees what It has again', async () => {
    const p = load()
    const port = p.answer()
    const told: unknown[] = []
    p.It.onState((s: any) => told.push(s._page?.draft))
    p.fromSite({ type: 'it:state', state: { _page: { draft: 'kept' } }, revision: 1 })
    const refused = p.It.store.set('draft', 'too much')
    await settled()
    expect(p.It.store.get('draft')).toBe('too much')
    p.fromSite({ type: 'it:result', requestId: lastWrite(port).requestId, ok: false, error: "A page's state is at most 512 KB." })
    await expect(refused).rejects.toThrow("A page's state is at most 512 KB.")
    expect(p.It.store.get('draft')).toBe('kept')
    expect(told).toEqual(['kept', 'kept'])
  })

  test('a value It would not take is refused when it is set, by itself, and one taken as it was then', async () => {
    const p = load()
    const port = p.answer()
    p.fromSite({ type: 'it:state', state: {}, revision: 1 })
    await expect(p.It.store.set('photo', new p.w.Blob(['x']))).rejects.toThrow('A file cannot be kept with It.store.')
    await expect(p.It.store.set('big', 'x'.repeat(40 * 1024))).rejects.toThrow('That is too large to send.')
    await expect(p.It.store.set('fn', { go() {} })).rejects.toThrow('That cannot be sent.')
    await expect(p.It.store.set('when', new p.w.Date())).rejects.toThrow('That cannot be sent.')
    const value = { points: [1, 2] }
    const fine = p.It.store.set('fine', value)
    value.points.push(3)
    await settled()
    expect(writes(port)).toEqual([{ fine: { points: [1, 2] } }])
    expect(p.It.store.get('fine')).toEqual({ points: [1, 2] })
    p.fromSite({ type: 'it:result', requestId: lastWrite(port).requestId, ok: true, revision: 2 })
    await expect(fine).resolves.toEqual({ ok: true })
  })

  test('what is set before the site has answered is held, and sent as one write once it has', async () => {
    const p = load()
    void p.It.store.set('a', 1)
    void p.It.store.set('b', 2)
    await settled()
    expect(p.It.store.get('a')).toBe(1)
    const port = p.answer()
    expect(writes(port)).toEqual([{ a: 1, b: 2 }])
  })

  test('a site whose channel takes one value at a time is sent one at a time, and what it refuses is not kept', async () => {
    const p = load()
    const port = p.answer(APP, p.w.parent, null)
    p.fromSite({ type: 'it:state', state: { _page: { b: 'was' } }, revision: 1 })
    const a = p.It.store.set('a', { n: 1 })
    const b = p.It.store.set('b', 'new')
    await settled()
    expect(port.sent.filter((m) => m.type === 'it:store').map((m) => [m.key, m.value])).toEqual([
      ['a', { n: 1 }],
      ['b', 'new'],
    ])
    const [first, second] = port.sent.filter((m) => m.type === 'it:store')
    p.fromSite({ type: 'it:result', requestId: first.requestId, ok: true })
    p.fromSite({ type: 'it:result', requestId: second.requestId, ok: false, error: 'Too many requests.' })
    await expect(a).resolves.toEqual({ ok: true })
    await expect(b).rejects.toThrow('Too many requests.')
    expect(p.It.store.get('b')).toBe('was')
    // Such a site sends the whole state each time, which is taken as it is
    p.fromSite({ type: 'it:state', state: { _page: { a: { n: 1 }, b: 'was' } }, revision: 2 })
    expect(p.It.state).toEqual({ _page: { a: { n: 1 }, b: 'was' } })
  })

  test('a value kept under a name every object has, as a state written before can hold, is the page’s own value and changes nothing else', async () => {
    const p = load()
    p.answer()
    p.fromSite({ type: 'it:state', state: JSON.parse('{"_page":{"__proto__":{"x":1},"prototype":2}}'), revision: 1 })
    expect(p.It.store.get('__proto__')).toEqual({ x: 1 })
    expect(p.It.store.get('prototype')).toBe(2)
    p.fromSite({ type: 'it:changed', revision: 2, kept: [['__proto__', null]] })
    expect(p.It.store.get('__proto__')).toBeUndefined()
    expect(p.It.state).toEqual({ _page: { prototype: 2 } })
    // Put back by a change, where the object has no such value of its own to change
    p.fromSite({ type: 'it:changed', revision: 3, kept: [['__proto__', { x: 2 }]] })
    const kept = p.It.state._page
    expect(p.It.store.get('__proto__')).toEqual({ x: 2 })
    expect(Object.getPrototypeOf(kept)).toBe(p.w.Object.prototype)
    expect(Object.keys(kept).sort()).toEqual(['__proto__', 'prototype'])
  })

  test('what changed is put together with the state that came before, and anything older is passed over', async () => {
    const p = load('<p data-it-bind="status"></p>')
    p.answer()
    const told: any[] = []
    p.It.onState((s: any) => told.push(s))
    // Before the whole state, what changed has nothing to be put with
    p.fromSite({ type: 'it:changed', revision: 4, kept: [['x', 1]] })
    expect(told).toEqual([])
    p.fromSite({ type: 'it:state', state: { status: 'one', _page: { a: 1, b: 2 } }, revision: 5 })
    const before = p.It.state
    p.fromSite({
      type: 'it:changed',
      revision: 6,
      kept: [
        ['a', null],
        ['c', 3],
      ],
    })
    expect(p.It.state).toEqual({ status: 'one', _page: { b: 2, c: 3 } })
    // A new state each time: what the page was given before is as it was
    expect(before).toEqual({ status: 'one', _page: { a: 1, b: 2 } })
    p.fromSite({ type: 'it:changed', revision: 7, state: { status: 'two' }, kept: [] })
    expect(p.It.state).toEqual({ status: 'two', _page: { b: 2, c: 3 } })
    expect(p.w.document.querySelector('p').textContent).toBe('two')
    p.fromSite({ type: 'it:changed', revision: 7, kept: [['b', 'late']] })
    p.fromSite({
      type: 'it:changed',
      revision: 8,
      kept: [
        ['b', null],
        ['c', null],
      ],
    })
    expect(p.It.state).toEqual({ status: 'two' })
    expect(told.map((s) => p.It.revision && s.status)).toEqual(['one', 'one', 'two', 'two'])
  })
})

describe('the browser’s storage, which a sandboxed page has none of', () => {
  /** A page as a sandbox leaves it: reading either storage throws. */
  const sandboxed = (w: any) => {
    for (const name of ['localStorage', 'sessionStorage'])
      Object.defineProperty(w, name, {
        configurable: true,
        get() {
          throw new w.DOMException('The document is sandboxed.', 'SecurityError')
        },
      })
  }

  test('where reading it throws, a page finds one in its place that keeps what it is given while the page is open', async () => {
    const p = load('', sandboxed)
    // What a page written without a thought for the sandbox does on its first line
    const first = p.w.eval(`
      localStorage.setItem('draft', 'hello')
      const theme = localStorage.getItem('theme') || 'light'
      sessionStorage.step = 3
      ;[localStorage.getItem('draft'), theme, sessionStorage.getItem('step'), localStorage.length, sessionStorage.length]
    `)
    expect([...first]).toEqual(['hello', 'light', '3', 1, 1])
    const local = p.w.localStorage
    // The whole of what a storage does: every value is text, a missing one is null
    local.setItem('n', 7)
    local.setItem('o', { a: 1 })
    expect([local.getItem('n'), local.getItem('o'), local.getItem('missing'), local.length]).toEqual(['7', '[object Object]', null, 3])
    expect([local.key(0), local.key(2), local.key(3)]).toEqual(['draft', 'o', null])
    // Read and written as an object too
    local.theme = 'dark'
    expect([local.theme, local.draft, local.getItem('theme'), 'theme' in local, 'nothing' in local, local.nothing]).toEqual([
      'dark',
      'hello',
      'dark',
      true,
      false,
      undefined,
    ])
    expect(Object.keys(local)).toEqual(['draft', 'n', 'o', 'theme'])
    expect(JSON.parse(JSON.stringify(local))).toEqual({ draft: 'hello', n: '7', o: '[object Object]', theme: 'dark' })
    delete local.theme
    local.removeItem('n')
    local.removeItem('never there')
    expect([local.getItem('theme'), local.getItem('n'), local.length]).toEqual([null, null, 2])
    // The two are apart, as the real ones are
    expect([p.w.sessionStorage.getItem('draft'), local.getItem('step')]).toEqual([null, null])
    local.clear()
    expect([local.length, local.getItem('draft'), p.w.sessionStorage.getItem('step')]).toEqual([0, null, '3'])
    // A name that is one of its own methods' is kept like any other, and the method still works
    local.setItem('getItem', 'a value')
    expect([local.getItem('getItem'), typeof local.getItem, local.length]).toEqual(['a value', 'function', 1])
    // Nothing is kept past the page: another document begins with nothing
    expect(load('', sandboxed).w.localStorage.length).toBe(0)
  })

  test('where the browser’s own works, it is left as it is', async () => {
    const p = load()
    expect(p.w.localStorage).toBeInstanceOf(p.w.Storage)
    expect(p.w.sessionStorage).toBeInstanceOf(p.w.Storage)
    // And only what throws is stood in for
    const half = load('', (w) =>
      Object.defineProperty(w, 'localStorage', {
        configurable: true,
        get() {
          throw new w.DOMException('The document is sandboxed.', 'SecurityError')
        },
      }),
    )
    expect(half.w.localStorage).not.toBeInstanceOf(half.w.Storage)
    expect(half.w.sessionStorage).toBeInstanceOf(half.w.Storage)
  })
})

describe('what the script writes to the console', () => {
  test('when a page’s own handler throws, only that it threw, and nothing of what it threw', async () => {
    const p = load('<b data-it-bind="status"></b>')
    const port = p.answer()
    const said: unknown[][] = []
    p.w.console.error = (...args: unknown[]) => said.push(args)
    // Whatever the script lets past it reaches the browser's own report of errors
    const escaped: unknown[] = []
    p.w.addEventListener('error', (e: { error?: unknown; preventDefault(): void }) => {
      escaped.push(e.error)
      e.preventDefault()
    })
    // A handler that throws the whole state, one that throws an error whose words hold a draft,
    // and one whose error is named by the page: an error's name is the page's to set too
    p.It.onState((s: unknown) => {
      throw s
    })
    p.It.onState(() => {
      throw new p.w.TypeError('draft: a private note for acme')
    })
    p.It.onState(() => {
      throw Object.assign(new p.w.Error('ordinary'), { name: 'a private note for acme' })
    })
    const heard: unknown[] = []
    p.It.onState((s: unknown) => heard.push(s))
    p.fromSite({ type: 'it:state', state: { status: 'private status', draft: 'a private note for acme' }, revision: 2 })
    // The handlers after the ones that threw still ran
    expect(heard).toHaveLength(1)
    expect(said).toHaveLength(3)
    expect(JSON.stringify(said)).not.toMatch(/private|acme|draft/)
    expect(said.every((line) => line.length === 1 && line[0] === '[It] an onState handler threw')).toBe(true)
    // A handler added once the state is already there is called by itself a moment later, and
    // what it throws is held in the same way
    p.It.onState(() => {
      throw new p.w.Error('a private note for acme, late')
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(said).toHaveLength(4)
    expect(JSON.stringify(said)).not.toMatch(/private|acme|draft/)
    expect(escaped).toEqual([])
    // A handler that answers later, and fails then, is held the same way: nothing it failed
    // with is left for the browser to report as a failure nobody dealt with
    const unhandled: unknown[] = []
    p.w.addEventListener('unhandledrejection', (e: { reason?: unknown; preventDefault(): void }) => {
      unhandled.push(e.reason)
      e.preventDefault()
    })
    p.It.onState(async () => {
      await Promise.resolve()
      throw new p.w.Error('a private note for acme, later still')
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(said).toHaveLength(5)
    expect(said.every((line) => line.length === 1 && line[0] === '[It] an onState handler threw')).toBe(true)
    expect(unhandled).toEqual([])
    // That a handler failed is said to the site, which says it above the page and to the page's agent: in
    // this program's own words, with nothing of what was thrown, and only the first few times
    const faults = (port.sent as { type: string; message?: string }[]).filter((m) => m.type === 'it:fault')
    expect(faults).toHaveLength(3)
    expect(new Set(faults.map((m) => m.message))).toEqual(
      new Set(['A function the page gave to It.onState failed, so the page may not show what its state says']),
    )
    expect(JSON.stringify(faults)).not.toMatch(/private|acme|draft/)
  })
})

describe('fullscreen', () => {
  /**
   * A browser's own fullscreen, stood in for, since the stand-in browser has none. `enabled` is
   * what the browser says of the page's frame: Safari says no, though the site can go fullscreen.
   * `webkit` gives it the older names as well, as Safari and Chrome have them.
   */
  function browserFullscreen(w: any, { enabled = false, webkit = false } = {}) {
    const browser = { element: null as unknown, asked: [] as { how: string; of: unknown }[] }
    const element = w.Element.prototype
    const document = w.Document.prototype
    element.requestFullscreen = function () {
      browser.asked.push({ how: 'requestFullscreen', of: this })
      browser.element = this
      return Promise.resolve()
    }
    document.exitFullscreen = function () {
      browser.asked.push({ how: 'exitFullscreen', of: this })
      browser.element = null
      return Promise.resolve()
    }
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => browser.element })
    Object.defineProperty(document, 'fullscreen', { configurable: true, get: () => browser.element !== null })
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => enabled })
    if (webkit) {
      element.webkitRequestFullscreen = function () {
        browser.asked.push({ how: 'webkitRequestFullscreen', of: this })
      }
      document.webkitExitFullscreen = function () {
        browser.asked.push({ how: 'webkitExitFullscreen', of: this })
      }
      Object.defineProperty(document, 'webkitFullscreenElement', { configurable: true, get: () => browser.element })
      for (const what of ['change', 'error']) Object.defineProperty(document, `onwebkitfullscreen${what}`, { configurable: true, writable: true, value: null })
    }
    return browser
  }
  /** A page in a browser with fullscreen, its port from the site, and the site having said what its fullscreen is. */
  function loaded(options: { enabled?: boolean; webkit?: boolean; site?: { on: boolean; enabled: boolean } | null; also?: (w: any) => void } = {}) {
    let browser: ReturnType<typeof browserFullscreen> | undefined
    const p = load('<video id="film"></video>', (w) => {
      browser = browserFullscreen(w, options)
      options.also?.(w)
    })
    const port = p.answer()
    const site = options.site === undefined ? { on: false, enabled: true } : options.site
    if (site) p.fromSite({ type: 'it:fullscreen', ...site })
    const heard: string[] = []
    for (const kind of ['fullscreenchange', 'fullscreenerror', 'webkitfullscreenchange', 'webkitfullscreenerror'])
      p.w.document.addEventListener(kind, (e: Event) =>
        heard.push(`${kind} at ${e.target === p.w.document ? 'the document' : (e.target as Element).localName}`),
      )
    /** What the page asked the site for on the window, which is where a request for fullscreen goes. */
    const asked = () => p.hellos.filter((m) => m.type === 'it:fullscreen')
    /** The site answers the last request on the channel. */
    const answer = (ok = true) => {
      const last = asked().at(-1)
      p.fromSite(
        ok
          ? { type: 'it:result', requestId: last.requestId, ok: true }
          : { type: 'it:result', requestId: last.requestId, ok: false, error: 'The browser did not go fullscreen.' },
      )
    }
    return { ...p, browser: browser!, port, asked, answer, heard, d: p.w.document }
  }

  test('a page’s own request for its document goes to It on the window, and the page then reads It’s fullscreen as its own', async () => {
    const p = loaded()
    // The browser would not let the page's frame go fullscreen. The site can, so the page is told it can
    expect(p.d.fullscreenEnabled).toBe(true)
    const entered = p.d.documentElement.requestFullscreen()
    expect(p.asked()).toEqual([{ type: 'it:fullscreen', requestId: expect.any(String), on: true }])
    expect(p.browser.asked).toEqual([])
    // Nothing on the channel: Safari would not carry the click across it
    expect(p.port.sent.filter((m) => m.type === 'it:fullscreen')).toEqual([])
    expect(p.d.fullscreenElement).toBeNull()
    p.fromSite({ type: 'it:fullscreen', on: true, enabled: true })
    p.answer()
    await expect(entered).resolves.toBeUndefined()
    expect(p.d.fullscreenElement).toBe(p.d.documentElement)
    expect(p.d.fullscreen).toBe(true)
    expect(p.It.isFullscreen).toBe(true)
    expect(p.heard).toEqual(['fullscreenchange at html'])
    // And leaving it, which is asked of It as well
    const left = p.d.exitFullscreen()
    expect(p.asked().at(-1)).toMatchObject({ on: false })
    p.answer()
    await expect(left).resolves.toBeUndefined()
    expect(p.d.fullscreenElement).toBeNull()
    expect(p.It.isFullscreen).toBe(false)
    expect(p.heard).toEqual(['fullscreenchange at html', 'fullscreenchange at html'])
    expect(p.browser.asked).toEqual([])
  })

  test('a request for the page’s body goes to It too, and the body is what the page reads as fullscreen', async () => {
    const p = loaded()
    const entered = p.d.body.requestFullscreen()
    p.answer()
    await entered
    expect(p.d.fullscreenElement).toBe(p.d.body)
    expect(p.heard).toEqual(['fullscreenchange at body'])
    // Whichever order the site's word and its answer come in
    p.fromSite({ type: 'it:fullscreen', on: true, enabled: true })
    expect(p.heard).toEqual(['fullscreenchange at body'])
  })

  test('the page hears of the change before its request resolves, though the site said that it changed after answering', async () => {
    const p = loaded()
    const order: string[] = []
    p.d.addEventListener('fullscreenchange', () => order.push('change'))
    const entered = p.d.documentElement.requestFullscreen().then(() => order.push('resolved'))
    p.answer()
    p.fromSite({ type: 'it:fullscreen', on: true, enabled: true })
    await entered
    expect(order).toEqual(['change', 'resolved'])
  })

  test('a request for any other element, such as a film, goes to It as well, and the element fills the page’s frame until It leaves fullscreen', async () => {
    const p = loaded()
    const film = p.d.getElementById('film')
    const entered = film.requestFullscreen()
    expect(p.asked()).toEqual([{ type: 'it:fullscreen', requestId: expect.any(String), on: true }])
    p.answer()
    await entered
    // Never the browser's own, which would draw the page's frame over It's bar
    expect(p.browser.asked).toEqual([])
    expect(p.d.fullscreenElement).toBe(film)
    expect(p.heard).toEqual(['fullscreenchange at video'])
    // Laid over the rest of the page, as large as the frame: the stand-in browser has no top layer for it
    const laid = p.w.getComputedStyle(film)
    expect([laid.position, laid.width, laid.height, laid.zIndex]).toEqual(['fixed', '100%', '100%', '2147483647'])
    const left = p.d.exitFullscreen()
    p.answer()
    await left
    expect(p.d.fullscreenElement).toBeNull()
    expect(p.w.getComputedStyle(film).position).not.toBe('fixed')
    expect(p.heard).toEqual(['fullscreenchange at video', 'fullscreenchange at video'])
  })

  test('where the browser has a top layer for the page, the element is put there to fill the frame, and taken out again', async () => {
    const shown: string[] = []
    const p = loaded({
      also: (w) => {
        w.HTMLElement.prototype.showPopover = function () {
          shown.push(`shown ${this.localName} as ${this.getAttribute('popover')}`)
        }
        w.HTMLElement.prototype.hidePopover = function () {
          shown.push(`hidden ${this.localName}`)
        }
      },
    })
    const film = p.d.getElementById('film')
    const entered = film.requestFullscreen()
    p.answer()
    await entered
    expect(shown).toEqual(['shown video as manual'])
    const left = p.d.exitFullscreen()
    p.answer()
    await left
    expect(shown).toEqual(['shown video as manual', 'hidden video'])
    expect(film.hasAttribute('popover')).toBe(false)
  })

  test('an element inside a shadow root fills the frame too: its size goes in its own style, and its look in that shadow root, and both go when fullscreen ends', async () => {
    const p = loaded()
    const host = p.d.body.appendChild(p.d.createElement('div'))
    const shadow = host.attachShadow({ mode: 'closed' })
    const player = shadow.appendChild(p.d.createElement('div'))
    const entered = player.requestFullscreen()
    p.answer()
    await entered
    expect([player.style.getPropertyValue('position'), player.style.getPropertyValue('width'), player.style.getPropertyValue('height')]).toEqual([
      'fixed',
      '100%',
      '100%',
    ])
    expect(player.style.getPropertyPriority('width')).toBe('important')
    // What a stylesheet of the document cannot reach, one in the shadow root does
    expect(shadow.querySelector('style')?.textContent).toContain('[data-it-fullscreen]')
    const left = p.d.exitFullscreen()
    p.answer()
    await left
    expect(shadow.querySelector('style')).toBeNull()
    expect([player.getAttribute('style'), player.style.length]).toEqual([null, 0])
  })

  test('an element whose own style says its size with !important fills the frame all the same, and gets exactly that style back', async () => {
    const p = loaded()
    const boxed = p.d.body.appendChild(p.d.createElement('div'))
    boxed.setAttribute('style', 'width: 160px !important; height: 90px !important; color: red; margin-top: 4px')
    const before = ['width', 'height', 'color', 'margin-top'].map((name) => [name, boxed.style.getPropertyValue(name), boxed.style.getPropertyPriority(name)])
    const entered = boxed.requestFullscreen()
    p.answer()
    await entered
    expect([boxed.style.getPropertyValue('width'), boxed.style.getPropertyPriority('width')]).toEqual(['100%', 'important'])
    expect([boxed.style.getPropertyValue('height'), boxed.style.getPropertyPriority('height')]).toEqual(['100%', 'important'])
    expect(boxed.style.getPropertyValue('margin-top')).toBe('0px')
    // Nothing It does not need is touched
    expect(boxed.style.getPropertyValue('color')).toBe('red')
    const left = p.d.exitFullscreen()
    p.answer()
    await left
    expect(['width', 'height', 'color', 'margin-top'].map((name) => [name, boxed.style.getPropertyValue(name), boxed.style.getPropertyPriority(name)])).toEqual(
      before,
    )
    // And nothing of It's is left in the document
    expect([...p.d.querySelectorAll('style')].filter((el: Element) => el.textContent?.includes('data-it-fullscreen'))).toEqual([])
  })

  test('what the browser makes fullscreen in the page by itself is left at once, and asked of It instead', async () => {
    const p = loaded()
    p.fromSite({ type: 'it:fullscreen', on: true, enabled: true })
    const film = p.d.getElementById('film')
    // As a film's own controls would, with no request of the page's
    p.browser.element = film
    p.d.dispatchEvent(new p.w.Event('fullscreenchange'))
    await new Promise((r) => setImmediate(r))
    expect(p.browser.asked).toEqual([{ how: 'exitFullscreen', of: p.d }])
    expect(p.browser.element).toBeNull()
    // It was fullscreen already, so the film now fills the page's frame beneath It's bar
    expect(p.d.fullscreenElement).toBe(film)
    expect(film.hasAttribute('data-it-fullscreen')).toBe(true)
  })

  test('where It could not leave fullscreen after the page removed its element, the page goes by what the site says It is', async () => {
    const p = loaded()
    const film = p.d.getElementById('film')
    const entered = film.requestFullscreen()
    p.answer()
    await entered
    film.remove()
    await new Promise((r) => setImmediate(r))
    // The page was told at once that fullscreen ended, and It was asked to leave
    expect(p.d.fullscreenElement).toBeNull()
    expect(p.asked().map((m) => m.on)).toEqual([true, false])
    // The site could not, and says It is fullscreen still
    p.answer(false)
    p.fromSite({ type: 'it:fullscreen', on: true, enabled: true })
    expect(p.d.fullscreenElement).toBe(p.d.documentElement)
    expect(p.It.isFullscreen).toBe(true)
    expect(p.heard).toEqual(['fullscreenchange at video', 'fullscreenchange at the document', 'fullscreenerror at html', 'fullscreenchange at html'])
  })

  test('a request for another element while It is fullscreen moves fullscreen to it, and the page hears so', async () => {
    const p = loaded()
    p.fromSite({ type: 'it:fullscreen', on: true, enabled: true })
    expect(p.d.fullscreenElement).toBe(p.d.documentElement)
    await p.d.body.requestFullscreen()
    expect(p.d.fullscreenElement).toBe(p.d.body)
    const film = p.d.getElementById('film')
    await film.requestFullscreen()
    expect(p.d.fullscreenElement).toBe(film)
    expect(p.heard).toEqual(['fullscreenchange at html', 'fullscreenchange at body', 'fullscreenchange at video'])
    // Nothing more was asked of the site, which is fullscreen already
    expect(p.asked()).toEqual([])
    // And the same element again changes nothing
    await film.requestFullscreen()
    expect(p.heard).toHaveLength(3)
  })

  test('what the page reads as fullscreen carries an attribute to style it by, since the browser’s :fullscreen never matches in the page', async () => {
    const p = loaded()
    const marked = () => [...p.d.querySelectorAll('[data-it-fullscreen]')].map((el: Element) => el.localName)
    expect(marked()).toEqual([])
    p.fromSite({ type: 'it:fullscreen', on: true, enabled: true })
    expect(marked()).toEqual(['html'])
    await p.d.body.requestFullscreen()
    expect(marked()).toEqual(['body'])
    p.fromSite({ type: 'it:fullscreen', on: false, enabled: true })
    expect(marked()).toEqual([])
  })

  test('a refusal rejects as a browser’s does, with why, and the page’s listeners hear of it', async () => {
    const p = loaded()
    const entered = p.d.documentElement.requestFullscreen()
    p.answer(false)
    await expect(entered).rejects.toThrow(p.w.TypeError)
    await expect(entered).rejects.toThrow('The browser did not go fullscreen.')
    expect(p.heard).toEqual(['fullscreenerror at html'])
    expect(p.d.fullscreenElement).toBeNull()
  })

  test('where the browser has no fullscreen, as on an iPhone, a request is refused at once and the page is told there is none', async () => {
    const p = loaded({ site: { on: false, enabled: false } })
    expect(p.d.fullscreenEnabled).toBe(false)
    await expect(p.It.fullscreen()).rejects.toThrow('This browser has no fullscreen.')
    await expect(p.d.documentElement.requestFullscreen()).rejects.toThrow(p.w.TypeError)
    expect(p.asked()).toEqual([])
  })

  test('before the site has said what its fullscreen is, and where it is a site that never says, the browser is asked', async () => {
    const p = loaded({ site: null, enabled: true })
    expect(p.d.fullscreenEnabled).toBe(true)
    await p.d.documentElement.requestFullscreen()
    await p.It.fullscreen()
    expect(p.browser.asked.map((a) => a.how)).toEqual(['requestFullscreen', 'requestFullscreen'])
    expect(p.It.isFullscreen).toBe(true)
    await p.It.exitFullscreen()
    expect(p.browser.asked.at(-1)!.how).toBe('exitFullscreen')
    expect(p.asked()).toEqual([])
  })

  test('It.fullscreen and It.exitFullscreen ask It, and leaving where It is not fullscreen asks nothing', async () => {
    const p = loaded()
    await p.It.exitFullscreen()
    expect(p.asked()).toEqual([])
    const entered = p.It.fullscreen()
    p.answer()
    await entered
    expect(p.It.isFullscreen).toBe(true)
    // Asked again while It is fullscreen: nothing to ask
    await p.It.fullscreen()
    expect(p.asked()).toHaveLength(1)
    const left = p.It.exitFullscreen()
    p.answer()
    await left
    expect(p.asked().map((m) => m.on)).toEqual([true, false])
    expect(p.It.isFullscreen).toBe(false)
  })

  test('fullscreen from It’s bar is the page’s too: the page hears it, reads it, and can leave it', async () => {
    const p = loaded({ webkit: true })
    p.fromSite({ type: 'it:fullscreen', on: true, enabled: true })
    expect(p.heard).toEqual(['fullscreenchange at html', 'webkitfullscreenchange at html'])
    expect(p.d.fullscreenElement).toBe(p.d.documentElement)
    expect(p.d.webkitFullscreenElement).toBe(p.d.documentElement)
    p.d.exitFullscreen()
    expect(p.asked()).toEqual([{ type: 'it:fullscreen', requestId: expect.any(String), on: false }])
    p.fromSite({ type: 'it:fullscreen', on: false, enabled: true })
    expect(p.d.fullscreenElement).toBeNull()
    expect(p.heard).toHaveLength(4)
  })

  test('the older names go to It as well, answer nothing, and say what became of the request by their events', async () => {
    const p = loaded({ webkit: true })
    expect(p.d.documentElement.webkitRequestFullscreen()).toBeUndefined()
    p.answer(false)
    await new Promise((r) => setImmediate(r))
    expect(p.heard).toEqual(['fullscreenerror at html', 'webkitfullscreenerror at html'])
    expect(p.d.documentElement.webkitRequestFullscreen()).toBeUndefined()
    p.answer()
    expect(p.d.webkitFullscreenElement).toBe(p.d.documentElement)
    expect(p.d.webkitExitFullscreen()).toBeUndefined()
    expect(p.asked().map((m) => m.on)).toEqual([true, true, false])
    expect(p.browser.asked).toEqual([])
    // Nothing is left unhandled that would be said above the page as its script failing
    await new Promise((r) => setImmediate(r))
    expect(p.port.sent.filter((m) => m.type === 'it:fault')).toEqual([])
  })
})

describe('the script itself', () => {
  test('says whose it is and under what terms, in its first line', () => {
    expect(RUNTIME.split('\n')[0]).toMatch(/^\/\*! It\. Copyright \(c\) 2026 Aaryan Kapoor\. Source-available under the Sustainable Use License 1\.0/)
  })
})

// Sound, live: the site sends the microphone's sound in pieces, and the page's script plays each
// into a stream the page holds. What a browser makes sound with is stood in for by one that
// writes down what it was asked to play and when, and says whether it runs or was closed.
/** What stands in for a browser's sound in a page: whether it starts by itself, when asked, or not at all, as in a page nobody has clicked in. */
function soundIn(w: any, starts: 'at once' | 'when asked' | 'never' = 'when asked', under = 'AudioContext') {
  /** Each piece it was asked to play: when, by its own clock, how many samples, at how many a second, and the first of them. */
  const played: { at: number; samples: number; rate: number; first: number }[] = []
  const tracks = [{ kind: 'audio', stopped: false, stop: () => (tracks[0]!.stopped = true) }]
  const made: { state: string; currentTime: number }[] = []
  w[under] = class {
    state = starts === 'at once' ? 'running' : 'suspended'
    /** Its own clock, in seconds, which the test moves. */
    currentTime = 0
    constructor() {
      made.push(this)
    }
    // A browser that will not start sound leaves whoever asked waiting, and says nothing
    resume() {
      if (starts === 'never') return new Promise<void>(() => {})
      this.state = 'running'
      return Promise.resolve()
    }
    close() {
      this.state = 'closed'
      return Promise.resolve()
    }
    createMediaStreamDestination() {
      return { stream: { getTracks: () => tracks, getAudioTracks: () => tracks } }
    }
    createBuffer(_channels: number, length: number, rate: number) {
      // A rate no browser plays
      if (rate < 3000) throw new Error('NotSupportedError')
      const data = new Float32Array(length)
      return { duration: length / rate, length, rate, getChannelData: () => data }
    }
    createBufferSource() {
      const source = {
        buffer: null as { length: number; rate: number; getChannelData: () => Float32Array } | null,
        connect() {},
        start(at: number) {
          played.push({ at, samples: source.buffer!.length, rate: source.buffer!.rate, first: source.buffer!.getChannelData()[0]! })
        },
      }
      return source
    }
  }
  return { played, tracks, made }
}
/** Lets what waits on a promise go on, as a browser does between two things it is told. */
const settled = () => new Promise((resolve) => setImmediate(resolve))
/** A piece of sound as the site sends one: so many samples, each of them this loud. */
const samplesOf = (count = 960, each = 0.25) => new Float32Array(count).fill(each)

describe('the microphone, live in a page', () => {
  /** The microphone opened, and the site's answer given. */
  async function opened(starts: Parameters<typeof soundIn>[1] = 'when asked') {
    const p = load()
    const sound = soundIn(p.w, starts)
    const opening = p.It.microphone({ echoCancellation: false })
    const port = p.answer()
    // What plays the sound is started before the site is asked anything
    await settled()
    const asked = port.sent[0]
    p.fromSite({ type: 'it:result', requestId: asked.requestId, ok: true, sound: { sampleRate: 48_000 } })
    const mic = await opening
    const heard = (chunk: number, samples: unknown = samplesOf(), sampleRate = 48_000) =>
      p.fromSite({ type: 'it:microphone-sound', microphone: asked.microphone, chunk, sampleRate, samples })
    const taken = () => port.sent.filter((m) => m.type === 'it:microphone-heard').map((m) => m.chunk)
    return { p, ...sound, port, asked, mic, heard, taken }
  }

  test('is asked for under an id the page names it by, with what was asked of the microphone, and gives the stream once it is open, with how many samples of sound there are in a second', async () => {
    const { asked, mic, tracks, made } = await opened()
    expect(asked).toMatchObject({ type: 'it:microphone', audio: { echoCancellation: false } })
    expect(typeof asked.microphone).toBe('string')
    expect(asked.microphone.length).toBeGreaterThan(8)
    expect(mic.stream.getTracks()).toBe(tracks)
    expect(mic.state).toBe('live')
    expect(mic.sampleRate).toBe(48_000)
    // One thing makes its sound, started as it was called
    expect(made.map((m) => m.state)).toEqual(['running'])
  })

  test('asks the microphone for plain switches alone, whatever else the page gives it', async () => {
    const p = load()
    soundIn(p.w)
    void p.It.microphone({ noiseSuppression: true, autoGainControl: 'yes', deviceId: 'the-one-in-the-next-room', sampleRate: 8000 })
    const port = p.answer()
    await settled()
    expect(port.sent[0].audio).toEqual({ noiseSuppression: true })
  })

  test('plays each piece straight after the one before into the stream, hands it to onsound, and says it took it, a piece that came before the answer among them', async () => {
    const p = load()
    const { played } = soundIn(p.w)
    const opening = p.It.microphone()
    const port = p.answer()
    await settled()
    const named = port.sent[0].microphone
    p.fromSite({ type: 'it:microphone-sound', microphone: named, chunk: 1, sampleRate: 48_000, samples: samplesOf(960, 0.5) })
    // A moment from now, so that the next has come by the time it is due
    expect(played).toEqual([{ at: 0.04, samples: 960, rate: 48_000, first: 0.5 }])
    p.fromSite({ type: 'it:result', requestId: port.sent[0].requestId, ok: true, sound: { sampleRate: 48_000 } })
    const mic = await opening
    const given: unknown[][] = []
    mic.onsound = (samples: Float32Array, rate: number) => given.push([samples.length, samples[0], rate])
    p.fromSite({ type: 'it:microphone-sound', microphone: named, chunk: 2, sampleRate: 48_000, samples: samplesOf(960, 0.25) })
    expect(played).toHaveLength(2)
    expect(played[1]).toMatchObject({ samples: 960, first: 0.25 })
    // With no gap between the two, and none of the second over the first
    expect(played[1]!.at).toBeCloseTo(0.04 + 960 / 48_000, 10)
    expect(given).toEqual([[960, 0.25, 48_000]])
    expect(port.sent.filter((m) => m.type === 'it:microphone-heard')).toEqual([
      { type: 'it:microphone-heard', microphone: named, chunk: 1 },
      { type: 'it:microphone-heard', microphone: named, chunk: 2 },
    ])
  })

  test('says how many samples there are in a second as the sound itself says it, where that is not what the site answered with', async () => {
    const { mic, heard } = await opened()
    heard(1, samplesOf(882), 44_100)
    expect(mic.sampleRate).toBe(44_100)
  })

  test('a piece that comes after a gap is played a moment from now, and never at a moment that has passed', async () => {
    const { played, made, heard } = await opened()
    heard(1)
    // Three seconds with nothing sent, as while the screen did not show It
    made[0]!.currentTime = 3
    heard(2)
    expect(played.map((piece) => piece.at)).toEqual([0.04, 3.04])
  })

  test('pieces that come in a rush do not leave the page hearing later and later: past a fifth of a second waiting, a piece is passed over, and still said to be taken', async () => {
    const { played, made, heard, taken } = await opened()
    // A tenth of a second of sound to a piece, four of them at once
    for (let chunk = 1; chunk <= 4; chunk++) heard(chunk, samplesOf(4800))
    expect(played.map((piece) => Number(piece.at.toFixed(2)))).toEqual([0.04, 0.14])
    expect(taken()).toEqual([1, 2, 3, 4])
    // Once what was waiting has played, the next piece is
    made[0]!.currentTime = 0.1
    heard(5, samplesOf(4800))
    expect(played.map((piece) => Number(piece.at.toFixed(2)))).toEqual([0.04, 0.14, 0.24])
  })

  test('what is sent as sound and is no run of samples, or is longer than any piece, is not played, and neither is a piece at a rate the browser cannot play; each is still said to be taken', async () => {
    const { p, played, port, asked, heard, taken } = await opened()
    heard(1, null)
    heard(2, 'sound')
    heard(3, samplesOf(0))
    heard(4, samplesOf(16_385))
    heard(5, samplesOf(), 0)
    heard(6, samplesOf(), 1000)
    expect(played).toEqual([])
    expect(taken()).toEqual([1, 2, 3, 4, 5, 6])
    heard(7, samplesOf(16_384))
    expect(played).toHaveLength(1)
    // Sound for a microphone the page does not hold is let go, and nothing is said of it
    p.fromSite({ type: 'it:microphone-sound', microphone: 'another', chunk: 1, sampleRate: 48_000, samples: samplesOf() })
    expect(played).toHaveLength(1)
    expect(port.sent.filter((m) => m.type === 'it:microphone-heard' && m.microphone !== asked.microphone)).toEqual([])
  })

  test('ends, and says so in words, when the site lets its channel go, though the site’s word on the channel comes after that or never', async () => {
    const { p, mic, tracks, made } = await opened()
    const told: unknown[][] = []
    mic.onchange = (state: string, why?: string) => told.push([state, why])
    p.w.dispatchEvent(Object.assign(new p.w.Event('message'), { origin: APP, source: p.w.parent, data: { type: 'it:gone' }, ports: [] }))
    expect(told).toEqual([
      [
        'ended',
        'The page’s frame loaded a document after the microphone was opened, and It could not tell that this page was still the one in it, so It closed the microphone.',
      ],
    ])
    expect(mic.state).toBe('ended')
    expect(tracks[0]!.stopped).toBe(true)
    expect(made[0]!.state).toBe('closed')
  })

  test('a page’s onsound handler that throws still has the piece played and said taken, and the console says only that it threw', async () => {
    const { p, played, mic, heard, taken } = await opened()
    const said: unknown[][] = []
    p.w.console.error = (...args: unknown[]) => said.push(args)
    mic.onsound = () => {
      throw new Error('e2e-private-secret')
    }
    heard(1)
    expect(played).toHaveLength(1)
    expect(taken()).toEqual([1])
    expect(said).toEqual([['[It] a microphone’s onsound handler threw']])
  })

  test('is told in words when the document that opened it is no longer the one in the frame', async () => {
    const { p, asked, mic, tracks, made } = await opened()
    const told: unknown[][] = []
    mic.onchange = (state: string, why?: string) => told.push([state, why])
    p.fromSite({ type: 'it:microphone-state', microphone: asked.microphone, state: 'ended', why: 'replaced' })
    expect(told).toEqual([
      [
        'ended',
        'The page’s frame loaded a document after the microphone was opened, and It could not tell that this page was still the one in it, so It closed the microphone.',
      ],
    ])
    expect(tracks[0]!.stopped).toBe(true)
    expect(made[0]!.state).toBe('closed')
  })

  test('is told when it pauses, goes on and ends, with why in words, and once ended its stream is stopped, what made its sound is closed, and nothing more is played', async () => {
    const { p, port, asked, mic, tracks, made, played, heard, taken } = await opened()
    const told: unknown[][] = []
    mic.onchange = (state: string, why?: string) => told.push([state, why])
    p.fromSite({ type: 'it:microphone-state', microphone: asked.microphone, state: 'paused' })
    expect(mic.state).toBe('paused')
    p.fromSite({ type: 'it:microphone-state', microphone: asked.microphone, state: 'live' })
    p.fromSite({ type: 'it:microphone-state', microphone: asked.microphone, state: 'ended', why: 'person' })
    expect(told).toEqual([
      ['paused', undefined],
      ['live', undefined],
      ['ended', 'The person stopped the microphone in It’s bar.'],
    ])
    expect(mic.state).toBe('ended')
    expect(tracks[0]!.stopped).toBe(true)
    expect(made[0]!.state).toBe('closed')
    heard(1)
    expect(played).toEqual([])
    expect(taken()).toEqual([])
    // Said again, it is not told again; and stopped after it ended, nothing more is asked of the site
    p.fromSite({ type: 'it:microphone-state', microphone: asked.microphone, state: 'ended', why: 'device' })
    expect(told).toHaveLength(3)
    await mic.stop()
    expect(port.sent.filter((m) => m.type === 'it:microphone-stop')).toEqual([])
  })

  test('each reason it ended for is said in words of its own', async () => {
    const said: Record<string, string> = {}
    for (const why of ['person', 'taken_back', 'not_shown', 'device', 'taken_over']) {
      const { p, asked, mic } = await opened()
      mic.onchange = (_state: string, words?: string) => (said[why] = words ?? '')
      p.fromSite({ type: 'it:microphone-state', microphone: asked.microphone, state: 'ended', why })
    }
    expect(said).toEqual({
      person: 'The person stopped the microphone in It’s bar.',
      taken_back: 'The person took back what they had allowed this page.',
      not_shown: 'The page was closed while the microphone was live.',
      device: 'The microphone stopped giving sound.',
      taken_over: 'Another conversation took this page over.',
    })
  })

  test('a page’s onchange handler that throws changes nothing of what the microphone is, and the console says only that it threw', async () => {
    const { p, asked, mic } = await opened()
    const said: unknown[][] = []
    p.w.console.error = (...args: unknown[]) => said.push(args)
    mic.onchange = () => {
      throw new Error('e2e-private-secret')
    }
    p.fromSite({ type: 'it:microphone-state', microphone: asked.microphone, state: 'paused' })
    expect(mic.state).toBe('paused')
    expect(said).toEqual([['[It] a microphone’s onchange handler threw']])
  })

  test('stop closes the microphone at the site and ends the stream, and resolves where the site had closed it already', async () => {
    const { p, port, asked, mic, tracks, made } = await opened()
    const stopping = mic.stop()
    expect(mic.state).toBe('ended')
    expect(tracks[0]!.stopped).toBe(true)
    expect(made[0]!.state).toBe('closed')
    const stop = port.sent.find((m) => m.type === 'it:microphone-stop')
    expect(stop).toMatchObject({ microphone: asked.microphone })
    p.fromSite({ type: 'it:result', requestId: stop.requestId, ok: false, error: 'That microphone is not open.' })
    await expect(stopping).resolves.toBeUndefined()
  })

  test('refused, it rejects with the site’s own reason, and its stream is stopped and what made its sound closed', async () => {
    const p = load()
    const { tracks, made } = soundIn(p.w)
    const opening = p.It.microphone()
    const port = p.answer()
    await settled()
    p.fromSite({
      type: 'it:result',
      requestId: port.sent[0].requestId,
      ok: false,
      error: 'The person did not allow this page to use the microphone on this screen.',
    })
    await expect(opening).rejects.toThrow('The person did not allow this page to use the microphone on this screen.')
    expect(tracks[0]!.stopped).toBe(true)
    expect(made[0]!.state).toBe('closed')
  })

  test('ended by the site before its answer came, it rejects with why rather than giving a microphone that is over', async () => {
    const p = load()
    soundIn(p.w)
    const opening = p.It.microphone()
    const port = p.answer()
    await settled()
    p.fromSite({ type: 'it:microphone-state', microphone: port.sent[0].microphone, state: 'ended', why: 'device' })
    p.fromSite({ type: 'it:result', requestId: port.sent[0].requestId, ok: true, sound: { sampleRate: 48_000 } })
    await expect(opening).rejects.toThrow('The microphone stopped giving sound.')
  })

  test('in a page nobody has clicked or typed in, where the browser will not start sound, it is refused after a moment with a sentence that says to call it from a click, and the site is asked nothing', async () => {
    const p = load()
    const { made } = soundIn(p.w, 'never')
    const port = p.answer()
    let outcome = 'waiting'
    p.It.microphone().then(
      () => (outcome = 'opened'),
      (err: Error) => (outcome = err.message),
    )
    await p.advance(399)
    expect(outcome).toBe('waiting')
    await p.advance(1)
    expect(outcome).toBe(
      'It.microphone was not called from a click or a key in the page, and a browser starts sound for a page only once the user has done something in it. Call it from something the user does on the page, such as a button.',
    )
    expect(port.sent).toEqual([])
    // And what was made to play the sound is not left behind
    expect(made[0]!.state).toBe('closed')
  })

  test('where the browser has sound running for the page already, nothing is waited for', async () => {
    const { mic, made } = await opened('at once')
    expect(mic.state).toBe('live')
    expect(made.map((m) => m.state)).toEqual(['running'])
  })

  test('a browser that names what makes sound by its older name is used as any other', async () => {
    const p = load()
    const { played } = soundIn(p.w, 'when asked', 'webkitAudioContext')
    const opening = p.It.microphone()
    const port = p.answer()
    await settled()
    p.fromSite({ type: 'it:result', requestId: port.sent[0].requestId, ok: true, sound: { sampleRate: 44_100 } })
    const mic = await opening
    expect(mic.sampleRate).toBe(44_100)
    p.fromSite({ type: 'it:microphone-sound', microphone: port.sent[0].microphone, chunk: 1, sampleRate: 44_100, samples: samplesOf(882) })
    expect(played).toHaveLength(1)
  })

  test('a browser that cannot make a stream of sound is refused with a sentence that says so, and the site is asked nothing', async () => {
    const p = load()
    const port = p.answer()
    await expect(p.It.microphone()).rejects.toThrow('This browser cannot make a stream of the microphone’s sound.')
    // One that makes sound, and no stream of it, is told the same, and what it made is closed
    const closed: string[] = []
    p.w.AudioContext = class {
      state = 'running'
      close() {
        closed.push('closed')
        return Promise.resolve()
      }
    }
    await expect(p.It.microphone()).rejects.toThrow('This browser cannot make a stream of the microphone’s sound.')
    expect(closed).toEqual(['closed'])
    expect(port.sent).toEqual([])
  })
})

describe('recording, which a page does for itself', () => {
  test('It.record is refused with what to do in its place, and the site is asked nothing', async () => {
    const p = load()
    const port = p.answer()
    for (const asked of [undefined, { audio: true }, { video: true }])
      await expect(p.It.record(asked)).rejects.toThrow(
        'It does not record for a page. Open the microphone with It.microphone(), or the camera with It.camera({ audio: true }), and record the stream it gives with a MediaRecorder of the page’s own.',
      )
    expect(port.sent).toEqual([])
  })
})

// The camera, live: the site sends pictures, and the page's script draws each into a canvas whose
// stream the page holds. A canvas is stood in for by one that writes down what was drawn on it,
// and its stream by tracks that say whether they were stopped.
describe('the camera, live in a page', () => {
  function withCanvas() {
    const drawn: unknown[] = []
    const tracks: { stopped: boolean; stop: () => void }[] = [{ stopped: false, stop: () => (tracks[0]!.stopped = true) }]
    const stream = { getTracks: () => tracks, addTrack: (track: { stopped: boolean; stop: () => void }) => tracks.push(track) }
    const p = load('', (w) => {
      w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage: (picture: unknown) => drawn.push(picture) })
      w.HTMLCanvasElement.prototype.captureStream = () => stream
    })
    return { p, drawn, tracks, stream }
  }
  /** A picture as the site sends one, which says whether it was closed. */
  const picture = (width = 640, height = 480) => {
    const made = { width, height, closed: false, close: () => (made.closed = true) }
    return made
  }
  /** The camera opened, and the site's answer given. */
  async function opened() {
    const c = withCanvas()
    const opening = c.p.It.camera({ facing: 'environment', width: 1280 })
    const port = c.p.answer()
    const asked = port.sent[0]
    c.p.fromSite({ type: 'it:result', requestId: asked.requestId, ok: true })
    const cam = await opening
    return { ...c, port, asked, cam }
  }

  test('is asked for under an id the page names it by, with what was asked of the camera, and gives the stream once it is open', async () => {
    const { asked, cam, stream } = await opened()
    expect(asked).toMatchObject({ type: 'it:camera', video: { facingMode: 'environment', width: 1280 } })
    expect(typeof asked.camera).toBe('string')
    expect(asked.camera.length).toBeGreaterThan(8)
    expect(cam.stream).toBe(stream)
    expect(cam.state).toBe('live')
    expect([cam.width, cam.height]).toEqual([0, 0])
  })

  test('draws each picture into the stream, hands it to onframe, closes it, and says it was drawn, a picture that came before the answer among them', async () => {
    const c = withCanvas()
    const opening = c.p.It.camera()
    const port = c.p.answer()
    const named = port.sent[0].camera
    const early = picture()
    c.p.fromSite({ type: 'it:camera-frame', camera: named, frame: 1, picture: early })
    expect(c.drawn).toEqual([early])
    expect(early.closed).toBe(true)
    c.p.fromSite({ type: 'it:result', requestId: port.sent[0].requestId, ok: true })
    const cam = await opening
    const seen: unknown[] = []
    cam.onframe = (given: { closed: boolean }) => seen.push(given.closed)
    const next = picture(1280, 720)
    c.p.fromSite({ type: 'it:camera-frame', camera: named, frame: 2, picture: next })
    // Handed over open, and closed once the page's own handler returned
    expect(seen).toEqual([false])
    expect(next.closed).toBe(true)
    expect([cam.width, cam.height]).toEqual([1280, 720])
    expect(port.sent.filter((m) => m.type === 'it:camera-drawn')).toEqual([
      { type: 'it:camera-drawn', camera: named, frame: 1 },
      { type: 'it:camera-drawn', camera: named, frame: 2 },
    ])
  })

  test('a page’s onframe handler that throws still has the picture closed and said drawn, and the console says only that it threw', async () => {
    const { p, port, asked, cam } = await opened()
    const said: unknown[][] = []
    p.w.console.error = (...args: unknown[]) => said.push(args)
    cam.onframe = () => {
      throw new Error('e2e-private-secret')
    }
    const given = picture()
    p.fromSite({ type: 'it:camera-frame', camera: asked.camera, frame: 1, picture: given })
    expect(given.closed).toBe(true)
    expect(port.sent.filter((m) => m.type === 'it:camera-drawn')).toHaveLength(1)
    expect(said).toEqual([['[It] a camera’s onframe handler threw']])
  })

  test('is told when it pauses, goes on and ends, with why in words, and once ended its stream is stopped and nothing more is drawn', async () => {
    const { p, port, asked, cam, tracks, drawn } = await opened()
    const told: unknown[][] = []
    cam.onchange = (state: string, why?: string) => told.push([state, why])
    p.fromSite({ type: 'it:camera-state', camera: asked.camera, state: 'paused' })
    expect(cam.state).toBe('paused')
    p.fromSite({ type: 'it:camera-state', camera: asked.camera, state: 'live' })
    p.fromSite({ type: 'it:camera-state', camera: asked.camera, state: 'ended', why: 'taken_over' })
    expect(told).toEqual([
      ['paused', undefined],
      ['live', undefined],
      ['ended', 'Another conversation took this page over.'],
    ])
    expect(cam.state).toBe('ended')
    expect(tracks[0]!.stopped).toBe(true)
    const late = picture()
    p.fromSite({ type: 'it:camera-frame', camera: asked.camera, frame: 3, picture: late })
    expect(late.closed).toBe(true)
    expect(drawn).toEqual([])
    expect(port.sent.filter((m) => m.type === 'it:camera-drawn')).toEqual([])
    // Stopped after it ended, nothing more is asked of the site
    await cam.stop()
    expect(port.sent.filter((m) => m.type === 'it:camera-stop')).toEqual([])
  })

  test('is told in words when the document that opened it is no longer the one in the frame', async () => {
    const { p, asked, cam, tracks } = await opened()
    const told: unknown[][] = []
    cam.onchange = (state: string, why?: string) => told.push([state, why])
    p.fromSite({ type: 'it:camera-state', camera: asked.camera, state: 'ended', why: 'replaced' })
    expect(told).toEqual([
      [
        'ended',
        'The page’s frame loaded a document after the camera was opened, and It could not tell that this page was still the one in it, so It closed the camera.',
      ],
    ])
    expect(tracks[0]!.stopped).toBe(true)
  })

  test('ends, and says so in words, when the site lets its channel go, though the site’s word on the channel comes after that or never', async () => {
    const { p, asked, cam, tracks } = await opened()
    const told: unknown[][] = []
    cam.onchange = (state: string, why?: string) => told.push([state, why])
    p.w.dispatchEvent(Object.assign(new p.w.Event('message'), { origin: APP, source: p.w.parent, data: { type: 'it:gone' }, ports: [] }))
    expect(told).toEqual([
      [
        'ended',
        'The page’s frame loaded a document after the camera was opened, and It could not tell that this page was still the one in it, so It closed the camera.',
      ],
    ])
    expect(cam.state).toBe('ended')
    expect(tracks[0]!.stopped).toBe(true)
    // The site's own word, had it come on the channel after all, says nothing more
    p.fromSite({ type: 'it:camera-state', camera: asked.camera, state: 'ended', why: 'replaced' })
    expect(told).toHaveLength(1)
  })

  test('a camera the page opens again as it hears that the last one ended with its channel is asked for over the next channel, and is not refused', async () => {
    const { p, cam } = await opened()
    let again: Promise<unknown> | undefined
    cam.onchange = () => {
      again = p.It.camera()
    }
    p.w.dispatchEvent(Object.assign(new p.w.Event('message'), { origin: APP, source: p.w.parent, data: { type: 'it:gone' }, ports: [] }))
    let refused: unknown = null
    again!.catch((err) => {
      refused = err
    })
    await new Promise((r) => setImmediate(r))
    expect(refused).toBeNull()
    // Asked for once, over the next channel, and opened there
    const next = p.answer()
    const asked = next.sent.filter((m) => m.type === 'it:camera')
    expect(asked).toHaveLength(1)
    p.fromSite({ type: 'it:result', requestId: asked[0].requestId, ok: true })
    expect(await again).toMatchObject({ state: 'live' })
  })

  test('stop closes the camera at the site and ends the stream, and resolves where the site had closed it already', async () => {
    const { p, port, asked, cam, tracks } = await opened()
    const stopping = cam.stop()
    expect(cam.state).toBe('ended')
    expect(tracks[0]!.stopped).toBe(true)
    const stop = port.sent.find((m) => m.type === 'it:camera-stop')
    expect(stop).toMatchObject({ camera: asked.camera })
    p.fromSite({ type: 'it:result', requestId: stop.requestId, ok: false, error: 'That camera is not open.' })
    await expect(stopping).resolves.toBeUndefined()
  })

  test('refused, it rejects with the site’s own reason, and its stream is stopped', async () => {
    const c = withCanvas()
    const opening = c.p.It.camera()
    const port = c.p.answer()
    c.p.fromSite({
      type: 'it:result',
      requestId: port.sent[0].requestId,
      ok: false,
      error: 'The person did not allow this page to use the camera on this screen.',
    })
    await expect(opening).rejects.toThrow('The person did not allow this page to use the camera on this screen.')
    expect(c.tracks[0]!.stopped).toBe(true)
    // A picture for a camera the page does not hold is closed, and nothing is said of it
    const stray = picture()
    c.p.fromSite({ type: 'it:camera-frame', camera: port.sent[0].camera, frame: 1, picture: stray })
    expect(stray.closed).toBe(true)
    expect(port.sent.filter((m) => m.type === 'it:camera-drawn')).toEqual([])
  })

  test('ended by the site before its answer came, it rejects with why rather than giving a camera that is over', async () => {
    const c = withCanvas()
    const opening = c.p.It.camera()
    const port = c.p.answer()
    c.p.fromSite({ type: 'it:camera-state', camera: port.sent[0].camera, state: 'ended', why: 'device' })
    c.p.fromSite({ type: 'it:result', requestId: port.sent[0].requestId, ok: true })
    await expect(opening).rejects.toThrow('The camera stopped giving pictures.')
  })

  test('a browser that cannot make a stream of a canvas is refused with a sentence that says so, and the site is asked nothing', async () => {
    const p = load()
    const port = p.answer()
    await expect(p.It.camera()).rejects.toThrow('This browser cannot make a stream of the camera’s pictures.')
    expect(port.sent).toEqual([])
  })
})

describe('the camera, live in a page, opened with sound', () => {
  function withCanvas(starts: Parameters<typeof soundIn>[1] = 'when asked') {
    const tracks: { kind?: string; stopped: boolean; stop: () => void }[] = [{ kind: 'video', stopped: false, stop: () => (tracks[0]!.stopped = true) }]
    const stream = { getTracks: () => tracks, addTrack: (track: (typeof tracks)[number]) => tracks.push(track) }
    let streams = 0
    const p = load('', (w) => {
      w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage: () => {} })
      w.HTMLCanvasElement.prototype.captureStream = () => {
        streams++
        return stream
      }
    })
    return { p, tracks, stream, sound: soundIn(p.w, starts), streams: () => streams }
  }

  test('asks for the camera with what was asked of the microphone, and its one stream has the camera’s picture and the microphone’s sound', async () => {
    const c = withCanvas()
    const opening = c.p.It.camera({ facing: 'user', audio: { echoCancellation: false } })
    const port = c.p.answer()
    await settled()
    const asked = port.sent[0]
    expect(asked).toMatchObject({ type: 'it:camera', video: { facingMode: 'user' }, audio: { echoCancellation: false } })
    c.p.fromSite({ type: 'it:result', requestId: asked.requestId, ok: true, sound: { sampleRate: 48_000 } })
    const cam = await opening
    expect(cam.stream).toBe(c.stream)
    expect(c.tracks.map((t) => t.kind)).toEqual(['video', 'audio'])
    // Sound that comes under the camera's own name is played into the stream, and said to be taken
    c.p.fromSite({ type: 'it:microphone-sound', microphone: asked.camera, chunk: 1, sampleRate: 48_000, samples: samplesOf() })
    c.p.fromSite({ type: 'it:microphone-sound', microphone: asked.camera, chunk: 2, sampleRate: 48_000, samples: samplesOf() })
    expect(c.sound.played.map((piece) => piece.samples)).toEqual([960, 960])
    expect(port.sent.filter((m) => m.type === 'it:microphone-heard')).toEqual([
      { type: 'it:microphone-heard', microphone: asked.camera, chunk: 1 },
      { type: 'it:microphone-heard', microphone: asked.camera, chunk: 2 },
    ])
  })

  test('audio: true asks for the microphone as it is, and with no audio, or audio: false, nothing is made to play sound and the site is asked for no microphone', async () => {
    const c = withCanvas()
    void c.p.It.camera({ audio: true })
    const port = c.p.answer()
    await settled()
    expect(port.sent[0].audio).toBe(true)
    void c.p.It.camera()
    void c.p.It.camera({ audio: false })
    await settled()
    expect(port.sent.slice(1).map((m) => 'audio' in m)).toEqual([false, false])
    expect(c.sound.made).toHaveLength(1)
  })

  test('when it ends, by the site or by the page, the picture and the sound end together, and no sound that comes after is played', async () => {
    for (const how of ['the site', 'the page']) {
      const c = withCanvas()
      const opening = c.p.It.camera({ audio: true })
      const port = c.p.answer()
      await settled()
      const asked = port.sent[0]
      c.p.fromSite({ type: 'it:result', requestId: asked.requestId, ok: true, sound: { sampleRate: 48_000 } })
      const cam = await opening
      if (how === 'the site') c.p.fromSite({ type: 'it:camera-state', camera: asked.camera, state: 'ended', why: 'person' })
      else void cam.stop()
      expect(cam.state, how).toBe('ended')
      expect(
        c.tracks.map((t) => t.stopped),
        how,
      ).toEqual([true, true])
      expect(c.sound.made[0]!.state, how).toBe('closed')
      c.p.fromSite({ type: 'it:microphone-sound', microphone: asked.camera, chunk: 1, sampleRate: 48_000, samples: samplesOf() })
      expect(c.sound.played, how).toEqual([])
      expect(
        port.sent.filter((m) => m.type === 'it:microphone-heard'),
        how,
      ).toEqual([])
    }
  })

  test('refused by the site, what was made to play its sound is closed with its stream', async () => {
    const c = withCanvas()
    const opening = c.p.It.camera({ audio: true })
    const port = c.p.answer()
    await settled()
    c.p.fromSite({
      type: 'it:result',
      requestId: port.sent[0].requestId,
      ok: false,
      error: 'The person did not allow this page to use the microphone and the camera on this screen.',
    })
    await expect(opening).rejects.toThrow('did not allow this page to use the microphone and the camera')
    expect(c.tracks.map((t) => t.stopped)).toEqual([true, true])
    expect(c.sound.made[0]!.state).toBe('closed')
  })

  test('in a page nobody has clicked or typed in it is refused with a sentence that says to call it from a click, the site is asked nothing, and no stream of the camera is made', async () => {
    const c = withCanvas('never')
    const port = c.p.answer()
    let outcome = 'waiting'
    c.p.It.camera({ audio: true }).then(
      () => (outcome = 'opened'),
      (err: Error) => (outcome = err.message),
    )
    await c.p.advance(400)
    expect(outcome).toMatch(/^It\.camera with audio was not called from a click or a key in the page/)
    expect(port.sent).toEqual([])
    expect(c.streams()).toBe(0)
    // With no sound, the same page opens the camera as it always could
    void c.p.It.camera()
    await settled()
    expect(port.sent.map((m) => m.type)).toEqual(['it:camera'])
  })
})

describe('the microphone and the camera, on a site that does not open them for a page', () => {
  /** What a page is told where the site that framed it does not do what it asked of the microphone or the camera. */
  const RELOAD = 'Reload It in this browser to use the microphone and camera: It was updated while it was open here.'
  /** A page whose browser can make a stream of a canvas, as the live camera needs, and of sound, as the live microphone does. */
  const page = () => {
    const p = load('', (w) => {
      w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage: () => {} })
      w.HTMLCanvasElement.prototype.captureStream = () => ({ getTracks: () => [], addTrack: () => {} })
    })
    soundIn(p.w, 'at once')
    return p
  }
  /** Settles at once, or fails: a promise that waits on a site that drops what it is sent never would. */
  const atOnce = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('nothing was said in time')), 100))])
  const askedOf = (port: { sent: any[] }) => port.sent.map((m) => m.type).filter((t: string) => /^it:(record|photo|camera|microphone)/.test(t))

  test('a site from before It opened either for a page, as 0.1.38 was, says nothing of it and drops what it is sent: It.photo, It.camera and It.microphone are refused at once, saying what to do, and the site is sent none of them', async () => {
    const p = page()
    // Asked before the site answered, as a page that opens the camera as soon as it is shown does, and after
    const early = p.It.photo()
    const earlyMic = p.It.microphone()
    const port = p.answer(APP, p.w.parent, CHANNEL_VERSION, {})
    await expect(atOnce(early)).rejects.toThrow(RELOAD)
    await expect(atOnce(earlyMic)).rejects.toThrow(RELOAD)
    await expect(atOnce(p.It.photo())).rejects.toThrow(RELOAD)
    await expect(atOnce(p.It.camera())).rejects.toThrow(RELOAD)
    await expect(atOnce(p.It.camera({ audio: true }))).rejects.toThrow(RELOAD)
    await expect(atOnce(p.It.microphone())).rejects.toThrow(RELOAD)
    expect(askedOf(port)).toEqual([])
  })

  test('the small page of a call, which no site gives either, is told that, and not to reload It, which would change nothing', async () => {
    const p = page()
    const early = p.It.photo()
    const port = p.answer(APP, p.w.parent, CHANNEL_VERSION, { call: true, opens: true })
    const why = 'The small page of a call has no microphone and no camera. Use them on the page the call is for.'
    await expect(atOnce(early)).rejects.toThrow(why)
    await expect(atOnce(p.It.camera())).rejects.toThrow(why)
    await expect(atOnce(p.It.microphone())).rejects.toThrow(why)
    expect(askedOf(port)).toEqual([])
  })

  test('a site from before It passed a page the microphone’s sound, as 0.1.39 was, says so of the camera and not of sound: It.microphone and a camera with sound are refused at once, saying what to do, and a photo and a camera with no sound are asked for as before', async () => {
    const p = page()
    const early = p.It.microphone()
    const earlyCall = p.It.camera({ audio: true })
    const port = p.answer(APP, p.w.parent, CHANNEL_VERSION, { media: true, opens: true })
    await expect(atOnce(early)).rejects.toThrow(RELOAD)
    await expect(atOnce(earlyCall)).rejects.toThrow(RELOAD)
    await expect(atOnce(p.It.microphone())).rejects.toThrow(RELOAD)
    await expect(atOnce(p.It.camera({ audio: { echoCancellation: false } }))).rejects.toThrow(RELOAD)
    expect(askedOf(port)).toEqual([])
    void p.It.photo()
    void p.It.camera()
    void p.It.camera({ audio: false })
    await new Promise((r) => setTimeout(r, 0))
    expect(askedOf(port)).toEqual(['it:photo', 'it:camera', 'it:camera'])
  })

  test('a site that says it does both is asked as before, before it answered and after, and what it answers is what the page is told', async () => {
    const p = page()
    const early = p.It.photo()
    const port = p.answer()
    const photo = port.sent.find((m) => m.type === 'it:photo')
    p.fromSite({ type: 'it:result', requestId: photo.requestId, ok: false, error: 'You did not allow this page to use the camera.' })
    await expect(atOnce(early)).rejects.toThrow('You did not allow this page to use the camera.')
    const hearing = p.It.microphone()
    await new Promise((r) => setTimeout(r, 0))
    const microphone = port.sent.find((m) => m.type === 'it:microphone')
    p.fromSite({ type: 'it:result', requestId: microphone.requestId, ok: false, error: 'The page was not in front.' })
    await expect(atOnce(hearing)).rejects.toThrow('The page was not in front.')
    const opening = p.It.camera()
    const camera = port.sent.find((m) => m.type === 'it:camera')
    p.fromSite({ type: 'it:result', requestId: camera.requestId, ok: false, error: 'The camera is in use by another app.' })
    await expect(atOnce(opening)).rejects.toThrow('The camera is in use by another app.')
    expect(askedOf(port)).toEqual(['it:photo', 'it:microphone', 'it:camera'])
  })
})

describe('what a page asks of the microphone and the camera before the site has counted its load', () => {
  /** A page whose document is loading until the test says it has loaded, whose browser can make the streams the camera and the microphone need. */
  const page = () => {
    let state = 'loading'
    const p = load('', (w) => {
      Object.defineProperty(w.document, 'readyState', { get: () => state, configurable: true })
      w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage: () => {} })
      w.HTMLCanvasElement.prototype.captureStream = () => ({ getTracks: () => [], addTrack: () => {} })
    })
    soundIn(p.w, 'at once')
    /** The site's word, on the frame's window, that it has counted the load of the document on its channel. */
    const loadedSaid = () =>
      p.w.dispatchEvent(Object.assign(new p.w.Event('message'), { origin: APP, source: p.w.parent, data: { type: 'it:loaded' }, ports: [] }))
    const gone = () => p.w.dispatchEvent(Object.assign(new p.w.Event('message'), { origin: APP, source: p.w.parent, data: { type: 'it:gone' }, ports: [] }))
    /** The site's channel, as a current site hands it over, saying whether it has counted this document's load already. */
    const answered = (loaded: boolean) => p.answer(APP, p.w.parent, CHANNEL_VERSION, { media: true, sound: true, opens: true, loaded })
    return {
      p,
      loadedSaid,
      gone,
      answered,
      done: () => {
        state = 'complete'
      },
    }
  }
  const askedOf = (port: { sent: any[] }) => port.sent.filter((m) => /^it:(photo|camera|microphone)$/.test(m.type))

  test('a camera, a camera with sound, the microphone and a photo asked for at once are held until the site says it has counted the load of the page’s document, then sent once each, and the page is given what the site answers', async () => {
    const t = page()
    const cam = t.p.It.camera()
    const call = t.p.It.camera({ audio: true })
    const mic = t.p.It.microphone()
    const photo = t.p.It.photo()
    await settled()
    const port = t.answered(false)
    await settled()
    expect(askedOf(port)).toEqual([])
    // Its document loads, and the site says it has counted that load
    t.done()
    t.loadedSaid()
    await settled()
    const asked = askedOf(port)
    // Those with sound start what plays it first, so they come in their own order
    expect(asked.map((m) => m.type).sort()).toEqual(['it:camera', 'it:camera', 'it:microphone', 'it:photo'])
    for (const m of asked)
      t.p.fromSite({
        type: 'it:result',
        requestId: m.requestId,
        ok: true,
        ...(m.type === 'it:photo' ? { file: new t.p.w.Blob(['x'], { type: 'image/jpeg' }) } : {}),
      })
    await expect(cam).resolves.toMatchObject({ state: 'live' })
    await expect(call).resolves.toMatchObject({ state: 'live' })
    await expect(mic).resolves.toMatchObject({ state: 'live' })
    await expect(photo).resolves.toBeInstanceOf(t.p.w.File)
    // Said again, it sends nothing more
    t.loadedSaid()
    await settled()
    expect(askedOf(port)).toHaveLength(4)
  })

  test('the site’s word that it counted a load, heard while the document is still loading, is not taken: the load it counted was not this document’s', async () => {
    const t = page()
    void t.p.It.camera()
    const port = t.answered(false)
    t.loadedSaid()
    await settled()
    expect(askedOf(port)).toEqual([])
    // A channel handed over saying the site counted a load already is not taken as this document's either, while it is loading
    const p2 = page()
    void p2.p.It.camera()
    const port2 = p2.answered(true)
    await settled()
    expect(askedOf(port2)).toEqual([])
  })

  test('a channel handed over to a document that has loaded, saying that the site counted its load already, is used at once', async () => {
    const t = page()
    t.done()
    void t.p.It.microphone()
    const port = t.answered(true)
    await settled()
    expect(askedOf(port).map((m) => m.type)).toEqual(['it:microphone'])
  })

  test('once the site has counted the load, what the page asks for is sent at once', async () => {
    const t = page()
    const port = t.answered(false)
    t.done()
    t.loadedSaid()
    void t.p.It.camera()
    await settled()
    expect(askedOf(port).map((m) => m.type)).toEqual(['it:camera'])
  })

  test('a site from before it said when it counted a load is not waited on', async () => {
    const t = page()
    void t.p.It.camera()
    const port = t.p.answer()
    await settled()
    expect(askedOf(port).map((m) => m.type)).toEqual(['it:camera'])
  })

  test('a document that has not loaded twenty seconds after it began sends what it holds all the same', async () => {
    const t = page()
    void t.p.It.camera()
    const port = t.answered(false)
    await t.p.advance(19_000)
    expect(askedOf(port)).toEqual([])
    await t.p.advance(1_000)
    expect(askedOf(port).map((m) => m.type)).toEqual(['it:camera'])
  })

  test('what is held when the site lets the channel go is neither refused nor said to have ended, and is sent once over the next channel once the site has counted the load there', async () => {
    const t = page()
    const told: unknown[] = []
    const cam = t.p.It.camera()
    cam.catch((err: Error) => told.push(err.message))
    const first = t.answered(false)
    // The site took a load that was not this document's for its own, and lets the channel go when its own comes
    t.loadedSaid()
    t.done()
    t.gone()
    await settled()
    expect(askedOf(first)).toEqual([])
    expect(told).toEqual([])
    const next = t.answered(true)
    await settled()
    const asked = askedOf(next)
    expect(asked.map((m) => m.type)).toEqual(['it:camera'])
    t.p.fromSite({ type: 'it:result', requestId: asked[0].requestId, ok: true })
    await expect(cam).resolves.toMatchObject({ state: 'live' })
  })

  test('what the site refuses because it let the channel go is sent again, once, over the next channel, though the refusal comes before the frame hears that the channel is gone, and nothing more goes over the channel let go', async () => {
    const t = page()
    t.done()
    const told: unknown[] = []
    const cam = t.p.It.camera()
    cam.catch((err: Error) => told.push(err.message))
    const first = t.answered(true)
    await settled()
    const [asked] = askedOf(first)
    t.p.fromSite({ type: 'it:result', requestId: asked.requestId, ok: false, error: 'let go', retryAfterMs: 0 })
    await settled()
    expect(told).toEqual([])
    // Asked meanwhile, and past the twenty seconds after which nothing is held for a load: still not sent over the channel let go
    void t.p.It.photo()
    await t.p.advance(21_000)
    expect(askedOf(first)).toHaveLength(1)
    t.gone()
    const next = t.answered(true)
    await settled()
    const again = askedOf(next)
    expect(again.map((m) => m.type).sort()).toEqual(['it:camera', 'it:photo'])
    expect(again.find((m) => m.type === 'it:camera').requestId).toBe(asked.requestId)
    t.p.fromSite({ type: 'it:result', requestId: asked.requestId, ok: true })
    await expect(cam).resolves.toMatchObject({ state: 'live' })
  })

  test('any other refusal of the microphone or the camera is the page’s answer', async () => {
    const t = page()
    t.done()
    const mic = t.p.It.microphone()
    const port = t.answered(true)
    await settled()
    const [asked] = askedOf(port)
    t.p.fromSite({
      type: 'it:result',
      requestId: asked.requestId,
      ok: false,
      error: 'The person did not allow this page to use the microphone on this screen.',
    })
    await expect(mic).rejects.toThrow('The person did not allow this page')
  })

  test('what was sent and not answered when the site lets the channel go is sent again, once, over the next channel, and is not refused', async () => {
    const t = page()
    t.done()
    const told: unknown[] = []
    const mic = t.p.It.microphone()
    mic.catch((err: Error) => told.push(err.message))
    const first = t.answered(true)
    await settled()
    const before = askedOf(first)
    expect(before).toHaveLength(1)
    t.gone()
    await settled()
    expect(told).toEqual([])
    const next = t.answered(true)
    await settled()
    const again = askedOf(next)
    expect(again).toEqual([before[0]])
    // An answer that comes late over the first channel is not taken
    first.onmessage?.({ data: { type: 'it:result', requestId: before[0].requestId, ok: false, error: 'late' } })
    t.p.fromSite({ type: 'it:result', requestId: again[0].requestId, ok: true, sound: { sampleRate: 48_000 } })
    await expect(mic).resolves.toMatchObject({ state: 'live' })
  })
})

describe('a newer version of the page', () => {
  const RED = 'h1 { color: red }'
  const GREEN = 'h1 { color: green }'
  const FIRST = `<style id="look">${RED}</style><link rel="stylesheet" href="style.css"><h1 id="t">Plan</h1><input id="name">`
  /** A page in a showing, which notes everything its script asks of the pages' port but to keep its showing. */
  function shown(body: string, before: (w: any) => void = () => {}) {
    const asked: string[] = []
    const p = load(body, (w) => {
      w.fetch = async (url: string) => {
        const address = new w.URL(url, w.document.baseURI).href
        if (!address.endsWith('/__it/keep')) asked.push(address)
        return { status: 204 }
      }
      before(w)
    })
    const port = p.answer()
    p.fromSite({ type: 'it:state', state: {}, revision: 1 })
    const told = (version: number, styles: unknown = [[RED, GREEN]], changed = ['index.html']) =>
      p.fromSite({ type: 'it:version', requestId: `r${version}`, version, styles, changed })
    const answers = () => port.sent.filter((m) => m.type === 'it:advanced')
    const links = () => Array.from(p.w.document.querySelectorAll('link')) as any[]
    const happens = (el: any, kind: 'load' | 'error') => el.dispatchEvent(new p.w.Event(kind))
    return { p, port, asked, told, answers, links, happens }
  }
  const settle = () => new Promise((r) => setTimeout(r, 20))
  /** The person comes to a field and changes it, as a browser says they do. */
  function typeIn(p: { w: any }, field: any, value: string | boolean) {
    const said = (kind: string) => field.dispatchEvent(new p.w.Event(kind, { bubbles: true }))
    said('focusin')
    if (typeof value === 'boolean') field.checked = value
    else field.value = value
    said('input')
    said('change')
  }

  test('the script says in its hello that it can take one’s styles where it stands', async () => {
    const p = load()
    await p.advance(10)
    expect(p.hellos[0]).toMatchObject({ type: 'it:hello', live: true })
  })

  test('handed one’s styles, it takes them, asks for its stylesheets again, and says so once they have arrived', async () => {
    const { p, port, asked, told, answers, links, happens } = shown(FIRST)
    const typed = p.w.document.querySelector('#name')
    typed.value = 'typed by the person'
    const own = links()[0]
    told(4, [[RED, GREEN]], ['index.html', 'style.css'])
    await settle()
    expect(p.w.document.querySelector('#look').textContent).toBe(GREEN)
    expect(links().map((l) => l.getAttribute('href'))).toEqual(['style.css', '/s/a-token/v/3/style.css?it=4'])
    // Not yet: the stylesheet of the new version has not arrived, and until it has the page is not that version
    expect(answers()).toEqual([])
    expect(p.It.version).toBe(3)
    happens(links()[1], 'load')
    happens(own, 'load')
    await settle()
    expect(answers()).toEqual([{ type: 'it:advanced', requestId: 'r4', ok: true }])
    expect(links().map((l) => l.getAttribute('href'))).toEqual(['/s/a-token/v/3/style.css?it=4'])
    expect(links()[0]).toBe(own)
    expect(p.w.document.querySelector('#name')).toBe(typed)
    expect(typed.value).toBe('typed by the person')
    // It asked the pages' port for nothing: its showing was moved on before it was told, and not by it
    expect(asked).toEqual([])
    // From now on it is that version: what the page reads of itself, and what an action says it was made on
    expect(p.It.version).toBe(4)
    void p.It.action('approve')
    expect(port.sent.at(-1)).toMatchObject({ type: 'it:action', envelope: { contentVersion: 4 } })
  })

  test('where a stylesheet of the new version does not arrive, it says so, and is not that version', async () => {
    const { p, told, answers, links, happens } = shown(FIRST)
    told(4, [], ['style.css'])
    await settle()
    happens(links()[1], 'error')
    await settle()
    expect(answers()).toEqual([{ type: 'it:advanced', requestId: 'r4', ok: false, why: 'a stylesheet of the new version did not arrive' }])
    expect(links().map((l) => l.getAttribute('href'))).toEqual(['style.css'])
    expect(p.It.version).toBe(3)
  })

  test('one after another, each from where the last left it', async () => {
    const { p, told, answers } = shown(FIRST)
    told(4)
    told(5, [[GREEN, 'h1 { color: blue }']])
    await settle()
    expect(answers().map((m) => [m.requestId, m.ok])).toEqual([
      ['r4', true],
      ['r5', true],
    ])
    expect(p.w.document.querySelector('#look').textContent).toBe('h1 { color: blue }')
    expect(p.It.version).toBe(5)
    // A version it is of already, or an earlier one, is none to become
    told(5, [['h1 { color: blue }', RED]])
    told(2, [['h1 { color: blue }', RED]])
    await settle()
    expect(
      answers()
        .slice(2)
        .map((m) => [m.requestId, m.ok]),
    ).toEqual([
      ['r5', false],
      ['r2', false],
    ])
    expect(p.w.document.querySelector('#look').textContent).toBe('h1 { color: blue }')
    expect(p.It.version).toBe(5)
  })

  test('where the change is not one it can make, it changes nothing and says why', async () => {
    // Another of the page's documents, a stylesheet this one does not link, a file that is neither, and styles that are none
    const cases: [unknown, string[]][] = [
      [[[RED, GREEN]], ['index.html', 'chart.html']],
      [[[RED, GREEN]], ['other.css']],
      [[[RED, GREEN]], ['data.json']],
      ['nonsense', ['index.html']],
      [[[RED]], ['index.html']],
      [[[RED, 7]], ['index.html']],
      [undefined, ['index.html']],
    ]
    for (const [styles, changed] of cases) {
      const { p, asked, port, answers } = shown(FIRST)
      p.fromSite({ type: 'it:version', requestId: 'r4', version: 4, styles, changed })
      await settle()
      expect(answers()).toMatchObject([{ requestId: 'r4', ok: false }])
      expect(typeof answers()[0].why).toBe('string')
      expect(asked).toEqual([])
      expect(p.w.document.querySelector('#look').textContent).toBe(RED)
      expect(p.It.version).toBe(3)
      void p.It.action('approve')
      expect(port.sent.at(-1)).toMatchObject({ envelope: { contentVersion: 3 } })
    }
  })

  test('styles the page’s own script has rewritten since are not written over, and it does not say it is the new version', async () => {
    const { p, told, answers } = shown(FIRST)
    p.w.document.querySelector('#look').textContent = 'h1 { color: purple }'
    told(4)
    await settle()
    expect(answers()).toMatchObject([{ requestId: 'r4', ok: false, why: 'the page has changed its styles since it was loaded' }])
    expect(p.w.document.querySelector('#look').textContent).toBe('h1 { color: purple }')
    expect(p.It.version).toBe(3)
  })

  test('a document that is leaving says what it carries, and one that arrives puts it back and says when it is to be seen', async () => {
    const old = shown(FIRST)
    old.p.w.document.querySelector('#name').value = 'Ana'
    old.p.fromSite({ type: 'it:leaving', requestId: 'l1' })
    const carry = old.port.sent.find((m) => m.type === 'it:carry')
    expect(carry).toMatchObject({ requestId: 'l1', carry: { v: 3, fields: [['#name', 'value', 'Ana', '']] } })
    const next = shown(`<p>New words</p>${FIRST}`)
    next.p.fromSite({ type: 'it:arrive', requestId: 'a1', carry: carry.carry })
    await settle()
    await next.p.advance(2000)
    expect(next.p.w.document.querySelector('#name').value).toBe('Ana')
    expect(next.port.sent.filter((m) => m.type === 'it:settled')).toEqual([{ type: 'it:settled', requestId: 'a1' }])
    // What is no carry is let go, and it still says it is to be seen
    next.p.fromSite({ type: 'it:arrive', requestId: 'a2', carry: 'nonsense' })
    await settle()
    expect(next.port.sent.filter((m) => m.type === 'it:settled').length).toBe(2)
  })

  test('what the person types and chooses is said to the site at once, unasked, and again as it stands no longer, and by the small page of a call too', async () => {
    const { p, port } = shown(FIRST)
    const field = p.w.document.querySelector('#name')
    const told = () => port.sent.filter((m) => m.type === 'it:carry')
    typeIn(p, field, 'Ana')
    expect(told()).toMatchObject([{ carry: { typed: { fields: [{ name: '#name', was: '', now: 'Ana', text: true }] } } }])
    expect(Object.keys(told()[0])).not.toContain('requestId')
    expect(told()[0].still).toBeUndefined()
    // Nothing more is said while it stands
    await p.advance(1000)
    expect(told().length).toBe(1)
    // The page clears it, which no event tells of
    field.value = ''
    await p.advance(150)
    expect(told().slice(1)).toMatchObject([{ still: true, carry: { typed: { fields: [] } } }])
    await p.advance(1000)
    expect(told().length).toBe(2)
    const call = load(FIRST)
    const framed = call.answer(APP, call.w.parent, CHANNEL_VERSION, { call: true })
    typeIn(call, call.w.document.querySelector('#name'), 'Bo')
    await call.advance(200)
    expect(framed.sent.filter((m) => m.type === 'it:carry')).toMatchObject([{ carry: { typed: { fields: [{ name: '#name', now: 'Bo', text: true }] } } }])
  })

  test('brought a second time once it is to be seen, what the old document carried by then is put back at once, in place of the first', async () => {
    const next = shown(FIRST)
    const carry = (fields: unknown[]) => ({ v: 3, counts: {}, scroll: [0, 0], scrolls: [], open: [], fields })
    next.p.fromSite({ type: 'it:arrive', requestId: 'a1', carry: carry([['#name', 'value', 'Ana']]) })
    await settle()
    await next.p.advance(2000)
    expect(next.port.sent.filter((m) => m.type === 'it:settled')).toEqual([{ type: 'it:settled', requestId: 'a1' }])
    // Typed in further in the old document meanwhile
    next.p.fromSite({ type: 'it:arrive', requestId: 'a2', carry: carry([['#name', 'value', 'Anabel']]) })
    expect(next.p.w.document.querySelector('#name').value).toBe('Anabel')
    expect(next.port.sent.filter((m) => m.type === 'it:settled').map((m) => m.requestId)).toEqual(['a1', 'a2'])
    // And cleared there since: it is not left behind here
    next.p.fromSite({ type: 'it:arrive', requestId: 'a3', carry: carry([]) })
    expect(next.p.w.document.querySelector('#name').value).toBe('')
  })

  test('brought a second time before it is to be seen, it is the last that is put back, and both askings are answered', async () => {
    const next = shown(FIRST)
    const carry = (value: string) => ({ v: 3, counts: {}, fields: [['#name', 'value', value]] })
    next.p.fromSite({ type: 'it:arrive', requestId: 'a1', carry: carry('Ana') })
    next.p.fromSite({ type: 'it:arrive', requestId: 'a2', carry: carry('Anabel') })
    await settle()
    await next.p.advance(2000)
    expect(next.p.w.document.querySelector('#name').value).toBe('Anabel')
    expect(
      next.port.sent
        .filter((m) => m.type === 'it:settled')
        .map((m) => m.requestId)
        .sort(),
    ).toEqual(['a1', 'a2'])
  })

  test('a field the page draws only after it has arrived has its words by the time it says it is to be seen', async () => {
    const next = shown('<div id="form"></div>')
    next.p.fromSite({ type: 'it:arrive', requestId: 'a1', carry: { v: 3, counts: {}, fields: [['#late', 'value', 'Ana']] } })
    await settle()
    next.p.w.document.querySelector('#form').innerHTML = '<input id="late">'
    await next.p.advance(2000)
    expect(next.port.sent.filter((m) => m.type === 'it:settled')).toEqual([{ type: 'it:settled', requestId: 'a1' }])
    expect(next.p.w.document.querySelector('#late').value).toBe('Ana')
  })

  test('what is told is what stands: not words changed back to what they were, or to what the page last saved, and not what was in a dialog that has closed', async () => {
    const { p, port } = shown('<input id="note"><dialog id="d"><input id="x"></dialog>')
    const told = () =>
      port.sent
        .filter((m) => m.type === 'it:carry')
        .at(-1)
        .carry.typed.fields.map((f: any) => f.now)
    const [note, dialog, amount] = ['#note', '#d', '#x'].map((q) => p.w.document.querySelector(q))
    typeIn(p, note, 'Dear')
    expect(told()).toEqual(['Dear'])
    typeIn(p, note, '')
    expect(told()).toEqual([])
    typeIn(p, note, 'Dear')
    void p.It.store.set('note', 'Dear')
    typeIn(p, note, 'Dear Ana')
    expect(told()).toEqual(['Dear Ana'])
    typeIn(p, note, 'Dear')
    expect(told()).toEqual([])
    dialog.open = true
    typeIn(p, amount, '250')
    expect(told()).toEqual(['250'])
    dialog.open = false
    await p.advance(150)
    expect(told()).toEqual([])
  })

  test('a field is told of by its label, however the page gives it one, in a page that changes as the person types', async () => {
    const { p, port } = shown(
      `<h2>Trip</h2><label for="a">Name</label><input id="a">
       <label>Town <input id="b"></label>
       <label for="c">Street</label><label for="c">and number</label><input id="c">
       <input id="d" aria-label="Post code"><p>Anything else</p><input id="e">
       <ul><li><label><input type="checkbox" id="f"> Milk</label></li><li><input type="checkbox" id="g"> <span>Eggs</span></li></ul>`,
    )
    const { document } = p.w
    const at = (id: string) =>
      port.sent
        .filter((m) => m.type === 'it:carry')
        .at(-1)
        .carry.typed.fields.find((f: any) => f.name === `#${id}`)
        .at.split('\n')
    const put = (id: string, value: string | boolean) => typeIn(p, document.getElementById(id), value)
    for (const id of ['a', 'b', 'c', 'd', 'e']) put(id, 'x')
    for (const id of ['f', 'g']) put(id, true)
    // Its own words first; for one with none, those before it; and the row and the heading it is in
    expect(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => [at(id)[0], at(id)[2], at(id)[3], at(id)[5]])).toEqual([
      ['Name', '', '', 'Trip'],
      ['Town', '', '', 'Trip'],
      ['Street and number', '', '', 'Trip'],
      ['Post code', '', '', 'Trip'],
      ['', '', 'Anything else', 'Trip'],
      ['Milk', 'Milk', '', 'Trip'],
      ['Eggs', 'Eggs', '', 'Trip'],
    ])
    // Another label for it, one taken away, and one with other words: each is told as it is by then
    document.querySelector('[for=a]').textContent = 'Full name'
    document.querySelector('[for=c]').remove()
    document.querySelector('p').outerHTML = '<label for="e">Remarks</label>'
    put('b', 'xy')
    expect(['a', 'c', 'e'].map((id) => at(id)[0])).toEqual(['Full name', 'and number', 'Remarks'])
  })

  test('a tick in a long list does not have the browser look for the labels of each field', async () => {
    const { p, port } = shown(Array.from({ length: 300 }, (_, i) => `<label><input type="checkbox" id="k${i}"> Item ${i}</label>`).join(''))
    const own = Object.getOwnPropertyDescriptor(p.w.HTMLInputElement.prototype, 'labels') as PropertyDescriptor
    let looks = 0
    Object.defineProperty(p.w.HTMLInputElement.prototype, 'labels', {
      ...own,
      get() {
        looks++
        return own.get?.call(this)
      },
    })
    typeIn(p, p.w.document.getElementById('k7'), true)
    await p.advance(150)
    expect(port.sent.filter((m) => m.type === 'it:carry').at(-1).carry.typed.fields).toMatchObject([{ name: '#k7', now: 'true' }])
    expect(looks).toBe(0)
  })

  test('a new version has no tick on the item that has come into the place of the one ticked, and goes on telling what stands', async () => {
    const list = (items: string[]) => `${items.map((x) => `<div><input type="checkbox"> <span>${x}</span></div>`).join('')}<input id="a">`
    const old = shown(list(['Milk', 'Eggs', 'Tea']))
    typeIn(old.p, old.p.w.document.querySelector('input'), true)
    typeIn(old.p, old.p.w.document.querySelector('#a'), 'and a cake')
    old.p.fromSite({ type: 'it:leaving', requestId: 'l1' })
    const next = shown(list(['Bread', 'Rice', 'Salt']))
    next.p.fromSite({ type: 'it:arrive', requestId: 'a1', carry: old.port.sent.at(-1).carry })
    await settle()
    await next.p.advance(2000)
    const field = next.p.w.document.querySelector('#a')
    expect([next.p.w.document.querySelectorAll('input:checked').length, field.value]).toEqual([0, 'and a cake'])
    const told = () => next.port.sent.filter((m) => m.type === 'it:carry').at(-1).carry.typed.fields
    expect(told()).toMatchObject([{ name: '#a', was: '', now: 'and a cake' }])
    // Said before it is said to be as it is to be seen: the site offers the person what of theirs is not among it by then
    const order = next.port.sent.map((m) => m.type)
    expect(order.indexOf('it:carry')).toBeGreaterThan(-1)
    expect(order.indexOf('it:carry')).toBeLessThan(order.indexOf('it:settled'))
    field.value = ''
    await next.p.advance(150)
    expect(told()).toEqual([])
  })
})
