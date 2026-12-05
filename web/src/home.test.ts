// The home in a stand-in browser with a stand-in backend. What it must get right: one list of
// every workspace, what needs the person first and then what is at work and then the rest, each
// state drawn one way; a row opens its workspace, and is renamed, pinned and archived from its menu
// or its keys, with a way back; the archived are read a page at a time and brought back; the one
// line about an agent app in trouble; and the switcher over every workspace, page, machine and
// screen, which hands words to the start box without starting anything.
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
  ask: null,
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
  waitsOn: 'ask',
  ask: {
    id: 'ask1',
    question: 'May I move 312 files to the Trash?',
    detail: 'They come to 4.1 GB.',
    code: null,
    options: [
      { value: 'move', label: 'Move them', primary: true },
      { value: 'keep', label: 'Not now' },
    ],
    at: NOW - 7 * MIN,
  },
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
async function shown(more: string[] = []) {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.workspaces, TAKES.asks, TAKES.screens, TAKES.showOn, ...more])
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
    expect(row('Tidy').getAttribute('data-tip')).toBe('Codex on studio, in it\nHas waited for you 7 minutes')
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

  test('the foot leads to Pages, Machines and Displays, Search opens the switcher, and the menu has settings, pairing, the tour and signing out', async () => {
    await shown()
    const nav = [...host.querySelectorAll('.hm-nav a')] as HTMLAnchorElement[]
    expect(nav.map((a) => a.textContent)).toEqual(['Home', 'Pages', 'Machines', 'Displays'])
    await act(async () => nav[1]!.click())
    expect(went).toEqual(['/pages'])
    await act(async () => (host.querySelector('.hm-search') as HTMLButtonElement).click())
    expect(signedOut).toEqual(['find'])
    await act(async () => (host.querySelector('[aria-label="More"]') as HTMLButtonElement).click())
    const items = [...document.querySelectorAll('.hm-menu .hm-mi')] as HTMLButtonElement[]
    expect(items.map((b) => b.textContent)).toEqual(['Settings', 'Pair a screen', 'Take the tour', 'Sign out'])
    await act(async () => items[2]!.click())
    expect(signedOut).toEqual(['find', 'tour'])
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
    await typeIn(host.querySelector('.sw-in input') as HTMLInputElement, 'zzz')
    expect(host.querySelector('.sw-none')!.textContent).toBe('Nothing matches “zzz”.')
  })
})
