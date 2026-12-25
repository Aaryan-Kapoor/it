// A page that writes its whole document again once it has loaded, with `document.open` or
// `document.write`, in Chromium and in Firefox themselves: which listeners a browser takes away
// as it does, and that the frame loads again, are the browser's own. The page is shown in a
// sandboxed frame, as It shows one, and the document around it stands in for the site: it gives
// each document that says hello a channel, and asks the frame after each load who is there.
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

/** The site: with `?letsgo` it closes the channel at every load, as it does under the small page of a call, and otherwise only where the frame does not say who is there. */
const SITE = `<!doctype html><body><script>
  const frame = Object.assign(document.createElement('iframe'), { sandbox: 'allow-scripts', width: 400, height: 300, src: '/page.html' })
  const letsGo = location.search === '?letsgo'
  let port = null, answered = '', nonce = '', late, now = { said: 'first' }, revision = 1
  window.site = { channels: 0, get open() { return port !== null }, settled: 0, heard: [], state(state) { now = state; port?.postMessage({ type: 'it:state', state, revision: ++revision }) } }
  const gone = () => {
    port?.close()
    port = null
    site.settled++
    frame.contentWindow.postMessage({ type: 'it:gone' }, '*')
  }
  frame.addEventListener('load', () => {
    if (!port) return void site.settled++
    if (letsGo) return gone()
    nonce = String(Math.random())
    late = setTimeout(gone, 1500)
    frame.contentWindow.postMessage({ type: 'it:who', nonce }, '*')
  })
  addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow) return
    if (e.data.type === 'it:here' && e.data.nonce === nonce && e.data.doc === answered) {
      clearTimeout(late)
      site.settled++
    }
    if (e.data.type !== 'it:hello' || e.data.doc === answered) return
    answered = e.data.doc
    port?.close()
    const channel = new MessageChannel()
    port = channel.port1
    site.channels++
    port.onmessage = (m) => {
      site.heard.push(m.data)
      if (m.data.type === 'it:action') channel.port1.postMessage({ type: 'it:result', requestId: m.data.requestId, ok: true })
    }
    frame.contentWindow.postMessage({ type: 'it:port', v: 2, opens: true }, '*', [channel.port2])
    port.postMessage({ type: 'it:state', state: now, revision })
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
  async function opened(search = ''): Promise<{ tab: Page; frame: Frame }> {
    const context = await browser.newContext()
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    tab.setDefaultTimeout(10_000)
    await tab.goto(`${origin}/${search}`)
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
    // Where the site let the channel go, a page that heard so asks for another at once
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
    test.skipIf(!here(type))(`with ${how}, it goes on hearing its state and sending what is done on it, over the channel it had`, async () => {
      const { tab, frame } = await opened()
      expect(await rewritten(tab, frame, NEW, open)).toBe(0)
      expect(await acted(frame, 'press')).toBe('done')
      // What stood in the state already is in the new document, and what comes later too
      expect(await frame.textContent('#now')).toBe('first')
      await tab.evaluate(() => window.site.state({ said: 'second' }))
      await expect.poll(() => frame.textContent('#now')).toBe('second')
      expect((await heard(tab, 'it:action')).map((m) => m.envelope?.name)).toEqual(['press'])
    })

  test.skipIf(!here(type))('where the site lets the channel go, it asks for another, once', async () => {
    const { tab, frame } = await opened('?letsgo')
    expect(await rewritten(tab, frame)).toBe(1)
    expect(await acted(frame, 'press')).toBe('done')
    expect((await heard(tab, 'it:action')).map((m) => m.envelope?.name)).toEqual(['press'])
  })

  test.skipIf(!here(type))('what its script fails with, and what the person types in it, are told, each once however often it is written', async () => {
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
  })

  test.skipIf(!here(type))('one that writes back the whole of itself, with It in it, has It once', async () => {
    const { tab, frame } = await opened('?letsgo')
    expect(await rewritten(tab, frame, page(origin).replace('id="was"', 'id="now"'))).toBe(1)
    expect(await acted(frame, 'press')).toBe('done')
    await tab.evaluate(() => window.site.state({ said: 'second' }))
    await expect.poll(() => frame.textContent('#now')).toBe('second')
    expect(await heard(tab, 'it:action')).toHaveLength(1)
    expect(await heard(tab, 'it:fault')).toEqual([])
  })

  test.skipIf(!here(type))('it is not handed what hears the site, and a channel from anyone else is not taken', async () => {
    const { tab, frame } = await opened('?letsgo')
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
