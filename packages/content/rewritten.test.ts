// A page that writes its whole document again once it has loaded, with `document.open` or
// `document.write`, in Chromium and in Firefox themselves: which listeners a browser takes away
// as it does, and that the frame loads again, are the browser's own. The page is shown in a
// sandboxed frame, as It shows one, and the document around it stands in for the site: it gives
// each document that says hello a channel, with all that the site says over a new one, and closes
// that at every load of the frame after the document's own, since any of them may be another's.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Browser, type BrowserType, chromium, type Frame, firefox, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { RUNTIME } from './src/runtime.generated'

/** What the site below, and the page in its frame, give the tests that run in them. */
declare global {
  interface Window {
    site: {
      channels: number
      open: boolean
      settled: number
      heard: { type: string; envelope?: { name: string }; message?: string; carry?: unknown }[]
      state(state: unknown): void
    }
    taken: string[]
    /** How often the page wrote its document again by itself, and the state each function it gave to It.onState was told. */
    writes: number
    told: string[]
  }
}

/** Whether Playwright has this browser on the machine, and can run it here. */
const here = (type: BrowserType): boolean => {
  if ('Bun' in globalThis) return false
  try {
    return existsSync(type.executablePath())
  } catch {
    return false
  }
}
const BROWSERS = [
  ['Chromium', chromium],
  ['Firefox', firefox],
] as const
for (const [name, type] of BROWSERS) {
  const why = 'Bun' in globalThis ? 'Playwright, which runs the browser, does not run under Bun' : `Playwright has no ${name} installed on this machine`
  if (!here(type)) console.log(`  skip  where a page writes its document again in ${name}: ${why}`)
}

/**
 * The site. The first load of the frame that its document answers for is the document's own. It
 * cannot tell whose any later one is, so it closes the channel there and says so (web/src/mount.tsx).
 * A state is counted where no channel is open to send it over too, as the backend counts each: a
 * page that is given two under one revision takes the second for one it was told already.
 */
const SITE = `<!doctype html><body><script>
  const frame = Object.assign(document.createElement('iframe'), { sandbox: 'allow-scripts', width: 400, height: 300, src: '/page.html' })
  let port = null, answered = '', nonce = '', counted = false, unclaimed = false, now = { said: 'first' }, revision = 1
  window.site = { channels: 0, get open() { return port !== null }, settled: 0, heard: [], state(state) { now = state; revision++; port?.postMessage({ type: 'it:state', state, revision }) } }
  frame.addEventListener('load', () => {
    unclaimed = true
    if (port && !counted) {
      nonce = String(Math.random())
      return frame.contentWindow.postMessage({ type: 'it:who', nonce }, '*')
    }
    site.settled++
    if (!port) return
    port.close()
    port = null
    frame.contentWindow.postMessage({ type: 'it:gone' }, '*')
  })
  addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow) return
    if (e.data.type === 'it:here' && e.data.nonce === nonce && e.data.doc === answered) {
      counted = true
      unclaimed = false
      site.settled++
    }
    if (e.data.type !== 'it:hello' || e.data.doc === answered) return
    answered = e.data.doc
    port?.close()
    const channel = new MessageChannel()
    port = channel.port1
    site.channels++
    counted = unclaimed
    unclaimed = false
    port.onmessage = (m) => {
      site.heard.push(m.data)
      if (m.data.type === 'it:action') channel.port1.postMessage({ type: 'it:result', requestId: m.data.requestId, ok: true })
    }
    frame.contentWindow.postMessage({ type: 'it:port', v: 2, opens: true, seat: true, loaded: counted }, '*', [channel.port2])
    port.postMessage({ type: 'it:state', state: now, revision })
    port.postMessage({ type: 'it:progress', working: true, actions: [{ id: 'a1', handed: true, turn: 'running' }] })
    port.postMessage({ type: 'it:fullscreen', on: false, enabled: true })
    port.postMessage({ type: 'it:seat', shown: true })
  })
  document.body.append(frame)
</script></body>`
const page = (app: string) => `<!doctype html><html><head><script>window.__IT__ = { app: '${app}', id: 'rewritten', version: 1, keep: '/keep' }</script>
<script src="/runtime.js"></script></head><body><p id="was" data-it-bind="said"></p></body></html>`
/** What the page writes in its place. */
const NEW = '<!doctype html><body><p id="now" data-it-bind="said"></p><input id="field"></body>'

