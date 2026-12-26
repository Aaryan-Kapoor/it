// A still copy of a page, in Chromium and in Firefox themselves: It's own document, which draws a
// page's picture from what of the page runs nothing, under the still copy's policy. What a browser
// lays out and draws, and which requests it makes, is the browser's own work, which no stand-in
// for one does. The copy is served here as the content service serves it, framed by a page that
// stands in for the site, and a third server, elsewhere, notes every request that reaches it.
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { deflateSync } from 'node:zlib'
import { PICTURE, STILL_SANDBOX } from '@it/protocol'
import { type Browser, type BrowserType, chromium, firefox, webkit } from 'playwright'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { stillDocument, stillPolicy } from './src/index'
import { STILL, STILL_VERSION } from './src/runtime.generated'
import { prepareStill } from './src/still'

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
  if (!here(type)) console.log(`  skip  what ${name} draws of a still copy of a page: ${why}`)
}

/** A picture of one colour, as a PNG file. */
function png(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const crc = (buf: Buffer) => {
    let c = ~0
    for (const byte of buf) {
      c ^= byte
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
    return ~c >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'ascii')
    data.copy(out, 8)
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())])
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** The pages served, by name: what a page holds, and what of the page's state the site gives its copy. */
const PAGES = (away: string): Record<string, { files: Record<string, string | Buffer>; state: unknown }> => ({
  // A page as an agent writes one: its own stylesheet and picture, places for its state, and what
  // would reach elsewhere or run, were any of it run or loaded. A page with a script that runs is
  // not drawn at all (`drawn`)
  board: {
    files: {
      'index.html': `<!doctype html><html><head>
        <meta http-equiv="refresh" content="0; url=${away}/refresh">
        <link rel="stylesheet" href="board.css"><link rel="stylesheet" href="${away}/sheet.css">
        <link rel="preload" href="${away}/preload" as="image"><link rel="prefetch" href="${away}/prefetch">
        <style>@import url("${away}/import.css"); #far { background: url("${away}/bg.png") }</style>
      </head><body>
        <div id="red"></div>
        <img id="mark" src="green.png"><img src="${away}/img.png"><img src="none.png" onerror="fetch('${away}/onerror')">
        <h1 data-it-bind="title">Waiting</h1>
        <div id="blue" data-it-show="ready"></div><div id="yellow" data-it-show="!ready"></div>
        <a href="${away}/link">a link</a><div id="far"></div>
        <form action="${away}/form"><input autofocus onfocus="fetch('${away}/focus')"></form>
        <script type="application/json">{"away": "${away}/data"}</script>
      </body></html>`,
      'board.css':
        'body { margin: 0; background: #fff } #red { position: absolute; left: 0; top: 0; width: 400px; height: 400px; background: rgb(255, 0, 0) } #mark { position: absolute; left: 400px; top: 0; width: 400px; height: 400px } #blue, #yellow { position: absolute; left: 800px; top: 0; width: 480px; height: 400px } #blue { background: rgb(0, 0, 255) } #yellow { background: rgb(255, 255, 0) } h1 { position: absolute; top: 420px }',
      'green.png': png(4, 4, [0, 255, 0]),
    },
    state: { title: 'Deploy', ready: true },
  },
  // No text or image elements: all the colour comes from CSS
  painted: {
    files: {
      'index.html': '<!doctype html><link rel="stylesheet" href="paint.css"><body><div style="height:400px;background:red"></div><div></div></body>',
      'paint.css': 'body { margin: 0 } div { height: 400px; background: blue }',
    },
    state: {},
  },
  // A page whose look its script makes, which no copy runs
  drawn: {
    files: {
      'index.html': `<!doctype html><body><div id="app"></div><script>fetch('${away}/drawn'); document.getElementById('app').innerHTML = '<h1>42</h1>'</script></body>`,
    },
    state: {},
  },
  // A page that comes in as it opens, a part at a time, over seconds: kept where it ends, kept there from the start, and
  // left as it is without its animation; and one that never ends
  entering: {
    files: {
      'index.html': `<!doctype html><style>
        body { margin: 0; background: rgb(255, 255, 255) } div { position: absolute; top: 0; width: 320px; height: 400px; background: rgb(255, 0, 0) }
        @keyframes up { from { opacity: 0; transform: translateY(900px) } to { opacity: 1; transform: none } }
        @keyframes pulse { from { background: rgb(0, 0, 255) } to { background: rgb(0, 0, 250) } }
        #a { left: 0; opacity: 0; animation: up 2s ease 1s forwards } #b { left: 320px; animation: up 3s both } #c { left: 640px; animation: up 3s backwards }
        #d { left: 960px; animation: pulse 1s infinite alternate }
      </style><body><div id="a"></div><div id="b"></div><div id="c"></div><div id="d"></div></body>`,
    },
    state: {},
  },
  // What does not come in as the page opens, each red until it moves and blue at its end: a card that is turned with a tap, which
  // is paused until then; the bar of a timer; and a slide that gives way to the next
  waiting: {
    files: {
      'index.html': `<!doctype html><style>
        body { margin: 0; background: rgb(255, 255, 255) } div { position: absolute; top: 0; width: 400px; height: 400px; background: rgb(255, 0, 0) }
        @keyframes turn { to { background: rgb(0, 0, 255) } } @keyframes late { 80% { background: rgb(255, 0, 0) } to { background: rgb(0, 0, 255) } }
        #a { left: 0; animation: turn 0.6s forwards paused } #b { left: 400px; animation: late 30s forwards } #c { left: 800px; animation: late 4s forwards }
      </style><body><div id="a"></div><div id="b"></div><div id="c"></div></body>`,
    },
    state: {},
  },
  // A page far longer than a screen: only its top is drawn
  long: {
    files: {
      'index.html': `<!doctype html><body style="margin:0"><div style="height:800px;background:rgb(255,0,0)"></div>${'<p>line</p>'.repeat(2000)}<div style="height:800px;background:rgb(0,0,255)"></div></body>`,
    },
    state: {},
  },
})

