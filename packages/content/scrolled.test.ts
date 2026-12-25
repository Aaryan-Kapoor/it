// Where a page was scrolled to when its agent publishes a new version of it, in Chromium and in
// Firefox themselves: whether the window scrolls, or the page's body, or a box inside it, is the
// browser's own to decide from the page's styles, which no stand-in for one does. The page is
// shown here as a document of its own, and asks itself what the site asks: the one that leaves
// what it is carrying, and the one that takes its place to put it back.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Browser, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { RUNTIME } from './src/runtime.generated'

/** What the page below gives the tests that run in it. */
declare global {
  interface Window {
    /** Asks It's script in the page, and gives its answer. */
    asked(message: { type: string; [name: string]: unknown }): Promise<{ carry?: unknown }>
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
  if (!here(type)) console.log(`  skip  where a page is scrolled to in ${name} as its agent publishes it again: ${why}`)
}

/** The ways a page can be laid out, by which of its boxes the person then scrolls. */
const LAYOUTS: Record<string, string> = {
  'its window': '<!doctype html><style>MORE</style><body>LONG</body>',
  'its body, where that and the document each scroll what does not fit':
    '<!doctype html><style>html, body { height: 100%; overflow: auto } MORE</style><body>LONG</body>',
  'its body, where that and the document each cut what is too wide':
    '<!doctype html><style>html, body { height: 100%; overflow-x: hidden } MORE</style><body>LONG</body>',
  'its body, where that scrolls smoothly':
    '<!doctype html><style>html, body { height: 100%; overflow: auto; scroll-behavior: smooth } MORE</style><body>LONG</body>',
  'its window, where that scrolls smoothly': '<!doctype html><style>html { scroll-behavior: smooth } MORE</style><body>LONG</body>',
  'a box in it that scrolls smoothly':
    '<!doctype html><style>main { height: 200px; overflow: auto; scroll-behavior: smooth } MORE</style><body><main>LONG</main></body>',
  'a box in it': '<!doctype html><style>main { height: 200px; overflow: auto } MORE</style><body><main>LONG</main></body>',
  'its window, where it says nothing of what kind of document it is': '<style>MORE</style><body>LONG</body>',
}
/** A page laid out so, and what stands in for the site in the page itself. */
const page = (layout: string) =>
  (LAYOUTS[layout] ?? '')
    .replace('MORE', 'body { margin: 0 }')
    .replace('LONG', '<div style="height: 3000px">A long page</div>')
    .replace(
      '<style>',
      `<script>window.__IT__ = { app: location.origin, id: 'scrolled', version: 1, keep: '/keep' }</script>
<script src="/runtime.js"></script>
<script>
  const waiting = new Map()
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = (m) => waiting.get(m.data?.requestId)?.(m.data)
  let given = false
  window.addEventListener('message', (e) => {
    if (e.data?.type !== 'it:hello' || given) return
    given = true
    window.postMessage({ type: 'it:port', v: 2 }, location.origin, [port2])
  })
  window.asked = (message) => new Promise((answered) => {
    const requestId = String(waiting.size)
    waiting.set(requestId, answered)
    port1.postMessage({ ...message, requestId })
  })
</script><style>`,
    )

describe.each(BROWSERS)('where a page was scrolled to as its agent publishes it again, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  beforeAll(async () => {
    if (!here(type)) return
    server = http.createServer((req, res) => {
      if (req.url === '/runtime.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(RUNTIME)
      if (req.url === '/keep') return res.writeHead(204).end()
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(new URL(req.url ?? '/', origin).searchParams.get('layout') ?? ''))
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

  /** Where the window, and whichever box in it scrolls, are scrolled to. */
  const standsAt = (tab: Page) => tab.evaluate(() => [window.scrollY, document.body.scrollTop, document.querySelector('main')?.scrollTop ?? 0])

  test.skipIf(!here(type)).each(Object.keys(LAYOUTS))('is kept where the person scrolls %s', async (layout) => {
    const context = await browser.newContext({ viewport: { width: 500, height: 400 } })
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    const address = `${origin}/?layout=${encodeURIComponent(layout)}`
    await tab.goto(address)
    await tab.mouse.move(100, 100)
    await tab.mouse.wheel(0, 700)
    // A browser may take a moment over the scrolling: until it is over, it is somewhere else each time
    let was: number[] = []
    await expect
      .poll(
        async () => {
          const before = was
          was = await standsAt(tab)
          return Math.max(...was) > 0 && was.join() === before.join()
        },
        { interval: 200, timeout: 10_000 },
      )
      .toBe(true)
    const { carry } = await tab.evaluate(() => window.asked({ type: 'it:leaving' }))
    const next = await context.newPage()
    await next.goto(address)
    expect(await standsAt(next)).toEqual([0, 0, 0])
    await next.evaluate((carry) => window.asked({ type: 'it:arrive', carry }), carry)
    expect(await standsAt(next)).toEqual(was)
    if (layout.startsWith('a box')) return
    // Gone back to the top meanwhile, in the document that is still in front: that is where the new one is too
    await tab.evaluate(() => {
      for (const el of [document.scrollingElement, document.body]) el?.scrollTo({ top: 0, behavior: 'instant' })
    })
    const { carry: since } = await tab.evaluate(() => window.asked({ type: 'it:leaving' }))
    await next.evaluate((carry) => window.asked({ type: 'it:arrive', carry }), since)
    expect(await standsAt(next)).toEqual([0, 0, 0])
  })
})
