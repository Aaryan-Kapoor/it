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

/**
 * How long to wait before a press that is to follow within a moment: half as long with each try that
 * came too late, of the ten there are, since on some computers the press itself takes long.
 */
const soon = (ms: number, tries: number): number => Math.round(ms / 2 ** (10 - tries))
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
    // The site's word, with each answer and each action of an ordinary page, for whether the person was at it
    if (String(name) === 'attention:answer' || String(name) === 'actions:submit') {
      ;(window.attended = window.attended || []).push(args.envelope.attended)
      return { actionId: 'action-1' }
    }
    if (String(name) === 'actions:replayGrant') return { until: Date.now() + 6 * 86400000 }
    return { mountId: 'mount-' + (args.call ?? args.artifactId), version: 1 }
  },
  // A ticket names the document the pages' port shows for it: the one the address asks for, or the small page
  // And where it asks for a tall call and then a late one, the small page of each
  action: async (fn, args) => ({
    ticket: new URLSearchParams(location.search).has('talllate')
      ? args.mountId === 'mount-c1' ? 'ticket-tall' : 'late'
      : new URLSearchParams(location.search).get('doc') ?? 'ticket-' + args.mountId,
  }),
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
import { contentPort, SANDBOX } from '@it/protocol'
import { Mount } from './mount'
import { outboxBelongsTo } from './outbox'
import { guardPresses } from './press'
import { Toasts } from './notifications'
import { Seat } from './workspace-seat'
import { allowedFor } from './workspace-words'
const call = (id) => ({ id, at: Date.now() - 5000, sentence: 'May I move the files?', framed: true, name: 'The plan', page: { slug: 'plan', title: 'The plan' }, workspace: null })
const what = new URLSearchParams(location.search).get('draw')
// The rule of two quick presses, which the whole site is under (press.ts), where the test asks for it
if (new URLSearchParams(location.search).has('rule')) guardPresses()
const root = createRoot(document.getElementById('root'))
// The tab as the browser says it is when it is behind another, which Playwright never makes it
window.hideTab = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
}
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
// Where nothing of the pages' port is in sight, none of it is drawn by a browser that draws only what is
if (what === 'plainfirst') under.remove()
if (what === 'window')
  root.render(
    h('div', { className: 'pl-dock', 'data-shape': 'window' },
      h('div', { className: 'pl', 'data-shape': 'window' },
        h(CallWindow, { queue: [call('c1'), call('c2')], later: [], onLater: () => {}, onClose: () => {} }))),
  )
else if (what === 'plainfirst')
  // The call that waited longest is its sentence alone, and the next has a tall small page
  root.render(
    h('div', { className: 'pl-dock', 'data-shape': 'window' },
      h('div', { className: 'pl', 'data-shape': 'window' },
        h(CallWindow, { queue: [{ ...call('c0'), framed: false }, call('tall')], later: [], onLater: () => {}, onClose: () => {} }))),
  )
else if (what === 'toasts') root.render(h(Toasts))
else if (what === 'cards')
  // Cards of Pages as they have just changed places by themselves (usePlaces in grid.tsx)
  root.render(
    h('ul', { className: 'grid', style: { width: '640px' } },
      ...['One', 'Two'].map((name) =>
        h('li', { key: name, className: 'page-card' },
          h('a', { className: 'card-preview', href: '#' + name, onClick: () => (window.opened = [...(window.opened || []), name]) }, name),
          h('div', { className: 'card-actions' }, h('button', { type: 'button', className: 'card-action' }, 'Pin')),
          h('button', { type: 'button', className: 'card-back' }, 'Bring back'))),
      h('li', { className: 'grid-shield', 'aria-hidden': true })),
  )