const listen = async (server: http.Server, port = 0): Promise<number | null> =>
  new Promise((resolve) => {
    server.once('error', () => resolve(null))
    server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })

describe.each(BROWSERS)('a still copy of a page, as %s draws it', (_name, type) => {
  let browser: Browser
  const servers: http.Server[] = []
  let site = ''
  let pagesAt = ''
  /** What reached the server elsewhere. */
  const reached: string[] = []
  beforeAll(async () => {
    if (!here(type)) return
    const elsewhere = http.createServer((req, res) => {
      reached.push(req.url ?? '')
      res.writeHead(200, { 'access-control-allow-origin': '*' }).end('reached')
    })
    const away = `http://127.0.0.1:${await listen(elsewhere)}`
    const pages = PAGES(away)
    let base = 0
    // The pages' port, as the content service answers for a still copy: It's own document in the
    // place of the page's first one, and the page's files, each under the still copy's policy
    const content = http.createServer((req, res) => {
      const policy = (nonce?: string) => stillPolicy(base, req.headers.host ?? null, false, nonce)
      const says = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }
      if (req.url === `/__it/still.${STILL_VERSION}.js`) return res.writeHead(200, { ...says, 'content-type': 'text/javascript' }).end(STILL)
      // What the still copy is given of the page, read here as the content service reads it
      const asked = /^\/s\/([a-z]+)\/__it\/still$/.exec(req.url ?? '')?.[1]
      if (asked && pages[asked])
        return res
          .writeHead(200, { ...says, 'content-security-policy': policy(), 'content-type': 'application/json' })
          .end(JSON.stringify(prepareStill(String(pages[asked].files['index.html']))))
      const [, name, file] = /^\/s\/([a-z]+)\/v\/1\/(.+)$/.exec(req.url ?? '') ?? []
      const held = name ? pages[name]?.files[file!] : undefined
      if (held === undefined) return res.writeHead(404, { ...says, 'content-security-policy': policy() }).end()
      if (file === 'index.html' && (req.headers.accept ?? '').includes('text/html')) {
        const nonce = randomBytes(24).toString('base64url')
        return res.writeHead(200, { ...says, 'content-security-policy': policy(nonce), 'content-type': 'text/html' }).end(stillDocument(site, nonce))
      }
      const kind = file!.endsWith('.css') ? 'text/css' : file!.endsWith('.png') ? 'image/png' : 'text/html'
      res.writeHead(200, { ...says, 'content-security-policy': policy(), 'content-type': kind }).end(held)
    })
    const front = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><body></body>'))
    servers.push(elsewhere, content, front)
    for (let tries = 0; tries < 20 && !site; tries++) {
      base = (await listen(front)) ?? 0
      if (base && (await listen(content, base + 1))) site = `http://localhost:${base}`
      else await new Promise<void>((resolve) => front.close(() => resolve()))
    }
    pagesAt = `http://localhost:${base + 1}`
    browser = await type.launch({ timeout: 0 })
    // The first page a browser shows can take Firefox on Windows most of the time a test is
    // given, so one is shown here, where there is time for it
    const first = await browser.newPage()
    try {
      await first.goto(site, { timeout: 0 })
    } finally {
      await first.close()
    }
  }, 300_000)
  afterAll(async () => {
    try {
      await browser?.close()
    } finally {
      for (const s of servers) {
        s.closeAllConnections()
        await new Promise<void>((resolve) => s.close(() => resolve()))
      }
    }
  }, 120_000)

  /** Frames a still copy of the page by that name as the site does, and asks it for the page's picture: what it answered, and the colour at each point asked about. */
  async function draw(name: string, points: [number, number][] = []) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } })
    onTestFinished(() => context.close())
    const tab = await context.newPage()
    const requests: string[] = []
    // What the browser had answered. It is said to ask for more than that, as it begins each
    // request: one the copy's policy stops then fails, and is no request made
    context.on('requestfinished', (r) => requests.push(r.url()))
    await tab.goto(site)
    const state = PAGES('')[name]!.state
    const said = await tab.evaluate(
      async ({ address, sandbox, width, height, across, state, points }) => {
        const frame = document.createElement('iframe')
        frame.setAttribute('sandbox', sandbox)
        frame.style.cssText = `position:fixed;left:0;top:0;width:${across}px;height:${(across * height) / width}px;border:0;opacity:0`
        const channel = new MessageChannel()
        const answer = new Promise<{ ok: boolean; why?: string; colours?: number[][] }>((resolve) => {
          channel.port1.onmessage = (m) => {
            if (m.data?.type !== 'it:shot') return
            if (!m.data.ok) return resolve({ ok: false, why: m.data.why })
            const picture = m.data.picture as ImageBitmap
            const canvas = document.createElement('canvas')
            canvas.width = picture.width
            canvas.height = picture.height
            const to = canvas.getContext('2d')!
            to.drawImage(picture, 0, 0)
            resolve({
              ok: picture.width === width && picture.height === height,
              colours: points.map(([x, y]) => [...to.getImageData(x, y, 1, 1).data.slice(0, 3)]),
            })
          }
          setTimeout(() => resolve({ ok: false, why: 'no answer' }), 25_000)
        })
        let given = false
        window.addEventListener('message', (e) => {
          if (e.source !== frame.contentWindow || e.data?.type !== 'it:hello' || given) return
          given = true
          ;(e.source as Window).postMessage({ type: 'it:port', v: 2 }, '*', [channel.port2])
          channel.port1.postMessage({ type: 'it:state', state, revision: 1 })
          channel.port1.postMessage({ type: 'it:shoot', requestId: 'one', width, height })
        })
        frame.src = address
        document.body.appendChild(frame)
        return answer
      },
      { address: `${pagesAt}/s/${name}/v/1/index.html`, sandbox: STILL_SANDBOX, ...PICTURE, state, points },
    )
    await new Promise((resolve) => setTimeout(resolve, 500))
    return { said, requests }
  }
  const near = (got: number[] | undefined, want: number[]) => got?.every((v, i) => Math.abs(v - want[i]!) <= 24) === true

  test.skipIf(!here(type))(
    'draws a page as it is written, with its own stylesheet and picture and its kept state, and runs and loads nothing else',
    async () => {
      // Points in the picture, which is the copy's top at the picture's scale: the red box, the page's own green picture, and the blue box its state shows
      const at = (x: number, y: number): [number, number] => [
        Math.round((x * PICTURE.width) / PICTURE.across),
        Math.round((y * PICTURE.width) / PICTURE.across),
      ]
      const { said, requests } = await draw('board', [at(200, 200), at(600, 200), at(1000, 200)])
      expect(said.ok).toBe(true)
      const [red, green, blue] = said.colours!
      expect([near(red, [255, 0, 0]), near(green, [0, 255, 0]), near(blue, [0, 0, 255])]).toEqual([true, true, true])
      // Nothing reached elsewhere, nothing the page would run ran, and the browser was answered by nothing but the site and the page's own files
      expect(reached).toEqual([])
      expect(requests.filter((r) => !r.startsWith(site) && !r.startsWith(pagesAt) && !r.startsWith('data:') && !r.startsWith('blob:'))).toEqual([])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'draws a page painted entirely by CSS',
    async () => {
      const { said } = await draw('painted', [
        [320, 10],
        [320, PICTURE.height - 10],
      ])
      expect(said.ok).toBe(true)
      expect(near(said.colours?.[0], [255, 0, 0])).toBe(true)
      expect(near(said.colours?.[1], [0, 0, 255])).toBe(true)
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'draws nothing of a page whose look its script makes, and runs none of it',
    async () => {
      const { said } = await draw('drawn')
      expect(said).toEqual({ ok: false, why: 'scripted' })
      expect(reached).toEqual([])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'draws a page that fades or slides in as it opens where it comes to rest, and not nearly empty',
    async () => {
      const { said } = await draw('entering', [
        [100, 100],
        [300, 100],
        [500, 100],
        [700, 100],
      ])
      expect(said.colours?.map((c, i) => near(c, i < 3 ? [255, 0, 0] : [0, 0, 255]))).toEqual([true, true, true, true])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'draws a card to be turned, the bar of a timer and the first slide of a show as they stand, and not at their end',
    async () => {
      const { said } = await draw('waiting', [
        [125, 100],
        [375, 100],
        [625, 100],
      ])
      expect(said.colours?.map((c) => near(c, [255, 0, 0]))).toEqual([true, true, true])
    },
    60_000,
  )

  test.skipIf(!here(type))(
    'draws only the top of a page far longer than a screen',
    async () => {
      const { said } = await draw('long', [
        [320, 10],
        [320, PICTURE.height - 10],
      ])
      expect(said.ok).toBe(true)
      expect(said.colours!.every((c) => near(c, [255, 0, 0]))).toBe(true)
      expect(reached).toEqual([])
    },
    60_000,
  )
})
