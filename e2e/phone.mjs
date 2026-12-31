// What a person does on a phone, in Playwright's WebKit as an iPhone and in Chromium as a Pixel.
// WebKit is the engine Safari is built on, and it runs on Linux. It is not Safari: Safari itself is
// driven by e2e/safari.mjs. Neither browser here has a phone's own keyboard on the screen.
//
//   node e2e/phone.mjs [webkit|chromium]     both, one after the other, unless one is named
//
// It needs the stack running (node e2e/stack.mjs).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { devices } from 'playwright'
import { it, needsStack, PRIVATE_MARK, sleep } from './lib.mjs'
import { printCleanly, verdict } from './logs.mjs'
import { APP, open } from './site.mjs'

printCleanly()
const at = needsStack('The check on a phone')
const PHONES = { webkit: 'iPhone 15', chromium: 'Pixel 7' }
const kinds = process.argv[2] ? [process.argv[2]] : Object.keys(PHONES)
for (const kind of kinds) if (!PHONES[kind]) throw new Error(`no such browser: ${kind}. One of ${Object.keys(PHONES).join(', ')}`)
const results = []
async function until(fn, ms = 15_000) {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => undefined)
    if (v || Date.now() > end) return v
  }
}

/** How long what came up has to have been there before it is tapped, and how long is waited for that at most. */
const SEEN_MS = 700
const RESTS_MS = 20_000
/** For how long the site stood still while a tap waited, in all. */
let stoodStill = 0
/** The tab that was tapped last, and where. */
let lastTap = {}
/**
 * Waits until what is on the screen has been there for long enough to be tapped, counted as the site
 * counts it (web/src/press.ts): by the frames it draws, each for a tenth of a second at most, since
 * nobody sees what comes while a computer stands still. It is counted anew where something else has
 * come to lie where the finger was last, as the site does: the card under a menu that takes a moment
 * to fade, for one. And until the cards have come to rest, which take no press while they move. A
 * computer that never gets there is said to be the reason.
 */
async function rested(page) {
  const { rests, stood } = await page.evaluate(
    ([seen, most, last]) =>
      new Promise((go) => {
        const under = () => {
          const el = last && document.elementFromPoint(last.x, last.y)
          return el?.closest('a[href], button, input, textarea, [role]') ?? el
        }
        let lay = under()
        let left = seen
        let stood = 0
        let was = performance.now()
        const over = setTimeout(() => go({ rests: false, stood: stood + performance.now() - was }), most)
        requestAnimationFrame(function drawn() {
          const now = performance.now()
          const lies = under()
          left = lies !== lay || document.querySelector('.grid[data-moved]') ? seen : left - Math.min(100, now - was)
          lay = lies
          stood += Math.max(0, now - was - 100)
          was = now
          if (left > 0) return requestAnimationFrame(drawn)
          clearTimeout(over)
          go({ rests: true, stood })
        })
      }),
    [SEEN_MS, RESTS_MS, lastTap.page === page ? { x: lastTap.x, y: lastTap.y } : null],
  )
  stoodStill += stood
  if (!rests)
    throw new Error(`no tap was made: the site did not come to rest within ${RESTS_MS / 1000} s, of which it stood still for ${(stood / 1000).toFixed(1)} s`)
}
/** Taps something as a person does, once they have seen it: the site drops a press on what came up a moment before. */
async function tap(what) {
  await what.waitFor()
  const page = what.page()
  await rested(page)
  const box = await what.boundingBox()
  lastTap = box ? { page, x: box.x + box.width / 2, y: box.y + box.height / 2 } : {}
  await what.tap()
}

/** The page. Its second version has a script more, so it is another document that takes the first one's place. */
const html = (link, version) => `<!doctype html><meta name="viewport" content="width=device-width"><title>Phone</title>
<style>button, a, input { display: block; margin: 8px; padding: 8px } #pad { background: #eee; touch-action: none }</style>
<button id="press">Press</button><input id="file" type="file"><label>Note <input id="note"></label>
<a id="link" href="${link}">Read more</a><button id="full">Fill the screen</button>
<canvas id="pad" width="300" height="100"></canvas><button id="send">Send the drawing</button>
<script>
const $ = (id) => document.getElementById(id)
const mark = '${PRIVATE_MARK}'
$('press').onclick = () => It.action('pressed', { of: mark + 'press' })
$('file').onchange = () => It.action('file', { file: $('file').files[0] })
$('full').onclick = () => document.documentElement.requestFullscreen()
const pen = $('pad').getContext('2d')
$('pad').onpointerdown = (e) => { pen.beginPath(); pen.moveTo(e.offsetX, e.offsetY) }
$('pad').onpointermove = (e) => { if (e.buttons) { pen.lineTo(e.offsetX, e.offsetY); pen.stroke() } }
$('send').onclick = () => $('pad').toBlob((picture) => It.action('drawing', { picture, inked: pen.getImageData(150, 50, 1, 1).data[3] > 0 }))
</script>${version > 1 ? '<script>window.second = true</script>' : ''}`

