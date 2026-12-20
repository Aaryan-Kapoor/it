// Two pages on a fresh service. Nobody opens either. The service must have kept both pictures
// before even the first browser is paired. Check what the cards show, including a colour only
// the page's script, given its kept state, could have painted.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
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
      <script>It.onState(s => {
        const pen = document.querySelector('canvas').getContext('2d')
        pen.fillStyle = 'white'
        pen.font = 'bold 72px sans-serif'
        pen.fillText('This week', 460, 185)
        pen.fillStyle = s.ink
        s.values.forEach((n,i) => pen.fillRect(80+i*164,720-n,130,n))
      })</script>`,
    state: { ink: '#54e4ba', values: [150, 340, 230, 490, 240, 375, 320] },
    colour: [84, 228, 186],
    at: [0.5, 0.5],
  },
]

export async function pictures({ it, log, folder, phone = false }) {
  let reached = false
  const outside = createServer((_, response) => {
    reached = true
    response.end()
  })
  await new Promise((resolve, reject) => outside.once('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    const url = `http://127.0.0.1:${outside.address().port}/`
    await checkCards({ it, log, folder, phone, url })
    assert.equal(reached, false, 'a picture reached a separate site')
  } finally {
    outside.close()
  }
}

async function checkCards({ it, log, folder, phone, url }) {
  const cards = pages.map((p) => ({ ...p, slug: phone ? `phone-${p.slug}` : p.slug }))
  const kept = () => log().match(/pictures: drew a page here .*\(kept\)/g)?.length ?? 0
  const before = kept()
  for (const p of cards) {
    const html = `${p.html}<script>
      fetch('${url}').catch(()=>{})
      new Image().src = '${url}'
      It.store.set('copy', true).catch(()=>{})
      It.action('draw').catch(()=>{})
    </script>`
    const made = it(['create', p.title, '--id', p.slug, '--html', html, '--state', JSON.stringify(p.state ?? {})])
    assert.equal(made.code, 0, `could not publish ${p.slug}`)
  }
  if (!phone) {
    const end = Date.now() + 100_000
    while (kept() < before + pages.length && Date.now() < end) await sleep(500)
    assert.ok(kept() >= before + pages.length, 'the service did not keep both pictures before a browser was paired')
  }
  const browser = await (phone && process.platform === 'darwin' ? webkit : chromium).launch()
  try {
    const grid = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1120, height: 740 }, deviceScaleFactor: 2 })
    if (phone) {
      grid.on('pageerror', (e) => console.log('grid error', e.name, e.message.replace(/https?:[^ ]+/g, '[address]').slice(0, 90)))
      grid.on('response', (response) => {
        if (response.status() >= 400) console.log('grid response', response.request().resourceType(), response.status())
      })
      await grid.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (e) => console.log('grid copy refused', e.effectiveDirective))
        window.addEventListener('load', () => {
          if (window !== window.top) console.log('grid copy loaded', typeof window.It, typeof window.__IT__, document.scripts.length)
        })
        window.addEventListener('message', (e) => {
          if (e.data?.type !== 'it:grid') return
          console.log('grid copy ready')
          e.ports[0].addEventListener('message', ({ data }) => {
            if (data?.type === 'it:shot') console.log('grid copy answered', data.ok ? 'drawn' : data.why)
          })
        })
      })
      grid.on('console', (m) => {
        if (m.text().startsWith('grid copy')) console.log(m.text())
      })
    }
    // Even if the grid could draw them itself, it gets no page documents in this check.
    if (!phone)
      await grid.route('**/*', (route) =>
        route.request().resourceType() === 'document' && route.request().frame() !== grid.mainFrame() ? route.abort() : route.continue(),
      )
    const site = it(['site', '--no-open'])
    assert.ok(site.json?.url, 'the service gave no pairing address')
    await grid.goto(site.json.url).catch(() => {
      throw new Error('could not reach the site')
    })
    for (const p of cards) {
      const cover = grid.locator(`a.cover[href="/p/${p.slug}"]`)
      const canvas = cover.locator('canvas.card-still[data-drawn]')
      try {
        await canvas.waitFor({ timeout: 45000 })
      } catch (err) {
        console.log(
          'cards, pictures, drawn',
          await grid.locator('a.cover').count(),
          await grid.locator('canvas.card-still').count(),
          await grid.locator('canvas.card-still[data-drawn]').count(),
        )
        throw err
      }
      const colour = await canvas.evaluate((el, [x, y]) => {
        const pixel = el.getContext('2d').getImageData(el.width * x, el.height * y, 1, 1)
        return [...pixel.data.slice(0, 3)]
      }, p.at)
      assert.ok(
        p.colour.every((v, i) => Math.abs(v - colour[i]) < 24),
        `${p.slug} showed ${colour}`,
      )
      assert.deepEqual(it(['state', p.slug]).json?.state, p.state ?? {}, 'a copy changed the saved state')
      const actions = it(['actions', '--id', p.slug])
      assert.deepEqual(JSON.parse(actions.said), [], 'a copy sent an action')
      await cover.screenshot({ path: path.join(folder, `${p.slug}.png`), animations: 'disabled' })
    }
  } finally {
    await browser.close()
  }
}
