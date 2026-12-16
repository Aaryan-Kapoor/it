// What the script It puts in every page says of what is on the page, and how it brings a thing
// into the window, in Chromium and in Firefox themselves: where a thing is, what can be seen and
// what scrolls are the browser's own. The test stands in for the site at the other end of the channel.
import { existsSync } from 'node:fs'
import type { PageAsk, PageSaw } from '@it/protocol'
import { type Browser, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { RUNTIME } from './src/runtime.generated'

declare global {
  interface Window {
    askView(ask: PageAsk): Promise<{ ok: true; saw: PageSaw } | { ok: false; why: string }>
    actions: unknown[]
  }
}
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
for (const [name, type] of BROWSERS)
  if (!here(type)) console.log(`  skip  what an agent sees of a page in ${name}: Playwright has no ${name} here, or runs under Bun`)

const SITE = `<script>window.__IT__ = { app: location.origin, id: 'shop', version: 1, keep: '/keep' }</script><script>${RUNTIME}</script><script>
  window.actions = []
  let port, n = 0
  const waiting = new Map(), open = new Promise((done) => {
    addEventListener('message', (e) => {
      if (e.data?.type !== 'it:hello' || port) return
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = (m) => {
        if (m.data?.type === 'it:viewed') waiting.get(m.data.requestId)?.(m.data)
        if (m.data?.type === 'it:action') window.actions.push(m.data)
      }
      postMessage({ type: 'it:port', v: 2 }, location.origin, [channel.port2])
      done()
    })
  })
  window.askView = async (ask) => {
    await open
    const requestId = 'r' + ++n
    return new Promise((done) => {
      waiting.set(requestId, done)
      port.postMessage({ type: 'it:view', requestId, ask })
    })
  }
</script>`
const PAGE = `<!doctype html><html><head>${SITE}<style>
body { margin: 0; font: 16px/20px sans-serif } .row { display: flex; gap: 10px } .card { width: 150px; height: 100px }
section { margin-top: 20px } #far { margin-top: 2000px; height: 120px } #list { height: 100px; overflow: auto } #list div { height: 400px }
</style></head><body>
<h1>This week</h1>
<div class="row"><div class="card"><div>Revenue</div><b>$12,480</b></div><div class="card"><div>Orders</div><b>318</b></div></div>
<section id="sales" style="width: 300px; height: 150px"><h2>Sales by day</h2><div>Bars</div></section>
<label>Your note <input value="typed by the person"></label><textarea aria-label="Reply">also typed</textarea>
<button onclick="It.action('approve', {})">Approve</button>
<p style="display: none">Hidden words</p>
<section id="far"><h2>Late parcels</h2></section>
</body></html>`

describe.each(BROWSERS)('what an agent sees of a page, in %s', (_name, type) => {
  let browser: Browser
  let page: Page
  beforeAll(async () => {
    if (!here(type)) return
    browser = await type.launch({ timeout: 0 })
    page = await browser.newPage({ viewport: { width: 800, height: 600 }, reducedMotion: 'reduce' })
    await page.route('http://page.test/**', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }))
    await page.goto('http://page.test/', { timeout: 0 })
  }, 300_000)
  afterAll(async () => {
    await browser?.close()
  }, 120_000)
  const ask = (what: PageAsk) => page.evaluate((a) => window.askView(a), what)
  const saw = async (what: PageAsk): Promise<PageSaw> => {
    const answer = await ask(what)
    if (!answer.ok) throw new Error(answer.why)
    return answer.saw
  }

  test.skipIf(!here(type))(
    'a look names what is there and where, with what is out of sight said to be, and never what a person typed',
    async () => {
      const seen = await saw({ do: 'look' })
      expect(seen.width).toBeGreaterThan(700)
      expect(seen.height).toBe(600)
      expect(seen.scroll.height).toBeGreaterThan(2000)
      const names = seen.things!.map((t) => `${t.kind}: ${t.name}`)
      for (const name of [
        'heading: This week',
        'text: Revenue',
        'text: $12,480',
        'section: Sales by day',
        'field: Your note',
        'field: Reply',
        'button: Approve',
      ])
        expect(names).toContain(name)
      expect(JSON.stringify(seen)).not.toMatch(/typed|Hidden/)
      expect(seen.things!.find((t) => t.name === 'Late parcels')!.inView).toBe(false)
      // A ref goes on naming the same thing
      const again = await saw({ do: 'look' })
      expect(again.things!.map((t) => t.ref)).toEqual(seen.things!.map((t) => t.ref))
      expect((await saw({ do: 'find', target: seen.things!.find((t) => t.name === 'Orders')!.ref, whole: true })).found!.name).toBe('Orders')
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'a thing is found by its name, any words on it, or a selector, and a name stands for the card or the section it is in',
    async () => {
      const sized = async (target: string, whole = true) => {
        const { box } = (await saw({ do: 'find', target, whole })).found!
        return [box.width, box.height]
      }
      expect(await sized('revenue')).toEqual([150, 100])
      expect(await sized('12,480')).toEqual([150, 100])
      expect(await sized('Sales by day')).toEqual([300, 150])
      expect(await sized('#sales')).toEqual([300, 150])
      expect((await sized('revenue', false))[1]).toBe(20)
      for (const target of ['no such words', 'e9999', '#nothing', '[[[', 'typed by the person', 'Hidden words'])
        expect([target, await ask({ do: 'find', target, whole: true })]).toEqual([target, expect.objectContaining({ ok: false, why: 'not_found' })])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'what is out of the window is scrolled into it, and the page is scrolled on and to its ends',
    async () => {
      const far = await saw({ do: 'find', target: 'Late parcels', whole: true })
      expect(far.scroll.y).toBeGreaterThan(1000)
      expect(far.found!.box.y).toBeGreaterThanOrEqual(0)
      expect(far.found!.box.y + far.found!.box.height).toBeLessThanOrEqual(600)
      expect((await saw({ do: 'scroll', to: 'top', by: 1 })).scroll.y).toBe(0)
      expect((await saw({ do: 'scroll', to: 'down', by: 1 })).scroll.y).toBe(510)
      expect((await saw({ do: 'scroll', to: 'up', by: 0.5 })).scroll.y).toBe(255)
      const end = (await saw({ do: 'scroll', to: 'bottom', by: 1 })).scroll
      expect(end.y).toBe(end.height - 600)
      await saw({ do: 'scroll', to: 'top', by: 1 })
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'pointing at a button marks it, presses nothing and leaves the document as it was',
    async () => {
      const before = await page.evaluate(() => document.body.outerHTML)
      expect((await saw({ do: 'point', target: 'Approve' })).found!.name).toBe('Approve')
      expect(await page.evaluate(() => document.querySelector('button')!.getAnimations().length)).toBe(1)
      expect(await page.evaluate(() => window.actions)).toEqual([])
      expect(await page.evaluate(() => document.body.outerHTML)).toBe(before)
    },
    60_000,
  )
})
