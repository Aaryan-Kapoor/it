// @vitest-environment node
// The bar over Pages, Machines, Displays and Settings on a narrow window, as Chromium itself lays it
// out: the whole site with its own stylesheets, built for the browser here, with a stand-in for the
// backend and for the door.
//
// A phone keeps a tab for weeks, so it is the one most likely to have the site of an earlier It. That
// is said at every width, with Reload, and nothing in the bar is cut off or lies over anything else
// for it, whatever else the bar has to hold: pages that need the person, a newer It that is out, the
// ask for a star, and that It cannot be reached.
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { type Browser, type BrowserContext, chromium } from 'playwright'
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
if (!installed) console.log('  skip  the bar over the site on a phone: Playwright has no Chromium here, or does not run under Bun')

/** What stands in for the backend: it answers each question with what the entry below says, and keeps nothing. */
const CONVEX = `
import { useEffect, useState } from 'react'
const name = (fn) => String(fn && fn[Symbol.for('functionName')])
const client = {
  connectionState: () => ({ isWebSocketConnected: !new URLSearchParams(location.search).has('offline'), connectionRetries: 0 }),
  subscribeToConnectionState: () => () => {},
  watchQuery: () => ({ onUpdate: () => () => {} }),
  query: async (fn) => window.answers[name(fn)] ?? null,
  mutation: async (fn) => window.answers[name(fn)] ?? null,
  action: async () => null,
}
export const useConvex = () => client
export const useConvexAuth = () => ({ isLoading: false, isAuthenticated: true })
export const useQuery = (fn, args) => {
  const [, again] = useState(0)
  useEffect(() => {
    const ask = () => again((n) => n + 1)
    addEventListener('busy', ask)
    return () => removeEventListener('busy', ask)
  }, [])
  const asks = args !== 'skip' && name(fn)
  useEffect(() => void (asks && (window.asked ??= []).push(asks)), [asks])
  // Answered once, and then too busy to be, as a backend on a computer at work is
  if (window.busy && asks === 'workspaces:list') throw new Error('It is too slow to answer')
  return asks ? window.says[asks] : undefined
}
export const useMutation = (fn) => () => client.mutation(fn)
export const useAction = () => async () => null
export class ConvexReactClient {}
export const ConvexProvider = ({ children }) => children
export const ConvexProviderWithAuth = ConvexProvider
`
const ENTRY = `
import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { TAKES } from '@it/protocol'
import { version } from '../package.json'
import { App } from './app'
import { begin } from './session'
import './styles.css'
const to = new URLSearchParams(location.search)
const now = Date.now()
const display = { id: 'display-1', name: 'Chrome on Android', named: false, lastSeenAt: now, push: false, epoch: 0, showing: null, lockedTo: null }
const takes = Object.values(TAKES)
const pages = Array.from({ length: 6 }, (_, n) => ({ id: 'page-' + n, slug: 'plan-' + n, title: 'Trip plan ' + n, version: 1, updatedAt: now - 9e6, createdAt: now - 9e6, agent: 'codex', machine: 'studio', run: null, pending: 0, pinned: false }))
const calls = Array.from({ length: Number(to.get('need') ?? 0) }, (_, n) => ({ id: 'c' + n, at: now, sentence: 'May I?', framed: false, name: 'Trip plan', page: { slug: 'plan-' + n, title: 'Trip plan' }, workspace: null }))
const machine = { id: 'machine-1', name: 'studio', lastSeenAt: now, connectorVersion: version, runsIt: true, latest: to.has('out') ? '1000.0.0' : null, upgrade: null, runs: [], harnesses: [], wanted: [], starts: [] }
window.answers = {
  'displays:register': { ...display, takes },
  'displays:heartbeat': { now, takes },
}
window.says = {
  'displays:mine': display,
  'displays:list': [display],
  'artifacts:list': pages,
  'workspaces:list': [],
  'deletions:list': [],
  'notifications:list': [],
  'attention:open': calls,
  'machines:list': [machine],
  'sessions:list': [],
  'tour:get': { waitingUntil: null, by: null, askedAt: null, takenAt: null, doneAt: null },
}
const service = { functions: 'current', version: to.has('updated') ? '999.0.0' : version }
window.fetch = async (path) =>
  new Response(JSON.stringify(path === '/session/token' ? { token: 'a-token', expiresIn: 300, user: 'user-1', session: 's1', role: to.get('as') ?? 'owner', service } : {}), { status: 200 })
if (!to.has('star')) localStorage.setItem('it.starAsked', '1')
else localStorage.removeItem('it.starAsked')
// Put off, so that the offer of a newer It is among the bar's own buttons on Pages too
localStorage.setItem('it.updateLater', '1000.0.0 ' + now)
void begin()
createRoot(document.getElementById('root')).render(h(App))
`

