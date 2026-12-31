// @vitest-environment node
// A page that is left and kept out of sight for a while (rest.ts), as its script is built and
// served, in a stand-in for a browser. What it must get right: it says that it is still only where
// it is, and says so no longer the moment it does anything; and once the person is back it has what
// changed before it says that it can be seen, with nothing of its own done anew.
import { JSDOM } from 'jsdom'
import { describe, expect, test } from 'vitest'
import { scriptWith } from './kept'

const SCRIPT = { on: await scriptWith(true), off: await scriptWith(false) }
const APP = 'http://app.test'
/** The person types, ticks or writes in the element called `a`. */
function typeIn(w: any, what: string | boolean) {
  const el = w.document.querySelector('#a')
  el.dispatchEvent(new w.Event('focusin', { bubbles: true }))
  if (typeof what === 'boolean') el.checked = what
  else if (el.localName === 'input') el.value = what
  else el.textContent = what
  el.dispatchEvent(new w.Event('input', { bubbles: true, composed: true }))
}
/** A page with its script in it, that has loaded and been given its channel and its state. */
async function page(html: string, before: (w: any) => void = () => {}, script = SCRIPT.on) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    url: 'http://content.test/s/a-token/v/3/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  const w = dom.window as any
  /** What reached the person of the browser's own, in the order it did. */
  const heard: string[] = []
  /** What was said on the page's window, and what over its channel. */
  const said: any[] = []
  let sent: any[] = []
  // A browser numbers a document's timers one after another
  const timers = new Map<number, { at: number; fn: () => void }>()
  let now = 0
  let numbered = 0
  w.setTimeout = (fn: () => void, ms = 0) => {
    timers.set(++numbered, { at: now + ms, fn })
    return numbered
  }
  w.clearTimeout = (id: number) => void timers.delete(id)
  w.setInterval = () => ++numbered
  const asks: string[] = []
  w.fetch = async (url: string) => {
    asks.push(new w.URL(url, w.document.baseURI).pathname)
    return { status: 204 }
  }
  let seen: ((list: { getEntries: () => { name: string }[] }) => void)[] = []
  w.PerformanceObserver = class {
    constructor(private fn: (typeof seen)[number]) {}
    observe() {
      seen.push(this.fn)
    }
    disconnect() {
      seen = seen.filter((fn) => fn !== this.fn)
    }
  }
  w.HTMLMediaElement.prototype.play = async function play() {}
  w.AudioNode = class {
    connect(_to: unknown) {
      heard.push('sound')
    }
  }
  w.AudioContext = class {}
  for (const name of ['alert', 'confirm', 'print', 'open']) w[name] = () => heard.push(name)
  w.HTMLAnchorElement.prototype.click = undefined
  delete w.HTMLAnchorElement.prototype.click
  w.HTMLElement.prototype.click = () => heard.push('click')
  // A canvas shows what the test says it does (`shows`), and a small one that it is copied to has that
  w.HTMLCanvasElement.prototype.getContext = function () {
    return {
      clearRect: () => {},
      drawImage: (from: any) => {
        if (from.shows === 'tainted') throw new Error('SecurityError')
        this.has = from.shows ?? 0
      },
      getImageData: () => ({ data: new Uint8ClampedArray(16).fill(this.has) }),
    }
  }
  w.__IT__ = { app: APP, id: 'plan', version: 3, keep: '/s/a-token/__it/keep' }
  w.parent.postMessage = (m: unknown, origin: string) => origin === APP && said.push(m)
  const trusted: ((e: unknown) => void)[] = []
  const listen = w.addEventListener
  w.addEventListener = (kind: string, hear: (e: unknown) => void, ...how: unknown[]) => {
    if (kind === 'pointerdown') trusted.push(hear)
    listen.call(w, kind, hear, ...how)
  }
  before(w)
  w.eval(script)
  if (w.document.readyState !== 'complete') await new Promise((r) => w.addEventListener('load', r))
  const turn = () => new Promise((r) => setImmediate(r))
  const fromSite = (data: unknown, ports: unknown[] = []) =>
    w.dispatchEvent(Object.assign(new w.Event('message'), { origin: APP, source: w.parent, data, ports }))
  let port: any
  /** The site hands over a channel, with the state as it is. */
  const channel = (revision: number, state: unknown) => {
    sent = []
    const mine = sent
    port = { postMessage: (m: unknown) => mine.push(structuredClone(m)), onmessage: null, close: () => {} }
    fromSite({ type: 'it:port', v: 2, media: true, sound: true, opens: true, loaded: true }, [port])
    port.onmessage({ data: { type: 'it:state', revision, state } })
  }
  channel(1, { n: 1 })
  await turn()
  return {
    w,
    heard,
    said,
    asks,
    channel,
    turn,
    sent: () => sent,
    overChannel: (data: unknown) => port.onmessage({ data }),
    /** The page goes from the screen: gives what it answers. */
    async leave(small = false): Promise<string> {
      said.length = 0
      port.onmessage({ data: { type: 'it:rest', ...(small ? { small: true } : {}) } })
      return said.map((m) => m.type).join(' ')
    },
    /** What it said on its window since. */
    since: () => said.splice(0).map((m) => m.type),
    /** The browser says that the document loaded something. */
    loads: (name: string) => {
      for (const fn of seen) fn({ getEntries: () => [{ name }] })
    },
    async advance(ms: number) {
      for (const until = now + ms; ; ) {
        const [id, due] = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0] ?? []
        if (id === undefined || !due) {
          now = until
          return
        }
        now = due.at
        timers.delete(id)
        due.fn()
        await turn()
      }
    },
    back: () => fromSite({ type: 'it:gone' }),
    /** The person presses in it, as the browser says of a press of theirs and of no other. */
    press() {
      for (const hear of trusted) hear({ isTrusted: true, type: 'pointerdown' })
    },
  }
}

