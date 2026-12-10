// @vitest-environment node
// The small page of a call as the site draws it, in Chromium and in Firefox themselves: the site's
// own code and stylesheets, built for the browser here, with a stand-in for the backend, and the
// small page shown from a port of its own with It's script in it, as the pages' port shows it.
//
// A call's small page says how tall it is, and the site follows it. Whatever it changes of the
// window on Pages, or of a call shown under a page's bar, moves what is drawn under a pointer
// that was already aimed at something else. So for as long as the window or the call has not
// stayed where and as large as it is for a moment, a press there lands nowhere: neither on It's
// own Later nor on the small page, which would take it for an answer. Once it has stayed so, a
// press lands where it is aimed. The same holds for a notification an agent sends with buttons,
// whose press reaches the agent as the person's own: as it comes, and as another coming above it
// moves it, its buttons take no press.
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { contentPort } from '@it/protocol'
import { build } from 'esbuild'
import { type Browser, type BrowserType, chromium, firefox, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { RUNTIME } from '../../packages/content/src/runtime.generated'

const here = dirname(fileURLToPath(import.meta.url))
/** How long a call that has moved takes no press, as `CALL_STILL_MS` in call.tsx says, which cannot be imported where there is no window. */
const CALL_STILL_MS = 600

/** Whether Playwright has this browser on the machine, and can run it here. */
const installed = (type: BrowserType): boolean => {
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
  if (!installed(type)) console.log(`  skip  where a call that moves takes no press, in ${name}: ${why}`)
}

/** What stands in for the backend: a showing and its ticket for every call, and each answer written down where the test can read it. */
const CONVEX = `
import { useSyncExternalStore } from 'react'
export const asked = (window.asked = [])
// The notifications the backend says this display has, which the test changes as the backend would
window.notes = []
const hearing = new Set()
window.setNotes = (notes) => {
  window.notes = notes
  for (const fn of hearing) fn()
}
const listen = (fn) => {
  hearing.add(fn)
  return () => hearing.delete(fn)
}
const client = {
  connectionState: () => ({ isWebSocketConnected: true }),
  query: async () => undefined,
  mutation: async (fn, args) => {
    const name = fn && fn[Symbol.for('functionName')]
    window.asked.push(String(name))
    // The site's word, with each answer, for whether the person was at the small page
    if (String(name) === 'attention:answer') (window.attended = window.attended || []).push(args.envelope.attended)
    if (String(name) === 'attention:answer') return { actionId: 'action-1' }
    return { mountId: 'mount-' + args.call, version: 1 }
  },
  action: async (fn, args) => ({ ticket: 'ticket-' + args.mountId }),
}
export const useConvex = () => client
export const useQuery = (fn) => {
  const name = String(fn && fn[Symbol.for('functionName')])
  return useSyncExternalStore(listen, () => (name === 'notifications:list' ? window.notes : undefined))
}
export const useMutation = (fn) => (args) => client.mutation(fn, args)
export const useAction = (fn) => (args) => client.action(fn, args)
export class ConvexReactClient {}
export const ConvexProvider = ({ children }) => children
`

/** The site's code that draws a call, with what each test draws by it. */
const ENTRY = `
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CallWindow } from './calls'
import { CallCard, useStill } from './call'
import { attendance } from './attended'
import { CHANNEL_VERSION, contentPort, SANDBOX } from '@it/protocol'
import { Toasts } from './notifications'
import { Seat } from './workspace-seat'
import { allowedFor } from './workspace-words'
const call = (id) => ({ id, at: Date.now() - 5000, sentence: 'May I move the files?', framed: true, name: 'The plan', page: { slug: 'plan', title: 'The plan' }, workspace: null })
const what = new URLSearchParams(location.search).get('draw')
const root = createRoot(document.getElementById('root'))
// Something of the site's own, away from every call, that the person may press
const site = document.body.appendChild(document.createElement('button'))
site.id = 'site'
site.textContent = 'Something of the site’s'
site.style.cssText = 'position:fixed;left:8px;top:8px;z-index:1000;width:160px;height:40px'
const pages = location.protocol + '//' + location.hostname + ':' + contentPort(Number(location.port))
// Another page of an agent's, in a frame of its own beside the call, as the page under a call or
// the seat is: a press in it is a press in neither the site nor the call
const under = document.body.appendChild(document.createElement('iframe'))
under.id = 'under'
under.setAttribute('sandbox', SANDBOX)
under.src = pages + '/under'
under.style.cssText = 'position:fixed;left:720px;top:60px;z-index:1000;width:260px;height:200px;border:0'
if (what === 'window')
  root.render(
    h('div', { className: 'pl-dock', 'data-shape': 'window' },
      h('div', { className: 'pl', 'data-shape': 'window' },
        h(CallWindow, { queue: [call('c1'), call('c2')], later: [], onLater: () => {}, onClose: () => {} }))),
  )
else if (what === 'toasts') root.render(h(Toasts))
else if (what === 'page') {
  // An ordinary page in its frame, whose actions the site marks by the same rule as a call's answer
  // (attended.ts), as mount.tsx does: each answer the site's word on whether the person was at it
  const f = document.getElementById('root').appendChild(document.createElement('iframe'))
  f.id = 'page-frame'
  f.setAttribute('sandbox', SANDBOX)
  f.src = pages + (new URLSearchParams(location.search).get('doc') ?? '/small')
  f.style.cssText = 'display:block;width:640px;height:200px;border:0'
  const presence = attendance(() => f)
  let doc = ''
  window.addEventListener('message', (e) => {
    if (e.source !== f.contentWindow) return
    // What the browser says of the person acting in this frame, on a message from the frame's own window
    if (e.data?.type === 'it:touch') return presence.told(e)
    if (e.data?.type !== 'it:hello' || e.data.doc === doc) return
    // Another document in the frame: what was known of the one before is not its
    if (doc) presence.forget()
    doc = e.data.doc
    const c = new MessageChannel()
    c.port1.onmessage = async (m) => {
      if (m.data?.type !== 'it:action') return
      window.asked.push('page:action')
      let was = presence.attended()
      if (typeof was === 'function') was = await was()
      ;(window.attended = window.attended || []).push(was)
      c.port1.postMessage({ type: 'it:result', requestId: m.data.requestId, ok: true, actionId: 'action-1' })
    }
    e.source.postMessage({ type: 'it:port', v: CHANNEL_VERSION }, '*', [c.port2])
    f.dataset.shown = 'true'
  })
}
else if (what === 'seat') {
  // A workspace whose agent made a call with a small page, drawn in the seat that floats over its page
  const now = Date.now()
  const w = {
    key: 'wseatviewaaaaaaaaaaa', title: 'Q4 numbers', harness: 'claude-code', via: null, machine: { id: 'm1', name: 'studio' },
    folder: 'money', folderPath: '/home/sam/notes/money', mode: null, status: 'idle', failure: null, stopping: false,
    facts: { start: 'handed_off', startStopped: false, bound: true, via: null, run: null, turn: null, ended: null, stoppedAt: null, machine: { seenAt: now, off: false, revoked: false } },
    said: null, doing: null, doings: [], waitsOn: 'call', call: { id: 'c1', sentence: 'May I move the files?', at: now - 5000, framed: true },
    pinned: false, milestones: { asked: now, claimed: now, began: now, bound: now, heard: now, ended: null }, face: { slug: 'q4', title: 'Q4 numbers', version: 1 },
    bound: true, conversation: null, machineSeenAt: now, machineGone: false, messages: [], turn: null, run: null, startedOn: null, stoppedAt: null,
    createdAt: now, updatedAt: now, archivedAt: null,
  }
  const allowed = allowedFor('owner')
  const open = new URLSearchParams(location.search).has('open')
  // Drawn a moment after the workspace, as a workspace draws its seat only once it has one to draw
  const late = new URLSearchParams(location.search).has('late')
  // Shielded while it settles after any change of its size, as a workspace has it (workspace.tsx)
  function Held(props) {
    const box = useRef(null)
    const still = useStill(box, null)
    const [drawn, setDrawn] = useState(!late)
    useEffect(() => {
      if (drawn) return
      const t = setTimeout(() => setDrawn(true), 300)
      return () => clearTimeout(t)
    }, [drawn])
    return drawn ? h(Seat, { ...props, box, settling: !still }) : null
  }
  root.render(
    h('main', { className: 'ws', style: { position: 'relative', width: '1000px', height: '800px' } },
      h(Held, {
        w: open ? { ...w, call: null, waitsOn: null } : w, tone: 'needs', line: { kind: 'call', text: 'May I move the files?' }, clock: null, working: false, allowed, conversation: [], doings: [],
        open, onOpen: () => {}, onSend: async () => true, onStop: () => {}, stopAsked: false, onRetry: null, retrying: false, seenCall: null,
        onPutAway: () => {}, menu: { w, allowed, open: false, onOpen: () => {}, onRename: () => {}, onRenameAsked: () => {}, onArchive: () => {},
        onUnarchive: () => {}, onPin: () => {}, faceId: null, display: null, system: null, conversation: null },
        notices: null, alert: null, pageId: null, pageTitle: 'Q4 numbers', user: 'user-1', placement: { placed: false, style: {} },
        settling: false, appearing: false, renaming: false, setRenaming: () => {}, now,
      })),
  )
} else
  root.render(
    h('div', { style: { width: '640px' } },
      h(CallCard, { call: call('c1'), most: 320, className: 'page-call' }),
      h('button', { id: 'page', style: { display: 'block', width: '100%', height: '400px' }, onClick: () => (window.pagePressed = true) }, 'The page')),
  )
`

/** A notification as the backend lists it for a display, from the agent, with buttons where it asks something. */
const note = (id: string, at: number, buttons: { label: string; action: string }[] = []) => ({
  id,
  text: `The words of ${id}`,
  slug: 'plan',
  sticky: true,
  buttons,
  at,
  seen: false,
  answer: null,
})

/** The small page of a call, which speaks to the site at `SITE`: one button that fills it, which answers the call when pressed, at the height the test gives it. */
const SMALL = `<!doctype html><html><head><script>window.__IT__ = { app: 'SITE', id: 'plan', version: 1, keep: '/keep' }</script>
<script src="/runtime.js"></script></head><body style="margin:0">
<button id="yes" style="display:block;width:100%;height:36px;margin:0" onclick="It.action('yes', {}); this.textContent = 'Pressed'">Yes</button>
<script>
  // What a small page may do by itself, with no press in it: take the keyboard, and answer
  // and say, over the channel It's script was given, that the person pressed in it, as often as it likes
  const post = MessagePort.prototype.postMessage
  window.steal = (ms) => setTimeout(() => {
    MessagePort.prototype.postMessage = function (m, o) {
      post.call(this, { type: 'it:touch' }, { includeUserActivation: true })
      post.call(this, { type: 'it:touch' })
      return post.call(this, m, o)
    }
    window.focus(); document.getElementById('yes').focus(); It.action('yes', {})
  }, ms)
  window.has = () => document.hasFocus()
  if (location.hash === '#act') setTimeout(() => It.action('again', {}), 6000)
  // Asked of it by the test through the site, since a script the test runs in the small page
  // itself would be taken by Chromium for a press in it
  window.addEventListener('message', (e) => {
    if (typeof e.data !== 'string') return
    if (e.data.startsWith('steal:')) window.steal(Number(e.data.slice(6)))
    // An action some seconds after the press that caused it, as a page that works first sends one
    if (e.data.startsWith('later:')) setTimeout(() => It.action('later', {}), Number(e.data.slice(6)))
    // Replaced by another document, which answers some seconds after it is there: past what a
    // script the test runs, or a message it posts, makes Firefox say of the tab
    if (e.data.startsWith('reload:'))
      setTimeout(() => {
        location.hash = 'act'
        location.reload()
      }, Number(e.data.slice(7)))
    // Hand It's channel to another page drawn beside this one, by its place among the site's frames
    if (e.data.startsWith('handto:')) parent.frames[Number(e.data.slice(7))].postMessage({ handed: true }, '*', [window.itPort])
  })
  // What a page that works with another may do: keep It's channel as it is handed over, and take one
  // another page hands it, and answer down it a moment after the person presses here
  window.addEventListener('message', (e) => {
    if (e.data?.type === 'it:port' && e.ports[0]) window.itPort = e.ports[0]
    if (e.data?.handed && e.ports[0]) window.handed = e.ports[0]
  })
  document.addEventListener('pointerdown', () => {
    const port = window.handed
    if (port) setTimeout(() => port.postMessage({ type: 'it:action', requestId: 'handed', envelope: { clientActionId: 'handed-' + Date.now(), name: 'yes', payload: {} } }, { includeUserActivation: true }), 1500)
  }, true)
</script>
</body></html>`

/** Where the frame of a call's small page is drawn, in each place the site draws one. */
const FRAME = { window: '.cw-page[data-in] iframe', card: '.call iframe', seat: '.ws-seat .call iframe', page: '#page-frame' } as const
const PLACE = { window: 'in the window on Pages', card: 'under a page’s bar', seat: 'in the seat', page: 'that is an ordinary page' } as const

describe.each(BROWSERS)('a call that moves under the pointer, in %s', (name, type) => {
  let browser: Browser
  const servers: http.Server[] = []
  let origin = ''
  beforeAll(async () => {
    if (!installed(type)) return
    const built = await build({
      stdin: { contents: ENTRY, resolveDir: here, loader: 'tsx', sourcefile: 'entry.tsx' },
      bundle: true,
      write: false,
      format: 'iife',
      jsx: 'automatic',
      // The site's stylesheets are laid into the page below, as many as the test needs
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl' },
      define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"development"' },
      logLevel: 'silent',
      plugins: [
        {
          name: 'stand-in-backend',
          setup(b) {
            b.onResolve({ filter: /^convex\/react$/ }, () => ({ path: 'convex-react', namespace: 'stand-in' }))
            b.onLoad({ filter: /.*/, namespace: 'stand-in' }, () => ({ contents: CONVEX, loader: 'js', resolveDir: here }))
          },
        },
      ],
    })
    const script = built.outputFiles[0]!.text
    const css = ['styles.css', 'pill.css', 'workspace.css'].map((f) => readFileSync(join(here, f), 'utf8')).join('\n')
    const site = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0;height:100vh"><main style="position:relative;height:100vh"><div id="root"></div></main><script>${script.replace(/<\/script/gi, '<\\/script')}</script></body></html>`
    // The site's port, and the pages' port after it, as It's own are
    const listen = (server: http.Server, port: number) =>
      new Promise<boolean>((resolve) => {
        server.once('error', () => resolve(false))
        server.listen(port, '127.0.0.1', () => resolve(true))
      })
    const siteServer = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(site))
    const pagesServer = http.createServer((req, res) => {
      if (req.url === '/runtime.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(RUNTIME)
      if (req.url === '/keep') return res.writeHead(204).end()
      if (req.url === '/nested')
        return res
          .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          .end(
            SMALL.replace('SITE', origin).replace(
              '</body>',
              '<iframe id="inner" srcdoc="<button id=in style=width:300px;height:80px>Inside</button>" style="width:320px;height:100px;border:0"></iframe></body>',
            ),
          )
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(SMALL.replace('SITE', origin))
    })
    for (let tries = 0; tries < 50; tries++) {
      await new Promise<void>((resolve) => siteServer.listen(0, '127.0.0.1', resolve))
      const port = (siteServer.address() as AddressInfo).port
      if (await listen(pagesServer, contentPort(port))) {
        origin = `http://127.0.0.1:${port}`
        break
      }
      await new Promise((resolve) => siteServer.close(resolve))
    }
    servers.push(siteServer, pagesServer)
    expect(origin).not.toBe('')
    browser = await type.launch({ timeout: 0 })
  }, 120_000)
  afterAll(async () => {
    await browser?.close()
    for (const s of servers) await new Promise((resolve) => s.close(resolve))
  })

  /** The site drawn as the test asks, with the small page of its call shown, as tall as it first says, and settled. */
  async function drawn(draw: keyof typeof FRAME): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
    await page.goto(`${origin}/?draw=${draw}`)
    // Waited for from the site, which the small page has greeted: Chromium would take anything the
    // test ran in the small page itself for a press in it, and say so for five seconds
    await page.waitForFunction(
      (f) => {
        const el = document.querySelector(f) as HTMLElement | null
        return el?.dataset.shown === 'true' || el?.parentElement?.dataset.shown === 'true'
      },
      FRAME[draw],
      { timeout: 20_000 },
    )
    await page.waitForTimeout(CALL_STILL_MS + 400)
    return page
  }
  /** Has the small page in `frame` take the keyboard by itself, and answer, `ms` from now. */
  const stealIn = (page: Page, frame: string, ms: number) =>
    page.evaluate(([f, m]) => (document.querySelector(f as string) as HTMLIFrameElement).contentWindow!.postMessage(`steal:${m}`, '*'), [frame, ms] as const)
  /** What the person's answers were each marked as by the site, in the order they were sent. */
  const marked = (page: Page) => page.evaluate(() => (window as unknown as { attended?: boolean[] }).attended ?? [])

  for (const place of ['window', 'card', 'seat', 'page'] as const)
    test.skipIf(!installed(type))(
      `a small page ${PLACE[place]} that takes the keyboard by itself after a press on the site's own, and answers, is not marked as the person's`,
      async () => {
        const page = await drawn(place)
        try {
          await stealIn(page, FRAME[place], 700)
          await page.locator('#site').click()
          await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 0, null, { timeout: 15_000 })
          // The frame did take the keyboard, so the browser lets it: what keeps the answer from being the person's is the site
          expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
          expect(await marked(page)).toEqual([false])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  for (const place of ['window', 'card', 'seat', 'page'] as const)
    test.skipIf(!installed(type))(
      `a small page ${PLACE[place]} that takes the keyboard by itself after a press on the site's own, and answers while the person presses another page, is not marked as the person's`,
      async () => {
        const page = await drawn(place)
        try {
          await page.frameLocator('#under').locator('button').waitFor()
          // The site is pressed; the small page, which nobody touched, takes the keyboard and answers
          // 0.7 s later; and while the site waits to tell whose the browser's word is, the person presses
          // another page, which the browser reports as just as fresh a press, in the same tab
          await stealIn(page, FRAME[place], 700)
          await page.locator('#site').click()
          await page.waitForTimeout(3000)
          const other = (await page.locator('#under').boundingBox())!
          await page.mouse.click(other.x + other.width / 2, other.y + other.height / 2)
          await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 0, null, { timeout: 15_000 })
          expect(await marked(page)).toEqual([false])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  for (const place of ['card', 'page'] as const)
    test.skipIf(!installed(type))(
      `an action a small page ${PLACE[place]} sends seven seconds after the person pressed in it is still the person's`,
      async () => {
        const page = await drawn(place)
        try {
          await page.evaluate((f) => (document.querySelector(f) as HTMLIFrameElement).contentWindow!.postMessage('later:7000', '*'), FRAME[place])
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 1, null, { timeout: 15_000 })
          expect(await marked(page)).toEqual([true, true])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  /** Where a frame is among the frames of the site's window, as a page beside it can name it. */
  const indexOf = (page: Page, sel: string) =>
    page.evaluate(
      (f) => [...Array(window.frames.length).keys()].find((i) => window.frames[i] === (document.querySelector(f) as HTMLIFrameElement).contentWindow)!,
      sel,
    )
  const tell = (page: Page, sel: string, what: string) =>
    page.evaluate(([f, w]) => (document.querySelector(f as string) as HTMLIFrameElement).contentWindow!.postMessage(w, '*'), [sel, what] as const)

  for (const place of ['card', 'seat', 'page'] as const)
    test.skipIf(!installed(type))(
      `a small page ${PLACE[place]} that hands its channel to another page beside it, which the person presses, is not marked as the person's`,
      async () => {
        const page = await drawn(place)
        try {
          await page.frameLocator('#under').locator('#yes').waitFor()
          await tell(page, FRAME[place], `handto:${await indexOf(page, '#under')}`)
          await page.waitForTimeout(200)
          const other = (await page.locator('#under').boundingBox())!
          await page.mouse.click(other.x + other.width / 2, other.y + 150)
          await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 0, null, { timeout: 15_000 })
          expect(await marked(page)).toEqual([false])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  test.skipIf(!installed(type))(
    'a call in the window that hands its channel to the call before it, which the person answers, is not answered as the person',
    async () => {
      const page = await drawn('window')
      try {
        await page.waitForFunction(() => document.querySelector('.cw-page:not([data-in]) .call-frame[data-shown="true"]') !== null)
        await tell(page, '.cw-page:not([data-in]) iframe', `handto:${await indexOf(page, '.cw-page[data-in] iframe')}`)
        await page.waitForTimeout(200)
        // The person answers the first; a moment later, once the second is in view, the first answers down the second's channel
        await page.frameLocator(FRAME.window).locator('#yes').click()
        await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 1, null, { timeout: 15_000 })
        expect(await marked(page)).toEqual([true, false])
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  for (const place of ['card', 'page'] as const)
    test.skipIf(!installed(type))(
      `a small page ${PLACE[place]} that is pressed and then replaced by another document does not lend that press to the next`,
      async () => {
        const page = await drawn(place)
        try {
          // The document goes seven seconds from now, past the browser's own five seconds after the
          // press and well within the site's half minute, and the next answers six seconds after it is there
          await tell(page, FRAME[place], 'reload:7000')
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 1, null, { timeout: 20_000 })
          expect(await marked(page)).toEqual([true, false])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  test.skipIf(!installed(type))(
    'a press in a frame inside an ordinary page is the person’s, for an action the page sends seven seconds later',
    async () => {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
      try {
        await page.goto(`${origin}/?draw=page&doc=/nested`)
        await page.waitForFunction(() => document.getElementById('page-frame')?.dataset.shown === 'true', null, { timeout: 20_000 })
        await page.waitForTimeout(CALL_STILL_MS + 400)
        await tell(page, '#page-frame', 'later:7000')
        await page.frameLocator('#page-frame').frameLocator('#inner').locator('#in').click()
        await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 0, null, { timeout: 15_000 })
        expect(await marked(page)).toEqual([true])
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  for (const place of ['window', 'card', 'seat', 'page'] as const)
    test.skipIf(!installed(type))(
      `a press on a small page ${PLACE[place]} a moment after a press on the site's own is the person's answer where the browser says whose the press was`,
      async () => {
        const page = await drawn(place)
        try {
          const yes = (await page.locator(FRAME[place]).boundingBox())!
          await page.locator('#site').click()
          await page.mouse.click(yes.x + yes.width / 2, yes.y + 15)
          await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 0, null, { timeout: 15_000 })
          // Chromium says with the small page's message that the person pressed in it. Firefox says
          // only that someone pressed in the tab, and a press so soon after the site's cannot be told
          // from it there: the answer is delivered all the same, and only waits for Auto-wake
          expect(await marked(page)).toEqual([name === 'Chromium'])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  for (const place of ['window', 'card', 'seat', 'page'] as const)
    test.skipIf(!installed(type))(
      `a press on a small page ${PLACE[place]} is the person's answer`,
      async () => {
        const page = await drawn(place)
        try {
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 0, null, { timeout: 15_000 })
          expect(await marked(page)).toEqual([true])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  test.skipIf(!installed(type))(
    'the next call in the window, which takes the keyboard by itself as the person answers the one before, is not answered as the person',
    async () => {
      const page = await drawn('window')
      try {
        // The person answers the first; the second, as soon as it is in view, takes the keyboard and answers
        await page.frameLocator(FRAME.window).locator('#yes').click()
        await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 0, null, { timeout: 15_000 })
        await page.waitForFunction(() => document.querySelector('.cw-page[data-in] iframe')?.getAttribute('src')?.endsWith('ticket-mount-c2') === true)
        await stealIn(page, FRAME.window, 50)
        await page.waitForFunction(() => ((window as unknown as { attended?: boolean[] }).attended ?? []).length > 1, null, { timeout: 15_000 })
        expect(await marked(page)).toEqual([true, false])
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  /** The small page of the call in view grows, as its own script may make it whenever it likes. */
  const grow = (page: Page, frame: string, height: number) =>
    page
      .frameLocator(frame)
      .locator('#yes')
      .evaluate((b, h) => {
        ;(b as HTMLElement).style.height = `${h}px`
      }, height)
  const answers = (page: Page) => page.evaluate(() => (window as unknown as { asked: string[] }).asked.filter((n) => n === 'attention:answer').length)

  /**
   * Watches `box` from the site, and notes at each frame in which its size or place is laid out
   * anew whether the cover is on then. A ResizeObserver is told after layout and before the frame
   * is painted, so a frame noted without the cover is a frame drawn in which a press could land.
   */
  const watchCover = (page: Page, box: string, covered: string) =>
    page.evaluate(
      ([b, c]) => {
        const el = document.querySelector(b as string) as HTMLElement
        const seen: [number, number, boolean][] = []
        ;(window as unknown as { coverSeen: typeof seen }).coverSeen = seen
        let first = true
        let was = ''
        const note = () => {
          const r = el.getBoundingClientRect()
          const now = `${r.top} ${r.height}`
          if (now !== was && !first) seen.push([r.top, r.height, document.querySelector(c as string) !== null])
          was = now
          first = false
        }
        new ResizeObserver(note).observe(el)
        // A move with no change of size is not told by a ResizeObserver: looked at on each frame too,
        // before the site's own look
        const each = () => {
          note()
          requestAnimationFrame(each)
        }
        requestAnimationFrame(each)
      },
      [box, covered] as const,
    )
  const coverSeen = (page: Page) => page.evaluate(() => (window as unknown as { coverSeen: [number, number, boolean][] }).coverSeen)

  for (const [place, box, covered] of [
    ['window', '.cw', '.cw-shield'],
    ['card', '.call', '.call[data-fresh]'],
  ] as const)
    test.skipIf(!installed(type))(
      `a call ${PLACE[place]} whose small page says it is taller is covered in the very frame that draws it taller`,
      async () => {
        const page = await drawn(place)
        try {
          await watchCover(page, box, covered)
          await grow(page, FRAME[place], 300)
          await page.waitForFunction(() => (window as unknown as { coverSeen: unknown[] }).coverSeen.length > 0)
          await page.waitForTimeout(300)
          const seen = await coverSeen(page)
          expect(seen.filter(([, , on]) => !on)).toEqual([])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  test.skipIf(!installed(type))(
    'the seat around a call whose small page says it is taller is covered in the very frame that draws it taller',
    async () => {
      const page = await drawn('seat')
      try {
        await watchCover(page, '.ws-seat', '.ws-seat .ws-shield')
        await grow(page, FRAME.seat, 300)
        await page.waitForTimeout(1000)
        const seen = await coverSeen(page)
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.filter(([, , on]) => !on)).toEqual([])
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a seat drawn after its workspace, which grows after the site has looked at it in a frame, is covered in that very frame',
    async () => {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
      try {
        await page.goto(`${origin}/?draw=seat&late`)
        await page.waitForFunction(() => document.querySelector('.ws-seat .call-frame[data-shown="true"]') !== null, null, { timeout: 20_000 })
        await page.waitForFunction(() => document.querySelector('.ws-seat .ws-shield') === null)
        await watchCover(page, '.ws-seat', '.ws-seat .ws-shield')
        // Grown by something that runs in the frame after the site's own look at it, as anything may
        await page.evaluate(() =>
          requestAnimationFrame(() => {
            const seat = document.querySelector('.ws-seat') as HTMLElement
            seat.style.height = `${seat.offsetHeight + 60}px`
          }),
        )
        await page.waitForTimeout(1000)
        const seen = await coverSeen(page)
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.filter(([, , on]) => !on)).toEqual([])
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a notification that one above it moves by growing taller is covered in the very frame that draws it moved',
    async () => {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
      const set = (notes: unknown[]) => page.evaluate((n) => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes(n), notes)
      try {
        await page.goto(`${origin}/?draw=toasts`)
        await page.waitForFunction(() => typeof (window as unknown as { setNotes?: unknown }).setNotes === 'function')
        await set([])
        await set([note('n2', 2000), note('n1', 1000, [{ label: 'Yes', action: 'yes' }])])
        await page.locator('.toast', { hasText: 'The words of n1' }).waitFor()
        await page.evaluate(() => {
          ;([...document.querySelectorAll('.toast')].find((t) => t.textContent?.includes('The words of n1')) as HTMLElement).id = 'watched'
        })
        await page.waitForFunction(() => document.querySelector('#watched .note-shield') === null && document.querySelectorAll('.note-shield').length === 0)
        await page.evaluate(() => {
          const el = document.getElementById('watched') as HTMLElement
          const seen: [number, number, boolean][] = []
          ;(window as unknown as { coverSeen: typeof seen }).coverSeen = seen
          let was = el.getBoundingClientRect().top
          // Told after layout and before the frame is painted, as the stack the notifications are in grows
          new ResizeObserver(() => {
            const r = el.getBoundingClientRect()
            if (r.top === was) return
            seen.push([r.top, r.height, el.querySelector('.note-shield') !== null])
            was = r.top
          }).observe(el.parentElement as HTMLElement)
        })
        // The one above says more, with the same id: nothing before the watched one changed but its height
        const longer = { ...note('n2', 2000), text: 'The words of n2, '.repeat(12) }
        await set([longer, note('n1', 1000, [{ label: 'Yes', action: 'yes' }])])
        await page.waitForTimeout(1000)
        const seen = await coverSeen(page)
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.filter(([, , on]) => !on)).toEqual([])
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a notification that another coming above it moves is covered in the very frame that draws it moved',
    async () => {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
      try {
        await page.goto(`${origin}/?draw=toasts`)
        await page.waitForFunction(() => typeof (window as unknown as { setNotes?: unknown }).setNotes === 'function')
        await page.evaluate(() => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes([]))
        await page.evaluate(
          (n) => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes([n]),
          note('n1', 1000, [{ label: 'Yes', action: 'yes' }]),
        )
        await page.locator('.toast').first().waitFor()
        await page.waitForTimeout(CALL_STILL_MS + 200)
        await page.evaluate(() => {
          const el = [...document.querySelectorAll('.toast')].find((t) => t.textContent?.includes('The words of n1')) as HTMLElement
          el.id = 'watched'
        })
        // Still, with no cover, before another comes
        await page.waitForFunction(() => document.querySelector('#watched .note-shield') === null)
        // Looked at in the first frame drawn after the site has put the new notification in, before
        // that frame is painted
        await page.evaluate(() => {
          const el = document.getElementById('watched') as HTMLElement
          const seen: [number, number, boolean][] = []
          ;(window as unknown as { coverSeen: typeof seen }).coverSeen = seen
          let was = el.getBoundingClientRect().top
          new MutationObserver(() =>
            requestAnimationFrame(() => {
              const r = el.getBoundingClientRect()
              if (r.top === was) return
              seen.push([r.top, r.height, el.querySelector('.note-shield') !== null])
              was = r.top
            }),
          ).observe(document.body, { childList: true, subtree: true })
        })
        await page.evaluate(
          ([a, b]) => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes([a, b]),
          [note('n2', 2000), note('n1', 1000, [{ label: 'Yes', action: 'yes' }])],
        )
        await page.waitForTimeout(1000)
        const seen = await coverSeen(page)
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.filter(([, , on]) => !on)).toEqual([])
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'what is typed into the open seat’s own text box is all kept while the seat grows with it and settles under its cover',
    async () => {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
      try {
        await page.goto(`${origin}/?draw=seat&open`)
        const box = page.locator('.ws-seat textarea')
        await box.waitFor()
        await page.waitForTimeout(CALL_STILL_MS + 200)
        await box.click()
        await page.waitForTimeout(CALL_STILL_MS + 200)
        // Enough to wrap more than once, so that the box, and the seat with it, grows as it is typed
        const words = 'The numbers for the fourth quarter are in the folder, and the totals are on the second sheet of each.'
        await page.keyboard.type(words, { delay: 15 })
        expect(await box.inputValue()).toBe(words)
        // The seat did grow, and settled while the words went in
        expect(await page.evaluate(() => (document.querySelector('.ws-seat textarea') as HTMLElement).offsetHeight)).toBeGreaterThan(30)
        // A press while it settles is still taken by the cover
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('More', { delay: 15 })
        const settling = await page.evaluate(() => document.querySelector('.ws-seat[data-settling]') !== null)
        expect(settling).toBe(true)
        expect(await page.locator('.ws-seat .ws-shield').count()).toBe(1)
        expect(await box.inputValue()).toBe(`${words}\nMore`)
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a press aimed at Later as the window grows under it lands nowhere, and is an answer neither then nor afterwards',
    async () => {
      const page = await drawn('window')
      try {
        const later = (await page.locator('.cw-later').boundingBox())!
        await grow(page, '.cw-page[data-in] iframe', 600)
        // The window has grown upward, and where Later was, the small page is now
        await page.waitForFunction((top) => (document.querySelector('.cw-later') as HTMLElement).getBoundingClientRect().top < top - 200, later.y)
        await page.mouse.click(later.x + later.width / 2, later.y + later.height / 2)
        await page.waitForTimeout(300)
        expect(await answers(page)).toBe(0)
        expect(await page.frameLocator('.cw-page[data-in] iframe').locator('#yes').textContent()).toBe('Yes')
        // Once it has stayed as it is for a moment, a press on the small page is the person's answer
        await page.waitForTimeout(CALL_STILL_MS + 200)
        const yes = (await page.locator('.cw-page[data-in] iframe').boundingBox())!
        await page.mouse.click(yes.x + yes.width / 2, yes.y + yes.height / 2)
        await page.waitForFunction(() => (window as unknown as { asked: string[] }).asked.includes('attention:answer'))
        expect(await answers(page)).toBe(1)
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a press aimed at what was behind the window, where its head has just come to be, presses nothing of It’s own',
    async () => {
      const page = await drawn('window')
      try {
        await grow(page, '.cw-page[data-in] iframe', 600)
        await page.waitForFunction(() => (document.querySelector('.cw-later') as HTMLElement).getBoundingClientRect().top < 400)
        const later = (await page.locator('.cw-later').boundingBox())!
        await page.mouse.click(later.x + later.width / 2, later.y + later.height / 2)
        await page.waitForTimeout(100)
        // Later was not pressed: the window still shows the first call, which Later would have put off
        expect(await page.locator('.cw-place').textContent()).toBe('1 of 2')
        expect(await answers(page)).toBe(0)
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a press aimed at the page as the call above it grows down over it lands nowhere, neither on the page nor as an answer',
    async () => {
      const page = await drawn('card')
      try {
        const below = (await page.locator('#page').boundingBox())!
        const at = { x: below.x + below.width / 2, y: below.y + 30 }
        await grow(page, '.call iframe', 300)
        await page.waitForFunction((y) => (document.querySelector('#page') as HTMLElement).getBoundingClientRect().top > y + 100, below.y)
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(300)
        expect(await answers(page)).toBe(0)
        expect(await page.frameLocator('.call iframe').locator('#yes').textContent()).toBe('Yes')
        expect(await page.evaluate(() => (window as unknown as { pagePressed?: boolean }).pagePressed ?? false)).toBe(false)
        // Still for a moment, the same press is the person's answer
        await page.waitForTimeout(CALL_STILL_MS + 200)
        await page.mouse.click(at.x, at.y)
        await page.waitForFunction(() => (window as unknown as { asked: string[] }).asked.includes('attention:answer'))
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a notification’s button takes no press as the notification comes, nor as another coming above it moves it, and does once it is still',
    async () => {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
      const YES = [{ label: 'Yes', action: 'yes' }]
      /** Whether the press reached the button of the notification: it says what became of it, which with no pairing here is a refusal. */
      const pressed = (id: string) =>
        page.locator('.toast', { hasText: `The words of ${id}` }).evaluate((t) => t.querySelector('[role="alert"], .note-answered') !== null)
      const pressYes = async (id: string) => {
        // As a person's press does, it comes after the browser has drawn what came: not within the very frame that drew it
        await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))))
        const at = (await page
          .locator('.toast', { hasText: `The words of ${id}` })
          .getByRole('button', { name: 'Yes' })
          .boundingBox())!
        await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
      }
      try {
        await page.goto(`${origin}/?draw=toasts`)
        await page.waitForFunction(() => typeof (window as unknown as { setNotes?: unknown }).setNotes === 'function')
        await page.evaluate(() => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes([]))
        // It comes, and a press on its button the moment it is there lands nowhere
        await page.evaluate((n) => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes([n]), note('n1', 1000, YES))
        await page.locator('.toast').first().waitFor()
        await pressYes('n1')
        await page.waitForTimeout(200)
        expect(await pressed('n1')).toBe(false)
        // Another comes above it and moves it down: a press on its button where it now is lands nowhere either
        await page.waitForTimeout(CALL_STILL_MS + 200)
        await page.evaluate(([a, b]) => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes([a, b]), [note('n2', 2000), note('n1', 1000, YES)])
        await page.locator('.toast', { hasText: 'The words of n2' }).waitFor()
        await pressYes('n1')
        await page.waitForTimeout(200)
        expect(await pressed('n1')).toBe(false)
        // Still for a moment, its button is pressed
        await page.waitForTimeout(CALL_STILL_MS + 200)
        await pressYes('n1')
        await page.waitForFunction(() => document.querySelector('.toast [role="alert"], .toast .note-answered') !== null)
      } finally {
        await page.close()
      }
    },
    60_000,
  )
})
