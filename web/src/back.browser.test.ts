// @vitest-environment node
// What Back does on a phone while something is open over the view, in Chromium and in Firefox
// themselves: when a browser goes over a step of its history, in which order it says so, and what
// that does to a page that is shown in a frame beside it are the browser's own, which no stand-in for
// one does. The site's module and its way to another address are loaded here as they are written, in a
// document that stands in for the site.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { type Browser, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'

/** What the document below gives the tests that run in it. */
interface Site {
  itsBack: { navigate(path: string): void }
  /** Opens something of that name over the view. */
  opens(name: string): void
  /** Closes it as its cross does. */
  closes(name: string): void
  /** What is open, the last opened last. */
  seen(): string
  /** What cannot be closed for now. */
  held: string
  /** The browser's history so far as the site had to do with it: the address at each step it went to. */
  went: string[]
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
  if (!here(type)) console.log(`  skip  what ${name}'s Back does with something open: ${why}`)
}

/** A page that an agent wrote, which says when it was loaded and has a part of itself to go to. */
const PAGE = `<!doctype html><html><body><a id="on" href="#part">On</a><p style="height: 3000px"></p><p id="part">Part</p>
<script>parent.postMessage('loaded', '*')</script></body></html>`
const SITE = `<!doctype html><html><body>
<script>window.matchMedia = (q) => ({ matches: q === '(pointer: coarse)', addEventListener() {} })</script>
<script src="/back.js"></script>
<button id="open" onclick="opens('the box')" style="display: block; width: 200px; height: 60px">Open</button>
<button id="close" onclick="closes('the box')" style="display: block; width: 200px; height: 60px">Close</button>
<iframe id="page" src="/page" sandbox="allow-scripts" style="width: 320px; height: 180px"></iframe>
<script>
  const all = new Map()
  window.held = ''
  window.went = []
  window.loads = 0
  addEventListener('message', (e) => e.data === 'loaded' && loads++)
  addEventListener('popstate', () => went.push(location.pathname))
  window.closes = (name) => { const over = all.get(name); all.delete(name); over?.() }
  window.opens = (name) => all.set(name, itsBack.openOver(() => closes(name), () => held === name))
  window.seen = () => [...all.keys()].join(' ')
</script></body></html>`

