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
  /* Cards of Pages, the first where the button is, with the shield over them while they settle (grid.css) */
  .grid { left: 100px; top: 300px; width: 200px; height: 44px; isolation: isolate }
  .page-card { position: absolute; inset: 0; width: 100% }
  .page-card + .page-card { left: 220px }
  .grid-shield { display: none }
  .grid[data-moved] > .grid-shield { display: block; position: absolute; inset: 0; z-index: 4 }
  /* A notification, with the shield over it while it settles */
  .toast { left: 100px; top: 300px; width: 200px; height: 44px; isolation: isolate }
  .toast > * { position: absolute; inset: 0; width: 100% }
  .note-shield { z-index: 2 }
</style></head><body><div id="view"></div><div id="over"></div><script src="/press.js"></script><script>
  window.got = []
  // When each press was heard, noted before the guard hears it and by the same clock, and when something was drawn last
  window.made = []
  window.came = 0
  window.reached = 0
  window.begun = 0
  addEventListener('message', (e) => {
    if (e.data === 'pressed') reached++
    if (e.data === 'begun') begun++
  })
  // By this clock a press is heard just as it is made. Where the test says so, it was made that long before
  window.madeAgo = 0
  addEventListener('pointerdown', (e) => {
    made.push(performance.now())
    if (madeAgo) Object.defineProperty(e, 'timeStamp', { value: performance.now() - madeAgo })
  }, true)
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
/** The same, which says as well when it hears a press begin. */
const HEARS = PAGE.replace('onclick=', `onpointerdown="parent.postMessage('begun', '*')" onclick=`)

