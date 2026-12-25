// What the script It puts in every page does with a press made while the page is still being read,
// in Chromium and in Firefox themselves: what a browser draws of a page before it has all of it,
// and what a person's press is to it, no stand-in for one knows. The page is shown here as a
// document of its own, sent in two parts: its buttons, and, once the test says so, the script that
// gives them something to do. The test stands in for the site, and writes down each action sent.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Browser, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { RUNTIME } from './src/runtime.generated'

declare global {
  interface Window {
    actions: { name: string; payload: unknown }[]
    early: number
    answered: boolean
    full: boolean | string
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
] as const
for (const [name, type] of BROWSERS) {
  const why = 'Bun' in globalThis ? 'Playwright, which runs the browser, does not run under Bun' : `Playwright has no ${name} installed on this machine`
  if (!here(type)) console.log(`  skip  what a press made too early in ${name} comes to: ${why}`)
}

/** What stands in for the site, in the page itself: it gives the document its channel, and writes down each action. */
const SITE = `<!doctype html><script>window.__IT__ = { app: location.origin, id: 'plan', version: 1, keep: '/keep' }</script>
<script src="/runtime.js"></script>
<script>
  window.actions = []
  window.addEventListener('message', (e) => {
    if (e.data?.type !== 'it:hello' || window.answered) return
    window.answered = true
    const channel = new MessageChannel()
    channel.port1.onmessage = (m) => {
      if (m.data?.type === 'it:action') window.actions.push({ name: m.data.envelope.name, payload: m.data.envelope.payload })
    }
    window.postMessage({ type: 'it:port', v: 2 }, location.origin, [channel.port2])
  })
</script>`
/** What the page shows first: a button, one that does something from the start, and what the browser itself does something with. */
const FIRST = `<style>button { width: 200px; height: 40px; border: 0 }</style>
<p>${'A page has some words of its own before its buttons. '.repeat(8)}</p>
<button id="go"><b>Press</b> me</button><button id="now" onclick="window.early = (window.early ?? 0) + 1">Now</button>
<input id="box" type="checkbox"><label for="named">Named</label><input id="named" type="checkbox"><input id="one" type="radio" name="r">
<details><summary>More</summary><p>What there is more</p></details><a id="link" href="#there">There</a>
<select id="pick"><option>a</option><option>b</option></select>
<form id="form" action="/gone"><input name="q" value="typed"><button id="send">Send</button></form>
<button id="call">Call</button><button id="open">Open</button><button id="full">Full</button><button id="file">File</button>
<input id="chosen" type="file" hidden>`
/** What gives the buttons something to do, by each way a page may. */
const LAST = {
  script: `<script>
    const el = (id) => document.getElementById(id)
    el('go').onclick = (e) => It.action('press', { x: e.clientX, shift: e.shiftKey })
    el('form').onsubmit = (e) => { e.preventDefault(); It.action('sent', Object.fromEntries(new FormData(e.target))) }
    el('call').onclick = () => navigator.userActivation && It.action('acted', navigator.userActivation.isActive)
    el('open').onclick = () => { window.open('/window') }
    el('full').onclick = () => document.documentElement.requestFullscreen().then(() => { window.full = true }, (e) => { window.full = e.message })
    el('file').onclick = () => el('chosen').click()
  </script>`,
  read: `<script>document.addEventListener('DOMContentLoaded', () => { document.getElementById('go').onclick = () => It.action('press') })</script>`,
  module: `<script type="module">document.getElementById('go').onclick = () => It.action('press')</script>`,
}

describe.each(BROWSERS)('a press made while the page is still being read, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  /** Sends the rest of the page that was asked for last. */
  let rest = () => {}
  beforeAll(async () => {
    if (!here(type)) return
    server = http.createServer((req, res) => {
      if (req.url === '/runtime.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(RUNTIME)
      const last = LAST[req.url?.slice(1) as keyof typeof LAST]
      if (req.url === '/window') return res.writeHead(200, { 'content-type': 'text/html' }).end('<title>A window</title>')
      if (!last) return res.writeHead(204).end()
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.write(SITE + FIRST)
      rest = () => void res.end(last)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await type.launch({ timeout: 0 })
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

  /** A tab with the first part of the page in it, and its buttons drawn. */
  async function begun(way: keyof typeof LAST): Promise<Page> {
    const context = await browser.newContext()
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    await tab.goto(`${origin}/${way}`, { waitUntil: 'commit' })
    await tab.locator('#now').waitFor()
    return tab
  }
  /** Sends the rest, and waits until the page has been read, what was held has been made, and the page has its channel, over which that went. */
  async function read(tab: Page): Promise<void> {
    rest()
    await tab.waitForFunction(() => document.readyState === 'complete' && window.answered)
    await tab.evaluate(() => new Promise((done) => setTimeout(done, 200)))
  }
  const actions = (tab: Page) => tab.evaluate(() => window.actions)

  test.skipIf(!here(type)).each(Object.keys(LAST) as (keyof typeof LAST)[])(
    'is sent once the page can hear it, where its handler comes by: %s',
    async (way) => {
      const tab = await begun(way)
      await tab.locator('#go').click()
      expect(await actions(tab)).toEqual([])
      await read(tab)
      expect((await actions(tab)).map((a) => a.name)).toEqual(['press'])
      // And from then on a press is heard as it is made, and once
      await tab.locator('#go').click()
      await expect.poll(async () => (await actions(tab)).length).toBe(2)
    },
  )

  test.skipIf(!here(type))('is made again where and how it was made, whichever part of the button it was on', async () => {
    const tab = await begun('script')
    await tab.locator('#go b').click({ position: { x: 3, y: 3 }, modifiers: ['Shift'] })
    const left = (await tab.locator('#go b').boundingBox())!.x
    await read(tab)
    const sent = await actions(tab)
    expect(sent).toHaveLength(1)
    expect((sent[0]!.payload as { shift: boolean }).shift).toBe(true)
    expect(Math.abs((sent[0]!.payload as { x: number }).x - left - 3)).toBeLessThanOrEqual(1)
  })

  test.skipIf(!here(type))(
    'is made once, however often the person pressed when nothing happened, and each button in the order they were first pressed',
    async () => {
      const tab = await begun('script')
      for (let i = 0; i < 4; i++) await tab.locator('#go').click()
      await tab.locator('#now').click()
      await tab.locator('#go').focus()
      await tab.keyboard.press('Enter')
      await tab.locator('#send').click()
      await read(tab)
      expect((await actions(tab)).map((a) => a.name)).toEqual(['press', 'sent'])
      expect((await actions(tab))[1]!.payload).toEqual({ q: 'typed' })
      expect(await tab.evaluate(() => window.early)).toBe(1)
      expect(new URL(tab.url()).pathname).toBe('/script')
    },
  )

  test.skipIf(!here(type))('leaves what the browser itself does as it is, at once, and it is done once', async () => {
    const tab = await begun('script')
    await tab.locator('#box').click()
    await tab.locator('label').click()
    await tab.locator('#one').click()
    await tab.locator('summary').click()
    await tab.locator('#link').click()
    await tab.locator('#pick').selectOption('b')
    // What a script presses is not the person's, and is not held
    await tab.evaluate(() => document.getElementById('now')!.click())
    const stands = () =>
      tab.evaluate(() => {
        const on = (id: string) => (document.getElementById(id) as HTMLInputElement).checked
        const pick = document.getElementById('pick') as HTMLSelectElement
        return [on('box'), on('named'), on('one'), document.querySelector('details')!.open, location.hash, pick.value, window.early]
      })
    const wanted = [true, true, true, true, '#there', 'b', 1]
    expect(await stands()).toEqual(wanted)
    await read(tab)
    expect(await stands()).toEqual(wanted)
  })

  test.skipIf(!here(type))('waits no longer than three seconds for a page that is not read to its end, and nothing pressed after that waits', async () => {
    const tab = await begun('script')
    await tab.locator('#now').click()
    await tab.waitForTimeout(1000)
    expect(await tab.evaluate(() => window.early)).toBeUndefined()
    await tab.waitForFunction(() => window.early === 1, undefined, { timeout: 5000 })
    await tab.locator('#now').click()
    expect(await tab.evaluate(() => window.early)).toBe(2)
    await read(tab)
    expect(await tab.evaluate(() => window.early)).toBe(2)
  })

  test.skipIf(!here(type))(
    'is still the person’s to the browser: a window, a file and the whole screen can be asked for from it',
    async () => {
      /** The button pressed at once, and the rest of the page sent only as late as a press is ever made. */
      const late = async (button: string, first: (tab: Page) => void = () => {}): Promise<Page> => {
        const tab = await begun('script')
        first(tab)
        await tab.locator(button).click()
        await tab.waitForTimeout(2500)
        return tab
      }
      const call = await late('#call')
      await read(call)
      expect((await actions(call)).map((a) => a.payload)).toEqual((await call.evaluate(() => 'userActivation' in navigator)) ? [true] : [])
      const open = await late('#open')
      const [opened] = await Promise.all([open.context().waitForEvent('page', { timeout: 10_000 }), read(open)])
      await expect.poll(() => opened.title()).toBe('A window')
      // Listened for from before the press: a browser is told to say so, which takes it a moment
      let chooser: Promise<unknown> = Promise.resolve()
      const file = await late('#file', (tab) => {
        chooser = tab.waitForEvent('filechooser', { timeout: 10_000 })
      })
      await read(file)
      await chooser
      const full = await late('#full')
      await read(full)
      await expect.poll(() => full.evaluate(() => window.full)).toBe(true)
    },
    60_000,
  )
})
