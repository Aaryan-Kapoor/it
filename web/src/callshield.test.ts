// @vitest-environment node
// The small page of a call as the site draws it, in Chromium and in Firefox themselves: the site's
// own code and stylesheets, built for the browser here, with a stand-in for the backend, and the
// small page shown from a port of its own with It's script in it, as the pages' port shows it.
//
// A call's small page says how tall it is, and the site follows it. Whatever it changes of the
// window on Pages, or of a call shown under a page's bar, moves what is drawn under a pointer
// that was already aimed at something else. So for as long as the window or the call has not
// stayed where and as large as it is for a moment, a press there lands nowhere: neither on It's
// own Later nor on the small page, which would take it for an answer. Once it has stayed so, a
// press lands where it is aimed.
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { contentPort } from '@it/protocol'
import { build } from 'esbuild'
import { type Browser, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { RUNTIME } from '../../packages/content/src/runtime.generated'

const here = dirname(fileURLToPath(import.meta.url))
/** How long a call that has moved takes no press, as `CALL_STILL_MS` in call.tsx says, which cannot be imported where there is no window. */
const CALL_STILL_MS = 600

/** Whether Playwright has this browser on the machine, and can run it here. */
const installed = (type: BrowserType): boolean => {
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
  if (!installed(type)) console.log(`  skip  where a call that moves takes no press, in ${name}: ${why}`)
}

/** What stands in for the backend: a showing and its ticket for every call, and each answer written down where the test can read it. */
const CONVEX = `
export const asked = (window.asked = [])
const client = {
  connectionState: () => ({ isWebSocketConnected: true }),
  query: async () => undefined,
  mutation: async (fn, args) => {
    const name = fn && fn[Symbol.for('functionName')]
    window.asked.push(String(name))
    if (String(name) === 'attention:answer') return { actionId: 'action-1' }
    return { mountId: 'mount-' + args.call, version: 1 }
  },
  action: async (fn, args) => ({ ticket: 'ticket-' + args.mountId }),
}
export const useConvex = () => client
export const useQuery = () => undefined
export const useMutation = (fn) => (args) => client.mutation(fn, args)
export const useAction = (fn) => (args) => client.action(fn, args)
export class ConvexReactClient {}
export const ConvexProvider = ({ children }) => children
`

/** The site's code that draws a call, with what each test draws by it. */
const ENTRY = `
import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { CallWindow } from './calls'
import { CallCard } from './call'
const call = (id) => ({ id, at: Date.now() - 5000, sentence: 'May I move the files?', framed: true, name: 'The plan', page: { slug: 'plan', title: 'The plan' }, workspace: null })
const what = new URLSearchParams(location.search).get('draw')
const root = createRoot(document.getElementById('root'))
if (what === 'window')
  root.render(
    h('div', { className: 'pl-dock', 'data-shape': 'window' },
      h('div', { className: 'pl', 'data-shape': 'window' },
        h(CallWindow, { queue: [call('c1'), call('c2')], later: [], onLater: () => {}, onClose: () => {} }))),
  )
else
  root.render(
    h('div', { style: { width: '640px' } },
      h(CallCard, { call: call('c1'), most: 320, className: 'page-call' }),
      h('button', { id: 'page', style: { display: 'block', width: '100%', height: '400px' }, onClick: () => (window.pagePressed = true) }, 'The page')),
  )
`

/** The small page of a call, which speaks to the site at `SITE`: one button that fills it, which answers the call when pressed, at the height the test gives it. */
const SMALL = `<!doctype html><html><head><script>window.__IT__ = { app: 'SITE', id: 'plan', version: 1, keep: '/keep' }</script>
<script src="/runtime.js"></script></head><body style="margin:0">
<button id="yes" style="display:block;width:100%;height:36px;margin:0" onclick="It.action('yes', {}); this.textContent = 'Pressed'">Yes</button>
</body></html>`

describe.each(BROWSERS)('a call that moves under the pointer, in %s', (_name, type) => {
  let browser: Browser
  const servers: http.Server[] = []
  let origin = ''
  beforeAll(async () => {
    if (!installed(type)) return
    const built = await build({
      stdin: { contents: ENTRY, resolveDir: here, loader: 'tsx', sourcefile: 'entry.tsx' },
      bundle: true,
      write: false,
      format: 'iife',
      jsx: 'automatic',
      define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"development"' },
      logLevel: 'silent',
      plugins: [
        {
          name: 'stand-in-backend',
          setup(b) {
            b.onResolve({ filter: /^convex\/react$/ }, () => ({ path: 'convex-react', namespace: 'stand-in' }))
            b.onLoad({ filter: /.*/, namespace: 'stand-in' }, () => ({ contents: CONVEX, loader: 'js' }))
          },
        },
      ],
    })
    const script = built.outputFiles[0]!.text
    const css = ['styles.css', 'pill.css'].map((f) => readFileSync(join(here, f), 'utf8')).join('\n')
    const site = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0;height:100vh"><main style="position:relative;height:100vh"><div id="root"></div></main><script>${script.replace(/<\/script/gi, '<\\/script')}</script></body></html>`
    // The site's port, and the pages' port after it, as It's own are
    const listen = (server: http.Server, port: number) =>
      new Promise<boolean>((resolve) => {
        server.once('error', () => resolve(false))
        server.listen(port, '127.0.0.1', () => resolve(true))
      })
    const siteServer = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(site))
    const pagesServer = http.createServer((req, res) => {
      if (req.url === '/runtime.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(RUNTIME)
      if (req.url === '/keep') return res.writeHead(204).end()
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(SMALL.replace('SITE', origin))
    })
    for (let tries = 0; tries < 50; tries++) {
      await new Promise<void>((resolve) => siteServer.listen(0, '127.0.0.1', resolve))
      const port = (siteServer.address() as AddressInfo).port
      if (await listen(pagesServer, contentPort(port))) {
        origin = `http://127.0.0.1:${port}`
        break
      }
      await new Promise((resolve) => siteServer.close(resolve))
    }
    servers.push(siteServer, pagesServer)
    expect(origin).not.toBe('')
    browser = await type.launch({ timeout: 0 })
  }, 120_000)
  afterAll(async () => {
    await browser?.close()
    for (const s of servers) await new Promise((resolve) => s.close(resolve))
  })

  /** The site drawn as the test asks, with the small page of its call shown, as tall as it first says, and settled. */
  async function drawn(draw: 'window' | 'card'): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
    await page.goto(`${origin}/?draw=${draw}`)
    const frame = draw === 'window' ? '.cw-page[data-in] iframe' : '.call iframe'
    await page.frameLocator(frame).locator('#yes').waitFor({ timeout: 20_000 })
    await page.waitForTimeout(CALL_STILL_MS + 400)
    return page
  }
  /** The small page of the call in view grows, as its own script may make it whenever it likes. */
  const grow = (page: Page, frame: string, height: number) =>
    page
      .frameLocator(frame)
      .locator('#yes')
      .evaluate((b, h) => {
        ;(b as HTMLElement).style.height = `${h}px`
      }, height)
  const answers = (page: Page) => page.evaluate(() => (window as unknown as { asked: string[] }).asked.filter((n) => n === 'attention:answer').length)

  test.skipIf(!installed(type))(
    'a press aimed at Later as the window grows under it lands nowhere, and is an answer neither then nor afterwards',
    async () => {
      const page = await drawn('window')
      try {
        const later = (await page.locator('.cw-later').boundingBox())!
        await grow(page, '.cw-page[data-in] iframe', 600)
        // The window has grown upward, and where Later was, the small page is now
        await page.waitForFunction((top) => (document.querySelector('.cw-later') as HTMLElement).getBoundingClientRect().top < top - 200, later.y)
        await page.mouse.click(later.x + later.width / 2, later.y + later.height / 2)
        await page.waitForTimeout(300)
        expect(await answers(page)).toBe(0)
        expect(await page.frameLocator('.cw-page[data-in] iframe').locator('#yes').textContent()).toBe('Yes')
        // Once it has stayed as it is for a moment, a press on the small page is the person's answer
        await page.waitForTimeout(CALL_STILL_MS + 200)
        const yes = (await page.locator('.cw-page[data-in] iframe').boundingBox())!
        await page.mouse.click(yes.x + yes.width / 2, yes.y + yes.height / 2)
        await page.waitForFunction(() => (window as unknown as { asked: string[] }).asked.includes('attention:answer'))
        expect(await answers(page)).toBe(1)
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a press aimed at what was behind the window, where its head has just come to be, presses nothing of It’s own',
    async () => {
      const page = await drawn('window')
      try {
        await grow(page, '.cw-page[data-in] iframe', 600)
        await page.waitForFunction(() => (document.querySelector('.cw-later') as HTMLElement).getBoundingClientRect().top < 400)
        const later = (await page.locator('.cw-later').boundingBox())!
        await page.mouse.click(later.x + later.width / 2, later.y + later.height / 2)
        await page.waitForTimeout(100)
        // Later was not pressed: the window still shows the first call, which Later would have put off
        expect(await page.locator('.cw-place').textContent()).toBe('1 of 2')
        expect(await answers(page)).toBe(0)
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a press aimed at the page as the call above it grows down over it lands nowhere, neither on the page nor as an answer',
    async () => {
      const page = await drawn('card')
      try {
        const below = (await page.locator('#page').boundingBox())!
        const at = { x: below.x + below.width / 2, y: below.y + 30 }
        await grow(page, '.call iframe', 300)
        await page.waitForFunction((y) => (document.querySelector('#page') as HTMLElement).getBoundingClientRect().top > y + 100, below.y)
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(300)
        expect(await answers(page)).toBe(0)
        expect(await page.frameLocator('.call iframe').locator('#yes').textContent()).toBe('Yes')
        expect(await page.evaluate(() => (window as unknown as { pagePressed?: boolean }).pagePressed ?? false)).toBe(false)
        // Still for a moment, the same press is the person's answer
        await page.waitForTimeout(CALL_STILL_MS + 200)
        await page.mouse.click(at.x, at.y)
        await page.waitForFunction(() => (window as unknown as { asked: string[] }).asked.includes('attention:answer'))
      } finally {
        await page.close()
      }
    },
    60_000,
  )
})
