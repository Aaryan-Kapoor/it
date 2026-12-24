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
    if (by === 'service') assert.deepEqual(copies, [], 'the grid drew what the service can')
  } finally {
    await browser.close()
  }
}
