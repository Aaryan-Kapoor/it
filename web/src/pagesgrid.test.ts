// The owner's grid of pages in a stand-in browser with a stand-in backend. What it must get right:
// one card for every workspace and every page that is no workspace's face, each state drawn one
// way; the filters and their dots; the order, its menu, and that no card moves because an agent
// finished; the search and "Make it"; the keys; pinning; a card's menu, with renaming, archiving
// and deleting; the archived pages and bringing one back; and the pill that starts an agent, with
// the new card coming up first.
import { TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.now()
const MIN = 60_000
const asked: { name: string; args: Record<string, unknown> }[] = []
let data: Record<string, unknown> = {}
vi.mock('convex/react', () => ({
  useAction: () => async () => null,
  useConvex: () => ({
    query: async (fn: unknown) => data[getFunctionName(fn as never)] ?? {},
    mutation: async (fn: unknown, args: Record<string, unknown>) => {
      asked.push({ name: getFunctionName(fn as never), args })
      return { key: 'wnewaaaaaaaaaaaaaaaa' }
    },
    subscribeToConnectionState: () => () => {},
    connectionState: () => ({ isWebSocketConnected: true }),
  }),
  useMutation: (fn: unknown) => async (args: Record<string, unknown>) => {
    asked.push({ name: getFunctionName(fn as never), args })
    return {}
  },
  useQuery: (fn: unknown, args: unknown) => (args === 'skip' ? undefined : data[getFunctionName(fn as never)]),
}))
const went: string[] = []
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  navigate: (to: string) => void went.push(to),
  displayKey: () => 'display-key-0000000000',
}))
vi.mock('./session', () => ({ useSession: () => ({ service: undefined }) }))
vi.mock('./mount', () => ({ Mount: () => null }))
// The picture on a card has tests of its own: here it only says which page it is of
vi.mock('./preview', () => ({ Preview: ({ artifactId }: { artifactId: string }) => createElement('span', { 'data-picture': artifactId }) }))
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
const working = { ...facts, turn: { since: NOW - 3 * MIN, endedAt: null } }
const ws = (key: string, title: string, over: Record<string, unknown> = {}) => ({
  key,
  title,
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
  showOn: null,
  createdAt: NOW - 90 * MIN,
  updatedAt: NOW - 30 * MIN,
  archivedAt: null,
  ...over,
})
const page = (slug: string, title: string, over: Record<string, unknown> = {}) => ({
  id: `id-${slug}`,
  slug,
  title,
  version: 1,
  updatedAt: NOW - 20 * MIN,
  agent: 'codex',
  machine: 'laptop',
  session: { harness: 'codex', id: `s-${slug}` },
  pending: 0,
  pinned: false,
  call: null,
  work: { turn: null, machineSeenAt: NOW, stoppedAt: null },
  saidAt: null,
  ...over,
})
const CALL = { id: 'c1', sentence: 'The fix is drafted. It is on the page, to merge or to leave.', at: NOW - 4 * MIN, framed: true }
// Six cards. Newest first with what needs the person and what is at work leading: PR, Runs, Notes, Brief (pinned), Outage, Lisbon
const PR = ws('wpraaaaaaaaaaaaaaaaa', 'Pull request 557', { call: CALL, face: { slug: 'pr', title: 'Pull request 557', version: 2 }, updatedAt: NOW - 6 * MIN })
const RUNS = ws('wrunsaaaaaaaaaaaaaaa', 'Test run time', {
  facts: working,
  face: { slug: 'runs', title: 'Test run time', version: 1 },
  doing: { text: 'finding what got slower on Tuesday', at: NOW - 10_000 },
  updatedAt: NOW - MIN,
})
const NOTES = ws('wnotesaaaaaaaaaaaaaa', 'Release notes for version 50', {
  facts: working,
  via: 't3',
  doings: [
    { text: 'Reading the 38 changes since version 49.', at: NOW - 3 * MIN },
    { text: 'Writing “What is new”', at: NOW - MIN },
  ],
  doing: { text: 'Writing “What is new”', at: NOW - MIN },
  updatedAt: NOW - 2 * MIN,
  showOn: 'd-tv',
})
const LISBON = ws('wlisbonaaaaaaaaaaaaa', 'Three days in Lisbon', { machine: { id: 'm2', name: 'laptop' }, updatedAt: NOW - 50 * MIN })
const PAGES = [
  page('pr', 'Pull request 557', { agent: 'claude-code', machine: 'studio', updatedAt: NOW - 6 * MIN }),
  page('runs', 'Test run time', { agent: 'claude-code', machine: 'studio', updatedAt: NOW - 5 * MIN }),
  page('brief', 'This morning’s brief', { pinned: true, updatedAt: NOW - 42 * MIN }),
  page('outage', 'Outage note to customers', { updatedAt: NOW - 14 * MIN }),
]
const machine = {
  id: 'm1',
  name: 'studio',
  lastSeenAt: NOW,
  connectorVersion: '0.2.0',
  runsIt: true,
  harnesses: [{ id: 'claude-code', version: '2.1.4', addon: 'connected' }],
  wanted: ['claude-code'],
  starts: ['claude-code'],
  folders: [{ path: '~/code/it', name: 'it', at: NOW }],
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

let root: Root
let host: HTMLElement
let query = ''
const queries: string[] = []
/** Draws the grid, or draws it again with what the backend says now and what is typed into the search. */
async function draw() {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.workspaces, TAKES.pins, TAKES.screens, TAKES.showOn, TAKES.archived, TAKES.attention])
  const { PagesGrid } = await import('./grid')
  const { Toasts } = await import('./notifications')
  if (!host?.isConnected) {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  }
  const onQuery = (q: string) => {
    queries.push(q)
    query = q
  }
  await act(async () =>
    root.render(createElement('div', null, createElement(PagesGrid, { pages: data['artifacts:list'] as never, query, onQuery }), createElement(Toasts))),
  )
}
const cards = () => [...host.querySelectorAll<HTMLElement>('.gr-card')]
const names = () => cards().map((c) => c.querySelector('.gr-name')?.textContent)
const card = (title: string) => cards().find((c) => c.querySelector('.gr-name')?.textContent === title) as HTMLElement
const item = (title: string) => card(title).closest('.gr-item') as HTMLElement
const filter = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('.gr-filter')].find((b) => b.textContent === name) as HTMLButtonElement
const menu = () => document.querySelector('.menu-pop') as HTMLElement | null
const rows = () => [...(menu()?.querySelectorAll('button') ?? [])].map((b) => b.textContent)
const row = (label: string) => [...(menu()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label) as HTMLButtonElement
const box = () => host.querySelector('.cp-words') as HTMLTextAreaElement | null
const toasts = () => [...host.querySelectorAll('.toast')].map((t) => t.textContent)
const click = (el: Element) => act(async () => (el as HTMLElement).click())
async function key(on: EventTarget, k: string, more: KeyboardEventInit = {}) {
  let event!: KeyboardEvent
  await act(async () => {
    event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more })
    on.dispatchEvent(event)
  })
  return event
}
async function typeIn(field: HTMLInputElement, text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const calls = (name: string) => asked.filter((a) => a.name === name).map((a) => a.args)

beforeEach(async () => {
  // What was left in the composer is kept for as long as the tab is open, so each test lets go of the one before
  const { changeDraft } = await import('./attach')
  changeDraft('it:new', () => ({ text: '', files: [], failed: null }))
  // The clock stands where the cards below were written
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  asked.length = 0
  went.length = 0
  queries.length = 0
  query = ''
  localStorage.clear()
  // This browser has kept what was opened for two hours, and nothing since
  localStorage.setItem('it.grid.seen', JSON.stringify({ since: NOW - 120 * MIN, at: {} }))
  history.replaceState(null, '', '/')
  data = {
    'workspaces:list': [LISBON, NOTES, PR, RUNS],
    'artifacts:list': PAGES,
    'machines:list': [machine],
    'displays:screens': [screen({ id: 'd-here', name: 'Desk', here: true }), screen({ id: 'd-tv', name: 'TV', kind: 'tv' })],
    'workspaces:archived': { count: 0, workspaces: [], next: null },
    'deletions:list': [],
    'notifications:list': [],
  }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.querySelector('.menu-pop')?.remove()
  vi.useRealTimers()
})

describe('the cards', () => {
  test('every workspace and every page that is no workspace’s face is one card, which opens it', async () => {
    await draw()
    expect(names()).toEqual([
      'Pull request 557',
      'Test run time',
      'Release notes for version 50',
      'This morning’s brief',
      'Outage note to customers',
      'Three days in Lisbon',
    ])
    // A workspace's picture is the page its conversation opened last, and a page's is the page
    expect(card('Pull request 557').querySelector('[data-picture]')!.getAttribute('data-picture')).toBe('id-pr')
    expect(card('Outage note to customers').querySelector('[data-picture]')!.getAttribute('data-picture')).toBe('id-outage')
    expect(card('Pull request 557').getAttribute('href')).toBe(`/w/${PR.key}`)
    expect(card('Outage note to customers').getAttribute('href')).toBe('/p/outage')
    await click(card('Pull request 557'))
    await click(card('Outage note to customers'))
    expect(went).toEqual([`/w/${PR.key}`, '/p/outage'])
  })

  test('under a card are its name and one line: the machine, T3 where it runs as a thread, its age with no “ago”, a pin, and the other screen it is for', async () => {
    await draw()
    const who = (title: string) => card(title).querySelector('.gr-who-t')!.textContent
    expect(who('Outage note to customers')).toBe('laptop · 14 min')
    expect(who('Three days in Lisbon')).toBe('laptop · 50 min')
    // A card at work says now, whenever it last changed
    expect(who('Release notes for version 50')).toBe('studio · T3 · now')
    expect(card('This morning’s brief').querySelector('.gr-pinned')!.getAttribute('aria-label')).toBe('Pinned')
    expect(card('Outage note to customers').querySelector('.gr-pinned')).toBeNull()
    expect(card('Release notes for version 50').querySelector('.gr-screen')!.textContent).toBe('TV')
    expect(card('Pull request 557').querySelector('.gr-screen')).toBeNull()
  })

  test('a card that needs the person has an amber edge and the call’s own sentence, and no other mark', async () => {
    await draw()
    expect(item('Pull request 557').dataset.state).toBe('needs')
    expect(card('Pull request 557').querySelector('.gr-chip')!.textContent).toBe(CALL.sentence)
    expect(card('Pull request 557').querySelector('.gr-mark')).toBeNull()
    expect(host.querySelectorAll('.gr-item[data-state="needs"]')).toHaveLength(1)
  })

  test('a card at work says what its agent is doing on its picture, and before it has a page shows the agent’s words under a Working mark', async () => {
    await draw()
    expect(item('Test run time').dataset.state).toBe('working')
    expect(card('Test run time').querySelector('.gr-chip')!.textContent).toBe('finding what got slower on Tuesday')
    expect(card('Test run time').querySelector('.gr-mark')).toBeNull()
    const notes = card('Release notes for version 50')
    expect(notes.querySelector('.gr-mark')!.textContent).toBe('Working')
    expect(notes.querySelector('.gr-chip')).toBeNull()
    expect([...notes.querySelectorAll('.gr-words > span')].map((s) => s.textContent)).toEqual([
      'Reading the 38 changes since version 49.',
      'Writing “What is new”',
    ])
    // The caret is after the words of an agent that is at work
    expect(notes.querySelector('.gr-words')!.hasAttribute('data-live')).toBe(true)
  })

  test('a white dot is before the name of a card something came of since it was last opened here, and opening it takes the dot away', async () => {
    await draw()
    const dotted = () =>
      cards()
        .filter((c) => c.querySelector('.gr-unseen'))
        .map((c) => c.querySelector('.gr-name')!.textContent)
    // The two pages changed within the two hours this browser has kept, and nobody opened them; the cards with a chip have no dot
    expect(dotted()).toEqual(['This morning’s brief', 'Outage note to customers'])
    const { noteSeen, pageCard } = await import('./grid-data')
    noteSeen(pageCard('outage'), NOW)
    act(() => root.unmount())
    host.remove()
    await draw()
    expect(dotted()).toEqual(['This morning’s brief'])
  })
})

describe('the filters', () => {
  test('each shows the cards in its state, and All shows every card', async () => {
    await draw()
    expect([...host.querySelectorAll('.gr-filter')].map((b) => b.textContent)).toEqual(['All', 'Working', 'Needs you', 'Finished', 'Pinned'])
    expect(filter('All').getAttribute('aria-pressed')).toBe('true')
    await click(filter('Working'))
    expect(names()).toEqual(['Test run time', 'Release notes for version 50'])
    await click(filter('Needs you'))
    expect(names()).toEqual(['Pull request 557'])
    await click(filter('Finished'))
    expect(names()).toEqual(['This morning’s brief', 'Outage note to customers'])
    await click(filter('Pinned'))
    expect(names()).toEqual(['This morning’s brief'])
    expect(filter('Pinned').getAttribute('aria-pressed')).toBe('true')
    await click(filter('All'))
    expect(names()).toHaveLength(6)
  })

  test('the three that say a state carry a dot, lit while something is in them and dim while nothing is, and no count', async () => {
    await draw()
    const dot = (name: string) => filter(name).querySelector('.gr-dot')
    expect([dot('All'), dot('Pinned')]).toEqual([null, null])
    expect(['Working', 'Needs you', 'Finished'].map((n) => dot(n)!.hasAttribute('data-lit'))).toEqual([true, true, true])
    // Nothing needs the person any more: the dot stays where it is, dim, and the row is as it was
    data['workspaces:list'] = [LISBON, NOTES, { ...PR, call: null }, RUNS]
    await draw()
    expect(['Working', 'Needs you', 'Finished'].map((n) => dot(n)!.hasAttribute('data-lit'))).toEqual([true, false, true])
    expect([...host.querySelectorAll('.gr-filter')].map((b) => b.textContent)).toEqual(['All', 'Working', 'Needs you', 'Finished', 'Pinned'])
    // A filter with nothing in it says so in one line
    await click(filter('Needs you'))
    expect(host.querySelector('.gr-none')!.textContent).toBe('Nothing here.')
  })
})

describe('the order', () => {
  test('its menu offers Newest, Oldest and By name, with the chosen one checked, and the choice is kept in this browser', async () => {
    await draw()
    const order = host.querySelector('.gr-order') as HTMLButtonElement
    expect(order.textContent).toBe('Newest')
    await click(order)
    expect(rows()).toEqual(['Newest', 'Oldest', 'By name'])
    expect([...menu()!.querySelectorAll('button')].map((b) => b.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(order.getAttribute('aria-expanded')).toBe('true')
    await click(row('By name'))
    expect(menu()).toBeNull()
    expect(order.textContent).toBe('By name')
    // What needs the person and what is at work still lead, each group by name
    expect(names()).toEqual([
      'Pull request 557',
      'Release notes for version 50',
      'Test run time',
      'This morning’s brief',
      'Outage note to customers',
      'Three days in Lisbon',
    ])
    expect(localStorage.getItem('it.grid.sort')).toBe('name')
    act(() => root.unmount())
    host.remove()
    await draw()
    expect((host.querySelector('.gr-order') as HTMLElement).textContent).toBe('By name')
  })

  test('the arrows move in the menu, and Escape closes it and gives the keys back to its button', async () => {
    await draw()
    const order = host.querySelector('.gr-order') as HTMLButtonElement
    await click(order)
    expect(document.activeElement?.textContent).toBe('Newest')
    await key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement?.textContent).toBe('Oldest')
    await key(document.activeElement!, 'ArrowUp')
    await key(document.activeElement!, 'ArrowUp')
    expect(document.activeElement?.textContent).toBe('By name')
    await key(document.activeElement!, 'Escape')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(order)
    expect(order.textContent).toBe('Newest')
  })

  test('no card moves because an agent finished, a new card goes first, and the grid is put in order again for another filter', async () => {
    await draw()
    const before = names()
    // The call is answered and both agents finish
    data['workspaces:list'] = [LISBON, { ...NOTES, facts, updatedAt: NOW }, { ...PR, call: null }, { ...RUNS, facts }]
    await draw()
    expect(names()).toEqual(before)
    expect(host.querySelectorAll('.gr-item[data-state="needs"], .gr-item[data-state="working"]')).toHaveLength(0)
    // A page that was not there goes first, and every other card keeps its place
    data['artifacts:list'] = [...PAGES, page('new', 'A chessboard', { updatedAt: NOW })]
    await draw()
    expect(names()).toEqual(['A chessboard', ...before])
    // Drawn for another filter and back, the grid is in order as things stand now: the pinned first, then the newest
    await click(filter('Pinned'))
    await click(filter('All'))
    expect(names()).toEqual([
      'This morning’s brief',
      'A chessboard',
      'Release notes for version 50',
      'Test run time',
      'Pull request 557',
      'Outage note to customers',
      'Three days in Lisbon',
    ])
  })

  test('with Working and Needs you first switched off in this browser, every card is in the chosen order alone', async () => {
    localStorage.setItem('it.grid.liveFirst', 'off')
    await draw()
    expect(names()).toEqual([
      'Test run time',
      'Release notes for version 50',
      'Pull request 557',
      'Outage note to customers',
      'This morning’s brief',
      'Three days in Lisbon',
    ])
  })
})

describe('the search', () => {
  test('narrows the grid to the cards it finds, as it is typed', async () => {
    query = 'lisbon'
    await draw()
    expect(names()).toEqual(['Three days in Lisbon'])
    query = 'studio'
    await draw()
    expect(names()).toEqual(['Pull request 557', 'Test run time', 'Release notes for version 50'])
  })

  test('where nothing is found it says so in one line, and Make it opens the composer with the words, added to any draft', async () => {
    query = 'a chessboard'
    await draw()
    expect(cards()).toHaveLength(0)
    expect(host.querySelector('.gr-none span')!.textContent).toBe('Nothing is called “a chessboard”.')
    const make = host.querySelector('.gr-make') as HTMLButtonElement
    expect(make.textContent).toBe('Make it')
    await click(make)
    // The search is emptied, the composer is open with the words, and nothing was started
    expect(queries).toEqual([''])
    expect(box()!.value).toBe('a chessboard')
    expect(calls('workspaces:start')).toEqual([])
    // Words that were already there are kept, and the new ones follow them
    await key(box()!, 'Escape')
    query = 'with a clock'
    await draw()
    await click(host.querySelector('.gr-make') as HTMLButtonElement)
    expect(box()!.value).toBe('a chessboard\nwith a clock')
  })
})

describe('the keys', () => {
  /** Lays the cards out four to a row, as a desk draws them, for the arrows to go by. */
  const laidOut = () => {
    const all = cards()
    for (const [i, el] of all.entries())
      el.getBoundingClientRect = () => ({ left: 40 + (i % 4) * 340, top: 120 + Math.floor(i / 4) * 280, width: 320, height: 250 }) as DOMRect
    return all
  }

  test('the arrows move among the cards as they lie, and stop at the edges', async () => {
    await draw()
    const all = laidOut()
    all[0]!.focus()
    await key(all[0]!, 'ArrowRight')
    expect(document.activeElement).toBe(all[1])
    await key(all[1]!, 'ArrowDown')
    expect(document.activeElement).toBe(all[5])
    await key(all[5]!, 'ArrowLeft')
    expect(document.activeElement).toBe(all[4])
    await key(all[4]!, 'ArrowUp')
    expect(document.activeElement).toBe(all[0])
    // Nowhere further that way: the keys stay, and the window does not scroll for the arrow
    const up = await key(all[0]!, 'ArrowUp')
    expect(document.activeElement).toBe(all[0])
    expect(up.defaultPrevented).toBe(true)
  })

  test('typing a letter anywhere on the grid opens the composer with the letter typed, and the slash opens it', async () => {
    await draw()
    const first = cards()[0]!
    first.focus()
    const letter = await key(first, 'm')
    expect(document.activeElement).toBe(box())
    // The letter is put into the words, and is not typed a second time
    expect(box()!.value).toBe('m')
    expect(letter.defaultPrevented).toBe(true)
    // While it is open, what is typed is the composer's own
    await key(box()!, 'x')
    expect(box()!.value).toBe('m')
    await key(box()!, 'Escape')
    expect(box()).toBeNull()
    cards()[0]!.focus()
    const slash = await key(cards()[0]!, '/')
    expect(document.activeElement).toBe(box())
    expect(box()!.value).toBe('m')
    expect(slash.defaultPrevented).toBe(true)
    await key(box()!, 'Escape')
    // Not with a modifier held, which is the browser's or the search's
    cards()[0]!.focus()
    await key(cards()[0]!, 'r', { ctrlKey: true })
    await key(cards()[0]!, 'k', { metaKey: true })
    expect(box()).toBeNull()
    // And not from a button, whose keys are its own
    const pinned = filter('Pinned')
    pinned.focus()
    await key(pinned, 'm')
    expect(box()).toBeNull()
  })

  test('back from an opened page the keys are on its card', async () => {
    const { noteOpen } = await import('./grid')
    noteOpen({ slug: 'outage' })
    await draw()
    expect(document.activeElement).toBe(card('Outage note to customers'))
    act(() => root.unmount())
    host.remove()
    // A page that is a workspace's face is that workspace's card
    noteOpen({ slug: 'pr' })
    await draw()
    expect(document.activeElement).toBe(card('Pull request 557'))
    act(() => root.unmount())
    host.remove()
    noteOpen({ workspace: LISBON.key })
    await draw()
    expect(document.activeElement).toBe(card('Three days in Lisbon'))
  })

  test('back from an opened page by the search’s keys, the keys stay in the search', async () => {
    const { noteOpen } = await import('./grid')
    const search = document.body.appendChild(document.createElement('input'))
    try {
      search.focus()
      noteOpen({ slug: 'outage' })
      await draw()
      expect(document.activeElement).toBe(search)
    } finally {
      search.remove()
    }
  })
})

describe('pinning', () => {
  test('the pin over a card’s picture pins a page and a workspace, each as the backend takes it, and unpins one that is pinned', async () => {
    await draw()
    const pin = (title: string) => item(title).querySelector('.gr-pin') as HTMLButtonElement
    expect([pin('Outage note to customers').getAttribute('aria-label'), pin('Outage note to customers').getAttribute('aria-pressed')]).toEqual(['Pin', 'false'])
    expect([pin('This morning’s brief').getAttribute('aria-label'), pin('This morning’s brief').getAttribute('aria-pressed')]).toEqual(['Unpin', 'true'])
    await click(pin('Outage note to customers'))
    await click(pin('This morning’s brief'))
    await click(pin('Three days in Lisbon'))
    expect(calls('artifacts:organize')).toEqual([
      { artifactId: 'id-outage', pinned: true },
      { artifactId: 'id-brief', pinned: false },
    ])
    expect(calls('workspaces:pin')).toEqual([{ key: LISBON.key }])
    // Pinning opens nothing
    expect(went).toEqual([])
  })
})

describe('a card’s menu', () => {
  const ask = (el: Element) =>
    act(async () => {
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 }))
    })

  test('for a workspace it renames, pins and archives, and archiving can be undone for a moment', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    expect(rows()).toEqual(['Rename', 'Pin', 'Archive'])
    await click(row('Rename'))
    // The field keeps the keys: the menu that closed does not take them back to the card
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r))
      await new Promise((r) => requestAnimationFrame(r))
    })
    const input = host.querySelector('.gr-rename') as HTMLInputElement
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Three days in Lisbon')
    await typeIn(input, 'Lisbon, in May')
    await key(input, 'Enter')
    expect(calls('workspaces:rename')).toEqual([{ key: LISBON.key, title: 'Lisbon, in May' }])
    expect(host.querySelector('.gr-rename')).toBeNull()
    await ask(cards().at(-1)!)
    await click(row('Archive'))
    expect(calls('workspaces:archive')).toEqual([{ key: LISBON.key }])
    expect(toasts()).toEqual(['Archived “Three days in Lisbon”.Undo'])
    await click(host.querySelector('.toast button') as HTMLButtonElement)
    expect(calls('workspaces:unarchive')).toEqual([{ key: LISBON.key }])
  })

  test('Escape in the field leaves a workspace’s name as it was', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    await click(row('Rename'))
    const input = host.querySelector('.gr-rename') as HTMLInputElement
    await typeIn(input, 'Something else')
    await key(input, 'Escape')
    expect(calls('workspaces:rename')).toEqual([])
    expect(card('Three days in Lisbon')).toBeDefined()
  })

  test('for a page it copies the link, pins and deletes, and deleting asks first', async () => {
    await draw()
    await ask(card('Outage note to customers'))
    expect(rows()).toEqual(['Copy link', 'Pin', 'Delete'])
    const asks: string[] = []
    vi.stubGlobal('confirm', (words: string) => {
      asks.push(words)
      return asks.length > 1
    })
    await click(row('Delete'))
    // Declined, nothing is deleted
    expect(calls('artifacts:remove')).toEqual([])
    await ask(card('Outage note to customers'))
    await click(row('Delete'))
    expect(asks).toEqual(['Delete “Outage note to customers”? It will leave every screen.', 'Delete “Outage note to customers”? It will leave every screen.'])
    expect(calls('artifacts:remove')).toEqual([{ artifactId: 'id-outage' }])
    vi.unstubAllGlobals()
    // Once the keys are back on the card the first menu was closed over
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r))
    })
    await ask(card('This morning’s brief'))
    expect(rows()).toEqual(['Copy link', 'Unpin', 'Delete'])
    // Closed with nothing chosen, the menu gives the keys back to its card
    await key(document.activeElement!, 'Escape')
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r))
    })
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(card('This morning’s brief'))
  })
})

