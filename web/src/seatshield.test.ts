// The seat over a page, in Chromium itself: the seat's own markup as the view draws it and the
// site's own stylesheets, laid where the geometry puts it, over a stand-in for the page with a
// field of its own right under the seat's box. While the seat settles, a press on its box lands
// nowhere, neither in the box nor in the page; once it has settled, the press lands in the box.
// And a seat placed in the least room a page may give it draws its box within that room.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SEAT, type WorkspaceFacts } from '@it/protocol'
import { type Browser, chromium } from 'playwright'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { seatStyle } from './seat'

vi.mock('convex/react', () => ({
  useConvex: () => ({}),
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
const ASK = {
  id: 'ask1',
  question: 'May I write the cleaned rows?',
  detail: null,
  code: null,
  options: [{ value: 'write', label: 'Write it', primary: true }],
  at: NOW,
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
  asking: true,
  waitsOn: 'ask' as const,
  ask: ASK,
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
const css = ['styles.css', 'home.css', 'workspace.css'].map((f) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), f), 'utf8')).join('\n')

/** The placed seat's own markup, as the view draws it, settling or not. */
async function markup(settling: boolean): Promise<string> {
  const { Seat } = await import('./workspace-seat')
  const { allowedFor } = await import('./workspace-words')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const w = { ...W, ask: null, waitsOn: null }
  await act(async () =>
    root.render(
      createElement(Seat, {
        w,
        tone: 'idle',
        line: { kind: 'idle', text: 'Done' },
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
        onAnswer: () => {},
        answering: false,
        menu: {
          w,
          allowed: allowedFor('owner'),
          open: false,
          onOpen: () => {},
          onRename: () => {},
          onRenameAsked: () => {},
          onArchive: () => {},
          onUnarchive: () => {},
          onPin: () => {},
          faceId: null,
          display: null,
          system: null,
          conversation: null,
        },
        notices: null,
        alert: null,
        pageId: null,
        pageTitle: 'Q4 numbers',
        user: 'user-1',
        placement: { placed: true, style: {} },
        settling,
        appearing: false,
        renaming: false,
        setRenaming: () => {},
        now: NOW,
      } as never),
    ),
  )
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
  })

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
