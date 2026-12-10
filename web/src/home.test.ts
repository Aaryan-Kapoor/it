// The home in a stand-in browser with a stand-in backend. What it must get right: one list of
// every workspace, what needs the person first and then what is at work and then the rest, each
// state drawn one way; a row opens its workspace, and is renamed, pinned and archived from its menu
// or its keys, with a way back; the archived are read a page at a time and brought back; the one
// line about an agent app in trouble; the sidebar's ways and its foot, which are the same on every
// view the sidebar leads to; and the switcher over every workspace, page, machine and screen,
// which hands words to the start box without starting anything.
import { TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.now()
const MIN = 60_000
const asked: { name: string; args: Record<string, unknown> }[] = []
let data: Record<string, unknown> = {}
/** What each of the owner's calls answers, where a test says, and otherwise that a stop was asked. */
let answers: Record<string, unknown> = {}
vi.mock('convex/react', () => ({
  useConvex: () => ({
    query: async (fn: unknown) => data[getFunctionName(fn as never)] ?? {},
    subscribeToConnectionState: () => () => {},
    connectionState: () => ({ isWebSocketConnected: true }),
  }),
  useMutation: (fn: unknown) => async (args: Record<string, unknown>) => {
    const name = getFunctionName(fn as never)
    asked.push({ name, args })
    const a = answers[name]
    return typeof a === 'function' ? (a as (x: unknown) => unknown)(args) : (a ?? { stopping: true })
  },
  useQuery: (fn: unknown, args: unknown) => (args === 'skip' ? undefined : data[getFunctionName(fn as never)]),
}))
const went: string[] = []
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  navigate: (to: string) => void went.push(to),
  displayKey: () => 'display-key-0000000000',
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const facts = {
  start: 'handed_off',
  startStopped: false,
  bound: true,
  via: null,
  run: null,
  turn: null,
  ended: null,
  stoppedAt: null,
  machine: { seenAt: NOW, off: false, revoked: false },
}
const ws = (over: Record<string, unknown>) => ({
  harness: 'claude-code',
  via: null,
  machine: { id: 'm1', name: 'studio' },
  folder: 'it',
  folderPath: '~/code/it',
  status: 'idle',
  failure: null,
  stopping: false,
  facts,
  said: null,
  doing: null,
  doings: [],
  asking: false,
  waitsOn: null,
  call: null,
  pinned: false,
  mode: null,
  face: null,
  createdAt: NOW - 30 * MIN,
  updatedAt: NOW - 10 * MIN,
  archivedAt: null,
  ...over,
})
const LOOKS = ws({
  key: 'wlooksaaaaaaaaaaaaaa',
  title: 'Landing page, three looks',
  asking: true,
  waitsOn: 'page',
  face: { slug: 'looks', title: 'Three looks', version: 2 },
  said: { text: 'Pick one of the three looks on the page.', at: NOW - 4 * MIN },
})
const TIDY = ws({
  key: 'wtidyaaaaaaaaaaaaaaa',
  title: 'Tidy the Downloads folder',
  harness: 'codex',
  asking: true,
  waitsOn: 'call',
  call: { id: 'call1', sentence: 'May I move 312 files to the Trash?', at: NOW - 7 * MIN, framed: true },
})
const CHAIR = ws({
  key: 'wchairaaaaaaaaaaaaaa',
  title: 'A chair for the reading nook',
  facts: { ...facts, turn: { since: NOW - 18 * MIN, endedAt: null } },
  face: { slug: 'chair', title: 'Reading chair', version: 4 },
  doing: { text: 'Pricing it in oak', at: NOW - 10_000 },
  doings: [
    { text: 'Fitting the armrests', at: NOW - 60_000 },
    { text: 'Pricing it in oak', at: NOW - 10_000 },
  ],
})
const FAILED = ws({
  key: 'wfailaaaaaaaaaaaaaaa',
  title: 'Onboarding, in Spanish',
  folderPath: '~/code/it-site',
  mode: 'auto',
  status: 'failed',
  failure: 'exited',
  facts: { ...facts, run: null, ended: { at: NOW - 25 * MIN, outcome: 'failed', failure: 'exited' } },
  milestones: {
    asked: NOW - 26 * MIN,
    claimed: NOW - 26 * MIN + 300,
    began: NOW - 26 * MIN + 1400,
    bound: null,
    heard: null,
    ended: { at: NOW - 26 * MIN + 2400, outcome: 'failed', failure: 'exited', code: 1 },
  },
})
const TWO_APPS = {
  id: 'm1',
  name: 'studio',
  lastSeenAt: NOW,
  connectorVersion: '0.2.0',
  runsIt: true,
  harnesses: [
    { id: 'claude-code', version: '2.1.4', addon: 'connected' },
    { id: 'codex', version: '0.167.0', addon: 'connected' },
  ],
  wanted: ['claude-code', 'codex'],
  starts: ['claude-code', 'codex'],
  folders: [{ path: '~/code/it-site', name: 'it-site', at: NOW }],
}
const machine = {
  id: 'm1',
  name: 'studio',
  lastSeenAt: NOW,
  connectorVersion: '0.2.0',
  runsIt: true,
  harnesses: [{ id: 'claude-code', version: '2.1.4', addon: 'connected' }],
  wanted: ['claude-code'],
  starts: ['claude-code'],
  folders: [],
}
const screen = (over: Record<string, unknown>) => ({
  here: false,
  kind: 'computer',
  viewport: null,
  paired: true,
  agents: true,
  lastSeenAt: NOW,
  usedAt: null,
  awakeUntil: NOW + MIN,
  shows: null,
  asked: null,
  lockedTo: null,
  ...over,
})
const TOWER = ws({
  key: 'wtoweraaaaaaaaaaaaaa',
  title: 'Move invoices to the new schema',
  harness: 'codex',
  machine: { id: 'm2', name: 'tower' },
  folder: 'billing',
})
const DONE = ws({ key: 'wdoneaaaaaaaaaaaaaaa', title: 'Release 0.2: what changed', updatedAt: NOW - 40 * MIN, pinned: true })

let root: Root
let host: HTMLElement
const signedOut: string[] = []
const DISPLAY = { id: 'display-1', name: 'Chrome on Linux', named: false, push: false }
async function shown(more: string[] = []) {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.workspaces, TAKES.pins, TAKES.screens, TAKES.showOn, ...more])
  const { Home } = await import('./home')
  const { Toasts } = await import('./notifications')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () =>
    root.render(
      createElement(
        'div',
        null,
        createElement(Home, { onFind: () => signedOut.push('find'), onTour: () => signedOut.push('tour'), onSignOut: () => signedOut.push('out') }),
        createElement(Toasts),
      ),
    ),
  )
}
/** The frame at one of the views it leads to, with that view beside the sidebar. */
async function framed(at: '/' | '/pages' | '/machines' | '/displays' | '/settings', display: typeof DISPLAY | null = DISPLAY, count?: number) {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.workspaces, TAKES.pins, TAKES.screens, TAKES.showOn])
  const { Frame } = await import('./home')
  const { Toasts } = await import('./notifications')
  const view = createElement('main', { className: 'list-view', id: 'the-view' }, `The view at ${at}`)
  const frame = (to: typeof at) =>
    createElement(
      'div',
      null,
      createElement(
        Frame,
        {
          at: to,
          count,
          display,
          onFind: () => signedOut.push('find'),
          onTour: () => signedOut.push('tour'),
          onSignOut: () => signedOut.push('out'),
        },
        view,
      ),
      createElement(Toasts),
    )
  if (!host?.isConnected) {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  }
  await act(async () => root.render(frame(at)))
}
const ways = () => [...host.querySelectorAll('.hm-ways a, .hm-ways button')] as HTMLElement[]
const lit = () =>
  ways()
    .filter((a) => a.getAttribute('aria-current') === 'page')
    .map((a) => a.querySelector('.hm-way-t')!.textContent)
