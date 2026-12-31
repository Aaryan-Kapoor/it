// What the script It puts in every page tells the site of where the page wants the seat of its
// workspace's agent, in Chromium and in Firefox themselves: where a box is, what hides it, what
// scrolls it out of sight and what moves it are the browser's own, which no stand-in for one
// knows. The page is shown here as a document of its own, and the test stands in for the site at
// the other end of its channel. It answers each hello with a channel, says that it draws a seat
// where the address asks it to (`?seat`), and writes down each place the page sends.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { SEAT, type SeatRect } from '@it/protocol'
import { type Browser, type BrowserType, chromium, firefox, type Page, webkit } from 'playwright'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { RUNTIME } from './src/runtime.generated'

/** What the page below gives the tests that run in it. */
declare global {
  interface Window {
    seats: { rect: SeatRect | null; at: number; channel: number }[]
    channels: number
    last(): SeatRect | null | undefined
    show(shown: boolean): void
    state(state: unknown, revision: number): void
    gone(): void
    frames(): number
    seatHeard: boolean[]
    It: { seat: boolean; onSeat(fn: (shown: boolean) => void): () => void; onState(fn: (state: Record<string, unknown>) => void): () => void }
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
  // The engine Safari is built on, where CI has installed it with all it needs to start
  ...(process.env.IT_TEST_WEBKIT ? ([['WebKit', webkit]] as const) : []),
] as const
for (const [name, type] of BROWSERS) {
  const why = 'Bun' in globalThis ? 'Playwright, which runs the browser, does not run under Bun' : `Playwright has no ${name} installed on this machine`
  if (!here(type)) console.log(`  skip  where ${name} says a page wants the seat: ${why}`)
}

/**
 * A page with It in it, whose channel to the site is the test's. The site it stands in for
 * answers each document's hello once with a channel, and says it draws a seat where the address
 * has `?seat`. `frames()` counts the frames the page has asked the browser for since it was
 * first called, which is how a test sees that nothing is looked at.
 */
const PAGE = `<!doctype html><html><head>
<script>window.__IT__ = { app: location.origin, id: 'seat', version: 1, keep: '/keep' }</script>
<script src="/runtime.js"></script>
<script>
  window.seats = []
  window.channels = 0
  const draws = new URLSearchParams(location.search).has('seat')
  const answered = new Set()
  let port = null
  window.addEventListener('message', (e) => {
    if (e.data?.type !== 'it:hello' || answered.has(e.data.doc)) return
    answered.add(e.data.doc)
    const channel = new MessageChannel()
    const n = ++window.channels
    port = channel.port1
    channel.port1.onmessage = (m) => {
      if (m.data?.type === 'it:seat') window.seats.push({ rect: m.data.rect, at: performance.now(), channel: n })
    }
    window.postMessage({ type: 'it:port', v: 2, ...(draws ? { seat: true } : {}) }, location.origin, [channel.port2])
  })
  window.last = () => window.seats.at(-1)?.rect
  window.show = (shown) => port.postMessage({ type: 'it:seat', shown })
  window.state = (state, revision) => port.postMessage({ type: 'it:state', state, revision })
  window.gone = () => window.postMessage({ type: 'it:gone' }, location.origin)
  let asked = null
  window.frames = () => {
    if (asked === null) {
      asked = 0
      const theBrowsers = window.requestAnimationFrame
      window.requestAnimationFrame = (fn) => { asked++; return theBrowsers.call(window, fn) }
    }
    return asked
  }
</script>
<style>body { margin: 0 }</style>
</head><body></body></html>`

const rect = (x: number, y: number, width: number, height: number): SeatRect => ({ x, y, width, height })

describe.each(BROWSERS)('where a page wants the seat, in %s', (_name, type) => {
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
    // The first page a browser shows can take Firefox on Windows most of the time a test is
    // given, so one is shown here, where there is time for it
    const context = await browser.newContext()
    try {
      const tab = await context.newPage()
      await tab.goto(origin, { timeout: 0 })
    } finally {
      await context.close()
    }
  }, 300_000)
  // As page.test.ts does: the browser is closed first, and then every connection it left open to
  // the server is ended, since a server that is closed waits for those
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

  /** A tab with the page open in it, at a window of 1000 by 700, given its channel by a site that draws a seat or not. */
  async function opened(draws = true): Promise<Page> {
    const context = await browser.newContext({ viewport: { width: 1000, height: 700 } })
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    await tab.goto(`${origin}/${draws ? '?seat' : ''}`)
    await tab.waitForFunction(() => window.channels > 0)
    return tab
  }
  /** Waits until the last place the page sent is this one. */
  async function told(tab: Page, wanted: SeatRect | null): Promise<void> {
    const text = JSON.stringify(wanted)
    try {
      await tab.waitForFunction((t) => window.seats.length > 0 && JSON.stringify(window.last()) === t, text, { timeout: 3000 })
    } catch {
      expect(await tab.evaluate(() => window.last())).toEqual(wanted)
    }
  }
  /** Puts an element with the attribute in the page, held in place by its own style. */
  const put = (tab: Page, style: string, within = 'body') =>
    tab.evaluate(
      ([style, within]) => {
        const el = document.createElement('div')
        el.setAttribute('data-it-agent', '')
        el.setAttribute('style', style)
        document.querySelector(within)!.append(el)
      },
      [style, within],
    )
  /** Lets a quarter of a second pass in the page. */
  const pause = (tab: Page, ms = 250) => tab.evaluate((ms) => new Promise((r) => setTimeout(r, ms)), ms)

  test.skipIf(!here(type))('a site that draws no seat is sent nothing, and the page is told no seat is shown', async () => {
    const tab = await opened(false)
    await put(tab, 'position: absolute; left: 10px; top: 10px; width: 300px; height: 100px')
    await pause(tab, 500)
    expect(await tab.evaluate(() => window.seats.length)).toBe(0)
    expect(await tab.evaluate(() => window.It.seat)).toBe(false)
    expect(await tab.evaluate(() => document.documentElement.hasAttribute('data-it-seat'))).toBe(false)
  })

  test.skipIf(!here(type))(
    'a page with no such element says once that the seat goes nowhere, and asks the browser for nothing more while it is still',
    async () => {
      const tab = await opened()
      await told(tab, null)
      expect(await tab.evaluate(() => window.frames())).toBe(0)
      await tab.evaluate(() => {
        // What a busy page does to its document, none of which is such an element
        for (let i = 0; i < 50; i++) document.body.append(Object.assign(document.createElement('p'), { textContent: `line ${i}` }))
        document.body.style.height = '3000px'
        scrollTo(0, 400)
      })
      await pause(tab, 1300)
      expect(await tab.evaluate(() => window.seats.length)).toBe(1)
      // A look or two for the new elements, and none for the scroll or for time passing
      expect(await tab.evaluate(() => window.frames())).toBeLessThanOrEqual(2)
    },
  )

  test.skipIf(!here(type))(
    'an element added after the page loaded is told as its box in the page’s own pixels, and again as the window changes it',
    async () => {
      const tab = await opened()
      await told(tab, null)
      await put(tab, 'position: absolute; left: 100px; top: 50px; width: 320px; height: 120px')
      await told(tab, rect(100, 50, 320, 120))
      // Half the window's width, which the window changes and nothing in the document does
      await tab.evaluate(() =>
        document.querySelector('[data-it-agent]')!.setAttribute('style', 'position: absolute; right: 0; top: 0; width: 50%; height: 100px'),
      )
      await told(tab, rect(500, 0, 500, 100))
      await tab.setViewportSize({ width: 800, height: 700 })
      await told(tab, rect(400, 0, 400, 100))
    },
  )

  test.skipIf(!here(type))('an element taken away is told as nowhere, and one put in its place elsewhere is told where it is', async () => {
    const tab = await opened()
    await put(tab, 'position: absolute; left: 10px; top: 10px; width: 300px; height: 100px')
    await told(tab, rect(10, 10, 300, 100))
    await tab.evaluate(() => document.querySelector('[data-it-agent]')!.remove())
    await told(tab, null)
    await put(tab, 'position: absolute; left: 600px; top: 500px; width: 300px; height: 100px')
    await told(tab, rect(600, 500, 300, 100))
    // Replaced in one go, as a framework that draws the page again does
    await tab.evaluate(() => {
      document.body.innerHTML = '<main><div data-it-agent style="margin: 40px; width: 260px; height: 90px"></div></main>'
    })
    await told(tab, rect(40, 40, 260, 90))
    // And the attribute put on an element already there, and taken off it
    await tab.evaluate(() => {
      document.body.innerHTML = '<aside style="position: fixed; left: 0; bottom: 0; width: 400px; height: 200px"></aside>'
    })
    await told(tab, null)
    await tab.evaluate(() => document.querySelector('aside')!.setAttribute('data-it-agent', ''))
    await told(tab, rect(0, 500, 400, 200))
    await tab.evaluate(() => document.querySelector('aside')!.removeAttribute('data-it-agent'))
    await told(tab, null)
  })

  test.skipIf(!here(type))(
    'an element that is hidden, has no size or is out of the window is told as nowhere, and one partly out of it as the part that is in it',
    async () => {
      const tab = await opened()
      await put(tab, 'position: absolute; left: 10px; top: 10px; width: 300px; height: 100px')
      const restyle = (style: string) => tab.evaluate((style) => document.querySelector('[data-it-agent]')!.setAttribute('style', style), style)
      await told(tab, rect(10, 10, 300, 100))
      await restyle('position: absolute; left: 10px; top: 10px; width: 300px; height: 100px; display: none')
      await told(tab, null)
      await restyle('position: absolute; left: 10px; top: 10px; width: 300px; height: 100px')
      await told(tab, rect(10, 10, 300, 100))
      await restyle('position: absolute; left: 10px; top: 10px; width: 300px; height: 0')
      await told(tab, null)
      await restyle('position: absolute; left: 10px; top: 10px; width: 300px; height: 100px; visibility: hidden')
      await told(tab, null)
      await restyle('position: absolute; left: -2000px; top: 10px; width: 300px; height: 100px')
      await told(tab, null)
      // Fixed, so that the page itself does not grow scroll bars around it
      await restyle('position: fixed; left: 900px; top: 650px; width: 300px; height: 100px')
      await told(tab, rect(900, 650, 100, 50))
      // Hidden by what holds it, with the hidden attribute
      await restyle('position: absolute; left: 10px; top: 10px; width: 300px; height: 100px')
      await told(tab, rect(10, 10, 300, 100))
      await tab.evaluate(() => {
        const holder = document.body.appendChild(document.createElement('section'))
        holder.append(document.querySelector('[data-it-agent]')!)
        holder.hidden = true
      })
      await told(tab, null)
    },
  )

  test.skipIf(!here(type))(
    'an element in a box that scrolls is told as the part of it that box shows, and as nowhere once it is scrolled out of sight',
    async () => {
      const tab = await opened()
      await tab.evaluate(() => {
        document.body.innerHTML = `<div id="list" style="position: absolute; left: 100px; top: 100px; width: 400px; height: 300px; overflow: auto">
        <div style="height: 50px"></div>
        <div data-it-agent style="width: 300px; height: 120px"></div>
        <div style="height: 2000px"></div>
      </div>`
      })
      await told(tab, rect(100, 150, 300, 120))
      await tab.evaluate(() => {
        document.getElementById('list')!.scrollTop = 100
      })
      await told(tab, rect(100, 100, 300, 70))
      await tab.evaluate(() => {
        document.getElementById('list')!.scrollTop = 500
      })
      await told(tab, null)
      // One that stays where it is on the screen is not cut by a box that holds it in the document
      await tab.evaluate(() => {
        document.body.innerHTML = `<div style="width: 50px; height: 50px; overflow: hidden">
        <div data-it-agent style="position: fixed; right: 20px; bottom: 20px; width: 300px; height: 100px"></div>
      </div>`
      })
      await told(tab, rect(680, 580, 300, 100))
    },
  )

  test.skipIf(!here(type))('an element in a page that scrolls is told where it is in the window as the page scrolls', async () => {
    const tab = await opened()
    await tab.evaluate(() => {
      document.body.innerHTML =
        '<div style="height: 1000px"></div><div data-it-agent style="width: 300px; height: 100px"></div><div style="height: 2000px"></div>'
    })
    await told(tab, null)
    await tab.evaluate(() => scrollTo(0, 600))
    await told(tab, rect(0, 400, 300, 100))
    await tab.evaluate(() => scrollTo(0, 950))
    await told(tab, rect(0, 50, 300, 100))
    await tab.evaluate(() => scrollTo(0, 1050))
    await told(tab, rect(0, 0, 300, 50))
  })

  test.skipIf(!here(type))('an element moved by the page’s layout as its state arrives is told where it went', async () => {
    const tab = await opened()
    await tab.evaluate(() => {
      document.body.innerHTML = '<ul id="rows" style="margin: 0; padding: 0"></ul><div data-it-agent style="width: 300px; height: 100px"></div>'
      window.It.onState((state) => {
        const rows = document.getElementById('rows')!
        rows.replaceChildren(...Array.from({ length: Number(state.rows) || 0 }, () => Object.assign(document.createElement('li'), { style: 'height: 40px' })))
      })
    })
    await told(tab, rect(0, 0, 300, 100))
    await tab.evaluate(() => window.state({ rows: 5 }, 1))
    await told(tab, rect(0, 200, 300, 100))
    // And by text alone, which changes no element
    await tab.evaluate(() => {
      const rows = document.getElementById('rows')!
      rows.replaceChildren(Object.assign(document.createElement('li'), { style: 'display: block; width: 20px; font: 16px/20px monospace', textContent: 'x' }))
    })
    await told(tab, rect(0, 20, 300, 100))
    await tab.evaluate(() => {
      ;(document.querySelector('#rows li')!.firstChild as Text).data = 'x x x x'
    })
    await told(tab, rect(0, 80, 300, 100))
  })

  test.skipIf(!here(type))(
    'of several, the first in the document that is shown with room for the seat is told, else the first shown at all, as it is',
    async () => {
      const tab = await opened()
      const page = (html: string) =>
        tab.evaluate((html) => {
          document.body.innerHTML = html
        }, html)
      // Both with room: the first in the document's order, wherever it is on the screen
      await page(
        '<div data-it-agent style="position: absolute; left: 500px; top: 400px; width: 300px; height: 140px"></div><div data-it-agent style="position: absolute; left: 0; top: 0; width: 300px; height: 140px"></div>',
      )
      await told(tab, rect(500, 400, 300, 140))
      // The first hidden: the second
      await page(
        '<div data-it-agent style="display: none; width: 300px; height: 140px"></div><div data-it-agent style="position: absolute; left: 0; top: 0; width: 300px; height: 140px"></div>',
      )
      await told(tab, rect(0, 0, 300, 140))
      // The first too small: the second, which has room
      await page(
        '<div data-it-agent style="position: absolute; left: 0; top: 0; width: 100px; height: 40px"></div><div data-it-agent style="position: absolute; left: 0; top: 200px; width: 300px; height: 140px"></div>',
      )
      await told(tab, rect(0, 200, 300, 140))
      // Both too small: the first, as it is
      await page(
        '<div data-it-agent style="position: absolute; left: 0; top: 0; width: 100px; height: 40px"></div><div data-it-agent style="position: absolute; left: 0; top: 200px; width: 200px; height: 50px"></div>',
      )
      await told(tab, rect(0, 0, 100, 40))
      expect(SEAT.minWidth).toBeGreaterThan(200)
    },
  )

  test.skipIf(!here(type))(`no more often than every ${SEAT.everyMs} ms, however fast the element moves, and where it came to rest last`, async () => {
    const tab = await opened()
    await put(tab, 'position: absolute; left: 0; top: 0; width: 300px; height: 100px')
    await told(tab, rect(0, 0, 300, 100))
    const from = await tab.evaluate(() => window.seats.length)
    await tab.evaluate(
      () =>
        new Promise<void>((done) => {
          const el = document.querySelector<HTMLElement>('[data-it-agent]')!
          let left = 0
          const moving = setInterval(() => {
            left += 1
            el.style.left = `${left}px`
            if (left === 200) {
              clearInterval(moving)
              done()
            }
          }, 4)
        }),
    )
    await told(tab, rect(200, 0, 300, 100))
    const seats = (await tab.evaluate(() => window.seats)).slice(from)
    const took = seats.at(-1)!.at - seats[0]!.at
    expect(seats.length).toBeGreaterThan(1)
    expect(seats.length).toBeLessThanOrEqual(Math.ceil(took / SEAT.everyMs) + 1)
    // Each by the time since the first, and not since the one before: they are heard at the other end of the channel,
    // which may hold one a moment longer than the next
    for (let i = 1; i < seats.length; i++) expect(seats[i]!.at - seats[0]!.at).toBeGreaterThan(i * SEAT.everyMs - 60)
  })

  test.skipIf(!here(type))(
    'the page is told whether the seat is shown, by It.seat, It.onSeat and an attribute on its root, and can leave room for it only then',
    async () => {
      const tab = await opened()
      await tab.evaluate(() => {
        window.seatHeard = []
        window.It.onSeat((shown) => window.seatHeard.push(shown))
        document.head.append(
          Object.assign(document.createElement('style'), {
            textContent: '[data-it-agent] { display: none } html[data-it-seat] [data-it-agent] { display: block }',
          }),
        )
        document.body.innerHTML = '<div data-it-agent style="width: 300px; height: 100px"></div>'
      })
      await told(tab, null)
      expect(await tab.evaluate(() => window.It.seat)).toBe(false)
      await tab.evaluate(() => window.show(true))
      await told(tab, rect(0, 0, 300, 100))
      expect(await tab.evaluate(() => [window.It.seat, document.documentElement.hasAttribute('data-it-seat'), window.seatHeard])).toEqual([true, true, [true]])
      // A hearer added once it is shown is told so at once
      expect(await tab.evaluate(() => new Promise((r) => window.It.onSeat(r)))).toBe(true)
      await tab.evaluate(() => window.show(false))
      await told(tab, null)
      expect(await tab.evaluate(() => [window.It.seat, document.documentElement.hasAttribute('data-it-seat'), window.seatHeard])).toEqual([
        false,
        false,
        [true, false],
      ])
    },
  )

  test.skipIf(!here(type))('over a channel given again after the site took the page to be gone, where the seat goes is told afresh', async () => {
    const tab = await opened()
    await put(tab, 'position: absolute; left: 10px; top: 10px; width: 300px; height: 100px')
    await told(tab, rect(10, 10, 300, 100))
    await tab.evaluate(() => window.gone())
    await tab.waitForFunction(() => window.channels === 2 && window.seats.some((s) => s.channel === 2))
    expect(await tab.evaluate(() => window.seats.filter((s) => s.channel === 2).map((s) => s.rect))).toEqual([rect(10, 10, 300, 100)])
  })

  test.skipIf(!here(type))('once the last such element goes, nothing is left listening, looking or watching but for the watch for one', async () => {
    const tab = await opened()
    await told(tab, null)
    await put(tab, 'position: absolute; left: 10px; top: 10px; width: 300px; height: 100px')
    await told(tab, rect(10, 10, 300, 100))
    await tab.evaluate(() => document.querySelector('[data-it-agent]')!.remove())
    await told(tab, null)
    await pause(tab)
    expect(await tab.evaluate(() => window.frames())).toBe(0)
    await tab.evaluate(() => {
      document.body.style.height = '3000px'
      for (let i = 0; i < 20; i++) document.body.style.background = i % 2 ? 'white' : 'ivory'
      scrollTo(0, 300)
    })
    await tab.setViewportSize({ width: 900, height: 600 })
    await pause(tab, 1300)
    expect(await tab.evaluate(() => [window.frames(), window.seats.length])).toEqual([0, 3])
  })
})
