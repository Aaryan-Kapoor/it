// What the script It puts in every page tells the site of the keys pressed in the small page of a
// call, in Chromium and in Firefox themselves: a key a person presses is the browser's own, which
// a script cannot make. The page is shown here as a document of its own, and the test stands in
// for the site at the other end of its channel. It answers each hello with a channel, says that it
// frames a call where the address asks it to (`?call`), and writes down each key the page sends.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Browser, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { RUNTIME } from './src/runtime.generated'

/** What the page below gives the tests that run in it. */
declare global {
  interface Window {
    keys: string[]
    channels: number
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
  if (!here(type)) console.log(`  skip  where ${name} says which keys the small page of a call left alone: ${why}`)
}

/** What stands in for the site, in the page itself, and a page with a button, a field, and a box that uses the right arrow itself. */
const PAGE = `<!doctype html><html><head><script>window.__IT__ = { app: location.origin, id: 'call', version: 1, keep: '/keep' }</script>
<script src="/runtime.js"></script>
<script>
  window.keys = []
  window.channels = 0
  const frames = new URLSearchParams(location.search).has('call')
  const answered = new Set()
  window.addEventListener('message', (e) => {
    if (e.data?.type !== 'it:hello' || answered.has(e.data.doc)) return
    answered.add(e.data.doc)
    const channel = new MessageChannel()
    window.channels++
    channel.port1.onmessage = (m) => {
      if (m.data?.type === 'it:key') window.keys.push(m.data.key)
      // Where the browser stamps a message with the person's acting, the site is told that a key was
      // pressed, and nothing of which: that message carries its type alone
      else if (m.data?.type === 'it:touch') {
        if (Object.keys(m.data).length !== 1) window.keys.push('touch with more')
      } else if (m.data?.type !== 'it:height') window.keys.push('other:' + m.data?.type)
    }
    window.postMessage({ type: 'it:port', v: 2, ...(frames ? { call: true } : {}) }, location.origin, [channel.port2])
  })
</script></head><body>
<button id="plain">Yes</button>
<input id="field" value="some words">
<div id="own" tabindex="0">A box that goes right by itself</div>
<script>document.getElementById('own').addEventListener('keydown', (e) => e.key === 'ArrowRight' && e.preventDefault())</script>
</body></html>`

describe.each(BROWSERS)('the keys the small page of a call leaves alone, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  beforeAll(async () => {
    if (!here(type)) return
    server = http.createServer((req, res) => {
      if (req.url === '/runtime.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(RUNTIME)
      if (req.url === '/keep') return res.writeHead(204).end()
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE)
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

  /** A tab with the page open in it, given its channel by a site that frames a call or not. */
  async function opened(address: string): Promise<Page> {
    const context = await browser.newContext({ viewport: { width: 500, height: 400 } })
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    await tab.goto(`${origin}${address}`)
    await tab.waitForFunction(() => window.channels > 0)
    return tab
  }
  /** Presses keys one after another, and says what the site was told of them. */
  async function pressed(tab: Page, ...keys: string[]): Promise<string[]> {
    for (const key of keys) await tab.keyboard.press(key)
    await tab.evaluate(() => new Promise((r) => setTimeout(r, 150)))
    return tab.evaluate(() => window.keys.splice(0))
  }

  test.skipIf(!here(type))('a site that frames no call is told of no key', async () => {
    const tab = await opened('/')
    await tab.focus('#plain')
    expect(await pressed(tab, 'Escape', 'ArrowLeft', 'ArrowRight')).toEqual([])
  })

  test.skipIf(!here(type))('the arrows and Escape are told, and no other key, and none that is held with another', async () => {
    const tab = await opened('/?call')
    await tab.focus('#plain')
    expect(await pressed(tab, 'ArrowRight', 'ArrowLeft', 'Escape')).toEqual(['ArrowRight', 'ArrowLeft', 'Escape'])
    expect(await pressed(tab, 'a', 'Tab', 'ArrowDown', 'ArrowUp', 'Shift+ArrowRight', 'Control+ArrowLeft', 'Alt+ArrowRight')).toEqual([])
  })

  test.skipIf(!here(type))('an arrow pressed in a field is the field’s own, where Escape is still told, and nothing typed there is', async () => {
    const tab = await opened('/?call')
    await tab.focus('#field')
    expect(await pressed(tab, 'ArrowLeft', 'ArrowRight', 'x', 'y')).toEqual([])
    expect(await pressed(tab, 'Escape')).toEqual(['Escape'])
  })

  test.skipIf(!here(type))('a key the page used itself is not told', async () => {
    const tab = await opened('/?call')
    await tab.focus('#own')
    expect(await pressed(tab, 'ArrowRight')).toEqual([])
    expect(await pressed(tab, 'ArrowLeft')).toEqual(['ArrowLeft'])
  })

  test.skipIf(!here(type))('a key the page’s own script makes up is not told', async () => {
    const tab = await opened('/?call')
    await tab.evaluate(() => {
      document.getElementById('plain')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    })
    expect(await pressed(tab)).toEqual([])
  })
})