describe('a page that is left', () => {
  test('says that its script can rest, and rests where it is still, saying and asking nothing', async () => {
    const p = await page('<p>Plan</p>')
    expect(p.said.find((m) => m.type === 'it:hello')).toMatchObject({ rests: true })
    expect(await p.leave()).toBe('it:rested')
    const asked = p.asks.length
    p.said.length = 0
    await p.advance(120_000)
    expect([p.since(), p.asks.length - asked]).toEqual([[], 0])
  })

  test.each([
    ['a video in it', '<video></video>', () => {}],
    ['a frame of its own', '<iframe></iframe>', () => {}],
    ['sound that it led to the speakers', '', (w: any) => new w.AudioNode().connect({})],
    ['sound it plays from an element that is nowhere in it', '', (w: any) => void w.document.createElement('audio').play()],
    ['words typed in it and not sent', '<input id="a">', (w: any) => typeIn(w, 'half a sen')],
    ['words written straight into it', '<p id="a" contenteditable></p>', (w: any) => typeIn(w, 'half a sen')],
    ['a password in it', '<input id="a" type="password">', (w: any) => typeIn(w, 'secret')],
    ['a tick in it', '<input id="a" type="checkbox">', (w: any) => typeIn(w, true)],
    ['something it is keeping', '', (w: any) => void w.It.store.set('a', 1)],
    ['an action that is not answered', '', (w: any) => void w.It.action('approve')],
    ['more in it than is kept', '<i></i>'.repeat(20_100), () => {}],
    ['a drawing larger than is kept', '<canvas width="9000" height="9000"></canvas>', () => {}],
    ['a drawing that shows nothing that can be read', '<canvas width="90" height="90"></canvas>', () => {}],
    [
      'a drawing that may not be read',
      '<canvas width="90" height="90"></canvas>',
      (w: any) => Object.assign(w.document.querySelector('canvas'), { shows: 'tainted' }),
    ],
  ])('does not rest with %s', async (_what, html, does) => {
    const p = await page(html)
    does(p.w)
    expect(await p.leave()).toBe('it:stirs')
  })

  test.each([
    ['changes itself', (p: any) => p.w.document.body.append('More')],
    ['loads something', (p: any) => p.loads('http://content.test/s/a-token/v/3/late.png')],
    ['makes a sound', (p: any) => new p.w.AudioContext()],
    ['makes an element that sounds', (p: any) => p.w.document.createElement('audio')],
    ['shows a dialog', (p: any) => p.w.alert('Hello')],
    ['asks something', (p: any) => p.w.confirm('Sure?')],
    ['prints', (p: any) => p.w.print()],
    ['opens a tab', (p: any) => p.w.open('https://example.com')],
    ['follows a link', (p: any) => p.w.document.createElement('a').click()],
    ['follows a link by an event', (p: any) => p.w.document.createElement('a').dispatchEvent(new p.w.MouseEvent('click'))],
    ['takes a step in the history', (p: any) => p.w.history.pushState(1, '', '#on')],
    ['goes to another part of itself', (p: any) => p.w.dispatchEvent(new p.w.Event('hashchange'))],
    ['sends something', (p: any) => void p.w.It.action('approve')],
    ['keeps something', (p: any) => void p.w.It.store.set('a', 1)],
  ])('rests no longer once it %s', async (_what, does) => {
    const p = await page('<p>Plan</p>')
    expect(await p.leave()).toBe('it:rested')
    p.said.length = 0
    does(p)
    does(p)
    await p.turn()
    // Said once, with nothing come of it. One that has something for its agent asks for a channel as well
    expect(p.since().filter((t) => t !== 'it:hello')).toEqual(['it:stirs'])
    expect([p.heard, p.w.location.hash]).toEqual([[], ''])
  })

  test('nor where it sets one timer after another, which it is not where one that was set runs out', async () => {
    const one = await page('')
    one.w.setTimeout(() => {}, 3000)
    expect(await one.leave()).toBe('it:rested')
    one.said.length = 0
    await one.advance(20_000)
    expect(one.since()).toEqual([])
    const p = await page('')
    const next = () => p.w.setTimeout(next, 700)
    next()
    await p.leave()
    p.said.length = 0
    await p.advance(2000)
    expect(p.since()).toEqual(['it:stirs'])
  })

  test('nor where what it has drawn changes, which it is not where it stays as it was', async () => {
    const drawing = async () => {
      const p = await page('<canvas width="90" height="90"></canvas>')
      p.w.document.querySelector('canvas').shows = 7
      expect(await p.leave()).toBe('it:rested')
      p.said.length = 0
      return p
    }
    const still = await drawing()
    await still.advance(20_000)
    expect(still.since()).toEqual([])
    for (const at of [500, 1500]) {
      const p = await drawing()
      await p.advance(at)
      p.w.document.querySelector('canvas').shows = 8
      await p.advance(1000)
      expect(p.since()).toEqual(['it:stirs'])
    }
  })

  test('is smaller where nobody can say how much memory there is', async () => {
    const p = await page('<i></i>'.repeat(6000))
    expect(await p.leave(true)).toBe('it:stirs')
    const small = await page('<i></i>'.repeat(4000))
    expect(await small.leave(true)).toBe('it:rested')
  })

  /** A key of the person's, pressed in the page and in no field. */
  const key = (w: any, name: string | undefined, held: object = {}) => {
    const e = new w.KeyboardEvent('keydown', { key: name, bubbles: true, ...held })
    if (name === undefined) Object.defineProperty(e, 'key', { value: undefined })
    w.document.body.dispatchEvent(e)
  }
  const says = (kind: string) => (w: any) => w.document.body.dispatchEvent(new w.Event(kind, { bubbles: true }))
  test.each<[string, (w: any) => void]>([
    ['was sent', (w) => typeIn(w, 'Ana')],
    ['was taken back', (w) => ['Ana', ''].forEach((words) => void typeIn(w, words))],
    [
      'was put into a list, and its field taken away',
      (w) => {
        typeIn(w, 'Ana')
        w.document.querySelector('#a').replaceWith('Ana')
      },
    ],
    ['went into no field', (w) => key(w, 'a')],
    ['is a letter of another keyboard, held with keys that make it', (w) => key(w, '@', { ctrlKey: true, altKey: true, modifierAltGraph: true })],
    ['is written with several keys for one letter', (w) => key(w, 'Process')],
    ['was filled in by the browser', (w) => key(w, undefined)],
    ['was ticked or chosen', says('change')],
    ['was kept from its field by the page', says('beforeinput')],
    ['was composed', says('compositionstart')],
    ['was pasted', says('paste')],
    ['was dropped', says('drop')],
    ['was asked for in a box of the browser’s', (w) => w.prompt('Who are you?')],
    // As it may hear what they say to its microphone
    ['was given to it through the camera or the microphone', (w) => void w.It.photo().catch(() => {})],
  ])('does not rest once the person wrote something in it, though it %s', async (_what, does) => {
    const p = await page('<input id="a">', (w) => {
      w.prompt = () => 'Ana'
    })
    does(p.w)
    void p.w.It.action('name', { name: 'Ana' })
    await p.turn()
    for (const { requestId } of p.sent().filter((m) => m.requestId)) p.overChannel({ type: 'it:result', requestId, ok: true, actionId: 'a1' })
    await p.turn()
    expect(await p.leave()).toBe('it:stirs')
  })

  test('nor with what the person had typed in the document it took the place of', async () => {
    const p = await page('<input id="a">')
    p.overChannel({ type: 'it:arrive', requestId: 'r1', carry: { v: 3, counts: {}, fields: [['#a', 'value', 'Ana', null]] } })
    await p.advance(2000)
    await p.turn()
    expect(await p.leave()).toBe('it:stirs')
  })

  test.each<[string, string, (w: any) => void]>([
    ['written in the page', '<iframe id="f"></iframe>', (w) => w.document.querySelector('#f').remove()],
    [
      'made by a script, within something else',
      '',
      (w) => {
        const box = w.document.createElement('div')
        box.innerHTML = '<p><iframe></iframe></p>'
        w.document.body.append(box)
        setTimeout(() => box.remove())
      },
    ],
    [
      'made in a part of the page that is closed to all but its script',
      '<div id="host"></div>',
      (w) => {
        const root = w.document.querySelector('#host').attachShadow({ mode: 'closed' })
        const frame = root.appendChild(w.document.createElement('iframe'))
        setTimeout(() => frame.remove())
      },
    ],
  ])('does not rest where it ever had a frame of its own, %s, though that is gone', async (_what, html, does) => {
    const p = await page(html)
    does(p.w)
    await new Promise((done) => setTimeout(done, 20))
    expect(p.w.length).toBe(0)
    expect(await p.leave()).toBe('it:stirs')
  })

  test('rests once the frame is gone that a file was downloaded from, which It put there itself', async () => {
    const p = await page('<a id="d" href="data:text/csv,1" download="one.csv">Save</a>', (w) => {
      w.fetch = async () => ({ ok: true, status: 200, blob: async () => new w.Blob(['1']) })
      w.MessageChannel = MessageChannel
    })
    p.w.document.querySelector('#d').dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true }))
    await new Promise((done) => setTimeout(done, 20))
    const frame = p.w.document.querySelector('iframe')
    expect(frame.hidden).toBe(true)
    frame.remove()
    await new Promise((done) => setTimeout(done, 20))
    expect(await p.leave()).toBe('it:rested')
  })

  test('rests where the person only pressed, moved about and used keys that write nothing', async () => {
    const p = await page('<button id="a">Go</button>', (w) => {
      w.prompt = () => null
    })
    for (const kind of ['pointerdown', 'click', 'wheel', 'scroll', 'focusin']) says(kind)(p.w)
    // Space among them, which scrolls the page or presses the button that has the keyboard
    for (const name of ['ArrowDown', 'PageDown', 'Enter', 'Escape', 'Tab', 'Shift', ' ']) key(p.w, name)
    key(p.w, 'k', { ctrlKey: true })
    key(p.w, 'c', { metaKey: true })
    p.w.prompt('Who are you?')
    expect(await p.leave()).toBe('it:rested')
  })
})

