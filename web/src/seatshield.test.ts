// The seat over a page, in Chromium itself: the seat's own markup as the view draws it and the
// site's own stylesheets, laid where the geometry puts it, over a stand-in for the page with a
// field of its own right under the seat's box. While the seat settles, a press on its box lands
// nowhere, neither in the box nor in the page; once it has settled, the press lands in the box.
// And a seat placed in the least room a page may give it draws its box within that room. The menu of
// the bar over them is drawn over both, and takes a press. The same
// holds for the small page of a call drawn in the seat: a press on its frame lands nowhere while
// the seat settles.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SEAT, type WorkspaceFacts } from '@it/protocol'
import { type Browser, chromium } from 'playwright'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { seatStyle } from './seat'

// A showing of the small page of a call, where the seat draws one: its ticket's address is put in the frame
const client = { mutation: async () => ({ mountId: 'a'.repeat(32), version: 1 }), action: async () => ({ ticket: 'a-ticket' }) }
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useMutation: () => async () => ({}),
  useAction: () => async () => ({}),
  useQuery: () => undefined,
}))
vi.mock('./recording', () => ({ MediaBar: () => null, MediaAllowed: () => null }))
vi.mock('./notifications', () => ({ Bell: () => null, say: () => {} }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.now()
const FACTS: WorkspaceFacts = {
  start: 'handed_off',
  startStopped: false,
  bound: true,
  via: null,
  run: { since: NOW - 60_000, stopping: false },
  turn: null,
  ended: null,
  stoppedAt: null,
  machine: { seenAt: NOW - 1000, off: false, revoked: false },
}
const W = {
  key: 'wseatviewaaaaaaaaaaa',
  title: 'Q4 numbers',
  harness: 'claude-code',
  via: null,
  machine: { id: 'm1', name: 'studio' },
  folder: 'money',
  folderPath: '/home/sam/notes/money',
  mode: null,
  status: 'idle' as const,
  failure: null,
  stopping: false,
  facts: FACTS,
  said: null,
  doing: null,
  doings: [],
  waitsOn: null,
  call: null,
  pinned: false,
  milestones: { asked: NOW, claimed: NOW, began: NOW, bound: NOW, heard: NOW, ended: null },
  face: { slug: 'q4', title: 'Q4 numbers', version: 1 },
  bound: true,
  conversation: null,
  machineSeenAt: NOW,
  machineGone: false,
  messages: [],
  turn: null,
  run: null,
  startedOn: null,
  stoppedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
}

/** Whether Playwright has Chromium on this machine. */
const chromiumHere = (() => {
  try {
    return existsSync(chromium.executablePath())
  } catch {
    return false
  }
})()
if (!chromiumHere) console.log('  skip  the seat’s shield in Chromium: Playwright has no Chromium installed on this machine')

// The site's own stylesheets, as it loads them, read from beside this file
const css = ['styles.css', 'workspace.css'].map((f) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), f), 'utf8')).join('\n')

/** The placed seat's own markup, as the view draws it, settling or not: or, with a call its agent made, the floating seat's with the call in it. */
async function markup(settling: boolean, call: { id: string; sentence: string; at: number; framed: boolean } | null = null): Promise<string> {
  const { Seat } = await import('./workspace-seat')
  const { allowedFor } = await import('./workspace-words')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const w = { ...W, call, waitsOn: call ? ('call' as const) : null }
  await act(async () =>
    root.render(
      createElement(Seat, {
        w,
        tone: call ? 'needs' : 'idle',
        line: call ? { kind: 'call', text: call.sentence } : { kind: 'idle', text: 'Done' },
        clock: null,
        working: false,
        allowed: allowedFor('owner'),
        conversation: [],
        doings: [],
        open: false,
        onOpen: () => {},
        onSend: async () => true,
        onStop: () => {},
        stopAsked: false,
        onRetry: null,
        retrying: false,
        seenCall: null,
        onPutAway: () => {},
        placement: { placed: true, style: {} },
        settling,
        appearing: false,
        now: NOW,
      } as never),
    ),
  )
  // The showing of a call's small page is asked for once the seat is drawn, and its frame comes with the answer. A call
  // that has only just come takes no press by itself, so it is drawn here as one that has been there a moment
  if (call)
    for (const end = performance.now() + 20_000; !host.querySelector('.call') || host.querySelector('.call[data-fresh]'); ) {
      if (performance.now() > end) throw new Error('The call did not settle.')
      await act(async () => void (await new Promise((r) => setTimeout(r, 50))))
    }
  const html = host.innerHTML
  act(() => root.unmount())
  host.remove()
  return html
}

/** The three dots at the end of the bar with the menu they open, as the view draws them. */
async function menuMarkup(): Promise<string> {
  const { MoreButton } = await import('./workspace-seat')
  const { allowedFor } = await import('./workspace-words')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const menu = { w: W, allowed: allowedFor('owner'), open: true, onOpen: () => {}, faceId: null, display: null, system: null, conversation: null }
  await act(async () => root.render(createElement(MoreButton, { menu: menu as never })))
  const html = host.innerHTML
  act(() => root.unmount())
  host.remove()
  return html
}

/** The least room a page may give the seat, against the bottom of the frame. */
const SLOT = { placed: true as const, left: 300, top: 700 - SEAT.minHeight, width: 280, height: SEAT.minHeight }