interface Site {
  got: string[]
  made: number[]
  came: number
  /** How many presses reached a page in a frame, and how many it heard begin. */
  reached: number
  begun: number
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
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.url === '/page' ? PAGE : req.url === '/hears' ? HEARS : SITE)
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
  async function player(finger = false, drawn = PLAYER) {
    const site = await come(finger)
    await site.tab.evaluate((html) => (window as unknown as Site).draw('view', html), drawn)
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

  const TOAST = '<div class="toast"><button>Reply</button><i class="note-shield"></i></div>'
  const draw = (tab: Page, where: 'view' | 'over', html: string) =>
    tab.evaluate(([where, html]) => (window as unknown as Site).draw(where, html), [where, html] as const)
  /** Has the press of a button draw this in the place of what lies over the view. */
  const brings = (tab: Page, words: string, html: string) =>
    tab.evaluate(([words, html]) => (window as unknown as Site).does(words, () => (window as unknown as Site).draw('over', html)), [words, html] as const)

  test.skipIf(!here(type))(
    'does not answer a question that comes up over cards that are settling, whose shield took the first, nor open a card that the first has moved there',
    async () => {
      const cards = (moved: string, names: string[]) =>
        `<div class="grid"${moved}>${names.map((n) => `<button class="page-card">${n}</button>`).join('')}<i class="grid-shield"></i></div>`
      const asked = await come()
      await draw(asked.tab, 'view', cards(' data-moved', ['Plan', 'Notes']))
      await asked.press()
      await draw(asked.tab, 'over', QUESTION)
      await asked.pass(NEARLY)
      await asked.press()
      expect(await asked.got()).toEqual([])
      await asked.pass(OVER)
      await asked.press()
      expect(await asked.got()).toEqual(['Yes, forget it'])
      // The first puts another card in the place, with the cards settling or not
      for (const settling of [' data-moved', '']) {
        const { tab, press, pass, got } = await come()
        await draw(tab, 'view', cards('', ['Plan', 'Notes']))
        await tab.evaluate(
          (after) => (window as unknown as Site).does('Plan', () => (window as unknown as Site).draw('view', after)),
          cards(settling, ['Notes']),
        )
        await press()
        // Settled before the rule of two presses is over: it is as new there as it was
        await tab.evaluate(() => document.querySelector('.grid')!.removeAttribute('data-moved'))
        await pass(NEARLY)
        await press()
        expect(await got()).toEqual(['Plan'])
        await pass(OVER)
        await press()
        expect(await got()).toEqual(['Plan', 'Notes'])
      }
    },
    60_000,
  )

  // A notification settles, and is pressed as it does, and then goes by itself: what lay under it has
  // been seen no more than what the first press brought up, however long after the first it is pressed
  for (const what of ['under a notification that goes', 'after a press that brought the notification up', 'over the notification'] as const)
    test.skipIf(!here(type))(
      `does not answer a question that is there all at once ${what}, where the second press fell on the shield and this is the third`,
      async () => {
        const { tab, press, pass, got } = await come()
        const over = what === 'over the notification'
        const before = what.startsWith('after') ? ['Forget'] : []
        if (before.length) {
          await brings(tab, 'Forget', TOAST)
          await press()
          await tab.evaluate((html) => void document.getElementById('view')!.insertAdjacentHTML('beforeend', html), QUESTION)
        } else {
          await draw(tab, 'view', over ? TOAST : QUESTION)
          await draw(tab, 'over', over ? '' : TOAST)
          await press()
        }
        await pass(400)
        await press()
        // Longer after the first than what that brings up is kept from the next
        await pass(300)
        await draw(tab, 'over', over ? QUESTION : '')
        await pass(NEARLY)
        await press()
        expect(await got()).toEqual(before)
        await pass(OVER)
        await press()
        expect(await got()).toEqual([...before, 'Yes, forget it'])
      },
      60_000,
    )

  test.skipIf(!here(type))(
    'reaches the page of a call that came up by itself after the first as soon as it has settled, however often its shield was pressed meanwhile',
    async () => {
      const { tab, press, pass, got } = await come()
      await tab.evaluate(
        (player) => (window as unknown as Site).does('Forget', () => setTimeout(() => (window as unknown as Site).draw('over', player), 100)),
        PLAYER,
      )
      await press()
      await pass(100)
      await tab.frameLocator('iframe').locator('button').waitFor()
      for (let n = 0; n < 6; n++) {
        await press()
        await pass(100)
      }
      await lower(tab)
      await press()
      await heard(tab)
      expect(await got()).toEqual(['Forget'])
      expect(await reached(tab)).toBe(1)
    },
    60_000,
  )

  for (const first of ['a button', 'a shield'] as const)
    test.skipIf(!here(type))(
      `does not answer a question that has come up where ${first} was pressed, though a shield further off took a press in between`,
      async () => {
        const { tab, press, pass, got } = await come()
        await draw(
          tab,
          'view',
          `${first === 'a shield' ? TOAST : '<button class="ask">Forget</button>'}${TOAST.replace('class="toast"', 'class="toast" style="top: 200px"')}`,
        )
        await press()
        await pass(200)
        await press(200, 222)
        await pass(200)
        await draw(tab, 'over', QUESTION)
        await pass(NEARLY)
        await press()
        const before = first === 'a shield' ? [] : ['Forget']
        expect(await got()).toEqual(before)
        await pass(OVER)
        await press()
        expect(await got()).toEqual([...before, 'Yes, forget it'])
      },
      60_000,
    )

  test.skipIf(!here(type))(
    'is no less the second for another finger that comes down before it is over',
    async () => {
      const { tab, press, pass, got } = await come()
      await asks(tab)
      await press()
      await pass(100)
      // The browser's own words for two fingers, which Playwright has no way to put down
      await tab.evaluate(() => {
        const on = document.querySelector('#over .ask')!
        const say = (kind: string, isPrimary: boolean) =>
          on.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, isPrimary, pointerType: 'touch', clientX: 200, clientY: 322, detail: 1 }))
        say('pointerdown', true)
        say('pointerdown', false)
        say('pointerup', false)
        say('pointerup', true)
        say('click', true)
      })
      expect(await got()).toEqual(['Forget'])
    },
    60_000,
  )

  // Three presses one after the other, each meant: the third is on what the person has just had there
  const MEANT: Record<string, { view: string; brings: [string, string][]; got: string[] }> = {
    'a question asked again once it was put away': {
      view: '<button class="ask">Delete</button>',
      brings: [
        ['Delete', '<div class="ground"></div><button class="far">Cancel</button>'],
        ['Cancel', ''],
      ],
      got: ['Delete', 'Cancel', 'Delete'],
    },
    'a menu that lay over what opened it, opened again once a row of it was chosen': {
      view: '<button class="ask">Sort</button>',
      brings: [
        ['Sort', '<div class="ground"></div><div class="ask">By name</div><button class="far">Newest</button>'],
        ['Newest', ''],
      ],
      got: ['Sort', 'Newest', 'Sort'],
    },
    'the row of a menu that was in sight as something else was pressed': {
      view: '<button class="ask">Options</button>',
      brings: [
        ['Options', '<button class="ask">Rename</button><button class="far">More</button>'],
        ['More', '<button class="ask">Rename</button><button class="far">Less</button>'],
      ],
      got: ['Options', 'More', 'Rename'],
    },
  }
  for (const [what, { view, brings: all, got: expected }] of Object.entries(MEANT))
    test.skipIf(!here(type))(
      `lets a third press through at once that is meant for ${what}`,
      async () => {
        for (const apart of [0, 150, 290]) {
          const { tab, press, pass, got } = await come()
          await draw(tab, 'view', view)
          for (const [words, html] of all) await brings(tab, words, html)
          await press()
          await pass(apart)
          await press(200, 222)
          await pass(apart)
          await press()
          expect(await got(), `${apart} ms apart`).toEqual(expected)
        }
      },
      60_000,
    )

  test.skipIf(!here(type))(
    'does not answer a question that was uncovered just after a mouse was let go of over the page of a call, whose shield it had been held on for long',
    async () => {
      const { tab, press, pass, got } = await come()
      await draw(tab, 'view', QUESTION)
      await draw(tab, 'over', PLAYER)
      await tab.frameLocator('iframe').locator('button').waitFor()
      await tab.mouse.move(200, 322)
      await tab.mouse.down()
      await pass(150)
      await lower(tab)
      await pass(CALL_STILL_MS)
      await tab.mouse.up()
      await draw(tab, 'over', '')
      await pass(NEARLY)
      await press()
      await heard(tab)
      expect(await got()).toEqual([])
      expect(await reached(tab)).toBe(0)
      await pass(OVER)
      await press()
      expect(await got()).toEqual(['Yes, forget it'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'leaves no cover over the page of a call where a mouse that was held on its shield is let go of outside the window',
    async () => {
      const { tab, press, pass } = await player()
      await tab.mouse.move(200, 322)
      await tab.mouse.down()
      await lower(tab)
      expect(await tab.locator('.press-cover').count()).toBe(1)
      // It comes back with no button down, which is all the site hears of it
      await tab.evaluate(() =>
        document.body.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, isPrimary: true, pointerType: 'mouse', buttons: 0, clientX: 20, clientY: 20 }),
        ),
      )
      await pass(20)
      expect(await tab.locator('.press-cover').count()).toBe(0)
      await tab.mouse.up()
      await press()
      await heard(tab)
      expect(await reached(tab)).toBe(1)
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'does not reach a player with the tap that its shield took, where the shield goes in the very moment in which the finger lifts, and the next tap does',
    async () => {
      const { tab, press } = await player(true)
      await tab.evaluate(() =>
        addEventListener('pointerup', () => document.querySelector('.embed-shield')!.setAttribute('hidden', ''), { once: true, capture: true }),
      )
      await press()
      // What the browser makes of a tap comes a little later, by its own clock
      await tab.waitForTimeout(200)
      await heard(tab)
      expect(await reached(tab)).toBe(0)
      expect(await tab.locator('.press-cover').count()).toBe(0)
      await press()
      await tab.waitForTimeout(100)
      await heard(tab)
      expect(await reached(tab)).toBe(1)
    },
    60_000,
  )

  // A finger that is held down, which only Chromium can be told of
  const fingers = async (tab: Page) => {
    const cdp = await tab.context().newCDPSession(tab)
    return async (type: 'touchStart' | 'touchEnd' | 'touchCancel') => {
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x: 200, y: 322 }] : [] })
      // What the browser makes of it comes a little later, by its own clock
      if (type !== 'touchStart') await tab.waitForTimeout(150)
    }
  }
  const held = !here(type) || type !== chromium

  for (const often of ['once', 'twice'] as const)
    test.skipIf(held)(
      `is not made by a finger that came down on a shield and lifts once it has gone, having touched ${often}`,
      async () => {
        const { tab, press, pass, got } = await come(true)
        const touch = await fingers(tab)
        await draw(tab, 'view', TOAST)
        if (often === 'twice') await press()
        await touch('touchStart')
        await pass(200)
        await tab.evaluate(() => document.querySelector('.note-shield')!.remove())
        await pass(100)
        await touch('touchEnd')
        expect(await got()).toEqual([])
        // Lifted, it is over, and the next is a press as any
        await press()
        expect(await got()).toEqual(['Reply'])
      },
      60_000,
    )

  test.skipIf(held)(
    'does not answer a question that was uncovered while a finger rested on a shield for longer than a moment, where that touches again at once',
    async () => {
      const { tab, press, pass, got } = await come(true)
      const touch = await fingers(tab)
      await draw(tab, 'view', QUESTION)
      await draw(tab, 'over', TOAST)
      await touch('touchStart')
      await pass(700)
      await draw(tab, 'over', '')
      await pass(50)
      await touch('touchEnd')
      await pass(NEARLY)
      await press()
      expect(await got()).toEqual([])
      await pass(OVER)
      await press()
      expect(await got()).toEqual(['Yes, forget it'])
    },
    60_000,
  )

  for (const ms of [250, 500, 900, 5000])
    test.skipIf(held)(
      `does not reach a page in a frame as a finger lifts that came down on its shield ${ms} ms before, and the next does`,
      async () => {
        const { tab, press, pass } = await player(true)
        const touch = await fingers(tab)
        await touch('touchStart')
        await pass(ms - 100)
        await lower(tab)
        await pass(100)
        await touch('touchEnd')
        await heard(tab)
        expect(await reached(tab)).toBe(0)
        // And it is over with that: no click of it is to come, which anything would have to wait for
        expect(await tab.locator('.press-cover').count()).toBe(0)
        await press()
        await heard(tab)
        expect(await reached(tab)).toBe(1)
      },
      60_000,
    )

  for (const [end, name] of [
    ['touchEnd', 'was tapped'],
    ['touchCancel', 'was touched, which became a scroll'],
  ] as const)
    test.skipIf(held)(
      `leaves no cover over a page in a frame whose shield ${name} just before it went: the page hears the whole of the next press`,
      async () => {
        const { tab, press, pass } = await player(true, PLAYER.replace('/page', '/hears'))
        const touch = await fingers(tab)
        await touch('touchStart')
        await pass(40)
        await touch(end)
        await pass(60)
        await lower(tab)
        // Within the while in which a click of the first might yet come
        await pass(60)
        expect(await tab.locator('.press-cover').count()).toBe(0)
        await press()
        await heard(tab)
        expect(await tab.evaluate(() => [(window as unknown as Site).begun, (window as unknown as Site).reached])).toEqual([1, 1])
      },
      60_000,
    )

  test.skipIf(!here(type))(
    'does not answer a question where the second was made in time and is heard too late, as by a computer that is busy',
    async () => {
      for (const ago of [95, 40]) {
        const { tab, press, pass, got } = await come()
        await asks(tab)
        await press()
        await pass(CALL_STILL_MS + 50)
        await tab.evaluate((ago) => void Object.assign(window, { madeAgo: ago }), ago)
        await press()
        // Made 45 ms before the moment was over, or 10 ms after it
        expect(await got(), `${ago} ms ago`).toEqual(ago > 50 ? ['Forget'] : ['Forget', 'Yes, forget it'])
      }
      // A browser whose clock is wrong has nobody held up for it
      const { tab, press, pass, got } = await come()
      await asks(tab)
      await press()
      await pass(CALL_STILL_MS + 50)
      await tab.evaluate(() => void Object.assign(window, { madeAgo: 60_000 }))
      await press()
      expect(await got()).toEqual(['Forget', 'Yes, forget it'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'counts only the time in which the site was drawn, for a question that has come up and for the cover where a call was',
    async () => {
      const { tab, press, pass, got } = await come()
      await asks(tab)
      await press()
      // The clock jumps, and a frame is drawn at the most: a computer that stands still, or a tab that nobody sees
      await tab.clock.fastForward(5000)
      await press()
      expect(await got()).toEqual(['Forget'])
      await pass(CALL_STILL_MS + 1)
      await press()
      expect(await got()).toEqual(['Forget', 'Yes, forget it'])

      const call = await come()
      await draw(call.tab, 'view', '<div class="holder"><section class="ask" style="position: absolute">Which week?</section></div>')
      await call.tab.evaluate(() => {
        const site = window as unknown as { itsPress: { coverWhereItWas(el: Element | null): void } }
        const it = document.querySelector('.ask')!
        site.itsPress.coverWhereItWas(it)
        it.remove()
      })
      const covers = () => call.tab.locator('.press-cover').count()
      expect(await covers()).toBe(1)
      await call.tab.clock.fastForward(5000)
      expect(await covers()).toBe(1)
      await call.pass(400)
      expect(await covers()).toBe(1)
      await call.pass(200)
      expect(await covers()).toBe(0)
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