/**
 * The processes this script's WebKit has for the network, by number. On Linux that process now and then
 * ends by a fault of its own: every live connection closes, and the cookies are gone, so that the site
 * rightly says it cannot reach It, and then asks to be paired. Empty for any other browser.
 */
function networkProcesses() {
  if (process.platform !== 'linux') return []
  const all = execFileSync('ps', ['-eo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
  const ours = new Set([String(process.pid)])
  for (let more = true; more; ) {
    const found = all.filter(([pid, parent]) => ours.has(parent) && !ours.has(pid))
    for (const [pid] of found) ours.add(pid)
    more = found.length > 0
  }
  return all.filter(([pid, , name]) => ours.has(pid) && /^WPENetwork/.test(name)).map(([pid]) => pid)
}

/** Goes through it all once. Gives how each check went, and what of the browser itself broke meanwhile, if anything did. */
async function onAPhone(kind) {
  const phone = PHONES[kind]
  const results = []
  let broke = ''
  const check = (name, ok, detail = '') => {
    results.push(Boolean(ok))
    console.log(verdict(name, ok, detail, 900))
  }
  console.log(`\n${phone}, in ${kind === 'webkit' ? 'WebKit' : 'Chromium'}`)
  const id = `phone-${kind}-${Date.now().toString(36)}`
  const title = `Phone ${PRIVATE_MARK}${kind}`
  const folder = mkdtempSync(path.join(os.tmpdir(), 'it-e2e-phone-'))
  const elsewhere = http.createServer((_, answer) => answer.end('elsewhere'))
  await new Promise((resolve) => elsewhere.listen(0, '127.0.0.1', resolve))
  const link = `http://127.0.0.1:${elsewhere.address().port}/`
  let opened
  let network = []
  try {
    await it(at.home, ['create', title, '--id', id, '--html', html(link, 1)])
    const before = networkProcesses()
    opened = await open('owner', { kind, context: devices[phone] })
    network = networkProcesses().filter((pid) => !before.includes(pid))
    opened.page.on('crash', () => (broke = 'the tab crashed'))
    const { page, context, problems, leaked } = opened
    const card = page.locator('.page-card', { hasText: title })
    const more = card.getByRole('button', { name: /^More for / })
    /** The page as it is shown, once it is the only one there: for a moment a new version has the old one beside it. */
    const shown = (version) =>
      until(async () => {
        if ((await page.locator('.mount iframe').count()) !== 1) return undefined
        const frame = await (await page.locator('.mount iframe[data-shown="true"]').elementHandle({ timeout: 1000 })).contentFrame()
        return (await frame.evaluate(() => window.It?.version)) === version ? frame : undefined
      }, 30_000)
    const sent = (name) => until(async () => (await it(at.home, ['actions', '--id', id])).find((a) => a.action === name), 20_000)

    await card.waitFor({ timeout: 20_000 })
    check('the pages fit the width of the phone', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await tap(more)
    await tap(card.getByRole('button', { name: /^Pin / }))
    check('a tap on a card’s button opens its actions, and a tap there pins the page', await until(() => card.locator('.card-pin').isVisible()))

    await tap(card.locator('.card-preview'))
    const first = await shown(1)
    if (!first) throw new Error('a tap on its card did not show the page')
    await tap(first.locator('#press'))
    check('a page opens by a tap on its card, and a tap on its button reaches the agent', await sent('pressed'))

    const chosen = path.join(folder, `${PRIVATE_MARK}list.txt`)
    writeFileSync(chosen, `milk ${PRIVATE_MARK}eggs`)
    await first.locator('#file').setInputFiles(chosen)
    const file = await sent('file')
    const saved = path.join(folder, 'saved.txt')
    if (file) await it(at.home, ['save', file.id, saved])
    check('a file chosen on the page reaches the agent whole', file && readFileSync(saved).equals(readFileSync(chosen)), JSON.stringify(file))

    const pad = await first.locator('#pad').boundingBox()
    await page.mouse.move(pad.x + 50, pad.y + 50)
    await page.mouse.down()
    await page.mouse.move(pad.x + 250, pad.y + 50, { steps: 8 })
    await page.mouse.up()
    await tap(first.locator('#send'))
    const drawing = await sent('drawing')
    check(
      'a line drawn on the page is there, and its picture reaches the agent',
      drawing?.data?.inked === true && drawing.files?.[0]?.bytes > 0,
      JSON.stringify(drawing),
    )

    const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 15_000 }).catch(() => undefined), tap(first.locator('#link'))])
    await tab?.waitForLoadState().catch(() => {})
    check('a link in the page opens in a tab of its own', tab?.url() === link && (await shown(1)), tab?.url())
    await tab?.close()

    // The person is typing as the agent publishes the page again, and types on without touching it
    await tap(first.locator('#note'))
    await page.keyboard.type('hello')
    await it(at.home, ['update', id, '--html', html(link, 2)])
    const second = await shown(2)
    if (!second) throw new Error('the new version of the page was not shown')
    const came = Date.now()
    await until(() => second.evaluate(() => document.hasFocus()), 3000)
    await page.keyboard.type(' again')
    const note = await second.locator('#note').inputValue()
    check('what is typed on after a new version of the page has come goes on where it was', note === 'hello again', `the field: ${note}`)

    if (kind === 'webkit')
      check(
        'an iPhone, which makes no page fullscreen, is offered no button for it',
        (await page.getByRole('button', { name: 'Fullscreen', exact: true }).count()) === 0,
      )
    else {
      // For a few seconds after a new version has come, what it asks could be owed to a tap on the one before, and is refused
      await sleep(Math.max(0, came + 5500 - Date.now()))
      const filled = () => page.evaluate(() => document.fullscreenElement === document.documentElement)
      await tap(second.locator('#full'))
      const went = await until(filled, 5000)
      await second.evaluate(() => window.It.exitFullscreen())
      check('a page’s own fullscreen button fills the screen, and leaves it again', went && (await until(async () => !(await filled()), 5000)))
    }

    // Each of them is on the screen, with nothing over it
    const bar = await page.locator('.page-nav button:visible').evaluateAll((all) =>
      all.map((button) => {
        const box = button.getBoundingClientRect()
        const there = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        return { is: button.getAttribute('aria-label'), whole: box.left >= 0 && box.right <= innerWidth && button.contains(there) }
      }),
    )
    check('every button of the bar above the page can be reached', bar.length > 2 && bar.every((button) => button.whole), JSON.stringify(bar))

    await tap(page.getByRole('button', { name: /^Type to/ }))
    const box = page.locator('.page-talk-box')
    await tap(box)
    await page.keyboard.type(`${PRIVATE_MARK}bigger`)
    await tap(page.locator('.page-talk-send'))
    check('what is typed in the box above the page reaches the agent', (await sent('it:message'))?.data?.text === `${PRIVATE_MARK}bigger`)
    await tap(page.locator('.page-talk-close'))

    // In a tab of its own, whose live connection is cut and let through again
    const other = await context.newPage()
    const live = []
    let cut = false
    await other.routeWebSocket(/\/sync$/, (socket) => {
      if (cut) return void socket.close()
      socket.connectToServer()
      live.push(socket)
    })
    await other.goto(`${APP}/p/${id}`)
    const said = other.locator('.page-nav-said')
    await other.locator('.mount iframe[data-shown="true"]').waitFor({ timeout: 20_000 })
    cut = true
    for (const socket of live) await socket.close()
    const lost = async () => /Can’t reach It/.test(await said.innerText({ timeout: 1000 }))
    check('while It cannot be reached the bar above the page says so', await until(lost, 20_000))
    cut = false
    check('and no longer once it can be', await until(async () => !(await lost()), 30_000))
    await other.close()

    // A photo and a press in one breath, in a tab that is closed at once. Drawing the site can take longer
    // than such a tab has left, so both are to be on record before anything is drawn for the first of them.
    // In Chromium a page runs beside the site, and the second may still be on its way to it as it draws
    if (kind === 'webkit') {
      const brief = await context.newPage()
      await brief.addInitScript(() => {
        if (window !== top) return
        const onRecord = new Set()
        const { setItem } = Storage.prototype
        Storage.prototype.setItem = function (key, value) {
          setItem.call(this, key, value)
          const name = /"name":"((?:photo|press)-together)"/.exec(value)?.[1]
          if (name && key.startsWith('it.outbox.')) onRecord.add(name)
        }
        const drawn = new MutationObserver(() => {
          if (onRecord.size) window.drawnWith ??= [...onRecord]
        })
        addEventListener('DOMContentLoaded', () => drawn.observe(document, { subtree: true, childList: true, characterData: true, attributes: true }))
      })
      await brief.goto(`${APP}/p/${id}`)
      const shownThere = brief.locator('.mount iframe[data-shown="true"]')
      await shownThere.waitFor({ timeout: 20_000 })
      const inside = await (await shownThere.elementHandle()).contentFrame()
      await inside.waitForFunction(() => window.It && document.getElementById('press'))
      await inside.evaluate(() => {
        void window.It.action('photo-together', { photo: new File([new Uint8Array(5e6)], 'photo.bin') })
        void window.It.action('press-together', {})
      })
      const drawnWith = await until(() => brief.evaluate(() => window.drawnWith), 10_000)
      await brief.close()
      check(
        'a photo and a press made together are both on record before the site is drawn for either, and the press arrives though the tab is closed',
        String(drawnWith) === 'photo-together,press-together' && (await sent('press-together')),
        `on record as it was drawn: ${drawnWith}`,
      )
    }

    await tap(page.getByRole('button', { name: /^Back to your/ }))
    await tap(more)
    await tap(card.getByRole('button', { name: /^Delete / }))
    const question = page.locator('.modal-panel.asking')
    // What came of the last tap, to be said where the page is not deleted. What the rule for a second
    // press takes (web/src/press.ts) is not heard here at all, and what a menu takes is heard as cancelled
    await page.evaluate(() => {
      window.lastTap = []
      for (const kind of ['pointerdown', 'pointerup', 'pointercancel', 'click'])
        window.addEventListener(
          kind,
          (e) => {
            const heard = { kind, on: e.target.closest('button')?.textContent ?? e.target.localName }
            window.lastTap.push(heard)
            setTimeout(() => (heard.cancelled = e.defaultPrevented))
          },
          true,
        )
    })
    const asked = []
    page.on('request', (r) => r.method() !== 'GET' && asked.push(`${r.method()} ${new URL(r.url()).pathname}`))
    await tap(question.getByRole('button', { name: 'Delete', exact: true }))
    const deleted = await until(async () => !(await it(at.home, ['list'])).some((p) => p.id === id))
    const stands = deleted ? [] : await question.allInnerTexts()
    check(
      'a page is deleted from its card by taps',
      deleted,
      deleted
        ? ''
        : [
            stands.length ? `the question still stands: ${stands.join(' ').replace(/\s+/g, ' ')}` : 'the question is gone',
            `its buttons: ${JSON.stringify(await question.locator('button').evaluateAll((all) => all.map((b) => `${b.ariaLabel ?? b.textContent}${b.ariaDisabled === 'true' ? ', held' : ''}`)))}`,
            `heard of the tap: ${JSON.stringify(await page.evaluate(() => window.lastTap))}`,
            `asked of It since: ${asked.join(', ') || 'nothing'}`,
          ].join('; '),
    )

    const threw = problems.filter((p) => !p.own).map((p) => p.says)
    check('no script of the site’s or the page’s failed, and none wrote a credential', !threw.length && !leaked.length, [...threw, ...leaked].join('; '))
  } catch (err) {
    check(`the check on the ${phone} came to its end (${err.message.split('\n')[0]})`, false, err.stack)
  } finally {
    const now = networkProcesses()
    if (network.some((pid) => !now.includes(pid))) broke = 'its process for the network ended'
    // WebKit can take half a minute to close. It is not waited for: Playwright ends it with this script
    await Promise.race([opened?.browser.close().catch(() => {}), sleep(3000)])
    await it(at.home, ['delete', id]).catch(() => {})
    elsewhere.close()
    rmSync(folder, { recursive: true, force: true })
  }
  return { went: results, broke }
}

for (const kind of kinds)
  for (let again = false; ; again = true) {
    const begun = Date.now()
    stoodStill = 0
    const { went, broke } = await onAPhone(kind)
    console.log(`  ${((Date.now() - begun) / 1000).toFixed(1)} s, at ${APP}. The site stood still for ${(stoodStill / 1000).toFixed(1)} s of it as taps waited`)
    // Begun anew once, and only where something failed and the browser itself is known to have broken: a
    // failure in a browser that is whole is It's until it is shown not to be
    if (broke && !again && !went.every(Boolean)) {
      console.log(`::warning::The browser of the ${PHONES[kind]} broke (${broke}), and not It. What failed in it is not counted, and the phone is begun anew`)
      continue
    }
    if (broke) console.log(`  the browser broke meanwhile: ${broke}`)
    results.push(...went)
    break
  }
console.log(`\n${results.filter(Boolean).length} of ${results.length} passed`)
process.exit(results.every(Boolean) ? 0 : 1)