describe('the archived pages', () => {
  test('are led to from the grid’s foot once there are any, shown as cards, and each can be brought back', async () => {
    await draw()
    expect(host.querySelector('.gr-archived')).toBeNull()
    const OLD = ws('woldaaaaaaaaaaaaaaaa', 'A scoreboard for the quiz', { archivedAt: NOW - 3 * 24 * 60 * MIN })
    data['workspaces:archived'] = { count: 1, workspaces: [OLD], next: null }
    await draw()
    const archived = host.querySelector('.gr-archived') as HTMLButtonElement
    expect(archived.textContent).toBe('Archived')
    await click(archived)
    expect(names()).toEqual(['A scoreboard for the quiz'])
    expect(card('A scoreboard for the quiz').querySelector('.gr-who-t')!.textContent).toBe('studio · 3 days')
    expect(host.querySelector('.gr-filter[aria-pressed="true"]')).toBeNull()
    await click(item('A scoreboard for the quiz').querySelector('.gr-back') as HTMLButtonElement)
    expect(calls('workspaces:unarchive')).toEqual([{ key: OLD.key }])
    // A filter leads back to the grid
    await click(filter('All'))
    expect(names()).toHaveLength(6)
  })

  test('are still led to where nothing else is left: with every page archived, the way to them is under what is said to someone with no pages', async () => {
    const OLD = ws('woldaaaaaaaaaaaaaaaa', 'A scoreboard for the quiz', { archivedAt: NOW - 3 * 24 * 60 * MIN })
    data['workspaces:list'] = []
    data['artifacts:list'] = []
    data['workspaces:archived'] = { count: 1, workspaces: [OLD], next: null }
    await draw()
    expect(host.querySelector('.gr-head')).toBeNull()
    const archived = host.querySelector('.gr-archived') as HTMLButtonElement
    expect(archived.textContent).toBe('Archived')
    await click(archived)
    expect(names()).toEqual(['A scoreboard for the quiz'])
    // And back, to what someone with no pages is shown, with the way to them still there
    await click(host.querySelector('.gr-archived') as HTMLButtonElement)
    expect(cards()).toHaveLength(0)
    expect(host.querySelector('.gr-archived')).not.toBeNull()
  })
})

