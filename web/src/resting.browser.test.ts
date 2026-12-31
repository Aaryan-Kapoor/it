// @vitest-environment node
// The page the person has just left, in browsers themselves (resting.tsx): that a frame which is put
// out of sight and back is not loaded afresh, and is as it was, with its size, where it was scrolled
// to and what is typed in it, is a browser's own doing, which no stand-in for one does. So is that no
// key reaches it, and that the browser draws nothing of it. What is open over the site is drawn here
// by the site's module as it is written, with documents that stand in for the pages.
//
// Which documents a frame has had is a browser's to say as well, so what is not kept for that is tried
// with a showing as the site makes it (mount.tsx) and It's own script in the page, and only the
// backend stood in for.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { type Browser, type BrowserType, chromium, type FrameLocator, firefox, type Page, webkit } from 'playwright'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { pagesKept, scriptWith } from '../../packages/runtime/kept'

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
  ['WebKit', webkit],
] as const
for (const [name, type] of BROWSERS) {
  const why = 'Bun' in globalThis ? 'Playwright, which runs the browser, does not run under Bun' : `Playwright has no ${name} installed on this machine`
  if (!here(type)) console.log(`  skip  what ${name} does with a page that is left: ${why}`)
}

/** A page that says what it is asked, and that it is still where the site asks it to rest. */
const PAGE = `<!doctype html><html><body style="height: 5000px"><input id="words">
<script>
  let frames = 0, sizes = []
  ;(function drawn() { frames++; requestAnimationFrame(drawn) })()
  addEventListener('resize', () => sizes.push(innerWidth + 'x' + innerHeight))
  addEventListener('message', (e) => {
    if (e.data.type === 'it:rest') { frames = 0; sizes = [innerWidth + 'x' + innerHeight]; parent.postMessage({ type: 'it:rested' }, '*') }
    if (e.data.type === 'set') { window.mark = 7; words.value = 'half a sen'; scrollTo(0, 1234) }
    if (e.data.type === 'takes') words.focus()
    if (e.data.type === 'say') { parent.postMessage({ said: { mark: window.mark, words: words.value, y: Math.round(scrollY), wide: innerWidth, frames, sizes } }, '*') }
  })
  parent.postMessage({ loaded: true }, '*')
</script></body></html>`
const SITE = `<!doctype html><html><head><link rel="stylesheet" href="/site.css"><style>html, body, #root { height: 100%; margin: 0 }</style></head>
<body><div id="root"></div><script src="/site.js"></script></body></html>`
/** The site: what is open over it as its module draws it, with the frame of a page as its showing draws it. */
const ENTRY = (from: (file: string) => string) => `
import { createElement as h, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { ConvexProvider } from 'convex/react'
import { OpenPages, inFrontNow } from ${from('./resting.tsx')}
const client = { watchQuery: () => ({ localQueryResult: () => ({ version: 1 }), onUpdate: () => () => {} }) }
function Mount({ slug }) {
  const frame = useRef(null)
  useEffect(() => {
    delete frame.current.dataset.away
    const at = frame.current
    const passed = inFrontNow({ may: () => true, version: () => 1, asks: () => [] })
    return () => { passed(); at.contentWindow.postMessage({ type: 'it:rest' }, '*'); at.dataset.away = '' }
  }, [])
  return h('main', { className: 'page-view' }, h('div', { className: 'mounts' }, h('div', { className: 'mount' },
    h('iframe', { ref: frame, src: '/page?' + slug, sandbox: 'allow-scripts', 'data-shown': true }))))
}
const root = createRoot(document.getElementById('root'))
window.loads = 0
addEventListener('message', (e) => { if (e.data.loaded) window.loads++ })
const asks = [{ [Symbol.for('functionName')]: 'artifacts:get' }, {}]
window.show = (slug) => root.render(h(ConvexProvider, { client }, h('div', { className: 'shell' },
  h(OpenPages, { path: slug, scope: '', asks }, slug && h(Mount, { slug })), h('input', { id: 'search' }))))
const inside = () => document.querySelector('iframe').contentWindow
window.tell = (type) => inside().postMessage({ type }, '*')
window.ask = () => new Promise((said) => {
  const hear = (e) => { if (e.data.said) { removeEventListener('message', hear); said(e.data.said) } }
  addEventListener('message', hear)
  tell('say')
})
`
/** A site that shows a page as It does, with a stand-in for the backend: a page of one version, whose state never changes. */
const SHOWN = (from: (file: string) => string) => `
import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { TAKES } from '@it/protocol'
import { OpenPages } from ${from('./resting.tsx')}
import { Mounts } from ${from('./mount.tsx')}
import { learnTakes } from ${from('./lib.ts')}
import { outboxBelongsTo } from ${from('./outbox.ts')}
learnTakes(Object.values(TAKES))
outboxBelongsTo('alice')
const root = createRoot(document.getElementById('root'))
const asks = [{ [Symbol.for('functionName')]: 'artifacts:get' }, {}]
window.show = (slug) => root.render(h('div', { className: 'shell' }, h(OpenPages, { path: slug && '/p/' + slug, scope: '', asks },
  slug && h('main', { className: 'page-view' }, h(Mounts, { artifactId: slug, title: slug, user: 'alice', version: 1, rests: true })))))
`
const BACKEND = `
import { getFunctionName } from 'convex/server'
let made = 0
const showing = (args) => ({ mountId: args.artifactId + '-' + ++made, version: 1 })
const client = {
  connectionState: () => ({ isWebSocketConnected: true }),
  query: async () => true,
  mutation: async (fn, args) => getFunctionName(fn) === 'mounts:create' ? showing(args) : null,
  // The showing and its ticket together, or the ticket of one that was made by itself
  action: async (fn, args) => {
    const m = getFunctionName(fn) === 'mounts:openPage' ? showing(args) : args
    return { ...m, ticket: m.mountId }
  },
  watchQuery: () => ({ localQueryResult: () => ({ version: 1 }), onUpdate: () => () => {} }),
}
const whole = { revision: 1, whole: true, state: '{}', kept: [] }, same = { revision: 1 }
export const useConvex = () => client
export const useQuery = (fn, args) => getFunctionName(fn) !== 'state:live' ? undefined : args.since === undefined ? whole : same
export const useMutation = () => client.mutation
export const useAction = () => client.action
export const useConvexAuth = () => ({ isAuthenticated: true })
export const ConvexProvider = (props) => props.children
export const ConvexProviderWithAuth = ConvexProvider
export class ConvexReactClient {}
`
/** Each says what it was given, as a page does that greets the person by the name they typed. */
const GREETS = `<p id="said"></p><script>said.textContent = 'Hello ' + (new URLSearchParams(location.search).get('n') ?? '') + name</script>`
const PAGES: Record<string, string> = {
  plain: `${GREETS}<button id="go">Press</button>`,
  form: `${GREETS}<form><input id="n" name="n"></form>`,
  named: `${GREETS}<input id="n" onkeydown="if (event.key === 'Enter') { window.name = this.value; location.reload() }">`,
  framed: `${GREETS}<iframe srcdoc="<input id=n onkeydown=&quot;if (event.key === 'Enter') parent.postMessage(value, '*')&quot;>"></iframe>
<script>addEventListener('message', (e) => { if (e.data !== 'Ana') return; said.textContent += e.data; document.querySelector('iframe').remove() })</script>`,
  link: `${GREETS}<a id="go" href="index.html?n=Ana">Go on</a>`,
}