describe('a page that is never left', () => {
  test('finds everything of the browser’s as it was, and is asked nothing, where It is shipped with no page kept', async () => {
    const names = ['alert', 'confirm', 'print', 'prompt', 'AudioContext', 'Audio', 'PerformanceObserver', 'MutationObserver']
    const own = (w: any) => [...names.map((n) => w[n]), w.HTMLMediaElement.prototype.play, w.AudioNode.prototype.connect]
    let before: unknown[] = []
    const heard: Record<'on' | 'off', string[]> = { on: [], off: [] }
    const load = (which: 'on' | 'off') =>
      page(
        '<input id="a">',
        (w) => {
          before = own(w)
          const listen = w.addEventListener
          w.addEventListener = (kind: string, ...how: unknown[]) => {
            heard[which].push(kind)
            listen.call(w, kind, ...how)
          }
        },
        SCRIPT[which],
      )
    await load('on')
    const p = await load('off')
    expect(own(p.w)).toEqual(before)
    // Nothing is listened for of what the person does but what always was
    expect(heard.on.filter((kind) => kind === 'compositionstart' || kind === 'drop')).toEqual(['compositionstart', 'drop'])
    expect(heard.off.filter((kind) => kind === 'compositionstart' || kind === 'drop')).toEqual([])
    expect(p.said.find((m) => m.type === 'it:hello')).not.toHaveProperty('rests')
    // A site that asks all the same is told that it does not rest
    expect(await p.leave()).toBe('it:stirs')
  })

  test('finds everything of the browser’s as it was, but for four functions of the same kind, name and number of arguments, which call the browser’s own', async () => {
    const names = ['alert', 'confirm', 'print', 'open', 'AudioContext', 'Audio', 'setTimeout', 'setInterval', 'MutationObserver']
    let own: unknown[] = []
    let kind: unknown
    const p = await page('', (w) => {
      w.prompt = function prompt(asks: string, given: string) {
        return `${asks} ${given}`
      }
      own = names.map((n) => (n === 'open' ? null : w[n]))
      const { value, ...rest } = Object.getOwnPropertyDescriptor(w.HTMLMediaElement.prototype, 'play') as PropertyDescriptor
      kind = { ...rest, name: value.name, length: value.length }
    })
    expect(names.map((n) => (n === 'open' ? null : p.w[n]))).toEqual(own)
    const { value, ...rest } = Object.getOwnPropertyDescriptor(p.w.HTMLMediaElement.prototype, 'play') as PropertyDescriptor
    expect({ ...rest, name: value.name, length: value.length }).toEqual(kind)
    expect(p.w.AudioNode.prototype.connect.length).toBe(1)
    expect([p.w.prompt.name, p.w.prompt.length, p.w.prompt('Who?', 'Ana')]).toEqual(['prompt', 2, 'Who? Ana'])
    new p.w.AudioNode().connect({})
    expect(p.heard).toEqual(['sound'])
  })
})

