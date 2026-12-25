// @vitest-environment node
// The bar over a page on a phone, as Chromium itself lays it out: the site's own page view and
// stylesheets, built for the browser here, with a stand-in for the backend.
//
// A phone's bar has one row and room for about four things. While It asks the person something in
// it, or a photo is taken, the question has the whole row but the way back and what is live: its
// words are in sight and nothing lies over its buttons, whatever the bar said a moment before and
// however many other pages need the person. And the row stays one, so that the page under it does
// not move, while the microphone or the camera is live, on a display locked to the page and in a
// tab that is offered to be loaded again after an update.
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { type Browser, chromium, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const installed = (() => {
  if ('Bun' in globalThis) return false
  try {
    return existsSync(chromium.executablePath())
  } catch {
    return false
  }
})()
if (!installed) console.log('  skip  the bar over a page on a phone: Playwright has no Chromium here, or does not run under Bun')

/** What stands in for the backend: it answers each question with what the test says, and keeps nothing. */
const CONVEX = `
const client = {
  connectionState: () => ({ isWebSocketConnected: true, connectionRetries: 0 }),
  subscribeToConnectionState: () => () => {},
  query: async () => undefined,
  mutation: async () => new Promise(() => {}),
  action: async () => new Promise(() => {}),
}
export const useConvex = () => client
export const useQuery = (fn, args) => (args === 'skip' ? undefined : window.says[String(fn && fn[Symbol.for('functionName')])])
export const useMutation = () => async () => null
export const useAction = () => async () => null
export class ConvexReactClient {}
export const ConvexProvider = ({ children }) => children
`
const SESSION = `
const version = new URLSearchParams(location.search).has('updated') ? { version: '999.0.0' } : {}
const session = { loaded: true, paired: true, user: 'user-1', session: 's1', role: 'owner', code: null, wait: null, service: { functions: 'current', ...version } }
module.exports = { useSession: () => session, current: () => session }
`
/** The site's own media.ts, but for what is live to the page, which the address says: no device is opened for it. */
const MEDIA = `
export * from './media.ts'
const live = new URLSearchParams(location.search).get('live') ?? ''
const one = (kinds) => ({ id: 'live', page: 'page-1', title: 'Trip plan', state: 'live', kinds, end: () => {} })
const cam = live.includes('cam') ? one(live.includes('sound') ? ['mic', 'camera'] : ['camera']) : undefined
const mic = live.includes('mic') ? one(['mic']) : undefined
export const cameraFor = () => cam
export const microphoneFor = () => mic
`
const ENTRY = `
import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { TAKES } from '@it/protocol'
import { learnTakes } from './lib'
import { allow, askPerson, grantFor, shoot, whileTheBrowserAsks } from './media'
import { outboxBelongsTo } from './outbox'
import { PageView } from './pages'
const to = new URLSearchParams(location.search)
const now = Date.now()
const page = { id: 'page-1', slug: 'plan', title: to.get('title') ?? 'Trip plan', version: 1, agent: 'codex', machine: 'studio', machineSeenAt: now, updatedAt: now,
  answeredAt: null, stoppedAt: null, stoppedSequence: null, pending: 1, pinned: false, run: null, turn: null, wake: null, wakeFailed: null, session: { harness: 'codex' } }
const others = Array.from({ length: Number(to.get('others') ?? 0) }, (_, n) => ({ id: 'c' + n, at: now, sentence: 'May I?', framed: false, name: 'Another', page: { slug: 'other-' + n, title: 'Another' }, workspace: null }))
window.says = {
  'artifacts:get': page,
  'actions:forArtifact': to.has('said') ? [{ at: now - 3000, delivery: 'handed_off', outcome: null, handedAt: now - 2000 }] : [],
  'attention:open': others,
  'machines:list': [],
  'notifications:list': [],
}
learnTakes(Object.values(TAKES))
outboxBelongsTo('user-1', 's1')
localStorage.setItem('it.display', 'a-display-key-000001')
window.pageAsks = (kinds) => void askPerson({ page: 'page-1', title: page.title, agent: 'Codex', machine: 'studio', kinds })
window.browserAsks = (kinds) => void whileTheBrowserAsks({ page: 'page-1', title: page.title, kinds })
window.allowed = (kinds) => allow('user-1', { page: 'page-1', title: page.title, agent: 'Codex', machine: 'studio', owner: 'o', kinds })
window.photo = async () => {
  window.allowed(['camera'])
  await shoot({ page: 'page-1', title: page.title, user: 'user-1', owner: 'o', grant: grantFor('user-1', 'page-1', 'o', ['camera']) })
}
const locked = { id: 'd1', epoch: 1, lockedTo: { id: 'page-1', slug: 'plan', title: page.title } }
createRoot(document.getElementById('root')).render(h(PageView, { slug: 'plan', user: 'user-1', owner: true, display: to.has('locked') ? locked : { id: 'd1', epoch: 1, lockedTo: null } }))
`

/** The widths a phone's bar is drawn at, the narrowest first. */
const PHONES = [320, 360, 390, 430, 520, 600, 720]
/** The bar's height while it has one row. */
const ROW = 36
/**
 * The letters the bar is drawn in: those of the system the test is run on, as the bar is in each
 * system's own, and the site's typeface, which is about as wide as an iPhone's and a Mac's and is
 * the same everywhere. So a bar that would not hold their words is found on every computer.
 */
const LETTERS = [
  ['in the letters of the system here', (css: string) => css],
  [
    'in letters as wide as those of an iPhone',
    (css: string) => {
      const own = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Helvetica, Arial, sans-serif;'
      if (!css.includes(`font-family: ${own}`)) throw new Error('The bar is not in the letters this test takes the place of.')
      return css.replaceAll(`font-family: ${own}`, 'font-family: "It Text", sans-serif;')
    },
  ],
] as const

describe.skipIf(!installed).each(LETTERS)('the bar over a page on a phone, %s', (_letters, inLetters) => {
  let browser: Browser
  let server: http.Server
  let origin = ''
  beforeAll(async () => {
    const built = await build({
      stdin: { contents: ENTRY, resolveDir: here, loader: 'tsx', sourcefile: 'entry.tsx' },
      bundle: true,
      write: false,
      format: 'iife',
      jsx: 'automatic',
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.woff2': 'dataurl' },
      define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"development"' },
      logLevel: 'silent',
      plugins: [
        {
          name: 'stand-ins',
          setup(b) {
            b.onResolve({ filter: /^convex\/react$/ }, () => ({ path: 'convex-react', namespace: 'stand-in' }))
            b.onResolve({ filter: /^\.\/session$/ }, () => ({ path: 'session', namespace: 'stand-in' }))
            b.onResolve({ filter: /^\.\/media$/ }, () => ({ path: 'media', namespace: 'stand-in' }))
            const stands: Record<string, string> = { 'convex-react': CONVEX, session: SESSION, media: MEDIA }
            b.onLoad({ filter: /.*/, namespace: 'stand-in' }, ({ path }) => ({ contents: stands[path], loader: 'js', resolveDir: here }))
          },
        },
      ],
    })
    const script = built.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script')
    const css = inLetters(['styles.css', 'pill.css', 'workspace.css'].map((f) => readFileSync(join(here, f), 'utf8')).join('\n'))
    const site = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${css}</style></head><body><div id="root"></div><script>${script}</script></body></html>`
    server = http.createServer((req, res) => {
      const font = /^\/fonts\/([\w-]+\.woff2)$/.exec(req.url ?? '')
      if (font) return res.writeHead(200, { 'content-type': 'font/woff2' }).end(readFileSync(join(here, '../public/fonts', font[1]!)))
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(site)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await chromium.launch({ timeout: 0, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  }, 120_000)
  afterAll(async () => {
    await browser?.close()
    server?.closeAllConnections()
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)))
  }, 120_000)

  /** The bar over a page something was done on, with two other pages that need the person, at a phone's width, once `does` was done there. */
  async function drawn(address: string, does?: string): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
    await page.goto(`${origin}/?said&others=2&${address}`)
    await page.locator('.page-bar .status').waitFor({ state: 'attached' })
    if (does) await page.evaluate(does)
    return page
  }
  /** What is in sight of the bar, and which of its buttons something else lies over, at each width of a phone's. */
  async function looked(page: Page) {
    const seen = []
    for (const width of PHONES) {
      await page.setViewportSize({ width, height: 800 })
      // Words are measured in the letters they are to be in, and not in what stands in until those have come
      expect(await page.evaluate(() => document.fonts.ready.then((all) => [...all].filter((f) => f.status === 'error').map((f) => f.family)))).toEqual([])
      seen.push({
        width,
        ...(await page.evaluate(() => {
          const bar = document.querySelector('.page-bar') as HTMLElement
          const text = bar.querySelector<HTMLElement>('.media-bar-text')
          const name = bar.querySelector('.media-bar-page')
          return {
            high: bar.offsetHeight,
            inside: bar.scrollWidth <= bar.clientWidth,
            whole: text ? text.clientWidth > 0 && text.scrollWidth <= text.clientWidth : null,
            named: name ? name.getBoundingClientRect().width : null,
            covered: [...bar.querySelectorAll('button')]
              .filter((b) => b.checkVisibility())
              .filter((b) => {
                const r = b.getBoundingClientRect()
                return [r.left + 3, r.left + r.width / 2, r.right - 3].some((x) => !b.contains(document.elementFromPoint(x, r.top + r.height / 2)))
              })
              .map((b) => b.getAttribute('aria-label') ?? b.textContent),
          }
        })),
      })
    }
    return seen
  }

  test.each([
    ['for the microphone', '', "pageAsks(['mic'])"],
    ['for both', '', "pageAsks(['mic', 'camera'])"],
    ['for the camera, with the microphone live', 'live=mic', "pageAsks(['camera'])"],
    ['of the browser’s, with the microphone live', 'live=mic', "browserAsks(['camera'])"],
    ['for the microphone on a display locked to the page', 'locked', "pageAsks(['mic'])"],
    ['whether to take the photo', '', 'photo()'],
    ['for the microphone in a tab from before an update', 'updated', "pageAsks(['mic'])"],
  ])(
    'a question %s has its words in sight, and nothing over its buttons',
    async (_which, address, does) => {
      for (const title of ['Trip plan', 'The whole family in Lisbon for the long weekend']) {
        const page = await drawn(`${address}&title=${encodeURIComponent(title)}`, does)
        await page.locator('.media-bar-page').waitFor()
        for (const at of await looked(page)) {
          expect(at, `${title}, at ${at.width}`).toMatchObject({ inside: true, whole: true, covered: [] })
          // The page's name is cut short before anything else is, and never to nothing
          expect(at.named, `${title}, at ${at.width}`).toBeGreaterThanOrEqual(30)
          if (at.width >= 390) expect(at.high, `${title}, at ${at.width}`).toBe(ROW)
        }
        await page.close()
      }
    },
    60_000,
  )

  test.each([
    ['the microphone is live', 'live=mic', 320],
    ['the camera is live with its sound', 'live=camsound', 320],
    ['the camera and the microphone are live', 'live=mic,cam', 320],
    ['the display is locked to the page', 'locked', 360],
    ['the display is locked to the page and the microphone is live', 'locked&live=mic', 360],
    ['the microphone is live in a tab from before an update', 'updated&live=mic', 320],
    ['nothing is live in a tab from before an update', 'updated', 320],
    ['the display is locked to the page in a tab from before an update', 'locked&updated', 360],
    ['nothing is live', '', 320],
  ])(
    'keeps its one row while %s, and does not move the page down',
    async (_what, address, from) => {
      const page = await drawn(address)
      for (const at of await looked(page)) {
        expect(at, `at ${at.width}`).toMatchObject({ inside: true, covered: [] })
        if (at.width >= from) expect(at.high, `at ${at.width}`).toBe(ROW)
      }
      await page.close()
    },
    60_000,
  )

  test('keeps its one row while it asks whether what was allowed is taken back', async () => {
    const page = await drawn('', "allowed(['mic', 'camera'])")
    await page.reload()
    await page.locator('.media-allowed').click()
    for (const at of await looked(page)) {
      expect(at, `at ${at.width}`).toMatchObject({ inside: true, covered: [] })
      if (at.width >= 360) expect(at.high, `at ${at.width}`).toBe(ROW)
    }
    await page.close()
  }, 60_000)

  test('shows the camera’s picture over the box to type to the agent in, while a photo is taken', async () => {
    const page = await drawn('')
    await page.locator('.talk-btn').click()
    await page.locator('.page-talk--open').waitFor()
    await page.evaluate('photo()')
    await page.locator('.media-photo-video').waitFor()
    const over = await page.locator('.media-photo-video').evaluate((v) => {
      const r = v.getBoundingClientRect()
      return [0.1, 0.5, 0.9].map((n) => document.elementFromPoint(r.left + r.width * n, r.top + r.height * n) === v)
    })
    expect(over).toEqual([true, true, true])
    await page.close()
  }, 60_000)
})