interface Site {
  loads: number
  show(slug: string | null): void
  tell(type: string): void
  ask(): Promise<{ mark?: number; words: string; y: number; wide: number; frames: number; sizes: string[] }>
}

describe.each(BROWSERS)('a page that is left and come back to, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let tab: Page
  beforeAll(async () => {
    if (!here(type)) return
    const from = (file: string) => JSON.stringify(fileURLToPath(new URL(file, import.meta.url)))
    const site = async (entry: string, backend?: string) => {
      const built = await build({
        configFile: false,
        logLevel: 'silent',
        root: fileURLToPath(new URL('..', import.meta.url)),
        define: { 'process.env.NODE_ENV': '"production"' },
        esbuild: { jsx: 'automatic', jsxDev: false },
        plugins: [
          pagesKept,
          {
            name: 'the-site',
            enforce: 'pre',
            resolveId: (id) =>
              id.endsWith('the-site') ? fileURLToPath(new URL('./the-site.js', import.meta.url)) : backend && id === 'convex/react' ? '\0backend' : null,
            load: (id) => (id.endsWith('the-site.js') ? entry : id === '\0backend' ? backend : null),
            // Its pages are served here by the same server, from a sandbox all the same
            transform: (code, id) =>
              backend && /stills\.tsx$/.test(id) ? code.replace('export const pages = () =>', 'export const pages = () => location.origin ||') : null,
          },
        ],
        build: { write: false, minify: false, lib: { entry: 'the-site', formats: ['iife'], name: 'site', fileName: 'site' } },
      })
      const output = Array.isArray(built) ? built[0] : built
      if (!output || !('output' in output)) throw new Error('The site’s part was not built.')
      return output.output[0].code
    }
    const [script, shows, its] = await Promise.all([site(ENTRY(from)), site(SHOWN(from), BACKEND), scriptWith(true)])
    const { readFile } = await import('node:fs/promises')
    const styles = await readFile(new URL('./styles.css', import.meta.url), 'utf8')
    server = http.createServer((req, res) => {
      const url = req.url ?? ''
      // A showing's ticket is traded for the page's own address, as the content service does it
      if (url.startsWith('/open/')) return void res.writeHead(302, { location: `/s/${url.slice(6)}/v/1/index.html` }).end()
      if (url.endsWith('/__it/keep')) return void res.writeHead(204).end()
      const shown = /^\/s\/((\w+)-\d+)\/v\/1\/index\.html/.exec(url)
      const config = shown && JSON.stringify({ app: `http://${req.headers.host}`, id: shown[2], version: 1, keep: `/s/${shown[1]}/__it/keep` })
      const [kind, body] =
        url === '/site.js'
          ? ['text/javascript', script]
          : url === '/shows.js'
            ? ['text/javascript', shows]
            : url === '/its.js'
              ? ['text/javascript', its]
              : url === '/site.css'
                ? ['text/css', styles]
                : shown
                  ? [
                      'text/html',
                      `<!doctype html><html><head><script>window.__IT__=${config}</script><script src="/its.js"></script></head><body>${PAGES[shown[2]!]}</body></html>`,
                    ]
                  : ['text/html', url.startsWith('/page') ? PAGE : url === '/shows' ? SITE.replace('site.js', 'shows.js') : SITE]
      res.writeHead(200, { 'content-type': `${kind}; charset=utf-8` }).end(body)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    browser = await type.launch({ timeout: 0 })
    tab = await browser.newPage({ viewport: { width: 1000, height: 700 } })
    await tab.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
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
  const show = async (slug: string | null) => {
    await tab.evaluate((slug) => (window as unknown as Site).show(slug), slug)
    await tab.waitForTimeout(300)
  }
  const tell = (what: string) => tab.evaluate((what) => (window as unknown as Site).tell(what), what)
  const ask = () => tab.evaluate(() => (window as unknown as Site).ask())

  test.skipIf(!here(type))(
    'is the same document, as it was left, and was still and out of reach meanwhile',
    async () => {
      await show('/p/plan')
      await tab.waitForFunction(() => (window as unknown as Site).loads === 1)
      await tell('set')
      await tab.waitForTimeout(200)
      const left = await ask()
      expect(left).toMatchObject({ mark: 7, words: 'half a sen', y: 1234 })
      await show(null)
      expect(await tab.locator('iframe').count()).toBe(1)
      expect(await tab.locator('iframe').isVisible()).toBe(false)
      await tab.waitForTimeout(2000)
      await show('/p/plan')
      expect(await tab.locator('iframe').isVisible()).toBe(true)
      const back = await ask()
      expect(back).toMatchObject({ mark: 7, words: 'half a sen', y: 1234, wide: left.wide })
      // Firefox says once that it has a size, which is the one it had
      expect(new Set(back.sizes).size).toBe(1)
      // Drawn no more for the two seconds and longer it was away, which is at least sixty times in any of them
      expect(back.frames).toBeLessThan(45)
      expect(await tab.evaluate(() => (window as unknown as Site).loads)).toBe(1)
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'does not keep the keyboard where a script in it takes it',
    async () => {
      await show('/p/plan')
      await show(null)
      await tab.focus('#search')
      await tell('takes')
      await tab.waitForTimeout(300)
      await tab.keyboard.type('plan')
      expect(await tab.inputValue('#search')).toBe('plan')
    },
    60_000,
  )

  test.skipIf(!here(type)).each<[string, boolean, (page: FrameLocator) => Promise<void>, string]>([
    ['plain', true, (page) => page.locator('#go').click(), 'Hello '],
    [
      'form',
      false,
      async (page) => {
        await page.locator('#n').fill('Ana')
        await page.locator('#n').press('Enter')
      },
      'Hello Ana',
    ],
    [
      'named',
      false,
      async (page) => {
        await page.locator('#n').fill('Ana')
        await page.locator('#n').press('Enter')
      },
      'Hello Ana',
    ],
    // In a small frame of the page's own, which the page then takes away
    [
      'framed',
      false,
      async (page) => {
        await page.frameLocator('iframe').locator('#n').fill('Ana')
        await page.frameLocator('iframe').locator('#n').press('Enter')
      },
      'Hello Ana',
    ],
    ['link', false, (page) => page.locator('#go').click(), 'Hello Ana'],
  ])(
    'is kept only while its frame has the one document it was opened with and none within that, and what was typed is not there for the next: %s',
    async (slug, kept, does, says) => {
      const tab = await browser.newPage({ viewport: { width: 1000, height: 700 } })
      try {
        // As a browser says it that has room, or as one that says nothing of it
        await tab.addInitScript(() => 'deviceMemory' in navigator && Object.defineProperty(navigator, 'deviceMemory', { value: 8 }))
        await tab.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/shows`)
        const show = (slug: string | null) => tab.evaluate((slug) => (window as unknown as Site).show(slug), slug)
        const page = tab.frameLocator('.mount > iframe[data-shown="true"]:not([data-away])')
        const said = page.locator('#said')
        const stands = (words: string) => expect.poll(() => said.textContent(), { timeout: 20_000 }).toBe(words)
        await show(slug)
        await stands('Hello ')
        await tab.waitForTimeout(500)
        await does(page)
        await stands(says)
        await tab.waitForTimeout(500)
        await said.evaluate(() => {
          document.title = 'as it was left'
        })
        await show(null)
        await tab.waitForTimeout(500)
        expect(await tab.locator('iframe').count()).toBe(kept ? 1 : 0)
        await show(slug)
        await stands('Hello ')
        expect(await said.evaluate(() => document.title)).toBe(kept ? 'as it was left' : '')
      } finally {
        await tab.close()
      }
    },
    60_000,
  )
})