describe.each(BROWSERS)('a page that writes its document again, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  beforeAll(async () => {
    if (!here(type)) return
    server = http.createServer((req, res) => {
      if (req.url === '/runtime.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(RUNTIME)
      if (req.url === '/keep') return res.writeHead(204).end()
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.url === '/page.html' ? page(origin) : SITE)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await type.launch({ timeout: 0 })
    // The first page a browser shows can take a long time, so one is shown here, where there is time for it
    const context = await browser.newContext()
    try {
      const tab = await context.newPage()
      await tab.goto(origin, { timeout: 0 })
    } finally {
      await context.close()
    }
  }, 300_000)
  afterAll(async () => {
    try {
      await browser?.close()
    } finally {
      if (server) {
        server.closeAllConnections()
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    }
  }, 120_000)

  /** The site with the page in its frame, loaded and given its state. */
  async function opened(): Promise<{ tab: Page; frame: Frame }> {
    const context = await browser.newContext()
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    tab.setDefaultTimeout(10_000)
    await tab.goto(`${origin}/`)
    const frame = tab.frames().find((f) => f.url().endsWith('/page.html')) as Frame
    await tab.waitForFunction(() => window.site.settled === 1 && window.site.open)
    await expect.poll(() => frame.textContent('#was')).toBe('first')
    return { tab, frame }
  }
  /** Writes the page's document again, and waits until the site has made up its mind about the load that follows. Says how many channels that took. */
  async function rewritten(tab: Page, frame: Frame, html = NEW, open = true): Promise<number> {
    const was = await tab.evaluate(() => window.site.channels)
    await frame.evaluate(
      ([html, open]) => {
        if (open) document.open()
        document.write(html as string)
        document.close()
      },
      [html, open] as const,
    )
    await tab.waitForFunction(() => window.site.settled === 2)
    // A page that heard that the site let the channel go asks for another at once
    await tab.waitForFunction(() => window.site.open, undefined, { timeout: 2000 }).catch(() => {})
    return (await tab.evaluate(() => window.site.channels)) - was
  }
  /** Sends an action from the page, and says what became of it. */
  const acted = (frame: Frame, name: string) =>
    frame.evaluate(
      (name) =>
        Promise.race([
          (window as any).It.action(name).then(
            () => 'done',
            (err: Error) => err.message,
          ),
          new Promise((r) => setTimeout(() => r('never answered'), 3000)),
        ]),
      name,
    )
  const heard = (tab: Page, type: string) => tab.evaluate((type) => window.site.heard.filter((m) => m.type === type), type)

  for (const [how, open] of [
    ['document.open', true],
    ['document.write alone', false],
  ] as const)
    test.skipIf(!here(type))(`with ${how}, it goes on hearing its state and sending what is done on it, over another channel, asked for once`, async () => {
      const { tab, frame } = await opened()
      expect(await rewritten(tab, frame, NEW, open)).toBe(1)
      expect(await acted(frame, 'press')).toBe('done')
      // What stood in the state already is in the new document, and what comes later too
      expect(await frame.textContent('#now')).toBe('first')
      await tab.evaluate(() => window.site.state({ said: 'second' }))
      await expect.poll(() => frame.textContent('#now')).toBe('second')
      expect((await heard(tab, 'it:action')).map((m) => m.envelope?.name)).toEqual(['press'])
    })

  // Every new channel begins with the state, how far the agent is, and the rest of what stands, which the page has been told already
  for (const what of ['onState', 'onProgress', 'onSeat'])
    test.skipIf(!here(type))(`one that writes itself whenever ${what} tells it something writes itself once for each thing it is told`, async () => {
      const { tab, frame } = await opened()
      const writes = () => frame.evaluate(() => window.writes)
      await frame.evaluate(
        ([what, html]) => {
          window.writes = 0
          ;(window as any).It[what as string](() => {
            window.writes++
            document.open()
            document.write(html as string)
            document.close()
          })
        },
        [what, NEW],
      )
      await tab.waitForFunction(() => window.site.settled >= 2 && window.site.open)
      await tab.waitForTimeout(500)
      expect(await writes()).toBe(1)
      await frame.fill('#field', 'some words')
      await tab.waitForTimeout(500)
      expect(await writes()).toBe(1)
      expect(await frame.inputValue('#field')).toBe('some words')
      expect(await frame.textContent('#now')).toBe('first')
      // A state that is new is told, and the page then writes itself for it, once
      await tab.evaluate(() => window.site.state({ said: 'second' }))
      await expect.poll(() => frame.textContent('#now')).toBe('second')
      await tab.waitForTimeout(500)
      expect(await writes()).toBe(what === 'onState' ? 2 : 1)
      expect(await acted(frame, 'press')).toBe('done')
    })

  test.skipIf(!here(type))('one written by a timer while its state changes is told each state once, and shows the last', async () => {
    const { tab, frame } = await opened()
    await frame.evaluate((html) => {
      window.writes = 0
      window.told = []
      ;(window as any).It.onState((state: { said: string }) => window.told.push(state.said))
      const timer = setInterval(() => {
        document.open()
        document.write(html)
        document.close()
        if (++window.writes === 5) clearInterval(timer)
      }, 150)
    }, NEW)
    for (let n = 1; n <= 8; n++) {
      await tab.evaluate((n) => window.site.state({ said: `state ${n}` }), n)
      await tab.waitForTimeout(110)
    }
    await expect.poll(() => frame.textContent('#now')).toBe('state 8')
    await tab.waitForTimeout(300)
    expect(await frame.evaluate(() => window.writes)).toBe(5)
    const told = await frame.evaluate(() => window.told)
    // One that came between two channels is passed over for the next, and none is told again
    expect(told).toEqual([...new Set(told)])
    expect([told[0], told.at(-1)]).toEqual(['first', 'state 8'])
    expect(await acted(frame, 'press')).toBe('done')
  })

  test.skipIf(!here(type))('a state that comes between two channels is told over the next one, and shown', async () => {
    const { tab, frame } = await opened()
    await frame.evaluate(() => {
      window.told = []
      ;(window as any).It.onState((state: { said: string }) => window.told.push(state.said))
    })
    // Heard after the site's own listener, which has just closed the channel at that load
    await tab.evaluate(() =>
      document.querySelector('iframe')?.addEventListener('load', () => {
        if (!window.site.open) window.site.state({ said: 'second' })
      }),
    )
    expect(await rewritten(tab, frame)).toBe(1)
    await expect.poll(() => frame.textContent('#now')).toBe('second')
    await expect.poll(() => frame.evaluate(() => window.told)).toEqual(['first', 'second'])
  })

  test.skipIf(!here(type))(
    'what its script fails with, and what the person types in it, are told however often it is written, and none of it at each writing',
    async () => {
      const { tab, frame } = await opened()
      await rewritten(tab, frame)
      await frame.evaluate((html) => {
        document.open()
        document.write(html)
        document.close()
      }, NEW)
      await tab.waitForFunction(() => window.site.settled === 3)
      await frame.evaluate(() => void setTimeout(() => (window as any).nothing.here(), 0))
      await expect.poll(async () => (await heard(tab, 'it:fault')).length).toBe(1)
      await frame.fill('#field', 'some words')
      await expect.poll(async () => JSON.stringify(await heard(tab, 'it:carry'))).toContain('some words')
      await acted(frame, 'press')
      expect(await heard(tab, 'it:fault')).toHaveLength(1)
      expect(await heard(tab, 'it:action')).toHaveLength(1)
      // What failed may not have been heard as the site let the channel go, so it is said once more over the next, and not over each after that
      for (const settled of [4, 5, 6]) {
        await frame.evaluate((html) => {
          document.open()
          document.write(html)
          document.close()
        }, NEW)
        await tab.waitForFunction((settled) => window.site.settled === settled && window.site.open, settled)
      }
      await acted(frame, 'press')
      expect(await heard(tab, 'it:fault')).toHaveLength(2)
    },
  )

  test.skipIf(!here(type))('one that writes back the whole of itself, with It in it, has It once', async () => {
    const { tab, frame } = await opened()
    expect(await rewritten(tab, frame, page(origin).replace('id="was"', 'id="now"'))).toBe(1)
    expect(await acted(frame, 'press')).toBe('done')
    await tab.evaluate(() => window.site.state({ said: 'second' }))
    await expect.poll(() => frame.textContent('#now')).toBe('second')
    expect(await heard(tab, 'it:action')).toHaveLength(1)
    expect(await heard(tab, 'it:fault')).toEqual([])
  })

  test.skipIf(!here(type))('an `addEventListener` of its own is not used to hear the site again, and a channel from anyone else is not taken', async () => {
    const { tab, frame } = await opened()
    await frame.evaluate(() => {
      window.taken = []
      const add = EventTarget.prototype.addEventListener
      window.addEventListener = EventTarget.prototype.addEventListener = function (this: EventTarget, ...given: any) {
        window.taken.push(given[0])
        return add.apply(this ?? window, given)
      }
    })
    await rewritten(tab, frame)
    expect(await frame.evaluate(() => window.taken.filter((kind) => ['message', 'error', 'pointerdown'].includes(kind)))).toEqual([])
    const own = await frame.evaluate(async () => {
      const { port1, port2 } = new MessageChannel()
      const got: unknown[] = []
      port1.onmessage = (m) => got.push(m.data)
      window.postMessage({ type: 'it:gone' }, '*')
      window.postMessage({ type: 'it:port', v: 2 }, '*', [port2])
      await new Promise((r) => setTimeout(r, 200))
      void (window as any).It.action('press')
      await new Promise((r) => setTimeout(r, 200))
      return got
    })
    expect(own).toEqual([])
    expect((await heard(tab, 'it:action')).map((m) => m.envelope?.name)).toEqual(['press'])
  })
})
