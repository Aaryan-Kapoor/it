// Two pages, which nobody opens. Where the service has a browser to draw with, it must have kept
// both pictures before a browser is even paired, one of them in a colour that only the page's
// script, given its kept state, could have painted. Where it has none, the browser that shows the
// grid draws the one its markup makes, and the other, whose scripts it never runs, keeps its cover.
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, webkit } from 'playwright'

const pages = [
  {
    slug: 'reading',
    title: 'Reading list',
    html: `<!doctype html><body style="margin:0;background:#ffe3a2;color:#422b17;font:64px Georgia">
      <div style="padding:245px 80px 0">Reading list<hr>01 &nbsp; The Odyssey<br>02 &nbsp; Middlemarch<br>03 &nbsp; Persuasion</div>`,
    colour: [255, 227, 162],
    at: [0.85, 0.8],
  },
  {
    slug: 'week',
    title: 'This week',
    html: `<!doctype html><body style="margin:0;background:#113733"><canvas width="1280" height="800"></canvas>
      <script>It.onState(s => requestAnimationFrame(() => {
        const pen = document.querySelector('canvas').getContext('2d')
        pen.fillStyle = 'white'
        pen.font = 'bold 72px sans-serif'
        pen.fillText('This week', 460, 185)
        pen.fillStyle = s.ink
        s.values.forEach((n,i) => pen.fillRect(80+i*164,720-n,130,n))
      }))</script>`,
    state: { ink: '#54e4ba', values: [150, 340, 230, 490, 240, 375, 320] },
    colour: [84, 228, 186],
    at: [0.5, 0.5],
  },
]

