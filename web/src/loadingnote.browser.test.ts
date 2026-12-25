// @vitest-environment node
// The note that a page was still loading as a button was pressed, in Chromium and in Firefox
// themselves: what a press at a place reaches is the browser's own to say. The person will press that
// button again, and the note may lie right over it, at the foot of a phone or at the top right of a
// wide screen. The site's notes are shown here as they are written, with the site's own styles, over a
// frame that stands in for a page: one button, as large as the window.
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { type Browser, type BrowserType, chromium, firefox } from 'playwright'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'

declare global {
  interface Window {
    note: { sayStillLoading: () => void; say: (text: string) => void }
    pressed: number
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
  if (!here(type)) console.log(`  skip  what a press on a note of the site reaches in ${name}: ${why}`)
}

const from = (file: string) => JSON.stringify(fileURLToPath(new URL(file, import.meta.url)))
/** The site's notes, with a connection to a backend that is not there, which has nothing to say. */
const ENTRY = `
import { ConvexProvider, ConvexReactClient } from 'convex/react'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { say, sayStillLoading, Toasts } from ${from('./notifications.tsx')}
const client = new ConvexReactClient('http://127.0.0.1:9', { logger: false })
createRoot(document.getElementById('notes')).render(createElement(ConvexProvider, { client }, createElement(Toasts)))
window.note = { say, sayStillLoading }
`
const SITE = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/note.css"></head>
<body><div class="shell" data-view="page"><iframe src="/page" style="position: fixed; inset: 0; width: 100%; height: 100%; border: 0"></iframe><div id="notes"></div></div>
<script>window.pressed = 0; addEventListener('message', (e) => { if (e.data === 'pressed') pressed++ })</script><script src="/note.js"></script></body></html>`
const PAGE = `<!doctype html><button style="position: fixed; inset: 0; width: 100%; height: 100%" onclick="parent.postMessage('pressed', '*')">Add</button>`

describe.each(BROWSERS)('the note that a page was still loading, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  beforeAll(async () => {
    if (!here(type)) return
    const built = await build({
      configFile: false,
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
      // As a release is built, and not as a test runs
      esbuild: { jsx: 'automatic', jsxDev: false },
      plugins: [{ name: 'entry', resolveId: (id) => (id === 'virtual:note' ? id : undefined), load: (id) => (id === 'virtual:note' ? ENTRY : undefined) }],
      root: fileURLToPath(new URL('..', import.meta.url)),
      build: { write: false, minify: false, rollupOptions: { input: 'virtual:note', output: { format: 'iife' } } },
    })
    const { output } = (Array.isArray(built) ? built[0] : built) as { output: { code?: string }[] }
    const script = output[0]?.code
    if (!script) throw new Error('The site’s notes were not built.')
    const styles = readFileSync(new URL('./styles.css', import.meta.url))
    server = http.createServer((req, res) => {
      if (req.url === '/note.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(script)
      if (req.url === '/note.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(styles)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.url === '/page' ? PAGE : SITE)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await type.launch({ timeout: 0 })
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

  test.skipIf(!here(type)).each([
    ['a phone', { width: 390, height: 700 }],
    ['a wide screen', { width: 1200, height: 800 }],
  ])('lets a press through to the button under it, by the mouse and by a finger, and goes while the mouse rests there, on %s', async (_what, viewport) => {
    const context = await browser.newContext({ viewport, hasTouch: true })
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    tab.setDefaultTimeout(8000)
    await tab.goto(origin)
    await tab.frameLocator('iframe').locator('button').waitFor()
    const middle = async (words: string) => {
      const box = (await tab.getByText(words).boundingBox())!
      return [box.x + box.width / 2, box.y + box.height / 2] as const
    }
    const pressed = () => tab.evaluate(() => window.pressed)
    const words = 'This page was still loading, so that press did nothing.'
    await tab.evaluate(() => window.note.sayStillLoading())
    await tab.getByText(words).waitFor()
    const at = await middle(words)
    await tab.touchscreen.tap(...at)
    await expect.poll(pressed).toBe(1)
    await tab.mouse.click(...at)
    await expect.poll(pressed).toBe(2)
    await tab.getByText(words).waitFor({ state: 'detached', timeout: 6000 })
    // Any other note of the site's is still the site's to press, and stays while the mouse rests on it to read it
    await tab.mouse.move(5, viewport.height / 2)
    await tab.evaluate(() => window.note.say('Link copied'))
    await tab.getByText('Link copied').waitFor()
    await tab.mouse.click(...(await middle('Link copied')))
    await tab.waitForTimeout(3500)
    expect(await pressed()).toBe(2)
    expect(await tab.getByText('Link copied').count()).toBe(1)
  })
})
