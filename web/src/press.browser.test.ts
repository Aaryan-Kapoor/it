// @vitest-environment node
// What becomes of the second of two presses, in Chromium and in Firefox themselves: what lies under a
// pointer, in which order a press is told and what a frame keeps to itself are the browser's own,
// which no stand-in for one does. The site's module is loaded here as it is written, in a document
// that stands in for the site.
//
// The clock of that document stands still but where a test moves it on (`pass`): what is pressed a
// moment after something came up is pressed just that long after it, however slow the computer is.
// The browsers' own clock is held to by the two tests that say so.
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { type Browser, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'

/** For how long what comes up under a press takes none. */
const CALL_STILL_MS = 600
/** Just before that is over, and just after: a cover over a frame goes with the first frame drawn after it, which this clock has every 16 ms. */
const NEARLY = CALL_STILL_MS - 20
const OVER = CALL_STILL_MS + 20
/** The same as the site has it, which the guard is built with here: read from call.tsx, which cannot be imported where there is no window. */
const ITS_STILL_MS = /export const CALL_STILL_MS = (\d+)/.exec(readFileSync(new URL('./call.tsx', import.meta.url), 'utf8'))?.[1]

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
  if (!here(type)) console.log(`  skip  what becomes of the second of two presses in ${name}: ${why}`)
}

const SITE = `<!doctype html><html><head><style>
  body { margin: 0 }
  .press-cover { position: fixed; z-index: 3000 }
  #view > *, #over > * { position: absolute; box-sizing: border-box }
  .ask { left: 100px; top: 300px; width: 200px; height: 44px }
  .beside { left: 304px; top: 300px; width: 60px; height: 44px }
  .far { left: 100px; top: 200px; width: 200px; height: 44px }
  .ground { inset: 0 }
  /* A player over a page, and the shield over it (embeds.ts) */
  .player { left: 100px; top: 300px; width: 200px; height: 44px }
  .player > * { position: absolute; inset: 0; width: 100%; height: 100%; border: 0 }
  .embed-shield[hidden] { display: none }
</style></head><body><div id="view"></div><div id="over"></div><script src="/press.js"></script><script>
  window.got = []
  // When each press was heard, noted before the guard hears it and by the same clock, and when something was drawn last
  window.made = []
  window.came = 0
  window.reached = 0
  addEventListener('message', (e) => e.data === 'pressed' && reached++)
  addEventListener('pointerdown', () => made.push(performance.now()), true)
  itsPress.guardPresses()
  document.addEventListener('click', (e) => e.target.closest('button') && got.push(e.target.textContent))
  /** Draws what is given in the view or over it. */
  window.draw = (where, html) => {
    document.getElementById(where).innerHTML = html
    came = performance.now()
  }
  /** Has the press of a button draw something, at once or later. */
  window.does = (words, then) => addEventListener('click', (e) => e.target.textContent === words && then())
</script></body></html>`
/** A page that an agent wrote, all of it one button, which says that it was pressed. */
const PAGE = `<!doctype html><body style="margin: 0"><button style="width: 100vw; height: 100vh" onclick="parent.postMessage('pressed', '*')">Send</button>`

interface Site {
  got: string[]
  made: number[]
  came: number
  /** How many presses reached a page in a frame. */
  reached: number
  draw(where: 'view' | 'over', html: string): void
  does(words: string, then: () => void): void
}