describe('a page that is come back to', () => {
  test('asks for a channel and whether its showing goes on, and has what changed before it says that it can be seen', async () => {
    const p = await page('<b data-it-bind="n"></b>')
    const heard: number[] = []
    p.w.It.onState((s: any) => heard.push(s.n))
    await p.turn()
    heard.length = 0
    await p.leave()
    const asked = p.asks.length
    p.said.length = 0
    p.back()
    expect(p.since()).toEqual(['it:hello'])
    expect(p.asks.slice(asked)).toEqual(['/s/a-token/__it/keep'])
    p.channel(2, { n: 2 })
    p.overChannel({ type: 'it:wake', requestId: 'w1' })
    expect([heard, p.w.document.querySelector('b').textContent]).toEqual([[2], '2'])
    expect(p.sent().filter((m) => m.type === 'it:woken')).toEqual([{ type: 'it:woken', requestId: 'w1' }])
    // And it is a page like any other again
    p.w.document.body.append('More')
    await p.turn()
    expect(p.since()).toEqual([])
    void p.w.It.action('approve')
    expect(p.sent().at(-1)).toMatchObject({ type: 'it:action' })
  })

  test('draws nothing again where nothing changed, and hears of the next change', async () => {
    const p = await page('')
    let heard = 0
    p.w.It.onState(() => heard++)
    await p.turn()
    heard = 0
    await p.leave()
    p.back()
    p.channel(1, { n: 1 })
    expect(heard).toBe(0)
    p.overChannel({ type: 'it:changed', revision: 2, state: { n: 2 }, kept: [] })
    expect([heard, p.w.It.state.n]).toEqual([1, 2])
  })

  test('has the browser’s own back before the person can press anything in it, those that a page changed or kept meanwhile as well', async () => {
    const p = await page('')
    const own = p.w.alert
    await p.leave()
    const kept = p.w.confirm
    p.w.print = 7
    p.back()
    kept('Sure?')
    expect([p.w.alert === own, p.w.print, p.heard]).toEqual([true, 7, ['confirm']])
  })

  test.each([
    ['pressed', true],
    ['done by itself', false],
  ])('what is %s in it before it hears that the person is back goes once, as new, over the next channel, in order', async (_what, pressed) => {
    const p = await page('<button>Go</button>')
    await p.leave()
    p.said.length = 0
    // The press reaches the page before the site's word that it is in sight, as where its script is busy
    if (pressed) p.press()
    void p.w.It.action('first')
    void p.w.It.action('second')
    void p.w.It.store.set('a', 1)
    await p.turn()
    expect(p.since().filter((t) => t !== 'it:stirs')).toEqual(['it:hello'])
    p.channel(1, { n: 1 })
    p.back()
    await p.turn()
    // The site's word comes after that, and changes nothing: no other channel is asked for
    expect(p.since()).toEqual([])
    const sent = p.sent().filter((m) => m.type === 'it:action' || m.type === 'it:store')
    expect(sent.map((m) => [m.envelope?.name ?? m.changes[0][0], m.again])).toEqual([
      ['first', undefined],
      ['second', undefined],
      ['a', undefined],
    ])
    void p.w.It.action('third')
    expect(p.sent().at(-1).envelope.name).toBe('third')
    if (!pressed) return
    p.w.alert('Hello')
    expect(p.heard).toEqual(['alert'])
  })

  test('asks for another channel again where the site lets go of that one later', async () => {
    const p = await page('')
    await p.leave()
    p.press()
    p.channel(1, { n: 1 })
    p.back()
    p.said.length = 0
    p.back()
    expect(p.since()).toEqual(['it:hello'])
  })
})