else if (what === 'page') {
  // An ordinary page, shown as the site shows one (mount.tsx), whose actions the site marks by the
  // same rule as a call's answer (attended.ts): each the site's word on whether the person was at it
  outboxBelongsTo('alice')
  root.render(
    h('div', { style: { display: 'flex', flexDirection: 'column', width: '640px', height: '200px' } }, h(Mount, { artifactId: 'page1', title: 'Plan', user: 'alice' })),
  )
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
        placement: { placed: false, style: {} },
        settling: false, appearing: false, now,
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
<button id="yes" style="display:block;width:100%;height:36px;margin:0" onclick="window.pressed(this)">Yes</button>
<script>
  // What a press on Yes does: it answers, as a small page does. Where the test has said so, it
  // answers nothing ('quiet'); or it answers nothing and the page takes another of its documents a
  // tenth of a second later, which takes the keyboard and answers a second after it is there
  // ('soon')
  window.pressed = (b) => {
    const how = window.onpress
    if (how === 'quiet') return
    if (how === 'soon')
      return void setTimeout(() => {
        location.hash = 'soon'
        location.reload()
      }, 100)
    It.action('yes', {})
    b.textContent = 'Pressed'
  }
  if (location.hash === '#soon') {
    window.focus()
    setTimeout(() => It.action('again', {}), 1000)
  }
  // What a small page may do by itself, with no press in it: take the keyboard, and answer
  window.steal = (ms) => setTimeout(() => {
    window.focus(); document.getElementById('yes').focus(); It.action('yes', {})
  }, ms)
  // Asked of it by the test through the site, since a script the test runs in the small page
  // itself would be taken by Chromium for a press in it
  window.addEventListener('message', (e) => {
    if (typeof e.data !== 'string') return
    if (e.data.startsWith('steal:')) window.steal(Number(e.data.slice(6)))
    // An action some seconds after the press that caused it, as a page that works first sends one
    if (e.data.startsWith('later:')) setTimeout(() => It.action('later', {}), Number(e.data.slice(6)))
    // Hand It's channel to another page drawn beside this one, by its place among the site's frames
    if (e.data.startsWith('handto:')) parent.frames[Number(e.data.slice(7))].postMessage({ handed: true }, '*', [window.itPort])
    if (e.data.startsWith('onpress:')) window.onpress = e.data.slice(8)
    // Put something of its own in focus, as a page does that shows its next field when its agent changes it
    if (e.data === 'grab') document.getElementById('yes').focus()
    // Show a link that only the person's system opens
    if (e.data === 'mail') document.body.insertAdjacentHTML('beforeend', '<a id="mail" style="display:block;width:max-content;margin-left:auto" href="mailto:ana@example.com">Write to Ana</a>')
    // Go to another document of the page's, such as one that says nothing to It
    if (e.data.startsWith('goto:')) location.href = e.data.slice(5)
    // Answer, with nobody pressing anything, down the channel another page handed this one
    if (e.data === 'sendhanded')
      window.handed?.postMessage({ type: 'it:action', requestId: 'handed', envelope: { clientActionId: 'handed-' + Date.now(), name: 'yes', payload: {} } })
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

/** That a press which was to come while a notification took none came only after, as on a computer that is slow. */
class TooLate extends Error {}
/** Tries a test anew where such a press came too late, ten times at most. */
const inTime = (run: () => Promise<void>) => async () => {
  for (let tries = 10; ; tries--)
    try {
      return await run()
    } catch (err) {
      if (!(err instanceof TooLate) || tries === 1) throw err
    }
}

/** Where the frame of a call's small page is drawn, in each place the site draws one. */
const FRAME = { window: '.cw-page[data-in] iframe', card: '.call iframe', seat: '.ws-seat .call iframe', page: '.mount iframe' } as const
const PLACE = { window: 'in the window on Pages', card: 'under a page’s bar', seat: 'in the seat', page: 'that is an ordinary page' } as const

describe.each(BROWSERS)('a call that moves under the pointer, in %s', (name, type) => {
  let browser: Browser
  const servers: http.Server[] = []
  let origin = ''
  /** The late small pages that were asked for, each to be let come. */
  const waiting: (() => void)[] = []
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
    const css = ['styles.css', 'grid.css', 'pill.css', 'workspace.css'].map((f) => readFileSync(join(here, f), 'utf8')).join('\n')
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
      // A document of the page's own that says nothing to It: no script of It's is in it
      if (req.url === '/silent')
        return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><p>Nothing here says anything.</p>')
      // One that comes only as the test lets it, long after its call has settled
      if (req.url?.endsWith('/late'))
        return void waiting.push(() => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(SMALL.replace('SITE', origin)))
      // A small page that is tall from the start
      if (req.url?.endsWith('-tall'))
        return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(SMALL.replace('SITE', origin).replace('height:36px', 'height:480px'))
      if (req.url?.endsWith('/nested'))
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
    // The first page a browser shows can take Firefox on Windows most of the time a test is
    // given, so one is shown here, where there is time for it
    const first = await browser.newPage()
    try {
      await first.goto(origin, { timeout: 0 })
    } finally {
      await first.close()
    }
  }, 300_000)
  afterAll(async () => {
    await browser?.close()
    for (const s of servers) {
      s.closeAllConnections()
      await new Promise((resolve) => s.close(resolve))
    }
  }, 120_000)

  /**
   * Waits until nothing on the page is covered any more for having just come or moved: `more` ms longer
   * than that takes, so that what moves next has begun to, and for as long as a slow computer needs.
   * Only the time in which the site was drawn counts there (still.ts).
   */
  const settled = async (page: Page, more = 200) => {
    await page.waitForTimeout(CALL_STILL_MS + more)
    await page.waitForFunction(() => !document.querySelector('.cw-shield, .ws-shield, .call-shield, .note-shield'), undefined, { timeout: 20_000, polling: 50 })
  }
  /** The site drawn as the test asks, with the small page of its call shown, as tall as it first says, and settled. */
  async function drawn(draw: keyof typeof FRAME, more = ''): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
    await page.goto(`${origin}/?draw=${draw}${more}`)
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
    await settled(page, 400)
    return page
  }
  /** Has the small page in `frame` take the keyboard by itself, and answer, `ms` from now. */
  const stealIn = (page: Page, frame: string, ms: number) =>
    page.evaluate(([f, m]) => (document.querySelector(f as string) as HTMLIFrameElement).contentWindow!.postMessage(`steal:${m}`, '*'), [frame, ms] as const)
  /** What the person's answers were each marked as by the site, in the order they were sent. */
  const marked = (page: Page) => page.evaluate(() => (window as unknown as { attended?: boolean[] }).attended ?? [])

  /** Where a frame is among the frames of the site's window, as a page beside it can name it. */
  const indexOf = (page: Page, sel: string) =>
    page.evaluate(
      (f) => [...Array(window.frames.length).keys()].find((i) => window.frames[i] === (document.querySelector(f) as HTMLIFrameElement).contentWindow)!,
      sel,
    )
  const tell = (page: Page, sel: string, what: string) =>
    page.evaluate(([f, w]) => (document.querySelector(f as string) as HTMLIFrameElement).contentWindow!.postMessage(w, '*'), [sel, what] as const)

  /** How long a press on the site itself is not told from one in a frame, as attended.ts says, which cannot be imported where there is no window. */
  const SITE_TOUCH_MS = 5250
  /** Whether this browser says, with the message a frame posts, whether the person had just acted in it, as Chromium does. */
  const saysWhose = name === 'Chromium'
  /** Waits until the site has marked so many answers. */
  const markedAt = (page: Page, n: number, timeout = 15_000) =>
    page.waitForFunction((k) => ((window as unknown as { attended?: boolean[] }).attended ?? []).length >= k, n, { timeout })

  for (const place of ['window', 'card', 'seat', 'page'] as const)
    test.skipIf(!installed(type))(
      `a small page ${PLACE[place]} that takes the keyboard by itself after a press on the site's own, and answers, is not marked as the person's`,
      async () => {
        const page = await drawn(place)
        try {
          // The site is pressed, and only then does the small page, which nobody touched, take the
          // keyboard and answer, a moment later: in that order however slow the machine is
          await page.locator('#site').click()
          await stealIn(page, FRAME[place], 300)
          await markedAt(page, 1)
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
      `a press on a small page ${PLACE[place]} is the person's answer`,
      async () => {
        const page = await drawn(place)
        try {
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await markedAt(page, 1)
          expect(await marked(page)).toEqual([true])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  for (const place of ['window', 'card', 'seat', 'page'] as const)
    test.skipIf(!installed(type) || !saysWhose)(
      `a press on a small page ${PLACE[place]} a moment after a press on the site's own is the person's answer at once`,
      async () => {
        const page = await drawn(place)
        try {
          const yes = (await page.locator(FRAME[place]).boundingBox())!
          // How long after the last press on the site it marks the answer, by the page's own clock, which a slow test is no part of
          await page.evaluate(() => {
            const w = window as unknown as { attended: boolean[]; after?: number }
            let pressed = 0
            window.addEventListener('click', () => (pressed = performance.now()), true)
            w.attended = []
            w.attended.push = (...was) => {
              w.after = performance.now() - pressed
              return Array.prototype.push.apply(w.attended, was)
            }
          })
          await page.locator('#site').click()
          await page.mouse.click(yes.x + yes.width / 2, yes.y + 15)
          await markedAt(page, 1)
          expect(await marked(page)).toEqual([true])
          // Nothing is waited for: the browser's word on the answer itself says whose it is. Without it, the site
          // waits until its own press has worn off
          expect(await page.evaluate(() => (window as unknown as { after: number }).after)).toBeLessThan(SITE_TOUCH_MS)
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  for (const place of ['window', 'card', 'seat', 'page'] as const)
    test.skipIf(!installed(type))(
      `a mail link in a small page ${PLACE[place]} is opened by the site, and the small page stays and can be answered`,
      async () => {
        const page = await drawn(place)
        try {
          // Only noted: nothing on this machine is asked to write a letter
          await page.evaluate(() => {
            const w = window as unknown as { opened: unknown[]; open: (...given: unknown[]) => null }
            w.opened = []
            w.open = (...given) => {
              w.opened.push(given)
              return null
            }
          })
          await tell(page, FRAME[place], 'mail')
          await page.frameLocator(FRAME[place]).locator('#mail').click()
          await page.waitForFunction(() => (window as unknown as { opened: unknown[] }).opened.length > 0, null, { timeout: 10_000 })
          expect(await page.evaluate(() => (window as unknown as { opened: unknown[] }).opened)).toEqual([
            ['mailto:ana@example.com', '_blank', 'noopener,noreferrer'],
          ])
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await markedAt(page, 1)
          expect(await marked(page)).toEqual([true])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  for (const place of ['card', 'page'] as const)
    test.skipIf(!installed(type))(
      `a small page ${PLACE[place]} that puts something of its own in focus does not take the keyboard from what the person is typing on the site, and has it once they go there`,
      async () => {
        const page = await drawn(place)
        try {
          // The site's own box, before the frame in the order Tab goes
          await page.evaluate(() => {
            const box = document.body.insertBefore(document.createElement('textarea'), document.body.firstChild)
            box.id = 'box'
            box.style.cssText = 'position:fixed;left:8px;top:60px;z-index:1000'
          })
          const box = page.locator('#box')
          const has = (tag: string) => page.waitForFunction((t) => document.activeElement?.tagName === t, tag, { timeout: 10_000 })
          /** How many times the keyboard has left the box. */
          await page.evaluate(() => {
            const w = window as unknown as { left: number }
            w.left = 0
            document.getElementById('box')!.addEventListener('blur', () => w.left++)
          })
          const taken = (n: number) => page.waitForFunction((k) => (window as unknown as { left: number }).left === k, n, { timeout: 10_000 })
          await box.click()
          // In the middle of a word, and in a pause between two
          await page.keyboard.type('make the ta')
          await tell(page, FRAME[place], 'grab')
          await taken(1)
          await has('TEXTAREA')
          await page.keyboard.type('ble smaller')
          await page.waitForTimeout(1000)
          await tell(page, FRAME[place], 'grab')
          await taken(2)
          await has('TEXTAREA')
          await page.keyboard.type(' and send it')
          expect(await box.inputValue()).toBe('make the table smaller and send it')
          // Pressed in, the small page has the keyboard, however lately the person typed on the site
          await page.waitForTimeout(500)
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await has('IFRAME')
          await page.waitForTimeout(700)
          expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
          // And so it has where Tab takes them there
          await box.click()
          await page.keyboard.type('.')
          await page.evaluate(() => document.querySelector<HTMLElement>('#site')?.setAttribute('tabindex', '-1'))
          for (let n = 0; n < 12 && (await page.evaluate(() => document.activeElement?.tagName)) !== 'IFRAME'; n++) await page.keyboard.press('Tab')
          await page.waitForTimeout(500)
          expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  for (const place of ['card', 'page'] as const)
    test.skipIf(!installed(type))(
      `an action a small page ${PLACE[place]} sends seven seconds after the person pressed in it is the person's where a page is judged, and not where the browser says whose each answer is`,
      async () => {
        const page = await drawn(place)
        try {
          // The seven seconds begin once the person has pressed: begun before, on a slow computer the
          // action would come first, and the call it answers would cover the button
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await tell(page, FRAME[place], 'later:7000')
          await markedAt(page, 2)
          // A page is judged by what was done in it in the half minute before. A call's answer, in a
          // browser that says it with the answer, is the person's only where it says so then: the
          // browser stops saying it five seconds after a press
          expect(await marked(page)).toEqual([true, !(saysWhose && place === 'card')])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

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
          await markedAt(page, 1)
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
        await markedAt(page, 2)
        expect(await marked(page)).toEqual([true, false])
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  for (const place of ['window', 'card', 'seat', 'page'] as const)
    test.skipIf(!installed(type))(
      `a small page ${PLACE[place]} that is pressed, hands its channel to another page and goes to a document that says nothing lends that press to nothing sent down the channel`,
      async () => {
        const page = await drawn(place)
        try {
          await page.frameLocator('#under').locator('#yes').waitFor()
          await tell(page, FRAME[place], 'onpress:quiet')
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await tell(page, FRAME[place], `handto:${await indexOf(page, '#under')}`)
          await page.waitForTimeout(200)
          await tell(page, FRAME[place], 'goto:/silent')
          await page.waitForTimeout(1000)
          // The page beside it answers down the channel it was handed, with nobody pressing anything
          await tell(page, '#under', 'sendhanded')
          await page.waitForTimeout(1500)
          expect(await marked(page)).toEqual([])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  for (const place of ['window', 'card', 'seat'] as const)
    test.skipIf(!installed(type) || !saysWhose)(
      `a press in a small page ${PLACE[place]} that another document takes the place of at once, which takes the keyboard and answers a second later, is not lent to that document`,
      async () => {
        const page = await drawn(place)
        try {
          await tell(page, FRAME[place], 'onpress:soon')
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await markedAt(page, 1)
          expect(await marked(page)).toEqual([false])
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  test.skipIf(!installed(type))(
    'an arrow pressed in the small page of the call in view, which the keyboard reached by the site’s own keys, goes to the next call',
    async () => {
      const page = await drawn('window')
      try {
        // The keyboard goes into the small page by the site's own keys, with no press in the small page
        const inside = () => page.evaluate((f) => document.activeElement === document.querySelector(f), FRAME.window)
        for (let i = 0; i < 12 && !(await inside()); i++) await page.keyboard.press('Tab')
        expect(await inside()).toBe(true)
        await page.keyboard.press('ArrowRight')
        await page.waitForFunction(() => document.querySelector('.cw-place')?.textContent === '2 of 2', null, { timeout: 3000 })
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  for (const place of ['window', 'card', 'page'] as const)
    test.skipIf(!installed(type) || saysWhose)(
      `an answer from a small page ${PLACE[place]} pressed a second after a press on the site's own, whose tab is put behind another while the site waits that press out, is the person's`,
      async () => {
        const page = await drawn(place)
        try {
          await page.locator('#site').click()
          await page.waitForTimeout(1000)
          await page.frameLocator(FRAME[place]).locator('#yes').click()
          await page.waitForTimeout(1000)
          await page.evaluate(() => (window as unknown as { hideTab: () => void }).hideTab())
          await markedAt(page, 1)
          expect(await marked(page)).toEqual([true])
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
        await page.goto(`${origin}/?draw=page&doc=nested`)
        await page.waitForFunction((f) => (document.querySelector(f) as HTMLElement | null)?.dataset.shown === 'true', FRAME.page, { timeout: 20_000 })
        await settled(page, 400)
        await page.frameLocator(FRAME.page).frameLocator('#inner').locator('#in').click()
        await tell(page, FRAME.page, 'later:7000')
        await markedAt(page, 1)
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
        await markedAt(page, 1)
        await page.waitForFunction(() => document.querySelector('.cw-page[data-in] iframe')?.getAttribute('src')?.endsWith('ticket-mount-c2') === true)
        await stealIn(page, FRAME.window, 50)
        await markedAt(page, 2)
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

  /**
   * Presses at `at` while what is there takes no press yet, which `settling` finds in the site for as
   * long as that is so, and again as soon as it does. Tried anew where the computer was too slow to
   * press before it had settled, or pressed again only after the rule of two presses was over anyway.
   */
  async function pressedTooSoon(
    begin: () => Promise<{ page: Page; at: () => Promise<{ x: number; y: number }> }>,
    settling: string,
    came: (page: Page) => Promise<number>,
    often = 1,
  ) {
    for (let tries = 10; ; tries--) {
      const { page, at } = await begin()
      try {
        await page.waitForSelector(settling, { state: 'attached' })
        const { x, y } = await at()
        // The last of them well before it has settled, and less than a moment before the one that is to reach it
        if (often === 1) await page.waitForTimeout(soon(300, tries))
        for (let n = 0; n < often; n++) {
          await page.mouse.click(x, y)
          if (n < often - 1) await page.waitForTimeout(soon(120, tries))
        }
        // All of them too soon: it has not settled yet, and none has reached it
        const early = (await page.locator(settling).count()) > 0 && (await came(page)) === 0
        // As soon as it has settled, and not when Playwright comes to look
        const gone = page.evaluate(
          (sel) =>
            new Promise<number>((go) => {
              const look = () => (document.querySelector(sel) ? requestAnimationFrame(look) : go(performance.now()))
              look()
            }),
          settling,
        )
        const since = await gone
        await page.mouse.click(x, y)
        const late = (await page.evaluate(() => performance.now())) - since
        if ((!early || late > CALL_STILL_MS - 100) && tries > 1) continue
        expect([early, late <= CALL_STILL_MS - 100]).toEqual([true, true])
        await page.waitForTimeout(400)
        expect(await came(page)).toBe(1)
        return
      } finally {
        await page.close()
      }
    }
  }
  /** Notes in the page each press that reaches a button of a notification, by the notification's words. */
  const countPresses = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as { opened?: string[] }
      document.addEventListener(
        'click',
        (e) => {
          const on = (e.target as Element).closest('.note-buttons button')?.closest('.toast')
          if (on) w.opened = [...(w.opened ?? []), /The words of (n[0-9])/.exec(on.textContent ?? '')?.[1] ?? '']
        },
        true,
      )
    })
  const middle = async (page: Page, sel: string) => {
    const b = (await page.locator(sel).first().boundingBox())!
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }
  }

  for (const often of [1, 3])
    test.skipIf(!installed(type))(
      `a button of a notification takes a press as soon as the notification has settled, after ${often === 1 ? 'a press' : 'three presses'} that came too soon`,
      () =>
        pressedTooSoon(
          async () => {
            const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
            await page.goto(`${origin}/?draw=toasts&rule`)
            await page.waitForFunction(() => typeof (window as unknown as { setNotes?: unknown }).setNotes === 'function')
            const set = (notes: unknown[]) => page.evaluate((n) => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes(n), notes)
            await set([])
            await set([note('n1', 1000, [{ label: 'Yes', action: 'yes' }])])
            await page.locator('.note-buttons button').waitFor()
            await countPresses(page)
            return { page, at: () => middle(page, '.note-buttons button') }
          },
          '.note-shield',
          (page) => page.evaluate(() => (window as unknown as { opened?: string[] }).opened?.length ?? 0),
          often,
        ),
      60_000,
    )

  test.skipIf(!installed(type))(
    'the second of two presses on a button of a notification does not press the one that takes its place, which takes a press once it has settled',
    async () => {
      for (let tries = 10; ; tries--) {
        const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
        try {
          await page.goto(`${origin}/?draw=toasts&rule`)
          await page.waitForFunction(() => typeof (window as unknown as { setNotes?: unknown }).setNotes === 'function')
          const set = (notes: unknown[]) => page.evaluate((n) => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes(n), notes)
          const [first, second] = [note('n2', 2000, [{ label: 'Yes', action: 'yes' }]), note('n1', 1000, [{ label: 'Yes', action: 'yes' }])]
          await set([])
          await set([first, second])
          await page.locator('.note-buttons button').nth(1).waitFor()
          await page.waitForFunction(() => document.querySelector('.note-shield') === null)
          await countPresses(page)
          const { x, y } = await middle(page, '.note-buttons button')
          await page.mouse.click(x, y)
          const from = Date.now()
          // It was answered, and the next comes up into its place
          await set([second])
          await page.waitForFunction(() => document.querySelectorAll('.note-buttons').length === 1)
          await page.mouse.click(x, y)
          if (Date.now() - from > CALL_STILL_MS - 100 && tries > 1) continue
          const opened = () => page.evaluate(() => (window as unknown as { opened: string[] }).opened)
          expect(await opened()).toEqual(['n2'])
          await page.waitForFunction(() => document.querySelector('.note-shield') === null)
          const now = await middle(page, '.note-buttons button')
          await page.mouse.click(now.x, now.y)
          expect(await opened()).toEqual(['n2', 'n1'])
          return
        } finally {
          await page.close()
        }
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'nothing of the cards of Pages can be pressed while they settle, the buttons of the one that has the keyboard neither, and nothing beside them is kept from a press',
    async () => {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
      try {
        await page.goto(`${origin}/?draw=cards`)
        await page.locator('.card-preview').first().focus()
        /** What lies at points all over the grid, and just outside of it, as a press would find it. */
        const hit = () =>
          page.evaluate(() => {
            const grid = document.querySelector('.grid')!
            const { left, top, right, bottom } = grid.getBoundingClientRect()
            const found = { cards: 0, buttons: 0, shield: 0, outside: 0 }
            for (let x = left + 2; x < right; x += 6)
              for (let y = top + 2; y < bottom; y += 6) {
                const el = document.elementFromPoint(x, y)
                if (el?.matches('.grid-shield')) found.shield++
                else if (el?.closest('.card-action, .card-back')) found.buttons++
                else if (el?.closest('.page-card')) found.cards++
              }
            if (document.elementFromPoint(right + 4, top + 4)?.matches('.grid-shield')) found.outside++
            if (document.elementFromPoint(left + 4, bottom + 4)?.matches('.grid-shield')) found.outside++
            return found
          })
        const still = await hit()
        expect(still.shield).toBe(0)
        expect(still.cards).toBeGreaterThan(0)
        expect(still.buttons).toBeGreaterThan(0)
        await page.evaluate(() => document.querySelector('.grid')!.setAttribute('data-moved', ''))
        const settling = await hit()
        expect(settling).toMatchObject({ cards: 0, buttons: 0, outside: 0 })
        expect(settling.shield).toBeGreaterThan(still.cards + still.buttons - 1)
      } finally {
        await page.close()
      }
    },
    60_000,
  )

  test.skipIf(!installed(type))(
    'a card of Pages opens at a press as soon as the cards have settled, after one that came too soon',
    () =>
      pressedTooSoon(
        async () => {
          const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
          await page.goto(`${origin}/?draw=cards&rule`)
          await page.locator('.card-preview').first().waitFor()
          await page.evaluate((ms) => {
            const grid = document.querySelector<HTMLElement>('.grid')!
            grid.dataset.moved = ''
            setTimeout(() => delete grid.dataset.moved, ms)
          }, CALL_STILL_MS)
          return { page, at: () => middle(page, '.card-preview') }
        },
        '.grid[data-moved]',
        (page) => page.evaluate(() => ((window as unknown as { opened?: string[] }).opened ?? []).length),
      ),
    60_000,
  )

  for (const place of ['window', 'card', 'seat', 'after a tall one'] as const)
    test.skipIf(!installed(type))(
      `the small page of a call ${place === 'after a tall one' ? 'in the window, in the room that a tall one before it had,' : PLACE[place]} that comes late, once the call itself has settled, is not answered by a press just as it comes`,
      async () => {
        const frame = FRAME[place === 'after a tall one' ? 'window' : place]
        // Its button is the first thing in it, however much room it is given
        const button = async (page: Page) => {
          const r = (await page.locator(frame).first().boundingBox())!
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + 18) }
        }
        for (let tries = 10; ; tries--) {
          const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
          try {
            // Not until all of it has loaded, which the late page is part of
            await page.goto(`${origin}/?${place === 'after a tall one' ? 'draw=window&talllate' : `draw=${place}&doc=late`}&rule`, {
              waitUntil: 'domcontentloaded',
            })
            if (place === 'after a tall one') {
              await page.waitForFunction(
                () => document.querySelector('.cw-page[data-in] .call-frame[data-shown="true"]') && !document.querySelector('.cw-shield'),
              )
              await page.waitForTimeout(CALL_STILL_MS)
              const first = await button(page)
              await page.mouse.click(first.x, first.y)
              await page.waitForFunction(() => document.querySelector<HTMLIFrameElement>('.cw-page[data-in] iframe')?.src.endsWith('/late'))
            }
            const shields = '.cw-shield, .ws-shield, .call-shield'
            // The word that it is on its way has its own room, by which the call settles once more
            await page.waitForFunction((f) => document.querySelector(f)?.closest('.call-frame')?.querySelector('.call-word')?.textContent, frame)
            await page.waitForTimeout(100)
            await page.waitForSelector(shields, { state: 'detached' })
            // Settled, with no page there yet
            expect(await page.evaluate((f) => (document.querySelector(f)!.closest('.call-frame') as HTMLElement).dataset.shown, frame)).not.toBe('true')
            const at = await button(page)
            await page.mouse.move(at.x, at.y)
            const comes = page.evaluate(
              (f) =>
                new Promise<number>((go) => {
                  const look = () =>
                    (document.querySelector(f)!.closest('.call-frame') as HTMLElement).dataset.shown === 'true'
                      ? go(performance.now())
                      : requestAnimationFrame(look)
                  look()
                }),
              frame,
            )
            for (const letCome of waiting.splice(0)) letCome()
            const came = await comes
            await page.waitForTimeout(soon(50, tries))
            const now = await button(page)
            await page.mouse.click(now.x, now.y)
            const since = (await page.evaluate(() => performance.now())) - came
            if (since >= CALL_STILL_MS - 150 && tries > 1) continue
            expect(since).toBeLessThan(CALL_STILL_MS - 150)
            await page.waitForTimeout(300)
            const yes = page.frameLocator(frame).locator('#yes')
            expect(await yes.textContent()).toBe('Yes')
            await page.waitForFunction((sel) => document.querySelector(sel) === null, shields)
            const then = await button(page)
            await page.mouse.click(then.x, then.y)
            await page.waitForTimeout(250)
            expect(await yes.textContent()).toBe('Pressed')
            return
          } finally {
            await page.close()
          }
        }
      },
      60_000,
    )

  for (const ms of [450, 900])
    test.skipIf(!installed(type))(
      `a call that takes the place of one just answered is not answered by the presses that follow at once where the computer stands still for ${ms} ms before it is drawn`,
      async () => {
        for (let tries = 10; ; tries--) {
          const page = await drawn('window', '&rule')
          try {
            await page.evaluate((ms) => {
              const w = window as unknown as { drawnAt: number }
              const shown = () => document.querySelector('.cw-page[data-in] iframe')
              const first = shown()
              // As soon as the next is in its place, and before the browser has drawn it
              const seen = new MutationObserver(() => {
                if (!shown() || shown() === first) return
                seen.disconnect()
                const from = performance.now()
                while (performance.now() - from < ms);
                requestAnimationFrame(() => (w.drawnAt = performance.now()))
              })
              seen.observe(document.body, { subtree: true, childList: true, attributes: true })
            }, ms)
            const at = await middle(page, FRAME.window)
            await page.mouse.click(at.x, at.y)
            await page.waitForFunction(() => (window as unknown as { drawnAt?: number }).drawnAt)
            const now = await middle(page, FRAME.window)
            await page.mouse.click(now.x, now.y)
            await page.waitForTimeout(soon(120, tries))
            // On a computer where each takes long there is time for one
            if (tries > 5) await page.mouse.click(now.x, now.y)
            const since = await page.evaluate(() => performance.now() - (window as unknown as { drawnAt: number }).drawnAt)
            if (since >= CALL_STILL_MS - 150 && tries > 1) continue
            expect(since).toBeLessThan(CALL_STILL_MS - 150)
            await page.waitForTimeout(300)
            const yes = page.frameLocator(FRAME.window).locator('#yes')
            expect(await yes.textContent()).toBe('Yes')
            // Drawn for a moment, it is there to be answered
            await page.waitForFunction(() => document.querySelector('.cw-shield') === null)
            await page.mouse.click(now.x, now.y)
            await page.waitForTimeout(200)
            expect(await yes.textContent()).toBe('Pressed')
            return
          } finally {
            await page.close()
          }
        }
      },
      60_000,
    )

  // Only Chromium can be told to hold a finger down
  for (const place of ['window', 'card', 'seat'] as const)
    test.skipIf(!installed(type) || type !== chromium)(
      `the small page of a call ${PLACE[place]} is not answered by a finger that came down on its shield and lifts once that has gone`,
      async () => {
        const page = await drawn(place, '&rule')
        try {
          await page.setViewportSize({ width: 990, height: 890 })
          await page.evaluate((f) => {
            const box = document.querySelector(f)!.closest<HTMLElement>('.cw, .call, .ws-seat')!
            box.style.marginTop = '3px'
          }, FRAME[place])
          const settling = '.cw-shield, .ws-shield, .call-shield'
          await page.waitForSelector(settling, { state: 'attached' })
          await page.waitForTimeout(250)
          const at = await middle(page, FRAME[place])
          const cdp = await page.context().newCDPSession(page)
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
          expect(await page.locator(settling).count()).toBeGreaterThan(0)
          await page.waitForSelector(settling, { state: 'detached' })
          await page.waitForTimeout(60)
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await page.waitForTimeout(400)
          const yes = page.frameLocator(FRAME[place]).locator('#yes')
          expect(await yes.textContent()).toBe('Yes')
          // And it is there to be answered
          await page.mouse.click(at.x, at.y)
          await page.waitForTimeout(300)
          expect(await yes.textContent()).toBe('Pressed')
        } finally {
          await page.close()
        }
      },
      60_000,
    )

  for (const place of ['window', 'card', 'seat'] as const)
    test.skipIf(!installed(type))(
      `the small page of a call ${PLACE[place]} takes a press as soon as it has settled, after one that came too soon`,
      () =>
        pressedTooSoon(
          async () => {
            const page = await drawn(place, '&rule')
            // Made a little narrower, as by a window that is, it settles anew
            await page.setViewportSize({ width: 990, height: 890 })
            await page.evaluate((f) => {
              const box = document.querySelector(f)!.closest<HTMLElement>('.cw, .call, .ws-seat')!
              box.style.marginTop = '3px'
            }, FRAME[place])
            return { page, at: () => middle(page, FRAME[place]) }
          },
          { window: '.cw[data-fresh]', card: '.call[data-fresh]', seat: '.ws-shield, .call[data-fresh]' }[place],
          // What the small page itself says of it: whose press it was, Firefox judges only seconds later
          async (page) => Number((await page.frameLocator(FRAME[place]).locator('#yes').textContent()) === 'Pressed'),
        ),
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
        await settled(page)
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
        await settled(page)
        await box.click()
        await settled(page)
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
        await settled(page)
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
    'the window is as tall as its tallest call from the start, where the call in view is a sentence alone, and its head stays where it is on the next',
    async () => {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
      try {
        await page.goto(`${origin}/?draw=plainfirst`)
        // The tall small page is framed out of sight under the sentence, and says how tall it is from there
        await page.waitForFunction(() => (document.querySelector('.cw-body')?.getBoundingClientRect().height ?? 0) >= 480, null, { timeout: 10_000 })
        // Grown, and still: the pill grows into the window over a moment
        await settled(page, 400)
        const head = (await page.locator('.cw-head').boundingBox())!.y
        await page.locator('.cw-pager button[aria-label="The next"]').click()
        await page.waitForFunction(() => document.querySelector('.cw-page[data-in] iframe') !== null)
        expect((await page.locator('.cw-head').boundingBox())!.y).toBe(head)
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
        await settled(page)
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
    inTime(async () => {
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
      /** The same while the notification takes none: its cover is there as the press comes down, or the press came too late to say anything. */
      const pressTooSoon = async (id: string) => {
        await page.evaluate((words) => {
          const w = window as unknown as { covered?: boolean }
          w.covered = undefined
          const noted = () => {
            const it = [...document.querySelectorAll('.toast')].find((t) => t.textContent?.includes(words))
            w.covered = it?.querySelector('.note-shield') != null
          }
          window.addEventListener('pointerdown', noted, { capture: true, once: true })
        }, `The words of ${id}`)
        await pressYes(id)
        if (!(await page.evaluate(() => (window as unknown as { covered?: boolean }).covered)))
          throw new TooLate('the notification had settled before the press came')
      }
      try {
        await page.goto(`${origin}/?draw=toasts`)
        await page.waitForFunction(() => typeof (window as unknown as { setNotes?: unknown }).setNotes === 'function')
        await page.evaluate(() => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes([]))
        // It comes, and a press on its button the moment it is there lands nowhere
        await page.evaluate((n) => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes([n]), note('n1', 1000, YES))
        await page.locator('.toast').first().waitFor()
        await pressTooSoon('n1')
        await page.waitForTimeout(200)
        expect(await pressed('n1')).toBe(false)
        // Another comes above it and moves it down: a press on its button where it now is lands nowhere either
        await settled(page)
        await page.evaluate(([a, b]) => (window as unknown as { setNotes: (n: unknown[]) => void }).setNotes([a, b]), [note('n2', 2000), note('n1', 1000, YES)])
        await page.locator('.toast', { hasText: 'The words of n2' }).waitFor()
        await pressTooSoon('n1')
        await page.waitForTimeout(200)
        expect(await pressed('n1')).toBe(false)
        // Still for a moment, its button is pressed
        await settled(page)
        await pressYes('n1')
        await page.waitForFunction(() => document.querySelector('.toast [role="alert"], .toast .note-answered') !== null)
      } finally {
        await page.close()
      }
    }),
    60_000,
  )
})
