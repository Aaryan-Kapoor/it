// What the script It puts in every page does to the links and forms a page follows, in Chromium
// and in Firefox themselves: which window a target finds, and whether a window keeps a hold on the
// page that opened it, are the browser's own to decide, which no stand-in for one does. The page is
// shown here as a document of its own, and another server stands in for another site.
import { existsSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Browser, type BrowserType, chromium, firefox, type Page, webkit } from 'playwright'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { RUNTIME } from './src/runtime.generated'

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
  if (!here(type)) console.log(`  skip  where ${name} follows a page's links: ${why}`)
}

/** A page with It in it, and whatever the test puts in its body. */
const page = (body: string) => `<!doctype html><html><head>
<script>window.__IT__ = { app: location.origin, id: 'links', version: 1, keep: '/keep' }</script>
<script src="/runtime.js"></script>
</head><body>${body}</body></html>`

const serve = (answer: (url: string) => string) =>
  new Promise<{ server: http.Server; origin: string }>((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/runtime.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(RUNTIME)
      if (req.url === '/keep') return res.writeHead(204).end()
      const type = req.url?.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8'
      res.writeHead(200, { 'content-type': type }).end(answer(req.url ?? '/'))
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }))
  })

describe.each(BROWSERS)('a link or a form a page follows, in %s', (_name, type) => {
  let browser: Browser
  const servers: http.Server[] = []
  let home = ''
  let away = ''
  const pages = new Map<string, string>()
  beforeAll(async () => {
    if (!here(type)) return
    const it = await serve((url) => pages.get(url) ?? page(''))
    const other = await serve(() => '<!doctype html><p>another site</p>')
    servers.push(it.server, other.server)
    home = it.origin
    // Another site, at another port: another origin
    away = other.origin
    browser = await type.launch({ timeout: 0 })
    // The first page a browser shows, and the first window it opens, can take Firefox on Windows
    // most of the time a test is given, so one of each is shown here, where there is time for it
    pages.set('/warm.html', page(`<a id="go" href="${away}/warm" target="_blank">go</a>`))
    const context = await browser.newContext()
    try {
      const tab = await context.newPage()
      await tab.goto(`${home}/warm.html`, { timeout: 0 })
      const [popup] = await Promise.all([context.waitForEvent('page', { timeout: 0 }), tab.click('#go', { timeout: 0 })])
      await popup.waitForLoadState('load', { timeout: 0 })
    } finally {
      await context.close()
      pages.delete('/warm.html')
    }
  }, 300_000)
  afterAll(async () => {
    try {
      await browser?.close()
    } finally {
      for (const server of servers) {
        server.closeAllConnections()
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    }
  }, 120_000)

  /** Opens a page with this body, clicks `#go` as a person would, and says whether the window that opened has a hold on the page. */
  async function opened(body: string): Promise<{ opener: boolean; url: string }> {
    const path = `/${pages.size}.html`
    pages.set(path, page(body.replaceAll('AWAY', away)))
    const context = await browser.newContext()
    try {
      const tab: Page = await context.newPage()
      await tab.goto(home + path)
      const [popup] = await Promise.all([context.waitForEvent('page', { timeout: 15_000 }), tab.click('#go')])
      await popup.waitForLoadState()
      return { opener: await popup.evaluate(() => window.opener !== null), url: popup.url() }
    } finally {
      await context.close()
    }
  }

  test.skipIf(!here(type))('a target with spaces around a frame’s name finds no frame, and opens a tab of its own with no hold on the page', async () => {
    const said = await opened('<iframe name="inside"></iframe><a id="go" href="AWAY/a" target=" inside ">out</a>')
    expect(said).toEqual({ opener: false, url: `${away}/a` })
  })

  test.skipIf(!here(type))('a form whose submit handler aims it at a window and asks for a hold, sent by script from a click, opens with no hold', async () => {
    const said = await opened(
      `<form id="form" action="AWAY/f"></form><button id="go" type="button">go</button>
       <script>
         const form = document.getElementById('form')
         form.addEventListener('submit', (e) => {
           form.target = 'fresh'
           form.setAttribute('rel', 'opener')
           e.stopPropagation()
         })
         document.getElementById('go').addEventListener('click', () => form.requestSubmit())
       </script>`,
    )
    expect(said).toEqual({ opener: false, url: `${away}/f?` })
  })

  test.skipIf(!here(type))('a form with no target of its own goes to the page’s `<base target>` with no hold on the page', async () => {
    const said = await opened(`<base target="fresh"><form action="AWAY/b"><button id="go">go</button></form>`)
    expect(said).toEqual({ opener: false, url: `${away}/b?` })
  })

  test.skipIf(!here(type))(
    'a link in a closed shadow root that its own handler sends to another site, with a hold, and stops there, opens with no hold',
    async () => {
      const said = await opened(
        `<div id="host"></div><button id="go" type="button">go</button>
       <script>
         const root = document.getElementById('host').attachShadow({ mode: 'closed' })
         root.innerHTML = '<a id="inner" href="#here">here</a>'
         const link = root.getElementById('inner')
         link.addEventListener('click', (e) => {
           link.href = 'AWAY/s'
           link.target = 'fresh'
           link.rel = 'opener'
           e.stopPropagation()
         })
         document.getElementById('go').addEventListener('click', () => link.click())
       </script>`,
      )
      expect(said).toEqual({ opener: false, url: `${away}/s` })
    },
  )

  test.skipIf(!here(type))(
    'a `<base target>` a link’s own handler puts in, before the link is clicked by script, gives the window it opens no hold on the page',
    async () => {
      const said = await opened(
        `<a id="inner" href="/file.html">a file of the page’s</a><button id="go" type="button">go</button>
       <script>
         const link = document.getElementById('inner')
         link.addEventListener('click', (e) => {
           document.head.insertAdjacentHTML('beforeend', '<base target="fresh">')
           e.stopPropagation()
         })
         document.getElementById('go').addEventListener('click', () => link.click())
       </script>`,
      )
      expect(said).toEqual({ opener: false, url: `${home}/file.html` })
    },
  )

  test.skipIf(!here(type))(
    'a link to another site is left to the page’s frame where the `<base target>` the browser goes by names it, and only there',
    async () => {
      pages.set('/base.html', page('<div id="old"></div><iframe name="inside"></iframe>'))
      const context = await browser.newContext()
      try {
        const tab = await context.newPage()
        await tab.goto(`${home}/base.html`)
        const said = await tab.evaluate(async (away) => {
          const old = document.getElementById('old')!
          const base = (ns = 'http://www.w3.org/1999/xhtml') => {
            const el = document.createElementNS(ns, 'base')
            el.setAttribute('target', 'inside')
            return el
          }
          const said: [string, string | null][] = []
          /** The target of a link put in now, once the script has seen it. */
          const link = async (when: string) => {
            old.insertAdjacentHTML('beforeend', `<a href="${away}/x">out</a>`)
            await new Promise((done) => setTimeout(done))
            said.push([when, old.lastElementChild!.getAttribute('target')])
          }
          const svg = 'http://www.w3.org/2000/svg'
          old.appendChild(document.createElementNS(svg, 'svg')).append(base(svg))
          await link('one that is drawn')
          const late = base()
          old.append(late)
          await link('one come late')
          late.remove()
          await link('that one taken away')
          return said
        }, away)
        expect(said).toEqual([
          ['one that is drawn', '_blank'],
          ['one come late', null],
          ['that one taken away', '_blank'],
        ])
      } finally {
        await context.close()
      }
    },
  )

  test.skipIf(!here(type))('a form sent by a button that names a window, whose formdata handler asks for a hold, opens with no hold', async () => {
    const said = await opened(
      `<form id="form" target="_self" action="AWAY/d"><button id="go" formtarget="fresh">send</button></form>
       <script>
         const form = document.getElementById('form')
         form.onformdata = () => {
           form.rel = 'opener'
         }
       </script>`,
    )
    expect(said).toEqual({ opener: false, url: `${away}/d?` })
  })

  test.skipIf(!here(type))('a form written into a closed shadow root and sent at once, aimed at a window with a hold, opens with no hold', async () => {
    const said = await opened(
      `<div id="host"></div><button id="go" type="button">go</button>
       <script>
         document.getElementById('go').addEventListener('click', () => {
           const root = document.getElementById('host').attachShadow({ mode: 'closed' })
           root.innerHTML = '<form action="AWAY/r" target="fresh" rel="opener"></form>'
           root.querySelector('form').requestSubmit()
         })
       </script>`,
    )
    expect(said).toEqual({ opener: false, url: `${away}/r?` })
  })

  test.skipIf(!here(type))(
    'a link given a hold by an attribute name that only turns into `rel` when the browser makes it a string opens with no hold',
    async () => {
      const said = await opened(
        `<a id="inner" href="/named.html" target="fresh">a file of the page’s</a><button id="go" type="button">go</button>
       <script>
         const link = document.getElementById('inner')
         link.addEventListener('click', (e) => {
           link.setAttribute({ toString: () => 'rel' }, 'opener')
           e.stopPropagation()
         })
         document.getElementById('go').addEventListener('click', () => link.click())
       </script>`,
      )
      expect(said).toEqual({ opener: false, url: `${home}/named.html` })
    },
  )

  test.skipIf(!here(type))(
    'a link and a form in an open root that `setHTMLUnsafe` declares, followed by a click or a send the page makes there, open with no hold',
    async () => {
      const link = await opened(
        `<div id="host"></div><button id="go" type="button">go</button>
       <script>
         document.getElementById('go').addEventListener('click', () => {
           const host = document.getElementById('host')
           host.setHTMLUnsafe('<div><template shadowrootmode="open"><a href="/dest" target="fresh">out</a></template></div>')
           host.firstElementChild.shadowRoot.querySelector('a').dispatchEvent(new MouseEvent('click', { bubbles: true }))
         })
       </script>`,
      )
      expect(link).toEqual({ opener: false, url: `${home}/dest` })
      const form = await opened(
        `<div id="host"></div><button id="go" type="button">go</button>
       <script>
         document.getElementById('go').addEventListener('click', () => {
           const host = document.getElementById('host')
           host.setHTMLUnsafe('<div><template shadowrootmode="open"><form action="/sent" target="fresh" rel="opener"></form></template></div>')
           host.firstElementChild.shadowRoot.querySelector('form').requestSubmit()
         })
       </script>`,
      )
      expect(form).toEqual({ opener: false, url: `${home}/sent?` })
    },
  )

  test.skipIf(!here(type))(
    'a link in an open root the page’s own markup declares, clicked there by the page’s script as it loads, opens with no hold',
    async () => {
      const said = await opened(
        `<div id="host"><template shadowrootmode="open"><a id="inner" href="/declared" target="fresh">out</a></template></div>
       <button id="go" type="button">go</button>
       <script>
         const link = document.getElementById('host').shadowRoot.getElementById('inner')
         document.getElementById('go').addEventListener('click', () => link.dispatchEvent(new MouseEvent('click', { bubbles: true })))
       </script>`,
      )
      expect(said).toEqual({ opener: false, url: `${home}/declared` })
    },
  )

  test.skipIf(!here(type))('a link the page writes into its document once it has loaded, and clicks at once, opens with no hold', async () => {
    const said = await opened(
      `<button id="go" type="button">go</button>
       <script>
         document.getElementById('go').addEventListener('click', () => {
           document.write('<a id="out" href="/written" target="fresh">out</a>')
           document.getElementById('out').dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }))
           document.close()
         })
       </script>`,
    )
    expect(said).toEqual({ opener: false, url: `${home}/written` })
  })

  test.skipIf(!here(type))('a link written into the document once it has loaded, clicked by a script written with it, opens with no hold', async () => {
    const said = await opened(
      `<button id="go" type="button">go</button>
       <script>
         document.getElementById('go').addEventListener('click', () => {
           document.write('<a id="out" href="/written" target="fresh" rel="opener">out</a><scr' + 'ipt>document.getElementById("out").dispatchEvent(new MouseEvent("click", { bubbles: true }))</scr' + 'ipt>')
           document.close()
         })
       </script>`,
    )
    expect(said).toEqual({ opener: false, url: `${home}/written` })
  })

  test.skipIf(!here(type))('a link in an open root written into the document once it has loaded, clicked there at once, opens with no hold', async () => {
    const said = await opened(
      `<button id="go" type="button">go</button>
       <script>
         document.getElementById('go').addEventListener('click', () => {
           document.write('<div id="host"><template shadowrootmode="open"><a href="/written-root" target="fresh" rel="opener">out</a></template></div>')
           document.getElementById('host').shadowRoot.querySelector('a').dispatchEvent(new MouseEvent('click', { bubbles: true }))
           document.close()
         })
       </script>`,
    )
    expect(said).toEqual({ opener: false, url: `${home}/written-root` })
  })

  test.skipIf(!here(type))('a link and a form in the copied root of a host copied or brought in, filled and followed at once, open with no hold', async () => {
    const page = (how: string, inside: string, follow: string) =>
      `<div id="host"></div><button id="go" type="button">go</button>
       <script>
         document.getElementById('host').attachShadow({ mode: 'open', clonable: true })
         document.getElementById('go').addEventListener('click', () => {
           const copy = ${how}
           copy.shadowRoot.innerHTML = '${inside}'
           document.body.append(copy)
           ${follow}
         })
       </script>`
    const cloned = await opened(
      page(
        "document.getElementById('host').cloneNode(true)",
        '<a href="/cloned" target="fresh" rel="opener">out</a>',
        "copy.shadowRoot.querySelector('a').dispatchEvent(new MouseEvent('click', { bubbles: true }))",
      ),
    )
    expect(cloned).toEqual({ opener: false, url: `${home}/cloned` })
    const imported = await opened(
      page(
        "document.importNode(document.getElementById('host'), true)",
        '<form action="/imported" target="fresh" rel="opener"></form>',
        "copy.shadowRoot.querySelector('form').requestSubmit()",
      ),
    )
    expect(imported).toEqual({ opener: false, url: `${home}/imported?` })
  })

  test.skipIf(!here(type))('a root whose document was opened again, its host put back after, still keeps its links from holding the page', async () => {
    const said = await opened(
      `<div id="host"></div><button id="go" type="button">go</button>
       <script>
         const host = document.getElementById('host')
         const root = host.attachShadow({ mode: 'closed' })
         document.getElementById('go').addEventListener('click', () => {
           document.open()
           document.write('<body></body>')
           document.close()
           document.body.append(host)
           root.innerHTML = '<a href="/reopened" target="fresh" rel="opener">out</a>'
           root.querySelector('a').dispatchEvent(new MouseEvent('click', { bubbles: true }))
         })
       </script>`,
    )
    expect(said).toEqual({ opener: false, url: `${home}/reopened` })
  })

  test.skipIf(!here(type))(
    'a form in an open root written into the document with a script that sends it, while the writing goes on, opens with no hold',
    async () => {
      const said = await opened(
        `<button id="go" type="button">go</button>
       <script>
         document.getElementById('go').addEventListener('click', () => {
           document.write('<div id="host"><template shadowrootmode="open"><form id="f" action="/written-form" target="fresh" rel="opener"></form></template></div>'
             + '<scr' + 'ipt>document.getElementById("host").shadowRoot.getElementById("f").requestSubmit()</scr' + 'ipt>')
           document.close()
         })
       </script>`,
      )
      expect(said).toEqual({ opener: false, url: `${home}/written-form?` })
    },
  )

  // WebKit opens no window at all for this one, so there is none that could hold the page
  test.skipIf(!here(type) || type === webkit)(
    'a form in an open root written into a document of its own, brought into the page and sent at once, opens with no hold',
    async () => {
      const said = await opened(
        `<button id="go" type="button">go</button>
       <script>
         document.getElementById('go').addEventListener('click', () => {
           const other = Document.parseHTMLUnsafe('')
           other.open()
           other.write('<div id="host"><template shadowrootmode="open"><form id="f" action="/other-form" target="fresh" rel="opener"></form></template></div>')
           const host = other.getElementById('host')
           document.body.append(host)
           host.shadowRoot.getElementById('f').requestSubmit()
         })
       </script>`,
      )
      expect(said).toEqual({ opener: false, url: `${home}/other-form?` })
    },
  )

  test.skipIf(!here(type))('a deferred script that writes to the page once it is parsed leaves the page as it was, as the browser does', async () => {
    pages.set('/defer-write.js', "document.write('<p id=written>written</p>')")
    const path = '/defer-page.html'
    pages.set(path, page('<p id="kept">kept</p><script defer src="/defer-write.js"></script>'))
    const context = await browser.newContext()
    try {
      const tab = await context.newPage()
      await tab.goto(home + path)
      await tab.waitForLoadState('load')
      await tab.waitForTimeout(200)
      expect(await tab.evaluate(() => [document.getElementById('kept')?.textContent ?? null, document.getElementById('written'), document.readyState])).toEqual(
        ['kept', null, 'complete'],
      )
    } finally {
      await context.close()
    }
  })

  test.skipIf(!here(type))(
    'a document written whole once the page has loaded is as the browser makes it: the mode its doctype gives it, its own head, and nothing of It’s',
    async () => {
      const path = '/rewritten.html'
      pages.set(path, page('<button id="go" type="button">go</button>'))
      const context = await browser.newContext()
      try {
        const tab = await context.newPage()
        await tab.goto(home + path)
        await tab.waitForLoadState('load')
        const said = await tab.evaluate(() => {
          document.write('<!-- first --><!doctype html><html><head id="head" data-said="yes"></head><body><p id="p">whole</p></body></html>')
          document.close()
          return [document.compatMode, document.getElementById('p')?.textContent ?? null, document.head.id, document.head.dataset.said, document.scripts.length]
        })
        expect(said).toEqual(['CSS1Compat', 'whole', 'head', 'yes', 0])
      } finally {
        await context.close()
      }
    },
  )
})