describe.each(BROWSERS)('the second of two presses, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  beforeAll(async () => {
    if (!here(type)) return
    const built = await build({
      configFile: false,
      logLevel: 'silent',
      plugins: [
        {
          name: 'a-moment',
          enforce: 'pre',
          resolveId: (id) => (id === './call' ? '\0call' : null),
          load: (id) => (id === '\0call' ? `export const CALL_STILL_MS = ${ITS_STILL_MS}` : null),
        },
      ],
      build: {
        write: false,
        minify: false,
        lib: { entry: fileURLToPath(new URL('./press.ts', import.meta.url)), formats: ['iife'], name: 'itsPress', fileName: 'press' },
      },
    })
    const output = Array.isArray(built) ? built[0] : built
    if (!output || !('output' in output)) throw new Error('The site’s guard of presses was not built.')
    const script = output.output[0].code
    server = http.createServer((req, res) => {
      if (req.url === '/press.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(script)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.url === '/page' ? PAGE : SITE)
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

  /**
   * Waits until what is there has been there for more than a moment, as the site counts it: by the
   * frames it draws, each for a tenth of a second at most, since a computer that stands still
   * meanwhile shows nobody anything (`stood` in press.ts).
   */
  const restedByItself = (tab: Page) =>
    tab.evaluate(
      (ms) =>
        new Promise<void>((go) => {
          let left = ms
          let was = performance.now()
          requestAnimationFrame(function drawn() {
            const now = performance.now()
            left -= Math.min(100, now - was)
            was = now
            if (left > 0) requestAnimationFrame(drawn)
            else go()
          })
        }),
      CALL_STILL_MS + 150,
    )
  /** The site, with a button to press in it, by a finger or with a mouse. `pass` moves its clock on, frame by frame; `byItself` leaves the clock to the browser. */
  async function come(
    finger = false,
    byItself = false,
  ): Promise<{
    tab: Page
    press: (x?: number, y?: number) => Promise<void>
    pass: (ms: number) => Promise<void>
    got: () => Promise<string[]>
    run: (act: (site: Site) => void) => Promise<void>
  }> {
    const context = await browser.newContext({ hasTouch: finger, viewport: { width: 390, height: 600 } })
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    if (!byItself) await tab.clock.install({ time: 0 })
    await tab.goto(origin)
    // Long after anything that the page has taken to load
    if (!byItself) await tab.clock.pauseAt(3_600_000)
    const run = (act: (site: Site) => void) => tab.evaluate(`(${act})(window)`) as Promise<void>
    await run((site) => site.draw('view', '<button class="ask">Forget</button>'))
    return {
      tab,
      run,
      press: (x = 200, y = 322) => (finger ? tab.touchscreen.tap(x, y) : tab.mouse.click(x, y)),
      pass: (ms) => tab.clock.runFor(ms),
      got: () => tab.evaluate(() => (window as unknown as Site).got),
    }
  }

  const QUESTION = '<div class="ground"></div><button class="ask">Yes, forget it</button>'
  /** Has the first press bring up a question under it. */
  const asks = (tab: Page) => tab.evaluate((html) => (window as unknown as Site).does('Forget', () => (window as unknown as Site).draw('over', html)), QUESTION)

  for (const finger of [false, true]) {
    const how = finger ? 'by a finger' : 'with a mouse'
    test.skipIf(!here(type))(
      `does not answer a question that the first has just brought up under it, ${how}, and answers it once it has been there for a moment`,
      async () => {
        for (const apart of [0, 100, 300, CALL_STILL_MS - 1]) {
          const { tab, press, pass, got } = await come(finger)
          await asks(tab)
          await press()
          await pass(apart)
          await press()
          expect(await got(), `${apart} ms after it came`).toEqual(['Forget'])
          // Nor does one more, as long after that one
          await pass(CALL_STILL_MS - 1)
          await press()
          expect(await got(), `${apart} ms after it came, and once more`).toEqual(['Forget'])
          await pass(CALL_STILL_MS + 1)
          await press()
          expect(await got(), `${apart} ms after it came, and a moment later`).toEqual(['Forget', 'Yes, forget it'])
        }
        const { tab, press, pass, got } = await come(finger)
        await asks(tab)
        await press()
        await pass(CALL_STILL_MS + 1)
        await press()
        expect(await got()).toEqual(['Forget', 'Yes, forget it'])
      },
      60_000,
    )

    test.skipIf(!here(type))(
      `does not answer it by the browser’s own clock either, ${how}`,
      async () => {
        // One heard only as the moment is all but over, or later, says nothing of the rule but that the computer was slow: another is made then
        const late: number[] = []
        while (late.length < 10) {
          const { tab, press, got } = await come(finger, true)
          await asks(tab)
          await press()
          await tab.waitForTimeout(50)
          await press()
          const after = await tab.evaluate(() => (window as unknown as Site).made[1]! - (window as unknown as Site).came)
          if (after >= CALL_STILL_MS - 100) {
            late.push(Math.round(after))
            continue
          }
          expect(await got()).toEqual(['Forget'])
          await restedByItself(tab)
          await press()
          return expect(await got()).toEqual(['Forget', 'Yes, forget it'])
        }
        throw new Error(`None of ten second presses was heard within ${CALL_STILL_MS - 100} ms of the question: ${late.join(', ')} ms.`)
      },
      120_000,
    )
  }

  for (const finger of [false, true])
    test.skipIf(!here(type))(
      `does not answer a question nobody has seen yet, where the computer stands still as it comes and hears the second press only afterwards, ${finger ? 'by a finger' : 'with a mouse'}`,
      async () => {
        const { tab, press, got, run } = await come(finger, true)
        await run((site) =>
          site.does('Forget', () => {
            site.draw('over', '<div class="ground"></div><button class="ask">Yes, forget it</button>')
            // Once it is drawn, the computer stands still for longer than what has just come takes no press
            requestAnimationFrame(() =>
              setTimeout(() => {
                const from = performance.now()
                while (performance.now() - from < 1500);
              }),
            )
          }),
        )
        // The second is made while the computer stands still, so neither can be waited for before it
        const first = press()
        await new Promise((resolve) => setTimeout(resolve, 200))
        await Promise.all([first, press()])
        expect(await got()).toEqual(['Forget'])
        await restedByItself(tab)
        await press()
        expect(await got()).toEqual(['Forget', 'Yes, forget it'])
      },
      60_000,
    )

  const PLAYER = '<div class="player"><iframe src="/page"></iframe><div class="embed-shield"></div></div>'
  /** The site with a player of a page's in it, its shield up. `reached` says how many presses came to the player, and `lower` takes the shield down. */
  async function player(finger = false) {
    const site = await come(finger)
    await site.tab.evaluate((html) => (window as unknown as Site).draw('view', html), PLAYER)
    await site.tab.frameLocator('iframe').locator('button').waitFor()
    return site
  }
  const reached = (tab: Page) => tab.evaluate(() => (window as unknown as Site).reached)
  const lower = (tab: Page) => tab.evaluate(() => document.querySelector('.embed-shield')!.setAttribute('hidden', ''))
  /** Waits until all that a frame has told of a press is heard: what is posted after it is heard after it. */
  const heard = (tab: Page) =>
    tab.evaluate(
      () =>
        new Promise<void>((go) => {
          addEventListener('message', (e) => e.data === 'heard' && go())
          postMessage('heard', '*')
        }),
    )

  for (const finger of [false, true])
    test.skipIf(!here(type))(
      `reaches a player whose shield took the first as soon as the shield is down, ${finger ? 'by a finger' : 'with a mouse'}, since nothing has come up there`,
      async () => {
        const { tab, press, pass } = await player(finger)
        await press()
        await lower(tab)
        await pass(60)
        await press()
        await heard(tab)
        expect(await reached(tab)).toBe(1)
      },
      60_000,
    )

  test.skipIf(!here(type))(
    'does not answer a question that comes up over a player whose shield took the first, and answers it once it has been there for a moment',
    async () => {
      const { tab, press, pass, got } = await player()
      await press()
      await tab.evaluate((html) => (window as unknown as Site).draw('over', html), QUESTION)
      await pass(NEARLY)
      await press()
      expect(await got()).toEqual([])
      await pass(OVER)
      await press()
      expect(await got()).toEqual(['Yes, forget it'])
      await heard(tab)
      expect(await reached(tab)).toBe(0)
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'does not answer a question that comes a while after what lay over a frame has gone, and answers it once it has been there for a moment',
    async () => {
      for (const what of ['a player', 'a page']) {
        const { tab, press, pass, got } = await player()
        if (what === 'a page') await lower(tab)
        await tab.evaluate((question) => {
          const site = window as unknown as Site
          site.draw('over', '<button class="ask">Delete</button>')
          site.does('Delete', () => {
            site.draw('over', '')
            setTimeout(() => site.draw('over', question), 400)
          })
        }, QUESTION)
        await press()
        // Longer after the first than a moment, and not as long after the question came
        await pass(400 + NEARLY)
        await press()
        expect(await got(), what).toEqual(['Delete'])
        await pass(OVER)
        await press()
        expect(await got(), what).toEqual(['Delete', 'Yes, forget it'])
        await heard(tab)
        expect(await reached(tab), what).toBe(0)
      }
    },
    60_000,
  )

  for (const shield of ['up', 'down'] as const) {
    test.skipIf(!here(type))(
      `does not reach a player that a question lay over which the first answered, with its shield ${shield}`,
      async () => {
        const { tab, press, pass, got, run } = await player()
        if (shield === 'down') await lower(tab)
        await tab.evaluate((html) => (window as unknown as Site).draw('over', html), QUESTION)
        await run((site) => site.does('Yes, forget it', () => site.draw('over', '')))
        await press()
        // The shield goes meanwhile, as it does by itself: the player is as new under the pointer as it was
        if (shield === 'up') await lower(tab)
        await pass(NEARLY)
        await press()
        await heard(tab)
        expect(await got()).toEqual(['Yes, forget it'])
        expect(await reached(tab)).toBe(0)
        await pass(OVER)
        await press()
        await heard(tab)
        expect(await reached(tab)).toBe(1)
      },
      60_000,
    )

    test.skipIf(!here(type))(
      `does not reach a player that the first has just brought up, ${shield === 'up' ? 'and whose shield goes before the second' : 'with its shield down'}`,
      async () => {
        const { tab, press, pass } = await come()
        await tab.evaluate(
          (html) => (window as unknown as Site).does('Forget', () => (window as unknown as Site).draw('over', html)),
          shield === 'up' ? PLAYER : PLAYER.replace('embed-shield"', 'embed-shield" hidden'),
        )
        await press()
        await tab.frameLocator('iframe').locator('button').waitFor()
        // While it is up it takes the second itself, whatever the site does
        await lower(tab)
        await pass(NEARLY)
        await press()
        await heard(tab)
        expect(await reached(tab)).toBe(0)
        await pass(OVER)
        await press()
        await heard(tab)
        expect(await reached(tab)).toBe(1)
      },
      60_000,
    )
  }

  test.skipIf(!here(type))(
    'falls neither on what lay under a box that has just closed, nor on the ground of a sheet that has just opened',
    async () => {
      const { press, pass, got, run } = await come(true)
      await run((site) => {
        // Part of it was in sight beside the box
        site.draw('view', '<button class="ask">Put away</button>')
        site.draw('over', '<button class="ask" style="width: 120px">Close</button>')
        site.does('Close', () => site.draw('over', ''))
      })
      await press()
      await pass(150)
      await press(203, 325)
      expect(await got()).toEqual(['Close'])
      await pass(OVER)
      await run((site) => site.does('Put away', () => site.draw('over', '<div class="ground"></div>')))
      await press()
      await pass(150)
      await press()
      expect(await got()).toEqual(['Close', 'Put away'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'goes no further where the first led to another view, whose bar has the same button in the same place, and none does that came late or is on its way still',
    async () => {
      const { press, pass, got, run } = await come(true)
      await run((site) => site.does('Forget', () => history.pushState(null, '', '/another')))
      await press()
      await pass(200)
      await press()
      expect(await got()).toEqual(['Forget'])
      // Late: It answered a moment after the press, and the second falls longer after that press than what comes at once is kept from it
      const late = await come(true)
      await late.run((site) => {
        site.draw('view', '<button class="ask">Try again</button>')
        site.does('Try again', () => setTimeout(() => site.draw('over', '<button class="ask">Stop</button>'), 400))
      })
      await late.press()
      await late.pass(400 + NEARLY)
      await late.press()
      expect(await late.got()).toEqual(['Try again'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'never reaches a page that the first has just brought up, whose frame keeps its presses to itself',
    async () => {
      const { tab, press, pass, got, run } = await come()
      await run((site) => {
        site.does('Forget', () => site.draw('view', '<iframe class="ground" src="/page" style="width: 100%; height: 100%; border: 0"></iframe>'))
        addEventListener('message', (e) => e.data === 'pressed' && site.got.push('the page'))
      })
      await press()
      await tab.frameLocator('iframe').locator('button').waitFor()
      await pass(NEARLY)
      await press()
      await heard(tab)
      expect(await got()).toEqual(['Forget'])
      await pass(OVER)
      expect(await tab.locator('.press-cover').count()).toBe(0)
      await press()
      await heard(tab)
      expect(await got()).toEqual(['Forget', 'the page'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'never reaches the page that lay under a call which goes as it is answered in its own frame, and the page is free at once where the whole view goes',
    async () => {
      const { tab, press, pass, got, run } = await come()
      const frame = '<iframe class="ground" src="/page" style="width: 100%; height: 100%; border: 0"></iframe>'
      await run((site) => addEventListener('message', (e) => e.data === 'pressed' && site.got.push('the page')))
      for (const view of [false, true]) {
        await tab.evaluate((frame) => {
          const site = window as unknown as Site & { itsPress: { coverWhereItWas(el: Element | null): void } }
          site.got.length = 0
          site.draw('view', `${frame}<div class="holder"><section class="ask" style="position: absolute">Which week?</section></div>`)
        }, frame)
        await tab.frameLocator('iframe').locator('button').waitFor()
        await pass(200)
        await tab.evaluate((view) => {
          const site = window as unknown as { itsPress: { coverWhereItWas(el: Element | null): void } }
          const call = document.querySelector('.ask')!
          site.itsPress.coverWhereItWas(call)
          ;(view ? call.parentElement! : call).remove()
        }, view)
        await pass(NEARLY)
        await press()
        await heard(tab)
        expect(await got()).toEqual(view ? ['the page'] : [])
        await pass(OVER - NEARLY)
        expect(await tab.locator('.press-cover').count()).toBe(0)
      }
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'is no more a choice in what comes up while the first is still held down, as a menu does under a finger that rests, and a field is ticked by its words however long they are held',
    async () => {
      const { tab, press, pass, got, run } = await come()
      await run((site) => addEventListener('pointerdown', () => setTimeout(() => site.draw('over', '<button class="ask">Pin</button>'), 100), { once: true }))
      await tab.mouse.move(200, 322)
      await tab.mouse.down()
      await pass(300)
      await tab.mouse.up()
      // With a mouse the click is on what holds both. A finger's is on what lies there as it lifts, as the browsers say it differently
      await tab.evaluate(() =>
        document
          .querySelector('#over .ask')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: 200, clientY: 322 })),
      )
      expect(await got()).toEqual([])
      await pass(OVER)
      await press()
      expect(await got()).toEqual(['Pin'])
      await run((site) => {
        site.draw('over', '')
        site.draw('view', '<label class="ask" for="far">Open to agents</label><input type="checkbox" id="far" style="left: 10px; top: 10px" />')
      })
      await pass(OVER)
      await tab.mouse.down()
      await pass(700)
      await tab.mouse.up()
      expect(await tab.locator('#far').isChecked()).toBe(true)
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'is taken at once where it holds nobody up: on what was there all along, further off, or with the keys',
    async () => {
      const { tab, press, got, run } = await come()
      // The same button, as fast as it is pressed, and the one beside it
      await run((site) => site.draw('view', '<button class="ask">Next</button><button class="beside">Later</button>'))
      for (let n = 0; n < 4; n++) await press()
      await press(298, 322)
      await press(308, 322)
      // Beside a button by a hair, and then on it
      await press(334, 296)
      await press(334, 306)
      expect(await got()).toEqual(['Next', 'Next', 'Next', 'Next', 'Next', 'Later', 'Later'])
      // A row of a menu that the pointer goes to, a key on what has just come under the pointer, and a script, as what reads the screen aloud presses with
      await run((site) => {
        site.got.length = 0
        site.does('Next', () => {
          site.draw('over', '<button class="ask">Delete</button><button class="far">Rename</button>')
          document.querySelector<HTMLElement>('#over .ask')!.focus()
        })
      })
      await press()
      await press(200, 222)
      await press()
      await tab.keyboard.press('Enter')
      await run(() => document.querySelector<HTMLElement>('#over .far')!.click())
      expect(await got()).toEqual(['Next', 'Rename', 'Delete', 'Delete', 'Rename'])
    },
    60_000,
  )
})
