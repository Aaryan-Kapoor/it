// What the script It puts in every page tells the site of how tall the small page of a call is,
// in Chromium and in Firefox themselves: how tall a document's content is, with and without a
// doctype, is the browser's own, which no stand-in for one knows. The page is shown here as a
// document of its own, and the test stands in for the site at the other end of its channel. It
// answers each hello with a channel, says that it frames a call where the address asks it to
// (`?call`), and writes down each height the page sends.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { CALL_FRAME } from '@it/protocol'
import { type Browser, type BrowserType, chromium, firefox, type Page, webkit } from 'playwright'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { RUNTIME } from './src/runtime.generated'

/** What the page below gives the tests that run in it. */
declare global {
  interface Window {
    heights: { height: number; at: number }[]
    sent: { height: number; at: number }[]
    channels: number
    gone(): void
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
  // The engine Safari is built on, where CI has installed it with all it needs to start
  ...(process.env.IT_TEST_WEBKIT ? ([['WebKit', webkit]] as const) : []),
] as const
for (const [name, type] of BROWSERS) {
  const why = 'Bun' in globalThis ? 'Playwright, which runs the browser, does not run under Bun' : `Playwright has no ${name} installed on this machine`
  if (!here(type)) console.log(`  skip  where ${name} says how tall the small page of a call is: ${why}`)
}

/** What stands in for the site, in the page itself: it answers each document's hello once with a channel, says it frames a call where the address has `?call`, and writes down each height the page sends as it sends it and as it arrives. */
const SITE = `<script>window.__IT__ = { app: location.origin, id: 'call', version: 1, keep: '/keep' }</script>
<script>
  // Each height the page sends, written down as it sends it, and then sent on unchanged: how often
  // it sends is the page's own doing, and when each arrives below is the browser's as well
  window.sent = []
  const post = MessagePort.prototype.postMessage
  MessagePort.prototype.postMessage = function (message, ...rest) {
    if (message?.type === 'it:height') window.sent.push({ height: message.height, at: performance.now() })
    return post.call(this, message, ...rest)
  }
</script>
<script src="/runtime.js"></script>
<script>
  window.heights = []
  window.channels = 0
  const frames = new URLSearchParams(location.search).has('call')
  const answered = new Set()
  window.addEventListener('message', (e) => {
    if (e.data?.type !== 'it:hello' || answered.has(e.data.doc)) return
    answered.add(e.data.doc)
    const channel = new MessageChannel()
    window.channels++
    channel.port1.onmessage = (m) => {
      if (m.data?.type === 'it:height') window.heights.push({ height: m.data.height, at: performance.now() })
    }
    window.postMessage({ type: 'it:port', v: 2, ...(frames ? { call: true } : {}) }, location.origin, [channel.port2])
  })
  window.gone = () => window.postMessage({ type: 'it:gone' }, location.origin)
</script>`
/** A whole document, and a fragment with no doctype, each with one block 120 pixels tall in a body with no margin. */
const WHOLE = `<!doctype html><html><head>${SITE}<style>body { margin: 0 }</style></head><body><div id="box" style="height: 120px"></div></body></html>`
const FRAGMENT = `${SITE}<style>body { margin: 0 }</style><div id="box" style="height: 120px"></div>`

describe.each(BROWSERS)('how tall the small page of a call is, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  beforeAll(async () => {
    if (!here(type)) return
    server = http.createServer((req, res) => {
      if (req.url === '/runtime.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(RUNTIME)
      if (req.url === '/keep') return res.writeHead(204).end()
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.url?.startsWith('/fragment') ? FRAGMENT : WHOLE)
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

  /** A tab with the page open in it, in a window 600 pixels tall, given its channel by a site that frames a call or not. */
  async function opened(address: string): Promise<Page> {
    const context = await browser.newContext({ viewport: { width: 500, height: 600 } })
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    await tab.goto(`${origin}${address}`)
    await tab.waitForFunction(() => window.channels > 0)
    return tab
  }
  /** Waits until the last height the page sent is this one. */
  async function told(tab: Page, wanted: number): Promise<void> {
    try {
      await tab.waitForFunction((h) => window.heights.at(-1)?.height === h, wanted, { timeout: 3000 })
    } catch {
      expect(await tab.evaluate(() => window.heights.at(-1)?.height)).toBe(wanted)
    }
  }
  const resize = (tab: Page, height: number) =>
    tab.evaluate((h) => {
      document.getElementById('box')!.style.height = `${h}px`
    }, height)

  test.skipIf(!here(type))('a site that frames no call is sent nothing', async () => {
    const tab = await opened('/')
    await resize(tab, 300)
    await tab.evaluate(() => new Promise((r) => setTimeout(r, 500)))
    expect(await tab.evaluate(() => window.heights.length)).toBe(0)
  })

  test.skipIf(!here(type))('a whole document says how tall what it holds is, shorter than its window, and again when that changes either way', async () => {
    const tab = await opened('/?call')
    await told(tab, 120)
    await resize(tab, 340)
    await told(tab, 340)
    await resize(tab, 60)
    await told(tab, 60)
    // With the body's own edge under what it holds
    await tab.evaluate(() => {
      document.body.style.padding = '0 0 16px'
    })
    await told(tab, 76)
  })

  test.skipIf(!here(type))('a fragment with no doctype says the same, though its body fills its window', async () => {
    const tab = await opened('/fragment?call')
    await told(tab, 120)
    await resize(tab, 800)
    await told(tab, 800)
    await resize(tab, 44)
    await told(tab, 44)
  })

  test.skipIf(!here(type))(
    'a document that changes its height all the while sends no more often than It allows, and one that lost its channel says it again over the next',
    async () => {
      const tab = await opened('/?call')
      await told(tab, 120)
      await tab.evaluate(async () => {
        for (let i = 0; i < 40; i++) {
          document.getElementById('box')!.style.height = `${200 + i}px`
          await new Promise((r) => setTimeout(r, 10))
        }
      })
      await told(tab, 239)
      // Every height that arrived is one the page sent, in the order it sent them
      const sent = await tab.evaluate(() => window.sent)
      expect(await tab.evaluate(() => window.heights.map((h) => h.height))).toEqual(sent.map((h) => h.height))
      // How often it sends is read where it sends, and over several sends: a browser that is busy
      // as one arrives hands it on late, and the next one then arrives sooner after it than it was sent
      expect(sent.length).toBeGreaterThanOrEqual(3)
      for (let i = 1; i < sent.length; i++) expect(sent[i]!.at - sent[i - 1]!.at).toBeGreaterThanOrEqual(CALL_FRAME.everyMs - 20)
      const before = await tab.evaluate(() => window.heights.length)
      await tab.evaluate(() => window.gone())
      await tab.waitForFunction(() => window.channels > 1)
      await tab.waitForFunction((n) => window.heights.length > n, before)
      expect(await tab.evaluate(() => window.heights.at(-1)?.height)).toBe(239)
    },
  )
})