/** The widths looked at: phones, half a window on both sides of where the bar is laid out anew, a tablet held upright, and a small computer's. */
const WIDTHS = [320, 360, 390, 430, 520, 521, 560, 600, 640, 641, 700, 760, 820, 940, 1000, 1101, 1280, 1401]

describe.skipIf(!installed)('the bar over the site on a narrow window', () => {
  let browser: Browser
  let server: http.Server
  let origin = ''
  beforeAll(async () => {
    const built = await build({
      stdin: { contents: ENTRY, resolveDir: here, loader: 'tsx', sourcefile: 'entry.tsx' },
      bundle: true,
      write: false,
      outdir: here,
      external: ['/fonts/*', '/icons/*'],
      format: 'iife',
      jsx: 'automatic',
      loader: { '.svg': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.woff2': 'dataurl', '.mp4': 'empty', '.webm': 'empty' },
      define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"development"' },
      logLevel: 'silent',
      plugins: [
        {
          name: 'stand-ins',
          setup(b) {
            b.onResolve({ filter: /^convex\/react$/ }, () => ({ path: 'convex-react', namespace: 'stand-in' }))
            b.onLoad({ filter: /.*/, namespace: 'stand-in' }, () => ({ contents: CONVEX, loader: 'js', resolveDir: here }))
          },
        },
      ],
    })
    const of = (end: string) => built.outputFiles.find((f) => f.path.endsWith(end))!.text
    const site = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${of('.css')}</style></head><body><div id="root"></div><script>${of('.js').replace(/<\/script/gi, '<\\/script')}</script></body></html>`
    // The site's own letters, which say how wide its words are
    server = http.createServer((req, res) =>
      /^.(fonts|icons).[a-z0-9-]+.(woff2|svg)$/.test(req.url ?? '')
        ? res.writeHead(200, { 'content-type': req.url!.endsWith('svg') ? 'image/svg+xml' : 'font/woff2' }).end(readFileSync(join(here, '../public', req.url!)))
        : res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(site),
    )
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await chromium.launch({ timeout: 0 })
  }, 120_000)
  afterAll(async () => {
    await browser?.close()
    server?.closeAllConnections()
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)))
  }, 120_000)

  /** What is in sight in the bar at each width, what of it is cut off by the window, and which two things in it lie over each other. */
  async function looked(context: BrowserContext, address: string, old = false) {
    const page = await context.newPage()
    const seen = []
    try {
      await page.goto(origin + address)
      await page.locator('header.bar .bell').waitFor()
      await page.evaluate(() => document.fonts.ready)
      if (old) {
        await page.waitForFunction(() => (window as unknown as { asked?: string[] }).asked?.includes('workspaces:list'))
        await page.evaluate(() => {
          ;(window as unknown as { busy: boolean }).busy = true
          dispatchEvent(new Event('busy'))
        })
        await page.locator('.grid-meta-old:not(:empty)').waitFor({ state: 'attached', timeout: 25_000 })
      }
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 })
        // The ask for a star measures its room as the window changes, and is drawn by that a moment later
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r)))))
        seen.push({
          width,
          ...(await page.evaluate(() => {
            const bar = document.querySelector('header.bar') as HTMLElement
            const all = [
              ...bar.querySelectorAll<HTMLElement>(
                '.mark, nav, .star-ask, .updated-ask, .grid-meta-live, .grid-meta-old, .reminders, .need-others, .update-top, .bell, .grid-tour, .menu > button, .grid-search',
              ),
            ]
              .filter((el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0)
              .map((el) => ({
                name: el.classList[0] === 'chip' ? el.classList.item(el.classList.length - 1) : ([...el.classList].at(-1) ?? el.tagName),
                r: el.getBoundingClientRect(),
              }))
            const over = []
            for (const [i, a] of all.entries())
              for (const b of all.slice(i + 1))
                if (a.r.left < b.r.right - 0.5 && b.r.left < a.r.right - 0.5 && a.r.top < b.r.bottom - 0.5 && b.r.top < a.r.bottom - 0.5)
                  over.push(`${a.name} over ${b.name}`)
            const ask = bar.querySelector<HTMLElement>('.updated-ask')
            return {
              says: ask?.checkVisibility() ? ask.innerText.replace(/\s+/g, ' ') : null,
              cut: all.filter((x) => x.r.left < 0 || x.r.right > innerWidth).map((x) => x.name),
              over,
              high: bar.offsetHeight,
              has: all.map((x) => x.name).join(' '),
            }
          })),
        })
      }
    } finally {
      await page.close()
    }
    return seen
  }

  test('says that what is shown may be out of date at every width, beside whatever else there is, and cuts nothing off for it and lays nothing over anything else', async () => {
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } })
    try {
      const all = ['/?updated', '/?need=2&out', '/machines?need=12&out', '/settings?need=2&updated']
      // One at a time: each stands for five seconds before it is said
      for (const address of all) {
        for (const at of await looked(context, address, true)) {
          const where = `${address}, at ${at.width}`
          expect(at, where).toMatchObject({ cut: [], over: [] })
          expect(at.has, where).toContain('grid-meta-old')
          expect(at.says !== null, where).toBe(address.includes('updated'))
        }
      }
    } finally {
      await context.close()
    }
  }, 120_000)

  test.each([
    ['a phone or a tablet', true],
    ['a computer', false],
  ])(
    'says that It was updated at every width on %s, and cuts nothing off for it, lays nothing over anything else and takes no further row',
    async (_what, touch) => {
      const context = await browser.newContext({ hasTouch: touch, isMobile: touch, viewport: { width: 390, height: 800 } })
      const one = async (address: string) => {
        const [without, asked] = await Promise.all([looked(context, address), looked(context, `${address}&updated`)])
        for (const [n, at] of asked.entries()) {
          const where = `${address}, at ${at.width}`
          expect(at, where).toMatchObject({ cut: [], over: [] })
          expect(at.high, where).toBeLessThanOrEqual(without[n]!.high)
          // The number of the pages that need the person stays beside it, over the sections that have no pill to say it
          expect(at.has.includes('need-others'), where).toBe(address.includes('need') && !address.startsWith('/?'))
          // While It cannot be reached the tab could not be loaded again, and on a narrow window that is said in its place
          const away = address.includes('offline') && at.width <= 700
          expect(at.says, where).toBe(away ? null : at.width <= 940 ? 'Reload' : 'It was updated · Reload')
          if (address.includes('offline')) expect(at.has, where).toContain('grid-meta-live')
        }
      }
      try {
        const all = [
          '/?',
          '/?need=2&out',
          '/?star',
          '/machines?need=2',
          '/displays?need=12&out',
          '/displays?out',
          '/settings?need=2&offline',
          '/settings?as=screen',
        ]
        for (let n = 0; n < all.length; n += 2) await Promise.all(all.slice(n, n + 2).map(one))
      } finally {
        await context.close()
      }
    },
    60_000,
  )
})