/** A page as the site draws it in Chromium: the holder, a stand-in for the page with a field right under the seat's box, and the seat laid by the real style. */
function document_(seat: string): string {
  const style = seatStyle(SLOT) as Record<string, unknown>
  const inline = Object.entries(style)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${typeof v === 'number' ? `${v}px` : v}`)
    .join(';')
  return `<!doctype html><html><head><style>${css}</style></head><body style="margin:0">
<main class="ws" style="position:relative;width:1000px;height:700px;overflow:hidden">
  <input id="page" style="position:absolute;left:0;top:0;width:1000px;height:700px;font-size:30px">
  ${seat.replace('class="ws-seat ws-seat--placed"', `class="ws-seat ws-seat--placed" style="${inline}"`)}
</main></body></html>`
}

describe.skipIf(!chromiumHere)('the seat over a page, in Chromium', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser?.close()
  }, 120_000)

  test('while it settles, a press on its box lands nowhere, in it or in the page; settled, it lands in the box', async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
    try {
      await page.setContent(document_(await markup(true)))
      const at = await page.locator('.ws-seat textarea').boundingBox()
      expect(at).not.toBeNull()
      await page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2)
      await page.keyboard.type('mine')
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY')
      expect(await page.inputValue('#page')).toBe('')
      expect(await page.inputValue('.ws-seat textarea')).toBe('')

      await page.setContent(document_(await markup(false)))
      const box = await page.locator('.ws-seat textarea').boundingBox()
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
      await page.keyboard.type('mine')
      expect(await page.inputValue('.ws-seat textarea')).toBe('mine')
      expect(await page.inputValue('#page')).toBe('')
    } finally {
      await page.close()
    }
  })

  test('while it settles, a press on the small page of a call drawn in it lands nowhere; settled, it lands in the small page', async () => {
    const CALL = { id: 'call1', sentence: 'May I write the cleaned rows?', at: NOW, framed: true }
    // The small page as a browser shows it: a document of its own in the call's frame, with one button that fills it
    const small = `<button style='position:fixed;inset:0;width:100%;height:100%' data-to='Pressed' onclick='this.textContent=this.dataset.to'>Press</button>`
    const drawn = async (settling: boolean) => {
      const seat = (await markup(settling, CALL)).replace(/src="[^"]*\/open\/a-ticket"/, `srcdoc="${small}"`)
      expect(seat).toContain('srcdoc=')
      return `<!doctype html><html><head><style>${css}</style></head><body style="margin:0">
<main class="ws" style="position:relative;width:1000px;height:700px;overflow:hidden">
  <input id="page" style="position:absolute;left:0;top:0;width:1000px;height:700px;font-size:30px">
  ${seat}
</main></body></html>`
    }
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
    const press = async () => {
      const at = await page.locator('.ws-seat .call iframe').boundingBox()
      expect(at).not.toBeNull()
      expect(at!.height).toBeGreaterThan(10)
      await page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2)
      await page.keyboard.type('mine')
      return page.frameLocator('.ws-seat .call iframe').locator('button').textContent()
    }
    try {
      await page.setContent(await drawn(true))
      expect(await press()).toBe('Press')
      expect(await page.inputValue('#page')).toBe('')
      await page.setContent(await drawn(false))
      expect(await press()).toBe('Pressed')
      expect(await page.inputValue('#page')).toBe('')
    } finally {
      await page.close()
    }
  })

  test('the menu of the bar over it is drawn whole, over the page and the seat, and takes a press', async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
    try {
      // The seat where the menu hangs, so that the two would meet
      const under = (await markup(false)).replace(
        'class="ws-seat ws-seat--placed"',
        'class="ws-seat ws-seat--placed" style="top:0;right:0;width:600px;height:500px"',
      )
      await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body style="margin:0">
<main class="page-view">
  <header class="page-bar page-nav"><div class="page-nav-titlewrap"></div><div class="page-nav-actions">${await menuMarkup()}</div></header>
  <div class="ws"><input id="page" style="position:absolute;inset:0;font-size:30px">${under}</div>
</main></body></html>`)
      const bar = await page.locator('.page-nav').boundingBox()
      const menu = await page.locator('.ws-menu').boundingBox()
      expect(menu!.height).toBeGreaterThan(100)
      expect(menu!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height)
      expect(menu!.x + menu!.width).toBeLessThanOrEqual(1000)
      expect(menu!.y + menu!.height).toBeLessThanOrEqual(700)
      // Neither the page nor the seat lies over it: its first and its last row are what is under the pointer there
      for (const row of [page.locator('.ws-menu [role="menuitem"]').first(), page.locator('.ws-menu [role="menuitem"]').last()]) {
        const at = await row.boundingBox()
        const hit = await page.evaluate(
          ([x, y]) => document.elementFromPoint(x!, y!)?.closest('[role="menuitem"]')?.textContent ?? null,
          [at!.x + at!.width / 2, at!.y + at!.height / 2],
        )
        expect(hit).toBe(await row.textContent())
      }
    } finally {
      await page.close()
    }
  })

  test('placed in the least room a page may give it, against the frame’s bottom edge, its box is drawn within that room', async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
    try {
      await page.setContent(document_(await markup(false)))
      const seat = await page.locator('.ws-seat').boundingBox()
      const form = await page.locator('.ws-seat form').boundingBox()
      expect(seat!.height).toBeLessThanOrEqual(SEAT.minHeight)
      expect(form!.y + form!.height).toBeLessThanOrEqual(700)
      expect(form!.y).toBeGreaterThanOrEqual(SLOT.top)
      expect(form!.height).toBeGreaterThanOrEqual(30)
    } finally {
      await page.close()
    }
  })
})