/** `by` is what is to draw them: the `service`, or the `grid`. `name` keeps the pages of one run from another's. */
export async function pictures({ it, log, folder, by, name = '' }) {
  const reached = []
  const outside = createServer((asked, response) => {
    reached.push(asked.url)
    response.end()
  })
  await new Promise((resolve, reject) => outside.once('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    const url = `http://127.0.0.1:${outside.address().port}/`
    await checkCards({ it, log, folder, by, name, url })
    assert.deepEqual(reached, [], 'a picture reached a separate site')
  } finally {
    outside.close()
  }
}

async function checkCards({ it, log, folder, by, name, url }) {
  const cards = pages.map((p) => ({ ...p, slug: `${name}${p.slug}` }))
  const kept = () => log().match(/pictures: drew a page here .*\(kept/g)?.length ?? 0
  const before = kept()
  for (const p of cards) {
    // What reaches out from the markup, and, but for the page the grid is to draw, from a script
    const html = `${p.html}<img src="${url}img" style="position:absolute">${
      by === 'grid' && !p.state
        ? ''
        : `<script>
      fetch('${url}').catch(()=>{})
      new Image().src = '${url}'
      try { new WebSocket('${url.replace('http:', 'ws:')}') } catch {}
      It.store.set('copy', true).catch(()=>{})
      It.action('draw').catch(()=>{})
    </script>`
    }`
    const made = it(['create', p.title, '--id', p.slug, '--html', html, '--state', JSON.stringify(p.state ?? {})])
    assert.equal(made.code, 0, `could not publish ${p.slug}`)
  }
  if (by === 'service') {
    const end = Date.now() + 100_000
    while (kept() < before + pages.length && Date.now() < end) await sleep(500)
    assert.ok(kept() >= before + pages.length, 'the service did not keep both pictures before a browser was paired')
    // With nothing more to draw its browser is ended, and the folder that had goes too: the standalone program is what is run here
    const left = () => readdirSync(os.tmpdir()).filter((folder) => folder.startsWith('it-pictures-'))
    for (const end = Date.now() + 60_000; left().length && Date.now() < end; ) await sleep(500)
    assert.deepEqual(left(), [], 'the browser that drew left its folder')
  }
  const browser = await (by === 'grid' && process.platform === 'darwin' ? webkit : chromium).launch()
  try {
    const grid = await browser.newPage({ viewport: by === 'grid' ? { width: 390, height: 844 } : { width: 1120, height: 740 }, deviceScaleFactor: 2 })
    // The still copies the grid asks for: none while the service can draw
    const copies = []
    grid.on('response', (r) => r.url().includes('/__it/still') && !r.url().endsWith('.js') && copies.push(r.url()))
    const site = it(['site', '--no-open'])
    assert.ok(site.json?.url, 'the service gave no pairing address')
    await grid.goto(site.json.url).catch(() => {
      throw new Error('could not reach the site')
    })
    for (const p of cards) {
      const cover = grid.locator(`a.cover[href="/p/${p.slug}"]`)
      const canvas = cover.locator('canvas.card-still[data-drawn]')
      if (by === 'grid' && p.state) {
        // Asked for, refused as one that its scripts draw, and never drawn from anything else
        await cover.waitFor({ timeout: 45000 })
        for (const end = Date.now() + 45_000; copies.length < cards.length && Date.now() < end; ) await sleep(250)
        assert.equal(copies.length, cards.length, 'the grid did not try each page once')
        await sleep(3000)
        assert.equal(await canvas.count(), 0, `${p.slug} has a picture that nothing could draw`)
      } else {
        await canvas.waitFor({ timeout: 45000 })
        const colour = await canvas.evaluate((el, [x, y]) => {
          const pixel = el.getContext('2d').getImageData(el.width * x, el.height * y, 1, 1)
          return [...pixel.data.slice(0, 3)]
        }, p.at)
        assert.ok(
          p.colour.every((v, i) => Math.abs(v - colour[i]) < 24),
          `${p.slug} showed ${colour}`,
        )
      }
      assert.deepEqual(it(['state', p.slug]).json?.state, p.state ?? {}, 'a copy changed the saved state')
      const actions = it(['actions', '--id', p.slug])
      assert.deepEqual(JSON.parse(actions.said), [], 'a copy sent an action')
      await cover.screenshot({ path: path.join(folder, `${p.slug}.png`), animations: 'disabled' })
    }
    if (by === 'service') {
      assert.deepEqual(copies, [], 'the grid drew what the service can')
      await ownAlone({ it, grid, name })
    }
  } finally {
    await browser.close()
  }
}

/** The colours that pages are told apart by, each far from every other. */
const COLOURS = { red: [220, 20, 20], green: [20, 200, 20], blue: [30, 60, 230], yellow: [240, 220, 20], pink: [240, 60, 220], grey: [128, 128, 128] }

/**
 * A card shows its own page's picture and no other's, and none of a page that was deleted, while
 * pages are published, changed, deleted and published again under the same slug, while they are
 * searched and sorted, and while the line to It is away. Each page is of one colour, and the colour
 * on every card is looked at in every frame that the browser draws, against the colour its page has.
 */
async function ownAlone({ it, grid, name }) {
  const slug = (n) => `${name}own-${n}`
  const html = ([r, g, b]) =>
    `<!doctype html><body style="margin:0;background:rgb(${r},${g},${b})"><i style="position:absolute;width:60px;height:60px;background:#fff"></i>`
  const publish = (n, colour) => {
    const made = it(['create', `Own ${n}`, '--id', slug(n), '--html', html(COLOURS[colour])])
    assert.equal(made.code, 0, `could not publish ${slug(n)}: ${made.said.slice(-300)}`)
  }
  /** What a page may be seen in from now on: the colours of the versions it has had, or none once it is deleted. */
  const may = (n, ...colours) => grid.evaluate(([slug, colours]) => void window.may.set(slug, colours), [slug(n), colours.map((c) => COLOURS[c])])
  await grid.evaluate((own) => {
    // A picture takes a moment longer to be drawn, so that what a card shows until then is there for some frames to be seen
    const decode = window.createImageBitmap.bind(window)
    window.createImageBitmap = async (...picture) => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      return decode(...picture)
    }
    window.may = new Map()
    window.wrong = []
    window.frames = 0
    const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 24)
    const look = () => {
      window.frames += 1
      for (const card of document.querySelectorAll(`a.cover[href^="/p/${own}"]`)) {
        const canvas = card.querySelector('canvas.card-still[data-drawn]')
        if (!canvas?.width) continue
        const slug = card.getAttribute('href').slice(3)
        const colour = [
          ...canvas
            .getContext('2d')
            .getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1)
            .data.slice(0, 3),
        ]
        const allowed = window.may.get(slug)
        if (allowed && !allowed.some((one) => near(one, colour))) window.wrong.push(`${slug} in ${colour}`)
      }
      requestAnimationFrame(look)
    }
    look()
  }, slug(''))
  const card = (n) => grid.locator(`a.cover[href="/p/${slug(n)}"]`)
  const seenIn = async (n, colour) => {
    const till = Date.now() + 100_000
    const canvas = card(n).locator('canvas.card-still[data-drawn]')
    for (;;) {
      const now = await canvas
        .evaluate(
          (el) => [
            ...el
              .getContext('2d')
              .getImageData(el.width >> 1, el.height >> 1, 1, 1)
              .data.slice(0, 3),
          ],
          null,
          { timeout: 1000 },
        )
        .catch(() => null)
      if (now && COLOURS[colour].every((v, i) => Math.abs(v - now[i]) < 24)) return
      assert.ok(Date.now() < till, `${slug(n)} is not in ${colour} but in ${now}`)
      await sleep(250)
    }
  }
  const gone = (n) => card(n).waitFor({ state: 'detached', timeout: 30_000 })
  const right = async (when) => {
    const { wrong, frames } = await grid.evaluate(() => ({ wrong: [...new Set(window.wrong)], frames: window.frames }))
    assert.ok(frames > 0, 'no frame was looked at')
    assert.deepEqual(wrong, [], `${when}: a card had another page's picture, or one of a page that is gone`)
  }
  const search = grid.locator('.grid-search')
  const typed = (words) => search.first().fill(words)
  await may('one', 'red')
  await may('two', 'green')
  await may('three', 'blue')
  publish('one', 'red')
  publish('two', 'green')
  publish('three', 'blue')
  await seenIn('one', 'red')
  await seenIn('two', 'green')
  await seenIn('three', 'blue')
  // Found, not found and found again, quicker than any picture comes, and in another order
  for (const words of ['Own', 'Own t', 'Own th', 'none such', 'Own two', '']) await typed(words)
  const sort = grid.locator('select.grid-sort')
  const orders = await sort.locator('option').evaluateAll((all) => all.map(({ value }) => value))
  assert.ok(orders.length > 1, 'the grid is sorted in one way only')
  for (const order of [...orders, ...orders]) {
    await sort.selectOption(order)
    await sleep(100)
  }
  await seenIn('two', 'green')
  await right('searched and sorted')
  // Deleted, and another page published under its slug: none of the first is seen on the card of the second
  const deleted = (n) => assert.equal(it(['delete', slug(n)]).code, 0, `could not delete ${slug(n)}`)
  deleted('one')
  await gone('one')
  await may('one', 'yellow')
  publish('one', 'yellow')
  await seenIn('one', 'yellow')
  // And at once, where the card of the first may still be there for a moment
  await may('one', 'yellow', 'red')
  deleted('one')
  publish('one', 'red')
  await seenIn('one', 'red')
  await may('one', 'red')
  await sleep(1000)
  await right('published under the slug of a page that was deleted')
  // Deleted while the line is away, with another published meanwhile
  await grid.context().setOffline(true)
  deleted('two')
  await may('four', 'pink')
  publish('four', 'pink')
  await sleep(3000)
  await grid.context().setOffline(false)
  await gone('two')
  await seenIn('four', 'pink')
  await seenIn('three', 'blue')
  await right('deleted while the line was away')
  // Deleted as it is being drawn
  await may('five', 'grey')
  publish('five', 'grey')
  deleted('five')
  await gone('five')
  for (const n of ['one', 'three', 'four']) deleted(n)
  for (const n of ['one', 'three', 'four']) await gone(n)
  await right('deleted')
  // Nothing of any picture is kept by the browser under an address, or where it could be read again
  const kept = await grid.evaluate(async () => ({
    caches: await (globalThis.caches?.keys() ?? []),
    stored: Object.keys(localStorage).filter((key) => /pict|still/i.test(key)),
  }))
  assert.deepEqual(kept, { caches: [], stored: [] }, 'the browser kept something of the pictures')
}