describe.each(BROWSERS)('with something open over the view, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  beforeAll(async () => {
    if (!here(type)) return
    // The two modules as one script, under one name
    const from = (file: string) => JSON.stringify(fileURLToPath(new URL(file, import.meta.url)))
    const built = await build({
      configFile: false,
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'the-site',
          resolveId: (id) => (id.endsWith('the-site') ? 'the-site' : null),
          load: (id) => (id === 'the-site' ? `export { openOver } from ${from('./back.ts')}\nexport { navigate } from ${from('./lib.ts')}` : null),
        },
      ],
      build: { write: false, minify: false, lib: { entry: 'the-site', formats: ['iife'], name: 'itsBack', fileName: 'back' } },
    })
    const output = Array.isArray(built) ? built[0] : built
    if (!output || !('output' in output)) throw new Error('The site’s Back was not built.')
    const script = output.output[0].code
    server = http.createServer((req, res) => {
      if (req.url === '/back.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(script)
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(req.url === '/page' ? PAGE : req.url === '/before' ? '<!doctype html><p>Before' : SITE)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await type.launch({ timeout: 0 })
  }, 300_000)
  // The browser is closed first, and then every connection it left open to the server is ended,
  // since a server that is closed waits for those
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

  /** A tab that came to the site from elsewhere, with the page in its frame loaded. */
  async function come(): Promise<Page> {
    const context = await browser.newContext()
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    await tab.goto(`${origin}/before`)
    await tab.goto(`${origin}/`)
    await tab.waitForFunction(() => (window as unknown as { loads: number }).loads === 1)
    return tab
  }
  const pause = (tab: Page) => tab.waitForTimeout(150)
  const back = async (tab: Page) => {
    await tab.goBack()
    await pause(tab)
  }
  const seen = async (tab: Page) => [await tab.evaluate(() => (window as unknown as Site).seen?.() ?? null), new URL(tab.url()).pathname]
  const run = (tab: Page, act: (site: Site) => void) => tab.evaluate(`(${act})(window)`)

  test.skipIf(!here(type))(
    'Back closes one thing at a time, and then leaves as it always did',
    async () => {
      const tab = await come()
      await tab.click('#open')
      await run(tab, (site) => site.opens('a menu'))
      await back(tab)
      expect(await seen(tab)).toEqual(['the box', '/'])
      await back(tab)
      expect(await seen(tab)).toEqual(['', '/'])
      await back(tab)
      expect(await seen(tab)).toEqual([null, '/before'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'closed by its cross, the next Back leaves, and Forward opens nothing',
    async () => {
      const tab = await come()
      await tab.click('#open')
      await tab.click('#close')
      await pause(tab)
      await tab.goForward()
      await pause(tab)
      expect(await seen(tab)).toEqual(['', '/'])
      await back(tab)
      expect(await seen(tab)).toEqual([null, '/before'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'a page that is gone to from it, by the person or by an agent, leads back to the view, at once or as it closes',
    async () => {
      const tab = await come()
      await tab.click('#open')
      await run(tab, (site) => {
        site.closes('the box')
        site.itsBack.navigate('/p/one')
      })
      await pause(tab)
      expect(await seen(tab)).toEqual(['', '/p/one'])
      await back(tab)
      expect(await seen(tab)).toEqual(['', '/'])
      // In the moments in which the browser goes over the site's own step, whenever that is
      for (const ms of [0, 1, 4, 12]) {
        await tab.click('#open')
        await tab.evaluate((ms) => {
          const site = window as unknown as Site
          site.closes('the box')
          setTimeout(() => site.itsBack.navigate(`/p/after-${ms}`), ms)
        }, ms)
        await pause(tab)
        expect(await seen(tab)).toEqual(['', `/p/after-${ms}`])
        await back(tab)
        expect(await seen(tab)).toEqual(['', '/'])
      }
      await back(tab)
      expect(await seen(tab)).toEqual([null, '/before'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'what cannot be closed for a moment stays, and the view with it',
    async () => {
      const tab = await come()
      await tab.click('#open')
      await run(tab, (site) => {
        site.held = 'the box'
      })
      await back(tab)
      await back(tab)
      expect(await seen(tab)).toEqual(['the box', '/'])
      await run(tab, (site) => {
        site.held = ''
      })
      await back(tab)
      expect(await seen(tab)).toEqual(['', '/'])
      await back(tab)
      expect(await seen(tab)).toEqual([null, '/before'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'the page that is shown is not loaded anew by any of it, nor taken back from the part of it that was gone to meanwhile',
    async () => {
      const tab = await come()
      const loads = () => tab.evaluate(() => (window as unknown as { loads: number }).loads)
      await tab.click('#open')
      await back(tab)
      await tab.click('#open')
      await tab.click('#close')
      await pause(tab)
      expect(await loads()).toBe(1)
      // A new version of it takes its place while something is open
      await tab.click('#open')
      await tab.evaluate(() => {
        const was = document.getElementById('page') as HTMLIFrameElement
        const next = was.cloneNode() as HTMLIFrameElement
        was.replaceWith(next)
      })
      await tab.waitForFunction(() => (window as unknown as { loads: number }).loads === 2)
      await tab.click('#close')
      await pause(tab)
      expect(await loads()).toBe(2)
      // And the person goes to another part of it
      await tab.click('#open')
      await tab.frameLocator('#page').locator('#on').click()
      await tab.click('#close')
      await pause(tab)
      expect(
        tab
          .frames()
          .find((f) => f.url().includes('/page'))
          ?.url(),
      ).toBe(`${origin}/page#part`)
      expect([await loads(), ...(await seen(tab))]).toEqual([2, '', '/'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'loaded anew with something open, as after a phone put the tab away, the next Back leaves',
    async () => {
      const tab = await come()
      await tab.click('#open')
      const anew = tab.waitForEvent('load')
      await tab.evaluate(() => void setTimeout(() => location.reload()))
      await anew
      // The site has gone back over the step of what was open by itself, however long the browser took to load it
      await tab.waitForFunction(() => (window as unknown as { seen?: unknown }).seen !== undefined && !(history.state as { itOpen?: true } | null)?.itOpen)
      await pause(tab)
      expect(await seen(tab)).toEqual(['', '/'])
      await back(tab)
      expect(await seen(tab)).toEqual([null, '/before'])
    },
    60_000,
  )
})