describe('what starts an agent', () => {
  const NEW = ws('wnewaaaaaaaaaaaaaaaa', 'A scoreboard for Friday', { facts: working, updatedAt: NOW })
  /** Writes in the composer and sends it. */
  const send = async (words: string, more: KeyboardEventInit = {}) => {
    await click(host.querySelector('.pl-words') as HTMLElement)
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(box(), words)
      box()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await key(box()!, 'Enter', more)
    await act(async () => new Promise((r) => setTimeout(r, 20)))
  }

  test('is the pill, which floats over the grid’s foot, and the grid has nothing else under it', async () => {
    await draw()
    const view = host.querySelector('.gr-view') as HTMLElement
    expect([...view.children].map((c) => c.className)).toEqual(['gr-scroll', 'pl-dock'])
    expect(view.querySelector('.pl')!.textContent).toBe('Make something new')
  })

  test('with no pages and no workspaces there are no filters, and the pill is still there', async () => {
    data['workspaces:list'] = []
    data['artifacts:list'] = []
    await draw()
    expect(host.querySelector('.gr-head')).toBeNull()
    expect(cards()).toHaveLength(0)
    expect(host.querySelector('.pl')).not.toBeNull()
  })

  test('after a start the person stays on Pages, and the new card comes up first with the keys on it, and no other card moves', async () => {
    await draw()
    const before = names()
    await send('A scoreboard for Friday')
    expect(calls('workspaces:start')).toHaveLength(1)
    expect(went).toEqual([])
    expect(box()).toBeNull()
    // The backend lists it a moment later
    data['workspaces:list'] = [NEW, LISBON, NOTES, PR, RUNS]
    await draw()
    expect(names()).toEqual(['A scoreboard for Friday', ...before])
    expect(document.activeElement).toBe(card('A scoreboard for Friday'))
  })

  test('a start made while a filter or a search hides it shows everything, so that the new card is there', async () => {
    query = 'lisbon'
    await draw()
    await click(filter('Pinned'))
    await send('A scoreboard for Friday')
    expect(queries).toEqual([''])
    query = ''
    await draw()
    expect(filter('All').getAttribute('aria-pressed')).toBe('true')
    // The backend lists it a moment later, and it goes first among everything
    data['workspaces:list'] = [NEW, LISBON, NOTES, PR, RUNS]
    await draw()
    expect(names()[0]).toBe('A scoreboard for Friday')
    expect(document.activeElement).toBe(card('A scoreboard for Friday'))
  })

  test('Ctrl and Enter opens the new page, and so does every start once staying on Pages is switched off', async () => {
    await draw()
    await send('A scoreboard for Friday', { ctrlKey: true })
    expect(went).toEqual(['/w/wnewaaaaaaaaaaaaaaaa'])
    localStorage.setItem('it.start.stay', 'off')
    await send('Another')
    expect(went).toEqual(['/w/wnewaaaaaaaaaaaaaaaa', '/w/wnewaaaaaaaaaaaaaaaa'])
  })
})