async function switcher(owner = true) {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.workspaces, TAKES.screens])
  const { Switcher } = await import('./switcher')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  const pages = [
    {
      id: 'p1',
      slug: 'deploy',
      title: 'Deploy checklist',
      version: 1,
      updatedAt: NOW - 2 * 3_600_000,
      agent: 'claude-code',
      machine: 'studio',
      pending: 0,
      pinned: false,
    },
  ]
  await act(async () => root.render(createElement(Switcher, { owner, pages, onClose: () => signedOut.push('closed'), startable: true })))
}
const rows = () => [...host.querySelectorAll('.hm-list .hm-row')] as HTMLElement[]
const row = (title: string) => rows().find((r) => r.textContent?.includes(title))!
const toasts = () => [...host.querySelectorAll('.toast')].map((t) => t.textContent)
async function key(on: Element, k: string) {
  await act(async () => {
    on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
  })
}
async function typeIn(field: HTMLInputElement, text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  // The clock stands where the workspaces below were written, so that a slow run finds the
  // machine as recently heard from and each time as long ago as when the file was read
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  asked.length = 0
  went.length = 0
  signedOut.length = 0
  answers = {}
  localStorage.clear()
  history.replaceState(null, '', '/')
  data = {
    'workspaces:list': [CHAIR, DONE, LOOKS, TIDY, TOWER, FAILED],
    'machines:list': [machine],
    'displays:screens': [screen({ id: 'd-here', name: 'This browser', here: true }), screen({ id: 'd-tv', name: 'Living room TV', kind: 'tv' })],
    'notifications:list': [],
  }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('the home', () => {
  test('one list holds every workspace: what needs the person first, the failed start first of all, then what is at work, then the rest', async () => {
    await shown()
    expect(rows().map((r) => r.querySelector('.hm-row-title')!.textContent)).toEqual([
      'Onboarding, in Spanish',
      'Tidy the Downloads folder',
      'Landing page, three looks',
      'A chair for the reading nook',
      'Release 0.2: what changed',
      'Move invoices to the new schema',
    ])
    // A hairline between the three parts, and no headings
    expect(host.querySelectorAll('.hm-list .hm-gap')).toHaveLength(2)
    expect(row('Onboarding').querySelector('.hm-row-st')!.textContent).toBe('Could not start25m')
    expect(row('Onboarding').querySelector('.hm-st-red')).not.toBeNull()
    expect(row('Tidy').querySelector('.hm-row-st')!.textContent).toBe('Needs you7m')
    expect(row('Landing').querySelector('.hm-st-amber')).not.toBeNull()
    // Working is a green dot and its time, and says nothing in words
    expect(row('A chair').querySelector('.hm-st-live')!.getAttribute('aria-label')).toBe('Working')
    expect(row('A chair').querySelector('.hm-row-st')!.textContent).toBe('18m')
    // Finished is only its time, a step quieter
    expect(row('Release').querySelector('.hm-row-st')!.textContent).toBe('40m')
    expect(row('Release').hasAttribute('data-rest')).toBe(true)
    expect(row('Release').querySelector('[aria-label="Pinned"]')).not.toBeNull()
    // The machine is named only where it is not the one It runs on
    expect(row('Move invoices').querySelector('.hm-row-ctx')!.textContent).toBe('billing · tower')
    expect(row('A chair').querySelector('.hm-row-ctx')!.textContent).toBe('it')
    // A call is said in its agent's own sentence, where the pointer rests on its row
    expect(row('Tidy').getAttribute('data-tip')).toBe('Codex on studio, in it\nMay I move 312 files to the Trash?\nHas waited for you 7 minutes')
    expect(row('Landing').getAttribute('data-tip')).not.toContain('?')
    // Nothing is answered here: no answers, cards or pictures
    expect(host.querySelectorAll('.hm-list button:not(.hm-row-more):not(.hm-older)')).toHaveLength(0)
  })

  test('a row opens its workspace', async () => {
    await shown()
    await act(async () => row('Tidy').click())
    expect(went).toEqual(['/w/wtidyaaaaaaaaaaaaaaa'])
  })

  test('a row’s menu renames, pins and archives it, and archiving can be undone', async () => {
    answers['workspaces:pin'] = null
    answers['workspaces:archive'] = null
    answers['workspaces:unarchive'] = null
    answers['workspaces:rename'] = null
    await shown()
    const more = () => row('A chair').parentElement!.querySelector('.hm-row-more') as HTMLButtonElement
    await act(async () => more().click())
    const items = () => [...document.querySelectorAll('.hm-menu .hm-mi')] as HTMLButtonElement[]
    expect(items().map((b) => b.textContent)).toEqual(['RenameR', 'PinP', 'ArchiveE'])
    await act(async () => items()[1]!.click())
    expect(asked.at(-1)).toEqual({ name: 'workspaces:pin', args: { key: 'wchairaaaaaaaaaaaaaa' } })
    expect(toasts()).toContain('Pinned to the top of your workspaces.')
    await act(async () => more().click())
    await act(async () => items()[0]!.click())
    const field = host.querySelector('.hm-rename') as HTMLInputElement
    expect(field.value).toBe('A chair for the reading nook')
    await typeIn(field, 'A reading chair')
    await key(field, 'Enter')
    expect(asked.at(-1)).toEqual({ name: 'workspaces:rename', args: { key: 'wchairaaaaaaaaaaaaaa', title: 'A reading chair' } })
    // Pressed with the right button, a row opens the same menu
    await act(async () => {
      row('Release').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
    })
    expect(items().map((b) => b.textContent)).toEqual(['RenameR', 'UnpinP', 'ArchiveE'])
    await act(async () => items()[2]!.click())
    expect(asked.at(-1)).toEqual({ name: 'workspaces:archive', args: { key: 'wdoneaaaaaaaaaaaaaaa' } })
    const undo = [...host.querySelectorAll('.toast button')].find((b) => b.textContent === 'Undo') as HTMLButtonElement
    await act(async () => undo.click())
    expect(asked.at(-1)).toEqual({ name: 'workspaces:unarchive', args: { key: 'wdoneaaaaaaaaaaaaaaa' } })
  })

  test('the row that has the keyboard is pinned with P, archived with E and renamed with R, and the arrows move between rows', async () => {
    answers['workspaces:pin'] = null
    answers['workspaces:archive'] = null
    await shown()
    row('A chair').focus()
    await key(row('A chair'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Release'))
    await key(row('Release'), 'ArrowUp')
    await key(row('A chair'), 'p')
    expect(asked.at(-1)).toEqual({ name: 'workspaces:pin', args: { key: 'wchairaaaaaaaaaaaaaa' } })
    await key(row('A chair'), 'e')
    expect(asked.at(-1)).toEqual({ name: 'workspaces:archive', args: { key: 'wchairaaaaaaaaaaaaaa' } })
    await key(row('Tidy'), 'r')
    expect(host.querySelector('.hm-rename')).not.toBeNull()
  })

  test('the archived are counted at the end of the list, read a page at a time, and each can be brought back', async () => {
    data['workspaces:archived'] = {
      count: 2,
      workspaces: [
        { ...CHAIR, key: 'woldaaaaaaaaaaaaaaaa', title: 'Tax documents, 2026', archivedAt: NOW - 3 * 86_400_000 },
        { ...LOOKS, key: 'wold2aaaaaaaaaaaaaaa', title: 'Evening chess', archivedAt: NOW - 86_400_000 },
      ],
      next: null,
    }
    answers['workspaces:unarchive'] = null
    await shown([TAKES.archived])
    const older = host.querySelector('.hm-older') as HTMLButtonElement
    expect(older.textContent).toBe('2 archived')
    await act(async () => older.click())
    const list = host.querySelector('.hm-list') as HTMLElement
    expect(list.getAttribute('aria-label')).toBe('Archived workspaces')
    expect([...list.querySelectorAll('.hm-row-title')].map((t) => t.textContent)).toEqual(['Tax documents, 2026', 'Evening chess'])
    expect(list.querySelector('.hm-row-st')!.textContent).toBe('3 days ago')
    await act(async () => (list.querySelector('.hm-bring') as HTMLButtonElement).click())
    expect(asked.at(-1)).toEqual({ name: 'workspaces:unarchive', args: { key: 'woldaaaaaaaaaaaaaaaa' } })
    expect(toasts()).toContain('“Tax documents, 2026” is back among your workspaces.')
    await act(async () => (host.querySelector('[aria-label="Back to your workspaces"]') as HTMLButtonElement).click())
    expect(host.querySelector('.hm-list')!.getAttribute('aria-labelledby')).toBe('hm-list-label')
  })

  test('an agent app in trouble gives the foot one line, which leads to Machines, and nothing is said when all is well', async () => {
    await shown()
    expect(host.querySelector('.hm-trouble')).toBeNull()
    act(() => root.unmount())
    host.remove()
    data['machines:list'] = [{ ...TWO_APPS, harnesses: [...TWO_APPS.harnesses, { id: 'pi', addon: 'too_old' }], wanted: [...TWO_APPS.wanted, 'pi'] }]
    await shown()
    const line = host.querySelector('.hm-trouble') as HTMLAnchorElement
    expect(line.textContent).toBe('Pi needs a look')
    expect(line.getAttribute('data-tip')).toBe('On studio, Pi is too old to connect.\nOpen Machines to see to it.')
    await act(async () => line.click())
    expect(went).toEqual(['/machines'])
    expect(host.querySelector('.hm-nav [aria-label="needs a look"]')).not.toBeNull()
  })

  test('the sidebar leads to a new workspace, Go to, the pages with their count, machines, displays and settings, and a phone has the same in a bar under the thumb', async () => {
    const { FIND_KEY } = await import('./home')
    await framed('/', DISPLAY, 12)
    expect(ways().map((a) => a.textContent)).toEqual(['New workspace', `Go to${FIND_KEY}`, 'Pages12', 'Machines', 'Displays', 'Settings'])
    expect(lit()).toEqual(['New workspace'])
    await act(async () => ways()[2]!.click())
    expect(went).toEqual(['/pages'])
    await act(async () => ways()[5]!.click())
    expect(went).toEqual(['/pages', '/settings'])
    await act(async () => (host.querySelector('.hm-search') as HTMLButtonElement).click())
    expect(signedOut).toEqual(['find'])
    // A new workspace, asked for on the home, is the box, which is given the keyboard
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    await act(async () => ways()[0]!.click())
    expect(went).toEqual(['/pages', '/settings'])
    expect(document.activeElement).toBe(host.querySelector('.hm-composer textarea'))
    const phone = [...host.querySelectorAll('.hm-nav a')] as HTMLAnchorElement[]
    expect(phone.map((a) => a.textContent)).toEqual(['Home', 'Pages', 'Machines', 'Displays'])
  })

  test('the sidebar stays as it is on every view it leads to, with that view beside it and the way to it lit, and the home’s box only on the home', async () => {
    await framed('/', DISPLAY, 3)
    const side = host.querySelector('.hm-side')
    const list = host.querySelector('.hm-list')
    expect(host.querySelector('.hm-composer')).not.toBeNull()
    expect(host.querySelector('#the-view')).toBeNull()
    for (const [at, way] of [
      ['/pages', 'Pages'],
      ['/machines', 'Machines'],
      ['/displays', 'Displays'],
      ['/settings', 'Settings'],
    ] as const) {
      await framed(at, DISPLAY, 3)
      // The same sidebar, not one drawn afresh, so that nothing in it moves
      expect(host.querySelector('.hm-side')).toBe(side)
      expect(host.querySelector('.hm-list')).toBe(list)
      expect(lit()).toEqual([way])
      expect(host.querySelector('.hm')!.getAttribute('data-at')).toBe(at.slice(1))
      expect(host.querySelector('.hm-main .hm-site #the-view')!.textContent).toBe(`The view at ${at}`)
      expect(host.querySelector('.hm-composer')).toBeNull()
      expect(host.querySelector('.hm-nav a[aria-current="page"]')?.textContent ?? null).toBe(way === 'Settings' ? null : way)
    }
    // A workspace's row still opens it from any of them
    await act(async () => row('A chair for the reading nook').click())
    expect(went).toEqual(['/w/wchairaaaaaaaaaaaaaa'])
  })

  test('the foot is this display, by its name, with which It this is and whether it is live, and its menu names it, turns on notifications, pairs a screen, gives the tour and signs out', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    vi.stubGlobal('Notification', { permission: 'default' })
    Object.assign(navigator, { serviceWorker: {} })
    vi.stubGlobal('PushManager', function PushManager() {})
    try {
      await framed('/pages')
      const you = host.querySelector('.hm-you') as HTMLButtonElement
      expect(you.querySelector('.hm-you-name')!.textContent).toBe('Chrome on Linux')
      expect(you.querySelector('.hm-you-it')!.textContent).toMatch(/^It \d+\.\d+\.\d+.* · Live$/)
      // A display with no name of its own is asked for one, quietly
      expect(you.querySelector('.hm-flag')).not.toBeNull()
      await act(async () => you.click())
      const items = [...document.querySelectorAll('.hm-menu .hm-mi')] as HTMLButtonElement[]
      expect(items.map((b) => b.textContent)).toEqual(['Name this display', 'Turn on notifications', 'Pair a screen', 'Take the tour', 'Sign out'])
      expect(document.querySelector('.hm-menu .hm-about')!.textContent).toMatch(/^It \d+\.\d+\.\d+.*Live$/)
      await act(async () => items[3]!.click())
      expect(signedOut).toEqual(['tour'])
      await act(async () => you.click())
      await act(async () => ([...document.querySelectorAll('.hm-menu .hm-mi')] as HTMLButtonElement[]).at(-1)!.click())
      expect(signedOut).toEqual(['tour', 'out'])
    } finally {
      vi.unstubAllGlobals()
      delete (navigator as { serviceWorker?: unknown }).serviceWorker
    }
  })

  test('naming this display is done in the foot, where Escape leaves it as it was and Save keeps the name', async () => {
    await framed('/machines')
    await act(async () => (host.querySelector('.hm-you') as HTMLButtonElement).click())
    await act(async () => ([...document.querySelectorAll('.hm-menu .hm-mi')] as HTMLButtonElement[])[0]!.click())
    const field = host.querySelector('.hm-name input') as HTMLInputElement
    expect(field.getAttribute('aria-label')).toBe('Name for this display')
    expect(document.activeElement).toBe(field)
    await key(field, 'Escape')
    expect(host.querySelector('.hm-name')).toBeNull()
    await act(async () => (host.querySelector('.hm-you') as HTMLButtonElement).click())
    await act(async () => ([...document.querySelectorAll('.hm-menu .hm-mi')] as HTMLButtonElement[])[0]!.click())
    await typeIn(host.querySelector('.hm-name input') as HTMLInputElement, 'Kitchen TV')
    answers['displays:rename'] = null
    await act(async () => (host.querySelector('.hm-name button[type="submit"]') as HTMLButtonElement).click())
    expect(asked.at(-1)).toEqual({ name: 'displays:rename', args: { displayId: 'display-1', name: 'Kitchen TV' } })
    expect(host.querySelector('.hm-name')).toBeNull()
    // Named, it is offered to be named again, and asks for nothing
    await framed('/machines', { ...DISPLAY, name: 'Kitchen TV', named: true, push: true })
    expect(host.querySelector('.hm-you .hm-flag')).toBeNull()
    await act(async () => (host.querySelector('.hm-you') as HTMLButtonElement).click())
    expect(([...document.querySelectorAll('.hm-menu .hm-mi')] as HTMLButtonElement[]).map((b) => b.textContent)).toEqual([
      'Rename this display',
      'Pair a screen',
      'Take the tour',
      'Sign out',
    ])
  })

  test('a phone has the same menu at the top of its page, with Settings in it, since it has no sidebar beside the page', async () => {
    await shown()
    await act(async () => (host.querySelector('[aria-label="More"]') as HTMLButtonElement).click())
    const items = [...document.querySelectorAll('.hm-menu .hm-mi')] as HTMLButtonElement[]
    expect(items.map((b) => b.textContent)).toEqual(['Settings', 'Pair a screen', 'Take the tour', 'Sign out'])
    await act(async () => items[2]!.click())
    expect(signedOut).toEqual(['tour'])
  })

  test('with nothing yet, the list says so, and the box says what will happen and offers a few things to ask', async () => {
    data['workspaces:list'] = []
    await shown()
    expect(host.querySelector('.hm-empty')!.textContent).toBe('No workspaces yetStart an agent, and what it makes for you is kept here.')
    expect(host.querySelector('h1')!.textContent).toBe('What should an agent make?')
    expect([...host.querySelectorAll('.hm-try')].map((b) => b.textContent)).toHaveLength(3)
  })
})

describe('the switcher', () => {
  test('with nothing typed it shows the five workspaces that matter most, and the pages, machines and screens whole', async () => {
    data['workspaces:list'] = [CHAIR, DONE, LOOKS, TIDY, TOWER, FAILED]
    await switcher()
    expect([...host.querySelectorAll('.sw-g')].map((g) => g.textContent)).toEqual(['Workspaces5 of 6', 'Pages', 'Machines', 'Screens'])
    const items = [...host.querySelectorAll('.sw-i')]
    expect(items[0]!.querySelector('.sw-t')!.textContent).toBe('Onboarding, in Spanish')
    expect(items[0]!.querySelector('.hm-row-st')!.textContent).toBe('Could not start25m')
    expect(items.map((i) => i.querySelector('.sw-t')!.textContent)).toContain('Deploy checklist')
    expect(items.map((i) => i.querySelector('.sw-c')!.textContent)).toContain('From Claude Code’s own window')
    expect((host.querySelector('.sw-in input') as HTMLInputElement).placeholder).toBe('Go to a workspace, page, machine or screen')
  })

  test('a workspace at work, drawn as a dot alone, is said in the same words as its row in the sidebar', async () => {
    await switcher()
    const chair = [...host.querySelectorAll('.sw-i')].find((i) => i.textContent?.includes('A chair for the reading nook')) as HTMLElement
    expect(chair.querySelector('[aria-label="Working"]')).not.toBeNull()
    act(() => root.unmount())
    host.remove()
    await shown()
    expect(chair.getAttribute('title')).toBe(row('A chair for the reading nook').getAttribute('data-tip'))
    expect(chair.getAttribute('title')).toMatch(/^Claude Code on studio, in it\n/)
  })

  test('typing underlines what matched, offers to start an agent with the words, and hands them to the box without starting', async () => {
    await switcher()
    const field = host.querySelector('.sw-in input') as HTMLInputElement
    await typeIn(field, 'tidy')
    const first = host.querySelector('.sw-i') as HTMLElement
    expect(first.querySelector('mark')!.textContent).toBe('Tidy')
    expect([...host.querySelectorAll('.sw-g')].map((g) => g.textContent)).toEqual(['Workspaces', 'Start'])
    await key(field, 'Enter')
    expect(went).toEqual(['/w/wtidyaaaaaaaaaaaaaaa'])
    await typeIn(field, 'plan four raised beds')
    await key(field, 'ArrowDown')
    const start = [...host.querySelectorAll('.sw-i')].find((i) => i.textContent?.includes('Start an agent with')) as HTMLElement
    expect(start.querySelector('.sw-t')!.textContent).toBe('Start an agent with “plan four raised beds”')
    await act(async () => start.click())
    expect(went.at(-1)).toBe('/')
    expect(asked.some((a) => a.name === 'workspaces:start')).toBe(false)
  })

  test('a screen is offered its workspaces and pages, and nothing that manages or starts', async () => {
    await switcher(false)
    expect([...host.querySelectorAll('.sw-g')].map((g) => g.textContent)).toEqual(['Workspaces5 of 6', 'Pages'])
    // It promises only what it lists
    expect((host.querySelector('.sw-in input') as HTMLInputElement).placeholder).toBe('Go to a workspace or page')
    await typeIn(host.querySelector('.sw-in input') as HTMLInputElement, 'zzz')
    expect(host.querySelector('.sw-none')!.textContent).toBe('Nothing matches “zzz”.')
  })
})
