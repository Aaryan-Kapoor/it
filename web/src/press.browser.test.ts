// @vitest-environment node
// What becomes of the second of two presses, in Chromium and in Firefox themselves: what lies under a
// pointer, in which order a press is told and what a frame keeps to itself are the browser's own,
// which no stand-in for one does. The site's module is loaded here as it is written, in a document
// that stands in for the site.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { type Browser, type BrowserContext, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'

/** For how long what comes up under a press takes none, as `CALL_STILL_MS` in call.tsx says, which cannot be imported where there is no window. */
const CALL_STILL_MS = 600

/**
 * How long to wait before a press that is to follow within a moment: half as long with each try that
 * came too late, of the ten there are, since on some computers the press itself takes long.
 */
const soon = (ms: number, tries: number): number => Math.round(ms / 2 ** (10 - tries))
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
  // When each press was made, noted before the guard hears it, and when something was drawn last
  window.made = []
  window.heard = []
  window.came = 0
  window.reached = 0
  window.downs = 0
  addEventListener('message', (e) => {
    if (e.data === 'down') downs++
    if (e.data !== 'pressed') return
    reached++
    // One that a frame took is heard of here alone
    made.push(performance.now())
  })
  addEventListener('pointerdown', (e) => {
    made.push(e.timeStamp)
    heard.push(performance.now())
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
const HEARS = PAGE.replace('onclick=', `onpointerdown="parent.postMessage('down', '*')" onclick=`)

interface Site {
  got: string[]
  made: number[]
  /** When the site heard of each. */
  heard: number[]
  came: number
  /** When a shield was taken down. */
  lowered: number
  /** How many presses reached a page in a frame, and how many it heard begin. */
  reached: number
  downs: number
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
          load: (id) => (id === '\0call' ? `export const CALL_STILL_MS = ${CALL_STILL_MS}` : null),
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
  const rested = (tab: Page) =>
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
  let open: BrowserContext | null = null
  /** The site, with a button to press in it, by a finger or with a mouse. */
  async function come(
    finger = false,
  ): Promise<{ tab: Page; press: (x?: number, y?: number) => Promise<void>; got: () => Promise<string[]>; run: (act: (site: Site) => void) => Promise<void> }> {
    // One at a time: a test that tries again would end up with more windows than Firefox can draw
    await open?.close()
    const context = await browser.newContext({ hasTouch: finger, viewport: { width: 390, height: 600 } })
    open = context
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    await tab.goto(origin)
    const run = (act: (site: Site) => void) => tab.evaluate(`(${act})(window)`) as Promise<void>
    await run((site) => site.draw('view', '<button class="ask">Forget</button>'))
    return {
      tab,
      run,
      press: (x = 200, y = 322) => (finger ? tab.touchscreen.tap(x, y) : tab.mouse.click(x, y)),
      got: () => tab.evaluate(() => (window as unknown as Site).got),
    }
  }

  for (const finger of [false, true])
    test.skipIf(!here(type))(
      `does not answer a question that the first has just brought up under it, ${finger ? 'by a finger' : 'with a mouse'}, and answers it once it has been there for a moment`,
      async () => {
        const pressed = async (apart: number, tries = 10): Promise<void> => {
          const { tab, press, got, run } = await come(finger)
          await run((site) => site.does('Forget', () => site.draw('over', '<div class="ground"></div><button class="ask">Yes, forget it</button>')))
          await press()
          await tab.waitForTimeout(soon(apart, tries))
          await press()
          // On a slow computer the second may come later than it was meant to, when it is a press of its own: tried again then
          const later = await tab.evaluate(() => (window as unknown as Site).made[1]! - (window as unknown as Site).came)
          if (later >= CALL_STILL_MS && tries > 1) return pressed(apart, tries - 1)
          expect(later, 'the computer was too slow to press twice within the moment').toBeLessThan(CALL_STILL_MS)
          expect(await got()).toEqual(['Forget'])
          await rested(tab)
          await press()
          expect(await got()).toEqual(['Forget', 'Yes, forget it'])
        }
        // One after the other, since each would make the rest slower
        for (const apart of [100, 200, 300, 500]) await pressed(apart)
      },
      60_000,
    )

  for (const finger of [false, true])
    test.skipIf(!here(type))(
      `does not answer a question nobody has seen yet, where the computer stands still as it comes and hears the second press only afterwards, ${finger ? 'by a finger' : 'with a mouse'}`,
      async () => {
        const { tab, press, got, run } = await come(finger)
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
        await rested(tab)
        await press()
        expect(await got()).toEqual(['Forget', 'Yes, forget it'])
      },
      60_000,
    )

  // Playwright has a press in Firefox made when it is heard, where a person's is not
  test.skipIf(!here(type) || type === firefox)(
    'does not answer a question where the second was made in time and is heard just too late, as by a computer that is busy',
    async () => {
      // So that it falls just before the moment is over, however long the press itself takes here
      let wait = 480
      for (let tries = 20; ; tries--) {
        const { tab, press, got, run } = await come()
        await run((site) =>
          site.does('Forget', () => {
            site.draw('over', '<div class="ground"></div><button class="ask">Yes, forget it</button>')
            // Busy as the moment ends, for less long than it takes to be said to stand still
            setTimeout(() => {
              const from = performance.now()
              while (performance.now() - from < 95);
            }, 540)
          }),
        )
        await press()
        await tab.waitForTimeout(wait)
        await press()
        const [made, heard] = await tab.evaluate(() => {
          const site = window as unknown as Site
          return [site.made[1]! - site.came, site.heard[1]! - site.came] as const
        })
        // Only one of both kinds at once says anything here
        if ((made >= CALL_STILL_MS - 5 || heard <= CALL_STILL_MS + 5) && tries > 1) {
          wait = Math.max(0, Math.round(wait + 570 - made))
          continue
        }
        expect(made).toBeLessThan(CALL_STILL_MS - 5)
        expect(heard).toBeGreaterThan(CALL_STILL_MS + 5)
        expect(await got()).toEqual(['Forget'])
        return
      }
    },
    60_000,
  )

  const PLAYER = '<div class="player"><iframe src="/page"></iframe><div class="embed-shield"></div></div>'
  const QUESTION = '<div class="ground"></div><button class="ask">Yes, forget it</button>'
  /** The site with a player of a page's in it, its shield up. `reached` says how many presses came to the player, and `lower` takes the shield down. */
  async function player(finger = false, drawn = PLAYER) {
    const site = await come(finger)
    await site.tab.evaluate((html) => (window as unknown as Site).draw('view', html), drawn)
    await site.tab.frameLocator('iframe').locator('button').waitFor()
    return site
  }
  const reached = (tab: Page) => tab.evaluate(() => (window as unknown as Site).reached)
  const lower = (tab: Page) => tab.evaluate(() => document.querySelector('.embed-shield')!.setAttribute('hidden', ''))
  /** Waits until a button that says this is there, and then for so long: in the page, which knows it at once. */
  const onceThere = (tab: Page, words: string, ms: number) =>
    tab.evaluate(
      ([words, ms]) =>
        new Promise<void>((go) => {
          const look = () => ([...document.querySelectorAll('button')].some((b) => b.textContent === words) ? setTimeout(go, ms) : requestAnimationFrame(look))
          look()
        }),
      [words, ms] as const,
    )
  /** How long after something was drawn last the last press was made. */
  const later = (tab: Page) => tab.evaluate(() => (window as unknown as Site).made.at(-1)! - (window as unknown as Site).came)

  for (const finger of [false, true])
    test.skipIf(!here(type))(
      `reaches a player whose shield took the first as soon as the shield is down, ${finger ? 'by a finger' : 'with a mouse'}, since nothing has come up there`,
      async () => {
        const pressed = async (tries = 10): Promise<void> => {
          const { tab, press } = await player(finger)
          await press()
          await lower(tab)
          await tab.evaluate(() => {
            const site = window as unknown as Site
            site.came = performance.now()
          })
          await tab.waitForTimeout(60)
          await press()
          await tab.waitForTimeout(100)
          // As above: one that comes later than the moment says nothing here, since it reaches the player anyway
          if ((await later(tab)) >= CALL_STILL_MS && tries > 1) return pressed(tries - 1)
          expect(await later(tab)).toBeLessThan(CALL_STILL_MS)
          expect(await reached(tab)).toBe(1)
        }
        await pressed()
      },
      60_000,
    )

  test.skipIf(!here(type))(
    'does not answer a question that comes up over a player whose shield took the first, and answers it once it has been there for a moment',
    async () => {
      const pressed = async (tries = 10): Promise<void> => {
        const { tab, press, got } = await player()
        await press()
        await tab.evaluate((html) => (window as unknown as Site).draw('over', html), QUESTION)
        await tab.waitForTimeout(soon(100, tries))
        await press()
        // As above: on a slow computer it may come too late to be the second of two
        if ((await later(tab)) >= CALL_STILL_MS && tries > 1) return pressed(tries - 1)
        expect(await got()).toEqual([])
        await rested(tab)
        await press()
        expect(await got()).toEqual(['Yes, forget it'])
        expect(await reached(tab)).toBe(0)
      }
      await pressed()
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'does not answer a question that comes a while after what lay over a frame has gone, and answers it once it has been there for a moment',
    async () => {
      const pressed = async (what: 'a player' | 'a page', tries = 10): Promise<void> => {
        const { tab, press, got } = await player()
        if (what === 'a page') await lower(tab)
        await tab.evaluate((question) => {
          const site = window as unknown as Site
          site.draw('over', '<button class="ask">Delete</button>')
          site.does('Delete', () => {
            site.draw('over', '')
            setTimeout(() => site.draw('over', question), 400)
          })
        }, QUESTION)
        await rested(tab)
        await press()
        // Longer after the first than a moment, and not as long after the question came
        await onceThere(tab, 'Yes, forget it', 230)
        await press()
        await tab.waitForTimeout(100)
        if ((await later(tab)) >= CALL_STILL_MS && tries > 1) return pressed(what, tries - 1)
        expect(await got(), what).toEqual(['Delete'])
        await rested(tab)
        await press()
        expect(await got(), what).toEqual(['Delete', 'Yes, forget it'])
      }
      await pressed('a player')
      await pressed('a page')
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'does not answer a question that comes up over cards that are settling, whose ground took the first, nor open a card that the first has moved there',
    async () => {
      const cards = (moved: string, names: string[]) =>
        `<div class="grid"${moved}>${names.map((n) => `<button class="page-card">${n}</button>`).join('')}<i class="grid-shield"></i></div>`
      const question = async (tries = 10): Promise<void> => {
        const { tab, press, got } = await come()
        await tab.evaluate((html) => (window as unknown as Site).draw('view', html), cards(' data-moved', ['Plan', 'Notes']))
        await press()
        await tab.evaluate((html) => (window as unknown as Site).draw('over', html), QUESTION)
        await tab.waitForTimeout(soon(100, tries))
        await press()
        if ((await later(tab)) >= CALL_STILL_MS && tries > 1) return question(tries - 1)
        expect(await got()).toEqual([])
        await rested(tab)
        await press()
        expect(await got()).toEqual(['Yes, forget it'])
      }
      // The first opens nothing here and puts another card in the place, with the cards settling or not
      const moved = async (settling: string, tries = 10): Promise<void> => {
        const { tab, press, got } = await come()
        await tab.evaluate(
          ([before, after]) => {
            const site = window as unknown as Site
            site.draw('view', before)
            site.does('Plan', () => site.draw('view', after))
          },
          [cards('', ['Plan', 'Notes']), cards(settling, ['Notes'])] as const,
        )
        await press()
        // Settled before the rule of two presses is over: it is as new there as it was
        await tab.evaluate(() => document.querySelector('.grid')!.removeAttribute('data-moved'))
        await tab.waitForTimeout(soon(100, tries))
        await press()
        if ((await later(tab)) >= CALL_STILL_MS && tries > 1) return moved(settling, tries - 1)
        expect(await got()).toEqual(['Plan'])
        await rested(tab)
        await press()
        expect(await got()).toEqual(['Plan', 'Notes'])
      }
      await question()
      await moved(' data-moved')
      await moved('')
    },
    60_000,
  )

  // A notification settles, and is pressed as it does, and then goes by itself: what lay under it has
  // been seen no more than what the first press brought up, however long after the first it is pressed
  for (const what of ['under a notification that goes', 'after a press that brought the notification up', 'over the notification'] as const)
    test.skipIf(!here(type))(
      `does not answer a question that is there all at once ${what}, where the second press fell on the shield and this is the third`,
      async () => {
        for (let tries = 10; ; tries--) {
          const { tab, press, got } = await come()
          await tab.evaluate(
            ([what, question]) => {
              const site = window as unknown as Site
              const toast = '<div class="toast"><button>Reply</button><i class="note-shield"></i></div>'
              const over = what === 'over the notification'
              const settles = () => {
                site.draw('view', over ? toast : question)
                site.draw('over', over ? '' : toast)
              }
              if (what.startsWith('after')) site.does('Forget', settles)
              else settles()
              // From the first press on: later than what the first brings up is kept from the next
              const begun = () => {
                removeEventListener('pointerup', begun, true)
                setTimeout(() => site.draw('over', over ? question : ''), 680)
              }
              addEventListener('pointerup', begun, true)
            },
            [what, QUESTION] as const,
          )
          await press()
          await tab.waitForTimeout(soon(400, tries))
          await press()
          await tab.evaluate(
            () =>
              new Promise<void>((go) => {
                const look = () => (document.elementFromPoint(200, 322)?.textContent === 'Yes, forget it' ? setTimeout(go, 20) : requestAnimationFrame(look))
                look()
              }),
          )
          await press()
          const [second, third, came] = await tab.evaluate(() => {
            const site = window as unknown as Site
            return [site.made[1]! - site.made[0]!, site.made[2]! - site.made[1]!, site.made[2]! - site.came] as const
          })
          // Each has to follow the one before within a moment, the third well after the first
          if ((second >= CALL_STILL_MS - 50 || third >= CALL_STILL_MS || came >= CALL_STILL_MS) && tries > 1) continue
          expect([second < CALL_STILL_MS - 50, third < CALL_STILL_MS, came < CALL_STILL_MS]).toEqual([true, true, true])
          const before = what.startsWith('after') ? ['Forget'] : []
          expect(await got()).toEqual(before)
          await rested(tab)
          await press()
          expect(await got()).toEqual([...before, 'Yes, forget it'])
          return
        }
      },
      60_000,
    )

  test.skipIf(!here(type))(
    'reaches the page of a call that came up by itself after the first and has settled, however often its shield was pressed meanwhile',
    async () => {
      for (let tries = 10; ; tries--) {
        const { tab, press, got } = await come()
        await tab.evaluate((player) => {
          const site = window as unknown as Site
          site.does('Forget', () =>
            setTimeout(() => {
              site.draw('over', player)
              setTimeout(() => {
                document.querySelector('.embed-shield')!.setAttribute('hidden', '')
                site.lowered = performance.now()
              }, 640)
            }, 100),
          )
        }, PLAYER)
        await press()
        await tab.frameLocator('iframe').locator('button').waitFor()
        while (await tab.evaluate(() => !document.querySelector('.embed-shield')!.hasAttribute('hidden'))) {
          await press()
          await tab.waitForTimeout(soon(150, tries))
        }
        await press()
        await tab.waitForTimeout(150)
        // The last press on the shield is to be less than a moment before the first that comes after it
        const [on, off, apart] = await tab.evaluate(() => {
          const { made, lowered } = window as unknown as Site
          const on = made.slice(1).filter((at) => at < lowered)
          const off = made.filter((at) => at >= lowered)
          return [on.length, off.length, off[0]! - on.at(-1)!] as const
        })
        if ((on < 2 || !(apart < CALL_STILL_MS)) && tries > 1) continue
        expect(on).toBeGreaterThan(1)
        expect(apart).toBeLessThan(CALL_STILL_MS)
        expect(await got()).toEqual(['Forget'])
        // Every one that came after it, as on a computer where one is on its way as the shield goes
        expect(off).toBeGreaterThan(0)
        expect(await reached(tab)).toBe(off)
        return
      }
    },
    60_000,
  )

  for (const first of ['a button', 'a shield'] as const)
    test.skipIf(!here(type))(
      `does not answer a question that has come up where ${first} was pressed, though a shield further off took a press in between`,
      async () => {
        for (let tries = 10; ; tries--) {
          const { tab, press, got } = await come()
          await tab.evaluate((what) => {
            const site = window as unknown as Site
            const toast = '<div class="toast"><button>Reply</button><i class="note-shield"></i></div>'
            site.draw(
              'view',
              `${what === 'a shield' ? toast : '<button class="ask">Forget</button>'}${toast.replace('class="toast"', 'class="toast" style="top: 200px"')}`,
            )
          }, first)
          await press()
          await press(200, 222)
          await tab.evaluate((html) => (window as unknown as Site).draw('over', html), QUESTION)
          await tab.waitForTimeout(soon(100, tries))
          await press()
          const since = await tab.evaluate(() => {
            const { made } = window as unknown as Site
            return made[2]! - made[0]!
          })
          if (((await later(tab)) >= CALL_STILL_MS || since >= CALL_STILL_MS) && tries > 1) continue
          expect(since).toBeLessThan(CALL_STILL_MS)
          const before = first === 'a shield' ? [] : ['Forget']
          expect(await got()).toEqual(before)
          await rested(tab)
          await press()
          expect(await got()).toEqual([...before, 'Yes, forget it'])
          return
        }
      },
      60_000,
    )

  test.skipIf(!here(type))(
    'is no less the second for another finger that comes down before it is over',
    async () => {
      const { tab, press, got, run } = await come()
      await run((site) => site.does('Forget', () => site.draw('over', '<div class="ground"></div><button class="ask">Yes, forget it</button>')))
      await press()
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

  // Only Chromium can be told to hold a finger down
  test.skipIf(!here(type) || type !== chromium)(
    'does not answer a question that was uncovered while a finger rested on a shield for longer than a moment, where that touches again at once',
    async () => {
      for (let tries = 10; ; tries--) {
        const { tab, press, got } = await come(true)
        const cdp = await tab.context().newCDPSession(tab)
        await tab.evaluate((question) => {
          const site = window as unknown as Site
          site.draw('view', question)
          site.draw('over', '<div class="toast"><button>Reply</button><i class="note-shield"></i></div>')
          addEventListener('pointerdown', () => setTimeout(() => site.draw('over', ''), 700), { once: true, capture: true })
        }, QUESTION)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 322 }] })
        await tab.waitForTimeout(750)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await tab.waitForTimeout(soon(60, tries))
        await press()
        if ((await later(tab)) >= CALL_STILL_MS - 100 && tries > 1) continue
        expect(await got()).toEqual([])
        await rested(tab)
        await press()
        expect(await got()).toEqual(['Yes, forget it'])
        return
      }
    },
    60_000,
  )

  for (const often of ['once', 'twice'] as const)
    test.skipIf(!here(type) || type !== chromium)(
      `is not made by a finger that came down on a shield and lifts once it has gone, having touched ${often}`,
      async () => {
        const { tab, press, got } = await come(true)
        const cdp = await tab.context().newCDPSession(tab)
        const touch = (kind: 'touchStart' | 'touchEnd') =>
          cdp.send('Input.dispatchTouchEvent', { type: kind, touchPoints: kind === 'touchStart' ? [{ x: 200, y: 322 }] : [] })
        await tab.evaluate(() => (window as unknown as Site).draw('view', '<div class="toast"><button>Reply</button><i class="note-shield"></i></div>'))
        if (often === 'twice') await press()
        await touch('touchStart')
        await tab.waitForTimeout(200)
        await tab.evaluate(() => document.querySelector('.note-shield')!.remove())
        await tab.waitForTimeout(100)
        await touch('touchEnd')
        await tab.waitForTimeout(300)
        expect(await got()).toEqual([])
        // Lifted, it is over, and the next is a press as any
        await press()
        expect(await got()).toEqual(['Reply'])
      },
      60_000,
    )

  for (const shield of ['up', 'down'] as const) {
    test.skipIf(!here(type))(
      `does not reach a player that a question lay over which the first answered, with its shield ${shield}`,
      async () => {
        const pressed = async (tries = 10): Promise<void> => {
          const { tab, press, got, run } = await player()
          if (shield === 'down') await lower(tab)
          await tab.evaluate((html) => (window as unknown as Site).draw('over', html), QUESTION)
          await run((site) => site.does('Yes, forget it', () => site.draw('over', '')))
          await press()
          // The shield goes meanwhile, as it does by itself: the player is as new under the pointer as it was
          if (shield === 'up') await lower(tab)
          await tab.waitForTimeout(soon(100, tries))
          await press()
          await tab.waitForTimeout(100)
          if ((await later(tab)) >= CALL_STILL_MS && tries > 1) return pressed(tries - 1)
          expect(await got()).toEqual(['Yes, forget it'])
          expect(await reached(tab)).toBe(0)
          await rested(tab)
          await press()
          await expect.poll(() => reached(tab)).toBe(1)
        }
        await pressed()
      },
      60_000,
    )

    test.skipIf(!here(type))(
      `does not reach a player that the first has just brought up, ${shield === 'up' ? 'and whose shield goes before the second' : 'with its shield down'}`,
      async () => {
        const pressed = async (tries = 10): Promise<void> => {
          const { tab, press } = await come()
          await tab.evaluate(
            (html) => (window as unknown as Site).does('Forget', () => (window as unknown as Site).draw('over', html)),
            shield === 'up' ? PLAYER : PLAYER.replace('embed-shield"', 'embed-shield" hidden'),
          )
          await press()
          await tab.frameLocator('iframe').locator('button').waitFor()
          // While it is up it takes the second itself, whatever the site does
          await lower(tab)
          await press()
          await tab.waitForTimeout(100)
          if ((await later(tab)) >= CALL_STILL_MS && tries > 1) return pressed(tries - 1)
          expect(await reached(tab)).toBe(0)
          await rested(tab)
          await press()
          await expect.poll(() => reached(tab)).toBe(1)
        }
        await pressed()
      },
      60_000,
    )
  }

  test.skipIf(!here(type))(
    'falls neither on what lay under a box that has just closed, nor on the ground of a sheet that has just opened',
    async () => {
      const { tab, press, got, run } = await come(true)
      await run((site) => {
        // Part of it was in sight beside the box
        site.draw('view', '<button class="ask">Put away</button>')
        site.draw('over', '<button class="ask" style="width: 120px">Close</button>')
        site.does('Close', () => site.draw('over', ''))
      })
      await press()
      await tab.waitForTimeout(150)
      await press(203, 325)
      expect(await got()).toEqual(['Close'])
      await rested(tab)
      await run((site) => site.does('Put away', () => site.draw('over', '<div class="ground"></div>')))
      await press()
      await tab.waitForTimeout(150)
      await press()
      expect(await got()).toEqual(['Close', 'Put away'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'goes no further where the first led to another view, whose bar has the same button in the same place, and none does that came late or is on its way still',
    async () => {
      const { tab, press, got, run } = await come(true)
      await run((site) => site.does('Forget', () => history.pushState(null, '', '/another')))
      await press()
      await tab.waitForTimeout(200)
      await press()
      expect(await got()).toEqual(['Forget'])
      // Late: It answered a moment after the press, and the second falls longer after that press than what comes at once is kept from it
      const late = async (tries = 10): Promise<void> => {
        const { tab, press, got, run } = await come(true)
        await run((site) => {
          site.draw('view', '<button class="ask">Try again</button>')
          site.does('Try again', () => setTimeout(() => site.draw('over', '<button class="ask">Stop</button>'), 400))
        })
        await press()
        await onceThere(tab, 'Stop', 230)
        await press()
        if ((await later(tab)) >= CALL_STILL_MS && tries > 1) return late(tries - 1)
        expect(await got()).toEqual(['Try again'])
      }
      await late()
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'never reaches a page that the first has just brought up, whose frame keeps its presses to itself',
    async () => {
      const { tab, press, got, run } = await come()
      await run((site) => {
        site.does('Forget', () => site.draw('view', '<iframe class="ground" src="/page" style="width: 100%; height: 100%; border: 0"></iframe>'))
        addEventListener('message', () => site.got.push('the page'))
      })
      await press()
      await tab.frameLocator('iframe').locator('button').waitFor()
      await press()
      await tab.waitForTimeout(100)
      expect(await got()).toEqual(['Forget'])
      await rested(tab)
      expect(await tab.locator('.press-cover').count()).toBe(0)
      await press()
      await tab.waitForFunction(() => (window as unknown as Site).got.length === 2)
      expect(await got()).toEqual(['Forget', 'the page'])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'never reaches the page that lay under a call which goes as it is answered in its own frame, and the page is free at once where the whole view goes',
    async () => {
      const { tab, press, got, run } = await come()
      const frame = '<iframe class="ground" src="/page" style="width: 100%; height: 100%; border: 0"></iframe>'
      await run((site) => addEventListener('message', () => site.got.push('the page')))
      for (const view of [false, true]) {
        await tab.evaluate((frame) => {
          const site = window as unknown as Site & { itsPress: { coverWhereItWas(el: Element | null): void } }
          site.got.length = 0
          site.draw('view', `${frame}<div class="holder"><section class="ask" style="position: absolute">Which week?</section></div>`)
        }, frame)
        await tab.frameLocator('iframe').locator('button').waitFor()
        await tab.waitForTimeout(200)
        await tab.evaluate((view) => {
          const site = window as unknown as { itsPress: { coverWhereItWas(el: Element | null): void } }
          const call = document.querySelector('.ask')!
          site.itsPress.coverWhereItWas(call)
          ;(view ? call.parentElement! : call).remove()
        }, view)
        await tab.waitForTimeout(100)
        await press()
        await tab.waitForTimeout(100)
        expect(await got()).toEqual(view ? ['the page'] : [])
        await tab.waitForTimeout(CALL_STILL_MS)
        expect(await tab.locator('.press-cover').count()).toBe(0)
      }
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'is no more a choice in what comes up while the first is still held down, as a menu does under a finger that rests, and a field is ticked by its words however long they are held',
    async () => {
      const { tab, press, got, run } = await come()
      await run((site) => addEventListener('pointerdown', () => setTimeout(() => site.draw('over', '<button class="ask">Pin</button>'), 100), { once: true }))
      await tab.mouse.move(200, 322)
      await tab.mouse.down()
      await tab.waitForTimeout(300)
      await tab.mouse.up()
      // With a mouse the click is on what holds both. A finger's is on what lies there as it lifts, as the browsers say it differently
      await tab.evaluate(() =>
        document
          .querySelector('#over .ask')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: 200, clientY: 322 })),
      )
      expect(await got()).toEqual([])
      await rested(tab)
      await press()
      expect(await got()).toEqual(['Pin'])
      await run((site) => {
        site.draw('over', '')
        site.draw('view', '<label class="ask" for="far">Open to agents</label><input type="checkbox" id="far" style="left: 10px; top: 10px" />')
      })
      await rested(tab)
      await tab.mouse.down()
      await tab.waitForTimeout(700)
      await tab.mouse.up()
      expect(await tab.locator('#far').isChecked()).toBe(true)
    },
    60_000,
  )

  // Three presses one after the other, each meant: the third is on what the person has just had there
  const MEANT: Record<string, { draw: string; does: [string, string][]; presses: [number, number][]; got: string[] }> = {
    'a question asked again once it was put away': {
      draw: '<button class="ask">Delete</button>',
      does: [
        ['Delete', '<div class="ground"></div><button class="far">Cancel</button>'],
        ['Cancel', ''],
      ],
      presses: [
        [200, 322],
        [200, 222],
        [200, 322],
      ],
      got: ['Delete', 'Cancel', 'Delete'],
    },
    'a menu that lay over what opened it, opened again once a row of it was chosen': {
      draw: '<button class="ask">Sort</button>',
      does: [
        ['Sort', '<div class="ground"></div><div class="ask">By name</div><button class="far">Newest</button>'],
        ['Newest', ''],
      ],
      presses: [
        [200, 322],
        [200, 222],
        [200, 322],
      ],
      got: ['Sort', 'Newest', 'Sort'],
    },
    'the row of a menu that was in sight as something else was pressed': {
      draw: '<button class="ask">Options</button>',
      does: [
        ['Options', '<button class="ask">Rename</button><button class="far">More</button>'],
        ['More', '<button class="ask">Rename</button><button class="far">Less</button>'],
      ],
      presses: [
        [200, 322],
        [200, 222],
        [200, 322],
      ],
      got: ['Options', 'More', 'Rename'],
    },
  }
  for (const [what, { draw, does, presses, got: expected }] of Object.entries(MEANT))
    test.skipIf(!here(type))(
      `lets a third press through at once that is meant for ${what}`,
      async () => {
        for (let tries = 10; ; tries--) {
          const { tab, press, got } = await come()
          await tab.evaluate(
            ([draw, does]) => {
              const site = window as unknown as Site
              site.draw('view', draw)
              for (const [words, then] of does) site.does(words, () => site.draw('over', then))
            },
            [draw, does] as const,
          )
          for (const [x, y] of presses) {
            await press(x, y)
            await tab.waitForTimeout(soon(150, tries))
          }
          const all = await tab.evaluate(() => {
            const { made } = window as unknown as Site
            return made.at(-1)! - made[0]!
          })
          // Within a moment of the first, or there is nothing to be held up by
          if (all >= CALL_STILL_MS && tries > 1) continue
          expect(all).toBeLessThan(CALL_STILL_MS)
          expect(await got()).toEqual(expected)
          return
        }
      },
      60_000,
    )

  test.skipIf(!here(type))(
    'does not answer a question that was uncovered just after a mouse was let go of over the page of a call, whose shield it had been held on for long',
    async () => {
      for (let tries = 10; ; tries--) {
        const { tab, press, got } = await come()
        await tab.evaluate(
          ([question, call]) => {
            const site = window as unknown as Site
            site.draw('view', question)
            site.draw('over', call)
          },
          [QUESTION, PLAYER] as const,
        )
        await tab.frameLocator('iframe').locator('button').waitFor()
        await tab.mouse.move(200, 322)
        await tab.mouse.down()
        await tab.waitForTimeout(150)
        await lower(tab)
        await tab.waitForTimeout(600)
        await tab.mouse.up()
        await tab.evaluate(() => (window as unknown as Site).draw('over', ''))
        await tab.waitForTimeout(soon(60, tries))
        await press()
        if ((await later(tab)) >= CALL_STILL_MS - 100 && tries > 1) continue
        expect(await got()).toEqual([])
        expect(await reached(tab)).toBe(0)
        await rested(tab)
        await press()
        expect(await got()).toEqual(['Yes, forget it'])
        return
      }
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'leaves no cover over the page of a call where a mouse that was held on its shield is let go of outside the window',
    async () => {
      const { tab, press } = await player()
      await tab.mouse.move(200, 322)
      await tab.mouse.down()
      await lower(tab)
      await expect.poll(() => tab.locator('.press-cover').count()).toBe(1)
      // It comes back with no button down, which is all the site hears of it
      await tab.evaluate(() =>
        document.body.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, isPrimary: true, pointerType: 'mouse', buttons: 0, clientX: 20, clientY: 20 }),
        ),
      )
      await expect.poll(() => tab.locator('.press-cover').count()).toBe(0)
      await tab.mouse.up()
      await tab.waitForTimeout(50)
      await press()
      await expect.poll(() => reached(tab)).toBe(1)
    },
    60_000,
  )

  for (const [end, name] of [
    ['touchEnd', 'was tapped'],
    ['touchCancel', 'was touched, which became a scroll'],
  ] as const)
    test.skipIf(!here(type) || type !== chromium)(
      `leaves no cover over a page in a frame whose shield ${name} just before it went: the page hears the whole of the next press`,
      async () => {
        for (let tries = 10; ; tries--) {
          const { tab, press } = await player(true, PLAYER.replace('/page', '/hears'))
          const cdp = await tab.context().newCDPSession(tab)
          // Gone by itself, a little after the finger came down
          await tab.evaluate(() =>
            addEventListener('pointerup', () => setTimeout(() => document.querySelector('.embed-shield')!.setAttribute('hidden', ''), 60), {
              once: true,
              capture: true,
            }),
          )
          await tab.evaluate(() =>
            addEventListener('pointercancel', () => document.querySelector('.embed-shield')!.setAttribute('hidden', ''), { once: true, capture: true }),
          )
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 322 }] })
          await tab.waitForTimeout(soon(40, tries))
          await cdp.send('Input.dispatchTouchEvent', { type: end, touchPoints: [] })
          // Longer than the shield is there yet
          await tab.waitForTimeout(75 + soon(45, tries))
          const covers = await tab.locator('.press-cover').count()
          await press()
          await tab.waitForTimeout(100)
          const apart = await tab.evaluate(() => {
            const { made } = window as unknown as Site
            return made.at(-1)! - made[0]!
          })
          // Within the while in which a click of the first might yet come
          if (apart >= 400 && tries > 1) continue
          expect(apart).toBeLessThan(400)
          expect(covers).toBe(0)
          expect(await tab.evaluate(() => [(window as unknown as Site).downs, (window as unknown as Site).reached])).toEqual([1, 1])
          return
        }
      },
      60_000,
    )

  for (const ms of [250, 500, 900])
    test.skipIf(!here(type) || type !== chromium)(
      `does not reach a page in a frame as a finger lifts that came down on its shield ${ms} ms before, and the next does`,
      async () => {
        const { tab, press } = await player(true)
        const cdp = await tab.context().newCDPSession(tab)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 322 }] })
        await tab.waitForTimeout(ms - 100)
        await lower(tab)
        await tab.waitForTimeout(100)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await tab.waitForTimeout(200)
        expect(await reached(tab)).toBe(0)
        // For as long as a click of it may come yet, and no longer
        await expect.poll(() => tab.locator('.press-cover').count(), { timeout: 5000 }).toBe(0)
        expect(await reached(tab)).toBe(0)
        await press()
        await expect.poll(() => reached(tab)).toBe(1)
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
