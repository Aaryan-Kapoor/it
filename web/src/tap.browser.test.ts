// @vitest-environment node
// What a finger's tap does while a menu is open, in Chromium itself with a touch screen: which click a
// browser makes of a tap, and what can still take it, no stand-in for one says. The two grids of
// pages, a card's actions and the question before a page is deleted are the site's own, with a
// stand-in for the backend.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { type Browser, type BrowserType, chromium, type Page, webkit } from 'playwright'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'

/** How long a step may take: a runner stands still for seconds now and then. */
const WAITS_MS = 20_000

interface Site {
  /** What the backend was asked to do. */
  asked: string[]
  /** How often the button beside the menu in the dialog was pressed. */
  beside: number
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
// Not in Firefox, which Playwright gives no screen that cannot hover
const BROWSERS = [
  ['Chromium', chromium],
  // The engine Safari is built on, where CI has installed it with all it needs to start
  ...(process.env.IT_TEST_WEBKIT ? ([['WebKit', webkit]] as const) : []),
] as const
for (const [name, type] of BROWSERS) {
  const why = 'Bun' in globalThis ? 'Playwright, which runs the browser, does not run under Bun' : `Playwright has no ${name} installed on this machine`
  if (!here(type)) console.log(`  skip  what a finger's tap does in ${name} while a menu is open: ${why}`)
}

const its = (file: string) => JSON.stringify(fileURLToPath(new URL(file, import.meta.url)))
const STAND_INS: Record<string, string> = {
  'convex/react': `
    import { getFunctionName } from 'convex/server'
    // An It that has nothing but the pages the grids are given
    const held = { 'workspaces:list': [], 'machines:list': [], 'displays:screens': [], 'deletions:list': [], 'notifications:list': [], 'workspaces:archived': { count: 0, workspaces: [], next: null } }
    const convex = { connectionState: () => ({ isWebSocketConnected: true }), subscribeToConnectionState: () => () => {}, query: async () => ({}) }
    export const useConvex = () => convex
    export const useQuery = (fn, args) => (args === 'skip' ? undefined : held[getFunctionName(fn)])
    export const useMutation = () => async () => null
    export const useAction = () => async () => null
    export const useConvexAuth = () => ({ isAuthenticated: true })
    export const ConvexProvider = ({ children }) => children
    export const ConvexProviderWithAuth = ConvexProvider
    export class ConvexReactClient {}`,
  './backend': `
    import { getFunctionName } from 'convex/server'
    export * from ${its('./backend.ts')}
    export const askNow = async (_client, fn, _args, asker) => { asker?.gone(); window.asked.push(getFunctionName(fn)); return null }`,
  './session': `
    export * from ${its('./session.ts')}
    export const useSession = () => ({ service: undefined })`,
}
const SCRIPT = `
  import { createElement as h, useRef, useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { Dialog } from ${its('./dialog.tsx')}
  import { PagesGrid } from ${its('./grid.tsx')}
  import { useAway } from ${its('./menu.tsx')}
  import { Grid } from ${its('./pages.tsx')}
  import ${its('./styles.css')}
  window.asked = []
  window.beside = 0
  const page = (id, title) => ({ id, slug: id, title, version: 1, updatedAt: Date.now() - 3600000, agent: 'codex', machine: 'laptop', session: null, pending: 0, pinned: false, call: null, work: null, saidAt: null })
  const pages = [page('plan', 'Plan'), page('list', 'List')]
  function Beside() {
    const [open, setOpen] = useState(false)
    const box = useRef(null)
    useAway(open, (at) => box.current?.contains(at) === true, () => setOpen(false))
    return h(Dialog, { title: 'A dialog', onClose() {} },
      h('div', { ref: box }, h('button', { id: 'opens', onClick: () => setOpen(!open) }, 'Menu'), open && h('p', { id: 'menu' }, 'What it holds')),
      h('button', { id: 'beside', onClick: () => window.beside++ }, 'Beside'))
  }
  const shown = { '/': () => h(PagesGrid, { pages, query: '', onQuery() {}, onOpen() {}, active: true }), '/screen': () => h(Grid, { pages, owner: true, query: '', onQuery() {} }), '/dialog': () => h(Beside) }
  createRoot(document.getElementById('root')).render(shown[location.pathname]())`

describe.each(BROWSERS)('a tap while a menu is open, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  beforeAll(async () => {
    if (!here(type)) return
    const built = await build({
      configFile: false,
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
      esbuild: { jsx: 'automatic', jsxDev: false },
      plugins: [
        {
          name: 'the-site',
          enforce: 'pre',
          resolveId: (id, from) => {
            if (id.endsWith('the-site')) return '\0the-site'
            // What stands in for a module of the site is given that module itself
            return id in STAND_INS && !from?.startsWith('\0') ? `\0${id}` : null
          },
          load: (id) => (id === '\0the-site' ? SCRIPT : id.startsWith('\0') ? (STAND_INS[id.slice(1)] ?? null) : null),
        },
      ],
      build: { write: false, minify: false, lib: { entry: 'the-site', formats: ['iife'], name: 'itsSite', fileName: 'site', cssFileName: 'site' } },
    })
    const output = Array.isArray(built) ? built[0] : built
    if (!output || !('output' in output)) throw new Error('The site’s grids were not built.')
    const css = output.output.flatMap((file) => (file.type === 'asset' && file.fileName.endsWith('.css') ? [String(file.source)] : [])).join('\n')
    const script = output.output[0].code
    server = http.createServer((req, res) => {
      if (req.url === '/site.js') return res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(script)
      if (req.url === '/site.css') return res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' }).end(css)
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/site.css"><div id="root"></div><script src="/site.js"></script>',
        )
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

  async function opened(path: string): Promise<Page> {
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    tab.setDefaultTimeout(WAITS_MS)
    await tab.goto(origin + path)
    return tab
  }
  const read = (tab: Page) => tab.evaluate(() => ({ asked: (window as unknown as Site).asked, beside: (window as unknown as Site).beside }))
  const tray = (tab: Page) => tab.locator('.page-card.is-menu-open')
  /** Opens a card's actions with a finger. */
  const opensActions = async (tab: Page, title: string) => {
    await tab.getByRole('button', { name: `More for ${title}`, exact: true }).tap()
    await tray(tab).waitFor()
  }

  for (const [grid, path] of [
    ['the owner’s Pages', '/'],
    ['the other grid', '/screen'],
  ] as const) {
    test.skipIf(!here(type)).each([
      ['Delete', ['artifacts:remove']],
      ['Cancel', []],
      ['Close', []],
    ])(`the first tap on %s in the question before a page is deleted does what it says, on ${grid}`, async (button, asked) => {
      const tab = await opened(path)
      await opensActions(tab, 'Plan')
      await tab.getByRole('button', { name: 'Delete Plan', exact: true }).tap()
      const question = tab.locator('.modal-panel.asking')
      // It slides in, and a finger that comes down on it meanwhile lifts from what lies below by then
      await question.evaluate((box) => Promise.all(box.getAnimations({ subtree: true }).map((slides) => slides.finished)))
      await question.getByRole('button', { name: button, exact: true }).tap()
      await question.waitFor({ state: 'detached' })
      expect((await read(tab)).asked).toEqual(asked)
      expect(await tray(tab).count()).toBe(0)
    })

    test.skipIf(!here(type))(`a tap on another card beside a card’s open actions closes them and opens no page, on ${grid}`, async () => {
      const tab = await opened(path)
      await opensActions(tab, 'Plan')
      const other = tab.locator('.page-card', { hasText: 'List' }).locator('.card-preview')
      await other.tap()
      await tray(tab).waitFor({ state: 'detached' })
      expect(new URL(tab.url()).pathname).toBe(path)
      // The next tap finds nothing open, and is the card's
      await other.tap()
      await expect.poll(() => new URL(tab.url()).pathname, { timeout: WAITS_MS }).toBe('/p/list')
    })
  }

  test.skipIf(!here(type))('a tap beside a menu in the dialog that the menu is in closes the menu, and does no more', async () => {
    const tab = await opened('/dialog')
    await tab.locator('#opens').tap()
    await tab.locator('#menu').waitFor()
    await tab.locator('#beside').tap()
    await tab.locator('#menu').waitFor({ state: 'detached' })
    expect((await read(tab)).beside).toBe(0)
    await tab.locator('#beside').tap()
    await expect.poll(async () => (await read(tab)).beside, { timeout: WAITS_MS }).toBe(1)
  })
})
