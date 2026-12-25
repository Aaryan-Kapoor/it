// What the site is told of a press on a button that the page cannot hear yet, in Chromium and in
// Firefox themselves: what a browser draws of a page before it has all of it, and what a person's
// press is to it, no stand-in for one knows. The page is shown here as a document of its own, sent
// in two parts: its buttons, and, once the test says so, the script that gives them something to
// do. The test stands in for the site, and writes down what it is told. It also writes down every
// press that reaches the page and every one that comes to its end, since none may be stopped or made.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Browser, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { RUNTIME } from './src/runtime.generated'

declare global {
  interface Window {
    /** How often the site was told of a press nothing heard. */
    early: number
    answered: boolean
    /** Each press as it came to the page, whether it was the person's own, and whether it came to its end. */
    presses: { own: boolean; ended: boolean }[]
    /** What the page's own script notes. */
    did: unknown[]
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
  if (!here(type)) console.log(`  skip  what is told of a press made too early in ${name} comes to: ${why}`)
}

/** What stands in for the site, before the page's script so as to be no part of the page: it gives the document its channel, and writes down what it is told and each press. Some words follow, since a browser may draw nothing of a page that has none yet. */
const SITE = `<!doctype html><script>
  window.__IT__ = { app: location.origin, id: 'plan', version: 1, keep: '/keep' }
  window.early = 0
  window.presses = []
  window.did = []
  window.el = (id) => document.getElementById(id)
  window.addEventListener('click', (e) => { window.last = { own: e.isTrusted, ended: false }; presses.push(window.last) }, true)
  window.addEventListener('click', () => { window.last.ended = true })
  window.addEventListener('message', (e) => {
    if (e.data?.type !== 'it:hello' || window.answered) return
    window.answered = true
    const channel = new MessageChannel()
    channel.port1.onmessage = (m) => { if (m.data?.type === 'it:early') window.early++ }
    window.postMessage({ type: 'it:port', v: 2, call: location.search === '?call' }, location.origin, [channel.port2])
  })
</script>
<script src="/runtime.js"></script>
<style>button { width: 160px; height: 40px; border: 0 }</style>
<p>${'A page has some words of its own before its buttons. '.repeat(8)}</p>`
const GO = '<button id="go"><b>Press</b> me</button>'
const NOTES = 'did.push(event.isTrusted)'

describe.each(BROWSERS)('a press on a page that is still being read, in %s', (_name, type) => {
  let browser: Browser
  let server: http.Server
  let origin: string
  /** Each page by its path, in its two parts, and what sends the second. */
  const pages = new Map<string, { first: string; last: string; rest: () => void }>()
  /** What was asked of the server that is no page, in order. */
  const asked: string[] = []
  beforeAll(async () => {
    if (!here(type)) return
    server = http.createServer((req, res) => {
      const at = (req.url ?? '/').replace('?call', '')
      if (at === '/runtime.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(RUNTIME)
      const page = pages.get(at)
      if (page) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.write(SITE + page.first)
        page.rest = () => void res.end(page.last)
        return
      }
      asked.push(at)
      res.writeHead(204).end()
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

  /** A tab with the first part of a page in it, drawn and given its channel, and what sends the rest and waits until the page has been read. */
  async function begun(first: string, last = '', call = ''): Promise<{ tab: Page; read: () => Promise<void> }> {
    const path = `/page-${pages.size}`
    const page = { first: `${first}<p id="drawn">So far.</p>`, last, rest: () => {} }
    pages.set(path, page)
    const context = await browser.newContext()
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    await tab.goto(origin + path + call, { waitUntil: 'commit' })
    await tab.locator('#drawn').waitFor()
    // Its channel comes within a moment. Not asked for: what is asked of a page has Playwright listen for presses in it
    await tab.waitForTimeout(600)
    const read = async () => {
      page.rest()
      await tab.waitForFunction(() => document.readyState === 'complete')
      await tab.waitForTimeout(100)
    }
    return { tab, read }
  }
  /** How often the site was told, once what was sent has arrived. */
  const told = async (tab: Page) => {
    await tab.waitForTimeout(100)
    return tab.evaluate(() => window.early)
  }
  const did = (tab: Page) => tab.evaluate(() => window.did)
  /** So many presses of the person's own, each of which came to its end, and not one more. */
  const own = (n: number) => Array.from({ length: n }, () => ({ own: true, ended: true }))
  const presses = (tab: Page) => tab.evaluate(() => window.presses)
  const it = test.skipIf(!here(type))

  it.each([
    ['a button', GO, '#go'],
    ['a part of a button', GO, '#go b'],
    ['a button of the page’s own making', '<div id="go" role="button">Press me</div>', '#go'],
    ['a button beside one that is heard', `${GO}<button onclick="${NOTES}">Other</button>`, '#go'],
  ])('is told of, on %s that nothing hears, and is neither stopped nor made again', async (_what, first, at) => {
    const { tab, read } = await begun(first, `<script>el('go').onclick = (event) => ${NOTES}</script>`)
    await tab.locator(at).click()
    await tab.locator('#go').focus()
    await tab.keyboard.press(first.includes('role') ? 'Shift' : 'Enter')
    const pressed = first.includes('role') ? 1 : 2
    expect(await told(tab)).toBe(pressed)
    expect(await presses(tab)).toEqual(own(pressed))
    await read()
    // The page heard none of them, then or since, and hears the next, of which nothing is told
    expect(await did(tab)).toEqual([])
    await tab.locator('#go').click()
    expect(await did(tab)).toEqual([true])
    expect(await told(tab)).toBe(pressed)
    expect(await presses(tab)).toEqual(own(pressed + 1))
  })

  it.each([
    ['the button', `el('go').addEventListener('click', (event) => ${NOTES})`],
    ['the button, by a property', `el('go').onclick = (event) => ${NOTES}`],
    ['the document', `document.addEventListener('click', (event) => ${NOTES})`],
    ['the window, by its bare name', `addEventListener('click', (event) => ${NOTES})`],
    ['the button, as the mouse goes down', `el('go').addEventListener('mousedown', (event) => ${NOTES})`],
    ['the button, as it is given the keyboard', `el('go').addEventListener('focus', (event) => ${NOTES})`],
    ['a listener with a signal', `el('go').addEventListener('click', (event) => ${NOTES}, { signal: new AbortController().signal })`],
  ])('is not told of where it may be heard already, by %s, which hears it as it is', async (_by, listens) => {
    const { tab, read } = await begun(`${GO}<script>${listens}</script>`)
    await tab.locator('#go').click()
    expect(await told(tab)).toBe(0)
    expect(await did(tab)).toEqual([true])
    expect(await presses(tab)).toEqual(own(1))
    await read()
    expect(await did(tab)).toEqual([true])
    expect(await tab.evaluate(() => /native code/.test(String(EventTarget.prototype.addEventListener)))).toBe(true)
  })

  it.each([
    ['an onclick written in the page', `<button id="go" onclick="${NOTES}">Go</button>`, '#go'],
    ['an onclick that calls what is not there yet, which the page is said to have an error for', '<button id="go" onclick="later()">Go</button>', '#go'],
    ['a link', '<a id="go" href="#there">There</a>', '#go'],
    ['a box in a button of the page’s own making', '<div role="button">Row <input id="go" type="checkbox"></div>', '#go'],
    ['a button that is off', '<div id="go" role="button" aria-disabled="true">Off</div>', '#go'],
    ['a button that sends a form', '<form onsubmit="return false"><button id="go">Send</button></form>', '#go'],
    ['words', '<p id="go">Only words</p>', '#go'],
    [
      'an element that nobody sees into',
      '<div id="go" role="button">Named</div><script>el("go").attachShadow({ mode: "closed" }).append(document.createElement("button"))</script>',
      '#go',
    ],
  ])('is not told of on %s, and is not stopped', async (_what, first, at) => {
    const { tab } = await begun(first)
    // Pressed as a person would, also where Playwright takes a button to be off and would wait
    await tab.locator(at).click({ force: true })
    expect(await told(tab)).toBe(0)
    expect(await presses(tab)).toEqual(own(1))
  })

  it('is no reason to tell of an onkeydown written in the page that is no script, which nobody has asked for yet', async () => {
    const { tab } = await begun(`<div onkeydown="this is no script">${GO}</div><script>window.addEventListener('error', () => did.push('error'))</script>`)
    await tab.locator('#go').click()
    expect(await told(tab)).toBe(0)
    expect(await did(tab)).toEqual([])
  })

  it('is not told of once the page has been read, nor by the small page of a call, nor where a script pressed', async () => {
    const after = await begun(GO)
    await after.read()
    await after.tab.locator('#go').click()
    expect(await told(after.tab)).toBe(0)
    const call = await begun(GO, '', '?call')
    await call.tab.locator('#go').click()
    expect(await told(call.tab)).toBe(0)
    const script = await begun(`${GO}<script>setTimeout(() => el('go').click(), 700)</script>`)
    await script.tab.waitForTimeout(500)
    expect(await told(script.tab)).toBe(0)
  })

  it('leaves the page as it is, also where that has frozen what is put on for a while', async () => {
    const { tab, read } = await begun(`${GO}<script>Object.freeze(EventTarget.prototype)</script>`, `<script>el('go').onclick = (event) => ${NOTES}</script>`)
    const before = await tab.evaluate(() => document.querySelector('#go')!.outerHTML)
    await read()
    await tab.locator('#go').click()
    expect(await did(tab)).toEqual([true])
    expect(await tab.evaluate(() => document.querySelector('#go')!.outerHTML)).toBe(before)
  })
})
