// The owner's grid of pages in a stand-in browser with a stand-in backend. What it must get right:
// one card for every workspace and every page that is no workspace's face, each with what every
// page's card has (its cover, "live", the count of what waits for its agent,
// the line of who made it, where and when, and the tray with the button that opens it on a screen
// that cannot hover) and each state drawn one way; the filters by agent app and by state; the order,
// with the pinned first, and that no card moves because an agent finished; the search, what it says
// where nothing is found, and "Make it"; the keys; a card's menu, with renaming, archiving and
// deleting; the archived pages and bringing one back; and the pill that starts an agent, with the
// new card coming up first after the pinned.
import { TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { Activity, act, createElement, type FunctionComponent, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.now()
const MIN = 60_000
const asked: { name: string; args: Record<string, unknown> }[] = []
let data: Record<string, unknown> = {}
/** Whether It is away: what is asked of it is answered by nobody. */
let away = false
/** What the answer to a start waits for, where a test goes on meanwhile. */
let made: Promise<void> | undefined
/** Whether that has gone on for a while, as the connection counts its tries. */
let lost = false
vi.mock('convex/react', async () => ({
  useAction: () => async () => null,
  useConvex: () => ({
    query: async (fn: unknown) => data[getFunctionName(fn as never)] ?? {},
    mutation: async (fn: unknown, args: Record<string, unknown>) => {
      asked.push({ name: getFunctionName(fn as never), args })
      await made
      return { key: 'wnewaaaaaaaaaaaaaaaa' }
    },
    subscribeToConnectionState: () => () => {},
    connectionState: () => ({ isWebSocketConnected: !lost, connectionRetries: lost ? 9 : 0 }),
  }),
  useMutation: (fn: unknown) => async (args: Record<string, unknown>) => {
    asked.push({ name: getFunctionName(fn as never), args })
    if (away) return new Promise(() => {})
    return {}
  },
  useQuery: queryIn(await import('react')),
}))
// What is asked now or not at all goes by itself, and not over the connection: where It is lost, the real one finds that out
vi.mock('./backend', async (original) => {
  const real = await original<typeof import('./backend')>()
  return {
    ...real,
    askNow: (async (client, fn, args, asker) => {
      if (lost) return real.askNow(client, fn, args, asker)
      asker?.gone()
      asked.push({ name: getFunctionName(fn as never), args: args as Record<string, unknown> })
      await answered
      if (refused) throw refused
      return null
    }) as typeof real.askNow,
  }
})
/** What the answer to that waits for, where a test looks at what is there before it comes. */
let answered: Promise<void> | undefined
/**
 * A query as the real one is: it goes on giving what it was last told, and is told what is so now
 * once it is drawn, which one in a hidden view is not until the view is shown again. What is given
 * as a function is asked with what the query is asked with.
 */
function queryIn({ useEffect, useState }: typeof import('react')) {
  return (fn: unknown, args: unknown) => {
    const now = () => {
      const said = args === 'skip' ? undefined : data[getFunctionName(fn as never)]
      return typeof said === 'function' ? said(args) : said
    }
    const asking = JSON.stringify(args)
    const [told, tell] = useState(() => ({ asking, said: now() }))
    useEffect(() => tell((was) => (was.asking === asking && JSON.stringify(was.said) === JSON.stringify(now()) ? was : { asking, said: now() })))
    return told.asking === asking ? told.said : now()
  }
}
/** What such a step is refused with, where a test has it refused. */
let refused: unknown
const went: string[] = []
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  navigate: (to: string) => void went.push(to),
  displayKey: () => 'display-key-0000000000',
}))
vi.mock('./session', () => ({ useSession: () => ({ service: undefined }) }))
vi.mock('./mount', () => ({ Mount: () => null }))
/** The cards that were drawn again, by the id of the page on each. */
const redrawn: string[] = []
vi.mock('./pages', async (original) => {
  const all = await original<typeof import('./pages')>()
  return {
    ...all,
    PageCover: (given: Parameters<typeof all.PageCover>[0]): ReactNode => {
      redrawn.push(given.page.id)
      return createElement(all.PageCover, given)
    },
  }
})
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
  page('pr', 'Review changes', { agent: 'claude-code', machine: 'studio', updatedAt: NOW - 6 * MIN }),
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

/** What keeps the grid drawn and hidden, as the site keeps it (app.tsx). */
const Kept = Activity as FunctionComponent<{ mode: 'visible' | 'hidden'; children?: ReactNode }>
let root: Root
let host: HTMLElement
let query = ''
/** Whether the grid is hidden, as it is under a page and under the other sections. */
let hidden = false
const queries: string[] = []
/** Draws the grid, or draws it again with what the backend says now and what is typed into the search. */
async function draw(onOpen?: (p: { slug: string }) => void) {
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
  const grid = createElement(PagesGrid, { pages: data['artifacts:list'] as never, query, onQuery, onOpen })
  await act(async () => root.render(createElement('div', null, createElement(Kept, { mode: hidden ? 'hidden' : 'visible' }, grid), createElement(Toasts))))
}
/** Goes from Pages to an address of the site, or back to Pages, which is hidden meanwhile. */
async function goTo(to: string) {
  history.replaceState(null, '', to)
  hidden = to !== '/'
  await draw()
}
/** Each card's picture, which is its link and where the keys go. */
const cards = () => [...host.querySelectorAll<HTMLElement>('.page-card .card-preview')]
const titleOf = (c: Element) => c.closest('.page-card')?.querySelector('.card-title')
const names = () => cards().map((c) => titleOf(c)?.textContent)
const card = (title: string) => cards().find((c) => titleOf(c)?.textContent === title) as HTMLElement
const item = (title: string) => card(title).closest('.page-card') as HTMLElement
const filter = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('.grid-toolbar .grid-chip')].find((b) => b.textContent === name) as HTMLButtonElement
const chips = () => [...host.querySelectorAll<HTMLButtonElement>('.grid-toolbar .grid-chip')].map((b) => b.textContent)
const sub = (title: string) =>
  item(title)
    .querySelector('.card-sub')!
    .textContent!.replace(/\u00a0/g, ' ')
const action = (title: string, name: string) => item(title).querySelector<HTMLButtonElement>(`.card-action[title="${name}"]`) as HTMLButtonElement
const more = (title: string) => item(title).querySelector('.card-more') as HTMLButtonElement
const menu = () => document.querySelector('.menu-pop') as HTMLElement | null
const rows = () => [...(menu()?.querySelectorAll('button') ?? [])].map((b) => b.textContent)
const row = (label: string) => [...(menu()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label) as HTMLButtonElement
const box = () => host.querySelector('.cp-words') as HTMLTextAreaElement | null
const toasts = () => [...host.querySelectorAll('.toast')].map((t) => t.textContent)
const click = (el: Element) => act(async () => (el as HTMLElement).click())
/** The site's own question before a page is deleted, as it reads, where one is open. */
const question = () => {
  const asking = document.querySelector('.modal-panel.asking')
  return asking && `${asking.querySelector('.modal-title')!.textContent} ${asking.querySelector('.modal-lede')!.textContent}`
}
const answer = (yes: boolean) =>
  click([...document.querySelectorAll('.modal-panel.asking .modal-actions button')].find((b) => b.textContent === (yes ? 'Delete' : 'Cancel'))!)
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
  redrawn.length = 0
  query = ''
  hidden = false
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
  test('the card keeps the keyboard when the names of the screens load again', async () => {
    await draw()
    const link = card('Test run time')
    link.focus()
    const screens = data['displays:screens']
    data['displays:screens'] = undefined
    await draw()
    data['displays:screens'] = screens
    await draw()
    expect(document.activeElement).toBe(link)
  })

  test('only opening a page starts its showing, and opening a workspace leaves its face to the workspace', async () => {
    const opened: string[] = []
    await draw((p) => opened.push(p.slug))
    const link = card('Outage note to customers')
    await act(async () => {
      link.focus()
      link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      link.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
      link.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }))
    })
    await click(card('Pull request 557'))
    expect(opened).toEqual([])
    await click(link)
    await click(titleOf(card('This morning’s brief'))!)
    expect(opened).toEqual(['outage', 'brief'])
  })

  test('a card pressed with Ctrl, ⌘ or Shift is left to the browser, which opens its link in a new tab or window', async () => {
    const opened: string[] = []
    await draw((p) => opened.push(p.slug))
    const press = (el: Element, how: MouseEventInit) => {
      const e = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...how })
      act(() => void el.dispatchEvent(e))
      return e.defaultPrevented
    }
    expect([
      press(card('Outage note to customers'), { ctrlKey: true }),
      press(card('Outage note to customers'), { metaKey: true }),
      press(titleOf(card('Outage note to customers'))!, { shiftKey: true }),
    ]).toEqual([false, false, false])
    expect([opened, went]).toEqual([[], []])
    expect(press(card('Outage note to customers'), {})).toBe(true)
    expect(went).toEqual(['/p/outage'])
  })

  test('every workspace and every page that is no workspace’s face is one card, which opens it, the pinned first', async () => {
    await draw()
    expect(names()).toEqual([
      'This morning’s brief',
      'Pull request 557',
      'Test run time',
      'Release notes for version 50',
      'Outage note to customers',
      'Three days in Lisbon',
    ])
    // A card with no picture yet shows the shape of a page, and never its name alone, which its link and the line under it say
    for (const name of ['Pull request 557', 'Outage note to customers']) {
      const body = card(name).querySelector('.card-fallback')
      expect([name, body?.querySelector('.card-fallback-page') !== null, body?.textContent?.includes(name)]).toEqual([name, true, false])
      expect(card(name).getAttribute('aria-label')).toContain(name)
    }
    expect(card('Pull request 557').querySelector('.card-fallback')?.textContent).not.toContain('Review changes')
    expect(host.querySelector('iframe')).toBeNull()
    expect(card('Pull request 557').getAttribute('href')).toBe(`/w/${PR.key}`)
    expect(card('Outage note to customers').getAttribute('href')).toBe('/p/outage')
    // The picture is the stop for the keys, and the name under it opens the same and is no second stop
    expect(titleOf(card('Outage note to customers'))!.getAttribute('tabindex')).toBe('-1')
    await click(card('Pull request 557'))
    await click(card('Outage note to customers'))
    await click(titleOf(card('Three days in Lisbon'))!)
    expect(went).toEqual([`/w/${PR.key}`, '/p/outage', `/w/${LISBON.key}`])
  })

  test('under a card are its name, with a pin before a pinned one’s, and one line: the agent app, the machine and how long ago, and the other display it is for', async () => {
    await draw()
    expect(sub('Outage note to customers')).toBe('Codex · 14 min ago · laptop')
    expect(sub('Three days in Lisbon')).toBe('Claude Code · 50 min ago · laptop')
    // A workspace says how it runs, as in a thread of T3 Code
    expect(sub('Release notes for version 50')).toBe('Claude Code in T3 Code · 2 min ago · studioTV')
    expect(item('Release notes for version 50').querySelector('.card-screen')!.textContent).toBe('TV')
    expect(item('Pull request 557').querySelector('.card-screen')).toBeNull()
    const pin = item('This morning’s brief').querySelector('.card-title > .card-pin')
    expect(pin!.getAttribute('aria-label')).toBe('Pinned')
    // A pin, and not a dot, which says a card finished
    expect(pin!.querySelector('svg')).not.toBeNull()
    expect(item('This morning’s brief').querySelector('.card-title')!.firstElementChild).toBe(pin)
    expect(item('Outage note to customers').querySelector('.card-pin')).toBeNull()
  })

  test('a card that changed in the last minute is marked live, and one whose page holds clicks its agent has not taken shows how many', async () => {
    data['artifacts:list'] = [
      ...PAGES,
      page('fresh', 'Where sign-ups fall away', { updatedAt: NOW - 20_000 }),
      page('ship', 'Ship version 50?', { pending: 2 }),
      page('many', 'Plenty waiting', { pending: 12 }),
    ]
    await draw()
    expect(item('Where sign-ups fall away').querySelector('.card-live')!.textContent).toBe('live')
    expect(item('Outage note to customers').querySelector('.card-live')).toBeNull()
    expect(sub('Where sign-ups fall away')).toBe('Codex · just now · laptop')
    const badge = item('Ship version 50?').querySelector('.card-badge') as HTMLElement
    expect([badge.textContent, badge.getAttribute('title')]).toEqual(['2 waiting', '2 waiting for your agent'])
    // Past nine the mark has no room for how many, and its title says it, as the bar over the page does
    const plenty = item('Plenty waiting').querySelector('.card-badge') as HTMLElement
    expect([plenty.textContent, plenty.getAttribute('title')]).toEqual(['9+ waiting', '12 waiting for your agent'])
    expect(item('Outage note to customers').querySelector('.card-badge')).toBeNull()
    // A workspace's card counts what waits on its page
    data['artifacts:list'] = PAGES.map((p) => (p.slug === 'pr' ? { ...p, pending: 1 } : p))
    await draw()
    expect(item('Pull request 557').querySelector('.card-badge')!.textContent).toBe('1 waiting')
  })

  test('back on Pages after a while, a card says how long ago it changed at once, and is live only if that is now', async () => {
    await draw()
    await goTo('/settings')
    // An hour in Settings, in which the outage note is changed twice, the last time ten minutes before the person is back
    vi.setSystemTime(NOW + 60 * MIN)
    data['artifacts:list'] = PAGES.map((p) => (p.slug === 'outage' ? { ...p, updatedAt: NOW + 50 * MIN } : p))
    await goTo('/')
    expect(sub('Outage note to customers')).toContain('10 min ago')
    expect(item('Outage note to customers').querySelector('.card-live')).toBeNull()
  })

  test('a page with nothing to show yet has the coloured stand-in, with its agent app’s name, and keeps its hue on every drawing', async () => {
    data['artifacts:list'] = [...PAGES, page('draft', 'A draft', { version: null })]
    await draw()
    const stand = item('A draft').querySelector('.card-fallback') as HTMLElement
    expect(stand.querySelector('.card-fallback-kind')!.textContent).toBe('Codex')
    const hue = stand.style.getPropertyValue('--seed-h')
    expect(Number(hue)).toBeGreaterThanOrEqual(0)
    await draw()
    expect((item('A draft').querySelector('.card-fallback') as HTMLElement).style.getPropertyValue('--seed-h')).toBe(hue)
  })

  test('a card that needs the person has an amber edge and the call’s own sentence, and the tray every card has', async () => {
    await draw()
    expect(item('Pull request 557').dataset.state).toBe('needs')
    expect(card('Pull request 557').querySelector('.card-state')!.textContent).toBe(CALL.sentence)
    expect(card('Pull request 557').querySelector('.card-state[data-mark]')).toBeNull()
    expect(host.querySelectorAll('.page-card[data-state="needs"]')).toHaveLength(1)
    expect([...item('Pull request 557').querySelectorAll('.card-action')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Copy link to Pull request 557',
      'Pin Pull request 557',
      'Archive Pull request 557',
    ])
    expect(more('Pull request 557').getAttribute('aria-label')).toBe('More for Pull request 557')
    // Its picture's name says it to whoever cannot see the edge
    expect(card('Pull request 557').getAttribute('aria-label')).toBe(`Pull request 557, Needs you, ${CALL.sentence}`)
    // Cut to the picture's width, it is told whole to a pointer that rests on the card, as its name is
    expect(item('Pull request 557').querySelector('.card-frame-box')!.getAttribute('title')).toBe(CALL.sentence)
    expect(item('Outage note to customers').querySelector('.card-frame-box')!.hasAttribute('title')).toBe(false)
  })

  test('the agent’s words run the way their language is read, on the picture and in the sentence', async () => {
    await draw()
    expect([...card('Release notes for version 50').querySelectorAll('.card-words > span')].map((s) => s.getAttribute('dir'))).toEqual(['auto', 'auto'])
    expect(card('Pull request 557').querySelector('.card-state > span')!.getAttribute('dir')).toBe('auto')
  })

  test('a workspace that has said nothing and has no page has the stand-in a page has, and the whole of a card’s line is in its title', async () => {
    await draw()
    const stand = card('Three days in Lisbon')
    expect(stand.querySelector('.card-fallback .card-fallback-kind')!.textContent).toBe('Claude Code')
    expect(stand.querySelector('.card-words')).toBeNull()
    expect(card('Release notes for version 50').querySelector('.card-fallback')).toBeNull()
    expect(item('Release notes for version 50').querySelector('.card-sub')!.getAttribute('title')).toBe('Claude Code in T3 Code · 2 min ago · studio · TV')
  })

  test('a card at work says what its agent is doing on its picture, and before it has a page shows the agent’s words under a Working mark', async () => {
    await draw()
    expect(item('Test run time').dataset.state).toBe('working')
    expect(card('Test run time').querySelector('.card-state')!.textContent).toBe('finding what got slower on Tuesday')
    const notes = card('Release notes for version 50')
    expect(notes.querySelector('.card-state[data-mark="Working"]')!.textContent).toBe('Working')
    expect([...notes.querySelectorAll('.card-words > span')].map((s) => s.textContent)).toEqual([
      'Reading the 38 changes since version 49.',
      'Writing “What is new”',
    ])
    // The caret is after the words of an agent that is at work
    expect(notes.querySelector('.card-words')!.hasAttribute('data-live')).toBe(true)
  })

  test('a card whose agent failed has a dot before the words that say so, told from the one of an agent at work, and one that was stopped has none', async () => {
    data['workspaces:list'] = [
      ws('wfailaaaaaaaaaaaaaa', 'Book the hotel', {
        status: 'failed',
        facts: { ...facts, bound: false, ended: { at: NOW - MIN, outcome: 'failed', failure: 'exited' } },
      }),
      ws('wstopaaaaaaaaaaaaaa', 'Compare trains', { status: 'stopped', facts: { ...facts, stoppedAt: NOW - MIN } }),
      NOTES,
    ]
    await draw()
    const chip = (title: string) => card(title).querySelector<HTMLElement>('.card-state')!
    expect([chip('Book the hotel').textContent, chip('Book the hotel').querySelectorAll('i').length, 'failed' in chip('Book the hotel').dataset]).toEqual([
      'Could not start',
      1,
      true,
    ])
    expect([chip('Compare trains').textContent, chip('Compare trains').querySelectorAll('i').length]).toEqual(['Stopped', 0])
    const working = chip('Release notes for version 50')
    expect([working.querySelectorAll('i').length, 'failed' in working.dataset]).toEqual([1, false])
  })

  test('a white dot is before the name of a card something came of since it was last opened here, and opening it takes the dot away', async () => {
    await draw()
    const dotted = () =>
      cards()
        .filter((c) => titleOf(c)?.querySelector('.card-unseen'))
        .map((c) => titleOf(c)!.textContent)
    // The two pages changed within the two hours this browser has kept, and nobody opened them; the cards with a chip have no dot
    expect(dotted()).toEqual(['This morning’s brief', 'Outage note to customers'])
    const { noteSeen, pageCard } = await import('./grid-data')
    localStorage.setItem('it.person', 'ann')
    noteSeen(pageCard('outage'), NOW, 'ann')
    act(() => root.unmount())
    host.remove()
    await draw()
    expect(dotted()).toEqual(['This morning’s brief'])
  })
})

test('a card opened in another tab of this browser loses its dot here too, and leaves Finished', async () => {
  const dots = () => [...host.querySelectorAll('.card-unseen')].map((d) => d.closest('.page-card')!.querySelector('.card-title')!.textContent)
  await draw()
  expect(dots()).toContain('Outage note to customers')
  await click(filter('Finished'))
  // What the other tab keeps as it opens the page, and the browser telling this one of it
  localStorage.setItem('it.grid.seen', JSON.stringify({ since: NOW - 120 * MIN, at: { 'p:outage': NOW } }))
  await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: 'it.grid.seen' })))
  expect([names(), dots()]).toEqual([expect.not.arrayContaining(['Outage note to customers']), expect.not.arrayContaining(['Outage note to customers'])])
})

describe('a card’s tray', () => {
  test('on a desk, every action is one press away on the card, and the button that opens them is named for its page and says whether they are open', async () => {
    await draw()
    expect([...item('Outage note to customers').querySelectorAll('.card-action')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Copy link to Outage note to customers',
      'Pin Outage note to customers',
      'Delete Outage note to customers',
    ])
    expect(action('Outage note to customers', 'Pin').getAttribute('title')).toBe('Pin')
    expect([action('This morning’s brief', 'Unpin').hasAttribute('aria-pressed'), action('This morning’s brief', 'Unpin').hasAttribute('data-on')]).toEqual([
      false,
      true,
    ])
    const button = more('Outage note to customers')
    expect([button.getAttribute('aria-label'), button.getAttribute('aria-expanded'), button.getAttribute('aria-controls')]).toEqual([
      'More for Outage note to customers',
      'false',
      item('Outage note to customers').querySelector('.card-actions')!.id,
    ])
  })

  test('the button opens its card’s tray and closes it again, and opening another card’s closes the first', async () => {
    await draw()
    const open = (title: string) => item(title).classList.contains('is-menu-open')
    await click(more('Outage note to customers'))
    expect([open('Outage note to customers'), more('Outage note to customers').getAttribute('aria-expanded')]).toEqual([true, 'true'])
    await click(more('Three days in Lisbon'))
    expect([open('Outage note to customers'), open('Three days in Lisbon')]).toEqual([false, true])
    await click(more('Three days in Lisbon'))
    expect(open('Three days in Lisbon')).toBe(false)
  })

  test('opened from the keyboard it takes the focus to the first action, and Escape closes it and gives the focus back', async () => {
    await draw()
    const button = more('Outage note to customers')
    await act(async () => {
      button.focus()
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
      await new Promise((r) => requestAnimationFrame(r))
    })
    expect(document.activeElement).toBe(action('Outage note to customers', 'Copy link'))
    await key(document.activeElement!, 'Escape')
    expect(item('Outage note to customers').classList.contains('is-menu-open')).toBe(false)
    expect(document.activeElement).toBe(button)
  })

  test('Escape closes the composer or the window of calls that was opened over it, and leaves it for the next', async () => {
    data['attention:open'] = [{ ...CALL, framed: false, name: 'Pull request 557', page: null, workspace: PR.key }]
    await draw()
    await click(more('Outage note to customers'))
    const open = () => item('Outage note to customers').classList.contains('is-menu-open')
    expect(open()).toBe(true)
    await key(action('Outage note to customers', 'Copy link'), '/')
    expect(box()).not.toBeNull()
    await key(box()!, 'Escape')
    expect([box(), open()]).toEqual([null, true])
    await click(host.querySelector('.pl-need')!)
    expect(host.querySelector('.cw')).not.toBeNull()
    await key(host.querySelector('.cw')!, 'Escape')
    expect([host.querySelector('.cw'), open()]).toEqual([null, true])
    await key(document.body, 'Escape')
    expect(open()).toBe(false)
  })

  test('pins and unpins a page and a workspace, each as the backend takes it, and opens nothing', async () => {
    await draw()
    await click(action('Outage note to customers', 'Pin'))
    await click(action('This morning’s brief', 'Unpin'))
    await click(action('Three days in Lisbon', 'Pin'))
    expect(calls('artifacts:organize')).toEqual([
      { artifactId: 'id-outage', pinned: true },
      { artifactId: 'id-brief', pinned: false },
    ])
    expect(calls('workspaces:pin')).toEqual([{ key: LISBON.key }])
    expect(went).toEqual([])
  })

  test('a pinned card goes to the front at once, whatever the grid held', async () => {
    await draw()
    data['artifacts:list'] = PAGES.map((p) => (p.slug === 'outage' ? { ...p, pinned: true } : p))
    await draw()
    // Among the pinned, the chosen order: the newer first
    expect(names().slice(0, 2)).toEqual(['Outage note to customers', 'This morning’s brief'])
  })

  test('copies a card’s link, which for a workspace is the workspace’s own', async () => {
    const copied: string[] = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void copied.push(t) } })
    await draw()
    await click(action('Outage note to customers', 'Copy link'))
    await click(action('Three days in Lisbon', 'Copy link'))
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    expect(copied).toEqual([`${location.origin}/p/outage`, `${location.origin}/w/${LISBON.key}`])
    // The test's own address is localhost, where a link opens on that computer alone, which is said with it
    expect(toasts()).toContain('Link copied. It opens on this computer only.')
  })

  test('deletes a page only once the person has said yes, and archives a workspace, with Undo', async () => {
    await draw()
    await click(action('Outage note to customers', 'Delete'))
    expect(question()).toBe('Delete “Outage note to customers”? It will leave every display.')
    await answer(false)
    expect([question(), calls('artifacts:remove')]).toEqual([null, []])
    await click(action('Outage note to customers', 'Delete'))
    await answer(true)
    expect([question(), calls('artifacts:remove')]).toEqual([null, [{ artifactId: 'id-outage' }]])
    await click(action('Three days in Lisbon', 'Archive'))
    expect(calls('workspaces:archive')).toEqual([{ key: LISBON.key }])
    expect(toasts()).toContain('Archived “Three days in Lisbon”.Undo')
  })

  test('a page deleted on another screen takes the question whether to delete it with it, and one found deleted as it is asked for is done', async () => {
    const { ConvexError } = await import('convex/values')
    await draw()
    await click(action('Outage note to customers', 'Delete'))
    refused = new ConvexError({ code: 'not_found', message: 'No such page.' })
    try {
      await answer(true)
    } finally {
      refused = undefined
    }
    expect([question(), calls('artifacts:remove').length]).toEqual([null, 1])
    await click(action('Outage note to customers', 'Delete'))
    expect(question()).not.toBeNull()
    data['artifacts:list'] = (data['artifacts:list'] as { slug: string }[]).filter((p) => p.slug !== 'outage')
    await draw()
    expect([question(), calls('artifacts:remove').length]).toEqual([null, 1])
  })

  test('while It cannot be reached, Pin and Archive say that they wait, and say nothing of it while it can', async () => {
    const { connectionBy, WAITS } = await import('./notifications')
    const waits = async (press: () => Promise<unknown>) => {
      await press()
      await act(async () => new Promise((r) => setTimeout(r, 850)))
      return toasts().filter((t) => t === WAITS).length
    }
    await draw()
    expect(await waits(() => click(action('Outage note to customers', 'Pin')))).toBe(0)
    away = true
    connectionBy(() => false)
    try {
      expect(await waits(() => click(action('Outage note to customers', 'Pin')))).toBe(1)
      expect(await waits(() => click(action('Three days in Lisbon', 'Archive')))).toBe(1)
    } finally {
      away = false
      connectionBy(() => true)
    }
  })

  test('while It cannot be reached, Delete is refused in the question itself, from the tray and from the menu, and nothing is deleted once It is back', async () => {
    const refused = () => document.querySelector('.modal-panel.asking [role="alert"]')?.textContent
    await draw()
    lost = true
    try {
      await click(action('Outage note to customers', 'Delete'))
      await answer(true)
      expect([question(), refused()]).toEqual([
        'Delete “Outage note to customers”? It will leave every display.',
        'Can’t reach It, so nothing was deleted. Try again when It is back.',
      ])
      await answer(false)
      await act(async () => void card('Outage note to customers').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
      await click(row('Delete'))
      await answer(true)
      expect(refused()).toBe('Can’t reach It, so nothing was deleted. Try again when It is back.')
    } finally {
      lost = false
    }
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(calls('artifacts:remove')).toEqual([])
    // The question is where it was, to be answered again
    await answer(true)
    expect([question(), calls('artifacts:remove')]).toEqual([null, [{ artifactId: 'id-outage' }]])
  })

  /** What is in each place of the grid: a card, by its name, or the place that one has just left. */
  const items = () =>
    [...host.querySelectorAll('.grid > li:not(.grid-shield)')].map((li) =>
      li.classList.contains('grid-gap') ? 'gap' : li.querySelector('.card-title')?.textContent,
    )
  /** Presses a button of a card with a pointer, which a mouse rests there after it. Safari says of the click of a tap that a mouse made it. */
  const pressAt = (el: Element, x: number, y: number, pointerType = 'mouse') =>
    act(async () => {
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType }))
      el.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y, pointerType: 'mouse' }))
    })
  const restOn = (el: Element) => pressAt(el, 300, 200)
  const moveOn = () => act(async () => void document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 330, clientY: 200 })))

  test('so does a pinned card, and one that is pinned, unpinned or brought back: its place is empty, and no other card comes under the pointer', async () => {
    data['workspaces:list'] = [{ ...LISBON, pinned: true }, NOTES, PR, RUNS]
    await draw()
    const all = [
      'This morning’s brief',
      'Three days in Lisbon',
      'Pull request 557',
      'Test run time',
      'Release notes for version 50',
      'Outage note to customers',
    ]
    expect(items()).toEqual(all)
    // Archived: the other pinned card, and every card after it, stays where it is, though one's agent has finished since
    await restOn(action('Three days in Lisbon', 'Archive'))
    data['workspaces:list'] = [NOTES, { ...PR, call: null }, RUNS]
    await draw()
    expect(items()).toEqual(all.map((name) => (name === 'Three days in Lisbon' ? 'gap' : name)))
    await moveOn()
    expect(items()).toEqual(all.filter((name) => name !== 'Three days in Lisbon'))
    // Pinned: it goes to the front, which is said, and what comes under the pointer is no card with a Pin of its own
    const at = items().indexOf('Outage note to customers')
    await restOn(action('Outage note to customers', 'Pin'))
    data['artifacts:list'] = PAGES.map((p) => (p.slug === 'outage' ? { ...p, pinned: true } : p))
    await draw()
    expect([items()[0], items()[at], toasts().at(-1)]).toEqual(['Outage note to customers', 'gap', 'Pinned'])
    await moveOn()
    // Unpinned under Pinned, which it leaves
    await click(filter('Pinned'))
    expect(items()).toEqual(['Outage note to customers', 'This morning’s brief'])
    await restOn(action('Outage note to customers', 'Unpin'))
    data['artifacts:list'] = PAGES
    await draw()
    expect(items()).toEqual(['gap', 'This morning’s brief'])
    await moveOn()
    expect(items()).toEqual(['This morning’s brief'])
    // And brought back from among the archived
    const old = ['A scoreboard for the quiz', 'The menu'].map((title, i) => ws(`wold${i}aaaaaaaaaaaaaaa`, title, { archivedAt: NOW - MIN }))
    data['workspaces:archived'] = { count: 2, workspaces: old, next: null }
    await click(filter('All'))
    await click(filter('Archived'))
    await restOn(item('A scoreboard for the quiz').querySelector('.card-back')!)
    data['workspaces:archived'] = { count: 1, workspaces: old.slice(1), next: null }
    await draw()
    expect(items()).toEqual(['gap', 'The menu'])
    await moveOn()
    expect(items()).toEqual(['The menu'])
  })

  test('cards that move by themselves, as a page is made or an agent finishes, take no press for a moment, and what the person chose moves them at no such cost', async () => {
    await draw()
    const grid = () => host.querySelector('ul.grid') as HTMLElement
    const takesNone = () => grid().dataset.moved !== undefined
    /** Until they have, which takes longer on a computer that is slow to draw: only the time counts in which it did. */
    const settled = async () => {
      for (const end = performance.now() + 20_000; takesNone() && performance.now() < end; ) await act(async () => new Promise((r) => setTimeout(r, 20)))
    }
    expect(takesNone()).toBe(false)
    data['artifacts:list'] = [...PAGES, page('new', 'A chessboard', { updatedAt: NOW })]
    await draw()
    expect([names()[1], takesNone()]).toEqual(['A chessboard', true])
    await settled()
    expect(takesNone()).toBe(false)
    // A card that says something else and stays where it is moves nothing
    data['workspaces:list'] = [LISBON, NOTES, PR, { ...RUNS, doing: { text: 'writing it down', at: NOW } }]
    await draw()
    expect(takesNone()).toBe(false)
    await click(filter('Working'))
    expect(takesNone()).toBe(false)
    data['workspaces:list'] = [LISBON, NOTES, PR, { ...RUNS, facts }]
    await draw()
    expect([names(), takesNone()]).toEqual([['Release notes for version 50'], true])
  })

  test('and nothing of that goes on once the pages are out of sight, or gone', async () => {
    const grid = () => host.querySelector('ul.grid') as HTMLElement
    /** Whether the site still counts the frames that are drawn. */
    const goesOn = async () => {
      const frames = vi.spyOn(globalThis, 'requestAnimationFrame')
      await new Promise((r) => setTimeout(r, 100))
      const asked = frames.mock.calls.length
      frames.mockRestore()
      return asked > 0
    }
    const moves = async (id: string) => {
      data['artifacts:list'] = [...(data['artifacts:list'] as unknown[]), page(id, `Page ${id}`, { updatedAt: NOW })]
      await draw()
      expect(grid().dataset.moved).toBe('')
    }
    await draw()
    await moves('new')
    expect(await goesOn()).toBe(true)
    await goTo('/displays')
    expect([await goesOn(), grid().dataset.moved]).toEqual([false, undefined])
    await goTo('/')
    await moves('newer')
    act(() => root.render(null))
    expect(await goesOn()).toBe(false)
  })

  test('a card archived or deleted with the pointer leaves its place empty until the pointer moves, so that the next card’s tray does not come under it', async () => {
    await draw()
    const before = items()
    const at = before.indexOf('Three days in Lisbon')
    const point = (x: number, y: number) =>
      act(async () => void document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y })))
    await pressAt(action('Three days in Lisbon', 'Archive'), 300, 200)
    expect(calls('workspaces:archive')).toEqual([{ key: LISBON.key }])
    data['workspaces:list'] = [NOTES, PR, RUNS]
    await draw()
    // Every other card where it was, and nothing in its place to press
    expect(items()).toEqual(before.map((name, i) => (i === at ? 'gap' : name)))
    // The browser says the pointer moved where only the cards moved under it: they stay
    await point(300, 200)
    expect(items()[at]).toBe('gap')
    // The pointer moved: the cards close up
    await point(330, 200)
    expect(items()).toEqual(before.filter((name) => name !== 'Three days in Lisbon'))
    // Deleted the same way, once the person has said yes
    const outage = items().indexOf('Outage note to customers')
    await pressAt(action('Outage note to customers', 'Delete'), 500, 400)
    await answer(true)
    data['artifacts:list'] = PAGES.filter((p) => p.slug !== 'outage')
    await draw()
    expect(items()[outage]).toBe('gap')
    // The pointer rests where the question was answered, and not where the card was pressed
    await point(640, 420)
    await point(641, 421)
    expect(items()[outage]).toBe('gap')
    await point(660, 420)
    expect(items()).not.toContain('gap')
    // From the keyboard, which rests on no other card, they close up at once
    await point(0, 0)
    await click(action('Release notes for version 50', 'Archive'))
    data['workspaces:list'] = [PR, RUNS]
    await draw()
    expect(items()).not.toContain('gap')
    // And under a finger, which rests nowhere once it is lifted, whatever the browser says of the click its tap makes
    await pressAt(action('Pull request 557', 'Archive'), 300, 200, 'touch')
    data['workspaces:list'] = [RUNS]
    await draw()
    expect(items()).not.toContain('gap')
    expect(items()).not.toContain('Pull request 557')
  })
})

describe('a grid of hundreds of cards', () => {
  // Few enough for a stand-in browser to draw in a moment
  const MANY = Array.from({ length: 100 }, (_, i) =>
    page(`many-${i}`, `Page number ${i}`, { updatedAt: NOW - (i + 20) * MIN, agent: i % 2 ? 'codex' : 'claude-code' }),
  )
  beforeEach(() => {
    data['workspaces:list'] = [RUNS, LISBON]
    data['artifacts:list'] = [...MANY, page('runs', 'Test run time', { agent: 'claude-code', machine: 'studio', updatedAt: NOW - 5 * MIN })]
  })

  test('draws a card again for what it says, and no card for what another says, for one the search leaves out or for another order', async () => {
    await draw()
    redrawn.length = 0
    // The backend says all of it again, each row made anew, with nothing in it that is new
    data = structuredClone(data)
    await draw()
    expect(redrawn).toEqual([])
    // One page has clicks its agent has not taken
    data['artifacts:list'] = (data['artifacts:list'] as { slug: string }[]).map((p) => ({ ...p, pending: p.slug === 'many-7' ? 2 : 0 }))
    await draw()
    expect(redrawn).toEqual(['id-many-7'])
    redrawn.length = 0
    // A search takes cards away, and the ones it finds stay as they were drawn
    const seven = card('Page number 7')
    for (query of ['page', 'page number 7', 'page number 77']) await draw()
    expect(names()).toEqual(['Page number 77'])
    expect(redrawn).toEqual([])
    query = ''
    await draw()
    expect(names()).toHaveLength(102)
    expect(redrawn).not.toContain('id-many-77')
    redrawn.length = 0
    const order = host.querySelector<HTMLSelectElement>('.grid-sort')!
    await act(async () => {
      order.value = 'oldest'
      order.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(names().at(-1)).toBe('Page number 0')
    expect(redrawn).toEqual([])
    expect(seven.isConnected).toBe(false)
  })

  test('how long ago is said again as it changes, by the card it is of and by no other', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW)
    // The last is well past a minute boundary of its own while the first comes to one
    data['workspaces:list'] = []
    data['artifacts:list'] = [
      page('near', 'Near', { updatedAt: NOW - 5 * MIN - 20_000 }),
      page('live', 'Live', { updatedAt: NOW - 50_000 }),
      page('far', 'Far', { updatedAt: NOW - 5 * 60 * MIN }),
    ]
    await draw()
    const said = () => ['Near', 'Live', 'Far'].map((t) => `${sub(t).split(' · ')[1]}${item(t).querySelector('.card-live') ? ' live' : ''}`)
    expect(said()).toEqual(['5 min ago', '1 min ago live', '5 h ago'])
    redrawn.length = 0
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    await pass(9_000)
    expect(said()).toEqual(['5 min ago', '1 min ago live', '5 h ago'])
    await pass(6_000)
    expect(said()).toEqual(['6 min ago', '1 min ago', '5 h ago'])
    expect([...new Set(redrawn)].sort()).toEqual(['id-live', 'id-near'])
  })

  test('a machine that is heard from draws no card, and one that is heard from no more is taken to have gone quiet, its cards at work and the pill with it, though the backend says nothing new', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW)
    const heardFrom = (at: number) => {
      const seenAt = (w: typeof RUNS) => ({ ...w, facts: { ...w.facts, machine: { ...w.facts.machine, seenAt: at } } })
      data['workspaces:list'] = [seenAt(RUNS), seenAt(LISBON as typeof RUNS)]
      data['machines:list'] = (data['machines:list'] as object[]).map((m) => ({ ...m, lastSeenAt: at }))
      data['artifacts:list'] = structuredClone(data['artifacts:list'])
    }
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    // How its card stands, and whether the composer, opened, says that it is off
    const stands = () => [
      item('Test run time').dataset.state === 'working',
      !!host.querySelector('[data-menu="machine"] .cp-cut')?.textContent?.endsWith(' · off'),
    ]
    data['artifacts:list'] = PAGES
    heardFrom(NOW)
    await draw()
    await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })))
    await pass(500)
    expect(host.querySelector('[data-menu="machine"]')).not.toBeNull()
    expect(stands()).toEqual([true, false])
    // Heard from every half minute for five minutes, which is longer than it takes to be thought quiet
    for (let i = 1; i <= 10; i++) {
      await pass(30_000)
      redrawn.length = 0
      heardFrom(NOW + i * 30_000)
      await draw()
      expect([...stands(), redrawn]).toEqual([true, false, []])
    }
    // Its power goes, and the backend says nothing of that
    await pass(95_000)
    expect(stands()).toEqual([true, false])
    await pass(11_000)
    expect(stands()).toEqual([false, true])
    // It is back, and goes once more
    heardFrom(Date.now())
    await draw()
    expect(stands()).toEqual([true, false])
    await pass(106_000)
    expect(stands()).toEqual([false, true])
  })
})

describe('the filters', () => {
  test('by agent app, where more than one app made the cards, and by state, each showing its cards, and All every card', async () => {
    await draw()
    expect(chips()).toEqual(['All', 'Claude Code', 'Codex', 'Working', 'Needs you', 'Finished', 'Pinned'])
    expect(filter('All').getAttribute('aria-pressed')).toBe('true')
    await click(filter('Codex'))
    expect(names()).toEqual(['This morning’s brief', 'Outage note to customers'])
    expect(filter('All').getAttribute('aria-pressed')).toBe('false')
    // The two are taken together
    await click(filter('Finished'))
    expect(names()).toEqual(['This morning’s brief', 'Outage note to customers'])
    await click(filter('Pinned'))
    expect(names()).toEqual(['This morning’s brief'])
    await click(filter('All'))
    expect(names()).toHaveLength(6)
    await click(filter('Working'))
    expect(names()).toEqual(['Test run time', 'Release notes for version 50'])
    await click(filter('Needs you'))
    expect(names()).toEqual(['Pull request 557'])
    // Pressed again, a state lets go, and so does an agent app
    await click(filter('Needs you'))
    expect(names()).toHaveLength(6)
    expect(filter('All').getAttribute('aria-pressed')).toBe('true')
    await click(filter('Codex'))
    await click(filter('Codex'))
    expect(names()).toHaveLength(6)
    expect(filter('All').getAttribute('aria-pressed')).toBe('true')
  })

  test('with one agent app there is no filter by app, and the states are still there', async () => {
    data['artifacts:list'] = PAGES.map((p) => ({ ...p, agent: 'claude-code', session: { harness: 'claude-code', id: `s-${p.slug}` } }))
    await draw()
    expect(chips()).toEqual(['All', 'Working', 'Needs you', 'Finished', 'Pinned'])
  })

  test('the three that say a state carry a dot, lit while something is in them and dim while nothing is, and a filter with nothing in it says so', async () => {
    await draw()
    const dot = (name: string) => filter(name).querySelector('.grid-dot')
    expect([dot('All'), dot('Pinned')]).toEqual([null, null])
    expect(['Working', 'Needs you', 'Finished'].map((n) => dot(n)!.hasAttribute('data-lit'))).toEqual([true, true, true])
    // Nothing needs the person any more: the dot stays where it is, dim, and the row is as it was
    data['workspaces:list'] = [LISBON, NOTES, { ...PR, call: null }, RUNS]
    await draw()
    expect(['Working', 'Needs you', 'Finished'].map((n) => dot(n)!.hasAttribute('data-lit'))).toEqual([true, false, true])
    await click(filter('Needs you'))
    expect(host.querySelector('.grid-empty-line')!.textContent).toBe('Nothing in this filter')
    // With an agent app chosen beside it, by what of that app's is in it: what is at work is Claude Code's
    await click(filter('All'))
    await click(filter('Codex'))
    expect(['Working', 'Needs you', 'Finished'].map((n) => dot(n)!.hasAttribute('data-lit'))).toEqual([false, false, true])
  })
})

describe('the order', () => {
  const sort = () => host.querySelector('select.grid-sort') as HTMLSelectElement
  const choose = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sort(), value)
      sort().dispatchEvent(new Event('change', { bubbles: true }))
    })

  test('offers Newest, Oldest, A–Z and Z–A, opens on Newest every time, and the pinned lead in each, then what needs the person and what is at work', async () => {
    await draw()
    expect([...sort().options].map((o) => o.textContent)).toEqual(['Newest', 'Oldest', 'A–Z', 'Z–A'])
    expect([sort().value, sort().getAttribute('aria-label')]).toEqual(['newest', 'Sort pages'])
    await choose('az')
    expect(names()).toEqual([
      'This morning’s brief',
      'Pull request 557',
      'Release notes for version 50',
      'Test run time',
      'Outage note to customers',
      'Three days in Lisbon',
    ])
    await choose('za')
    expect(names()).toEqual([
      'This morning’s brief',
      'Pull request 557',
      'Test run time',
      'Release notes for version 50',
      'Three days in Lisbon',
      'Outage note to customers',
    ])
    await choose('oldest')
    expect(names().at(-1)).toBe('Outage note to customers')
    act(() => root.unmount())
    host.remove()
    await draw()
    expect(sort().value).toBe('newest')
  })

  test('no card moves because an agent finished, a new card goes first after the pinned, and the grid is put in order again for another filter', async () => {
    await draw()
    const before = names()
    // The call is answered and both agents finish
    data['workspaces:list'] = [LISBON, { ...NOTES, facts, updatedAt: NOW }, { ...PR, call: null }, { ...RUNS, facts }]
    await draw()
    expect(names()).toEqual(before)
    expect(host.querySelectorAll('.page-card[data-state="needs"], .page-card[data-state="working"]')).toHaveLength(0)
    // A page that was not there goes first after the pinned, and every other card keeps its place
    data['artifacts:list'] = [...PAGES, page('new', 'A chessboard', { updatedAt: NOW })]
    await draw()
    expect(names()).toEqual([before[0], 'A chessboard', ...before.slice(1)])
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

  test('back from Machines, Displays or Settings the grid is in order as things stand now, and back from a page every card is where it was', async () => {
    await draw()
    const before = names()
    // Meanwhile Lisbon's agent, whose card is the last, calls for the person, and the outage note is changed
    const meanwhile = () => {
      data['workspaces:list'] = [{ ...LISBON, call: CALL, updatedAt: Date.now() }, NOTES, PR, RUNS]
      data['artifacts:list'] = PAGES.map((p) => (p.slug === 'outage' ? { ...p, updatedAt: Date.now() } : p))
    }
    await goTo('/p/outage')
    vi.setSystemTime(NOW + MIN)
    meanwhile()
    await goTo('/')
    expect(names()).toEqual(before)
    await goTo('/machines')
    await goTo('/')
    expect(names()).toEqual([
      'This morning’s brief',
      'Three days in Lisbon',
      'Pull request 557',
      'Test run time',
      'Release notes for version 50',
      'Outage note to customers',
    ])
    // And what comes while the person was away is in its place at once
    await goTo('/settings')
    data['workspaces:list'] = [LISBON, NOTES, { ...PR, call: null }, RUNS]
    await goTo('/')
    expect(names()).toEqual([
      'This morning’s brief',
      'Test run time',
      'Release notes for version 50',
      'Outage note to customers',
      'Pull request 557',
      'Three days in Lisbon',
    ])
  })

  test('shown again after some minutes out of sight, the grid is in order as things stand now, and once more as It answers, and not after a glance elsewhere or while somebody looks', async () => {
    const { learnClock } = await import('./lib')
    let state: DocumentVisibilityState = 'visible'
    const sight = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
    const see = (is: DocumentVisibilityState) =>
      act(async () => {
        state = is
        document.dispatchEvent(new Event('visibilitychange'))
      })
    /** Every agent is at rest, and these pages' agents spoke last, the first of them the latest. */
    const spoke = async (...keys: string[]) => {
      const at = (w: { key: string; updatedAt: number }) => (keys.includes(w.key) ? Date.now() - keys.indexOf(w.key) : w.updatedAt)
      data['workspaces:list'] = [LISBON, NOTES, { ...PR, call: null }, RUNS].map((w) => ({ ...w, facts, updatedAt: at(w) }))
      await draw()
    }
    const answers = () => act(async () => learnClock(Date.now()))
    try {
      await draw()
      const before = names()
      // A glance at something else, and every card is where it was. While it is looked at none moves either, however often It answers
      await see('hidden')
      vi.setSystemTime(NOW + 4 * MIN)
      await spoke(LISBON.key)
      await see('visible')
      await answers()
      expect(names()).toEqual(before)
      // Some minutes away, and they are in order of what is there
      await see('hidden')
      vi.setSystemTime(NOW + 10 * MIN)
      await see('visible')
      expect(names().slice(0, 3)).toEqual(['This morning’s brief', 'Three days in Lisbon', 'Test run time'])
      // What a tab that slept had not heard comes a moment later, and is in its place once It has answered
      await spoke(NOTES.key, LISBON.key)
      expect(names()[1]).toBe('Three days in Lisbon')
      await answers()
      expect(names().slice(0, 3)).toEqual(['This morning’s brief', 'Release notes for version 50', 'Three days in Lisbon'])
      // And what comes after that moves nothing
      await spoke(PR.key)
      await answers()
      expect(names()[1]).toBe('Release notes for version 50')
    } finally {
      sight.mockRestore()
    }
  })

  test('on a screen that slept and never said so, the grid is in order again as it wakes', async () => {
    await draw()
    data['workspaces:list'] = [LISBON, NOTES, { ...PR, call: null }, RUNS].map((w) => ({ ...w, facts, updatedAt: w === LISBON ? NOW + MIN : w.updatedAt }))
    await draw()
    expect(names().at(-1)).toBe('Three days in Lisbon')
    vi.setSystemTime(NOW + 60 * MIN)
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(names()[1]).toBe('Three days in Lisbon')
    }, 3000)
  })

  test('with Working and Needs you first switched off in this browser, the pinned lead and every other card is in the chosen order alone', async () => {
    localStorage.setItem('it.grid.liveFirst', 'off')
    await draw()
    expect(names()).toEqual([
      'This morning’s brief',
      'Test run time',
      'Release notes for version 50',
      'Pull request 557',
      'Outage note to customers',
      'Three days in Lisbon',
    ])
  })
})

describe('the search', () => {
  test('narrows the grid to the cards it finds, as it is typed, by a name, an id, an agent app or a machine', async () => {
    query = 'lisbon'
    await draw()
    expect(names()).toEqual(['Three days in Lisbon'])
    query = 'studio'
    await draw()
    expect(names()).toEqual(['Pull request 557', 'Test run time', 'Release notes for version 50'])
    query = 'outage'
    await draw()
    expect(names()).toEqual(['Outage note to customers'])
    query = RUNS.key
    await draw()
    expect(names()).toEqual(['Test run time'])
    query = 'lisbon days'
    await draw()
    expect(names()).toEqual(['Three days in Lisbon'])
  })

  test('where nothing is found and something is archived, the archived pages are looked through with one press, with the words kept', async () => {
    data['workspaces:archived'] = { count: 1, workspaces: [ws('woldaaaaaaaaaaaaaaaa', 'A chessboard', { archivedAt: NOW - MIN })], next: null }
    query = 'a chessboard'
    await draw()
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.grid-empty button')]
    expect(buttons.map((b) => b.textContent)).toEqual(['Clear search', 'Search Archived', 'Make it'])
    await click(buttons[1]!)
    expect([names(), queries]).toEqual([['A chessboard'], []])
  })

  test('where nothing is found it says so, with Clear search, and Make it opens the composer with the words, added to any draft', async () => {
    query = 'a chessboard'
    await draw()
    expect(cards()).toHaveLength(0)
    expect(host.querySelector('.grid-empty-line')!.textContent).toBe('No pages match “a chessboard”')
    // Said aloud too, from a region that is there while something is found
    expect([...host.querySelectorAll('main > [role="status"]')].map((r) => r.textContent)).toContain('No pages match “a chessboard”')
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.grid-empty button')]
    expect(buttons.map((b) => b.textContent)).toEqual(['Clear search', 'Make it'])
    await click(buttons[0]!)
    expect(queries).toEqual([''])
    expect(box()).toBeNull()
    await click(buttons[1]!)
    // The search is emptied, the composer is open with the words, and nothing was started
    expect(queries).toEqual(['', ''])
    expect(box()!.value).toBe('a chessboard')
    expect(calls('workspaces:start')).toEqual([])
    // Words that were already there are kept, and the new ones follow them
    await key(box()!, 'Escape')
    query = 'with a clock'
    await draw()
    await click([...host.querySelectorAll<HTMLButtonElement>('.grid-empty button')].find((b) => b.textContent === 'Make it')!)
    expect(box()!.value).toBe('a chessboard\nwith a clock')
  })

  test('with a filter on, it says that nothing in that filter matches, and offers every page in place of making one', async () => {
    query = 'lisbon'
    await draw()
    await click(filter('Pinned'))
    expect(cards()).toHaveLength(0)
    expect(host.querySelector('.grid-empty-line')!.textContent).toBe('Nothing in this filter matches “lisbon”')
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.grid-empty button')]
    expect(buttons.map((b) => b.textContent)).toEqual(['Clear search', 'Search all pages'])
    // Each goes as it is pressed, and the keyboard goes back to the search over the grid
    const search = document.body.appendChild(document.createElement('input'))
    search.className = 'grid-search'
    buttons[0]!.focus()
    await click(buttons[0]!)
    expect([queries.splice(0), document.activeElement === search]).toEqual([[''], true])
    query = 'lisbon'
    await draw()
    buttons[1]!.focus()
    await click(buttons[1]!)
    expect(document.activeElement).toBe(search)
    search.remove()
    // The words stay, and are looked for in every page
    expect(queries).toEqual([])
    expect(filter('All').getAttribute('aria-pressed')).toBe('true')
    expect(names()).toEqual(['Three days in Lisbon'])
  })
})

describe('the keys', () => {
  /** Lays the cards out four to a row, as a desk draws them, for the arrows to go by. */
  const laidOut = () => {
    const all = cards()
    for (const [i, el] of all.entries()) {
      const top = 120 + Math.floor(i / 4) * 280
      const box = (top: number) => ({ left: 40 + (i % 4) * 340, top, width: 320, height: 250 }) as DOMRect
      el.closest('.page-card')!.getBoundingClientRect = () => box(top)
      // The picture of the card the keys are on is lifted a little, and lies higher than the others of its row
      el.getBoundingClientRect = () => box(document.activeElement === el ? top - 2 : top)
    }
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
    // Not with a modifier held, which is the browser's or the finder's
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

  test('back from an opened page with the keys in a field, they stay there, but for the finder’s, which closes as the page is left', async () => {
    const { noteOpen } = await import('./grid')
    const over = document.body.appendChild(document.createElement('div'))
    const search = over.appendChild(document.createElement('input'))
    try {
      search.focus()
      noteOpen({ slug: 'outage' })
      await draw()
      expect(document.activeElement).toBe(search)
      act(() => root.unmount())
      host.remove()
      over.className = 'finder-overlay'
      noteOpen({ slug: 'outage' })
      await draw()
      expect(document.activeElement).toBe(card('Outage note to customers'))
    } finally {
      over.remove()
    }
  })

  test('back from a page or a workspace that was deleted or archived while it was open, the keys are on the card that came into its place, or else on the one before it', async () => {
    const { noteOpen } = await import('./grid')
    await draw()
    const order = names()
    const slugOf = (title: string) => PAGES.find((p) => p.title === title)!.slug
    await goTo(`/p/${slugOf('Outage note to customers')}`)
    noteOpen({ slug: slugOf('Outage note to customers') })
    data['artifacts:list'] = PAGES.filter((p) => p.title !== 'Outage note to customers')
    await goTo('/')
    expect(titleOf(document.activeElement!)?.textContent).toBe(order[order.indexOf('Outage note to customers') + 1])
    // The last of them, a workspace, which the grid may still have a card for as it comes back
    const last = (data['workspaces:list'] as { key: string; title: string }[]).find((w) => w.title === order.at(-1))!
    // Opened with the keys, which the browser tells from a pointer by what was pressed last
    card(last.title).focus()
    await key(card(last.title), 'Enter')
    await goTo(`/w/${last.key}`)
    noteOpen({ workspace: last.key })
    data['workspaces:list'] = (data['workspaces:list'] as { key: string }[]).filter((w) => w.key !== last.key)
    await goTo('/')
    expect(names()).not.toContain(last.title)
    expect(titleOf(document.activeElement!)?.textContent).toBe(names().at(-1))
  })

  test('a card that goes with the keys on it, as one deleted on another screen, hands them to the one that comes into its place, and one that goes under the pointer to none', async () => {
    await draw()
    const next = names()[names().indexOf('Outage note to customers') + 1]!
    const last = names().at(-1)!
    // Under a pointer first, for which no other card is lifted
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    card(last).focus()
    const all = data['workspaces:list'] as { title: string }[]
    data['workspaces:list'] = all.filter((w) => w.title !== last)
    await draw()
    expect([names().includes(last), document.activeElement]).toEqual([false, document.body])
    data['workspaces:list'] = all
    await draw()
    await key(document.body, 'Tab')
    card('Outage note to customers').focus()
    data['artifacts:list'] = PAGES.filter((p) => p.title !== 'Outage note to customers')
    await draw()
    expect(titleOf(document.activeElement!)?.textContent).toBe(next)
    // From there the arrows go on
    const lie = laidOut()
    await key(document.activeElement!, 'ArrowLeft')
    expect(document.activeElement).toBe(lie[lie.findIndex((c) => titleOf(c)?.textContent === next) - 1])
  })

  test('the last card, where it goes by itself with the keys on it, hands them to the one before it, and to the way it opens its page and none of its buttons', async () => {
    await draw()
    await key(document.body, 'Tab')
    const [before, last] = names().slice(-2)
    card(last!).focus()
    data['workspaces:list'] = (data['workspaces:list'] as { title: string }[]).filter((w) => w.title !== last)
    await draw()
    expect(names()).not.toContain(last)
    expect(document.activeElement).toBe(card(before!))
    expect(document.activeElement!.classList.contains('card-preview')).toBe(true)
  })

  test('back from a page whose card is out of sight, as one come to by the finder, Pages is scrolled to it, and stays where it was left for one in sight', async () => {
    const { noteOpen } = await import('./grid')
    await draw()
    host.className = 'site'
    host.getBoundingClientRect = () => ({ top: 0, bottom: 800 }) as DOMRect
    const outage = card('Outage note to customers')
    let to: unknown[] = []
    outage.scrollIntoView = (how) => void to.push(how)
    for (const [top, brought] of [
      [300, 0],
      // In sight in part, where it was left so
      [700, 0],
      [1927, 1],
      [-600, 1],
    ] as const) {
      to = []
      outage.getBoundingClientRect = () => ({ top, bottom: top + 250 }) as DOMRect
      await goTo('/p/outage')
      noteOpen({ slug: 'outage' })
      await goTo('/')
      expect([document.activeElement === outage, to.length]).toEqual([true, brought])
    }
  })
})

describe('a card’s menu', () => {
  const ask = (el: Element) =>
    act(async () => {
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 300 }))
    })

  test('for a workspace it renames, copies the link, pins and archives, and archiving can be undone for a moment', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    expect(rows()).toEqual(['Rename', 'Copy link', 'Pin', 'Archive'])
    await click(row('Rename'))
    // The field keeps the keys: the menu that closed does not take them back to the card
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r))
      await new Promise((r) => requestAnimationFrame(r))
    })
    const input = host.querySelector('input.card-title') as HTMLInputElement
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Three days in Lisbon')
    await typeIn(input, 'Lisbon, in May')
    await key(input, 'Enter')
    expect(calls('workspaces:rename')).toEqual([{ key: LISBON.key, title: 'Lisbon, in May' }])
    expect(host.querySelector('input.card-title')).toBeNull()
    await ask(cards().at(-1)!)
    await click(row('Archive'))
    expect(calls('workspaces:archive')).toEqual([{ key: LISBON.key }])
    expect(toasts().at(-1)).toBe('Archived “Three days in Lisbon”.Undo')
    await click(host.querySelector('.toast button') as HTMLButtonElement)
    expect(calls('workspaces:unarchive')).toEqual([{ key: LISBON.key }])
  })

  test('opens from the card’s name as from its picture, with the right button and with a finger that rests there, and the next press opens the card', async () => {
    await draw()
    const name = () => titleOf(card('Three days in Lisbon'))!
    await ask(name())
    expect(rows()).toEqual(['Rename', 'Copy link', 'Pin', 'Archive'])
    await key(document.activeElement!, 'Escape')
    expect(menu()).toBeNull()
    const finger = (el: Element, what: string) => act(async () => void el.dispatchEvent(new PointerEvent(what, { bubbles: true, pointerType: 'touch' })))
    const rest = (ms: number) => act(async () => new Promise((r) => setTimeout(r, ms)))
    for (const on of [name, () => card('Three days in Lisbon')]) {
      await finger(on(), 'pointerdown')
      await rest(600)
      expect(rows()).toEqual(['Rename', 'Copy link', 'Pin', 'Archive'])
      // The click that ends the hold opens nothing. Some browsers make none
      if (on === name) await click(on())
      else await finger(on(), 'pointerup')
      expect(went).toEqual([])
      await key(document.activeElement!, 'Escape')
      await rest(300)
      await click(name())
      expect(went.splice(0)).toEqual([`/w/${LISBON.key}`])
    }
  })

  test('a tap beside it closes it and opens no card, and the next tap opens one; a press of the mouse does both at once', async () => {
    await draw()
    /** What a browser makes of a tap, or of a press of the mouse, at a card. */
    const tap = (el: Element, pointerType = 'touch') =>
      act(async () => {
        const e = (type: string) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerType })
        for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']) el.dispatchEvent(e(type))
      })
    const more = (title: string) => card(title).closest('.page-card')!.querySelector<HTMLElement>('.card-more')!
    await ask(card('Three days in Lisbon'))
    await tap(card('Outage note to customers'))
    expect([menu(), went]).toEqual([null, []])
    // A card's marks, which its three dots open, the same
    await click(more('Three days in Lisbon'))
    expect(host.querySelector('.is-menu-open')).not.toBeNull()
    await tap(card('Outage note to customers'))
    expect([host.querySelector('.is-menu-open'), went]).toEqual([null, []])
    await tap(card('Outage note to customers'))
    expect(went.splice(0)).toEqual(['/p/outage'])
    await ask(card('Three days in Lisbon'))
    await tap(card('Outage note to customers'), 'mouse')
    expect([menu(), went.splice(0)]).toEqual([null, ['/p/outage']])
  })

  test('a finger that closes it by scrolling the grid takes nothing from the next tap', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    const finger = (type: string) =>
      act(async () => void card('Outage note to customers').dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch' })))
    await finger('pointerdown')
    await finger('pointercancel')
    expect(menu()).toBeNull()
    await click(card('Outage note to customers'))
    expect(went.splice(0)).toEqual(['/p/outage'])
  })

  test('is the one menu that a finger resting on a card opens: Safari is told to show none of its own for the link', async () => {
    await draw()
    for (const link of [card('Three days in Lisbon'), titleOf(card('Three days in Lisbon'))!])
      expect((link as unknown as { style: { WebkitTouchCallout?: string } }).style.WebkitTouchCallout).toBe('none')
  })

  test('goes with its card, and does not come up by itself once that is back', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    expect(menu()).not.toBeNull()
    data['workspaces:list'] = [NOTES, PR, RUNS]
    await draw()
    expect(menu()).toBeNull()
    data['workspaces:list'] = [LISBON, NOTES, PR, RUNS]
    await draw()
    expect(card('Three days in Lisbon')).toBeDefined()
    expect(menu()).toBeNull()
  })

  test('closes when the person scrolls the grid under it, rather than come to lie over another card, and not when the browser moves the grid by itself as a card comes', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    expect(menu()).not.toBeNull()
    await act(async () => void host.dispatchEvent(new Event('scroll')))
    expect(menu()).not.toBeNull()
    await act(async () => {
      host.dispatchEvent(new Event('wheel'))
      host.dispatchEvent(new Event('scroll'))
    })
    expect(menu()).toBeNull()
    expect(calls('workspaces:archive')).toEqual([])
  })

  test('a name half typed is not kept when the grid is hidden, as when an agent brings a page up, and is still being typed when it is back', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    await click(row('Rename'))
    const input = host.querySelector('input.card-title') as HTMLInputElement
    await typeIn(input, 'Holiday in Rome wi')
    // The grid hidden: the field is no longer seen, and loses the keys
    input.checkVisibility = () => false
    await act(async () => input.blur())
    expect(calls('workspaces:rename')).toEqual([])
    input.checkVisibility = () => true
    expect(host.querySelector('input.card-title')).toBe(input)
    // Back, the person goes on, and leaves the field for something else, which keeps the name
    input.focus()
    await typeIn(input, 'Holiday in Rome with the kids')
    await act(async () => input.blur())
    expect(calls('workspaces:rename')).toEqual([{ key: LISBON.key, title: 'Holiday in Rome with the kids' }])
  })

  test('a card whose name is being changed stays until that is over, though it is no longer in the filter, and nothing typed is lost or goes elsewhere', async () => {
    data['workspaces:list'] = [LISBON, NOTES, { ...PR, call: { ...CALL, id: 'c2' } }, { ...RUNS, call: CALL }]
    await draw()
    await click(filter('Needs you'))
    await ask(card('Pull request 557'))
    await click(row('Rename'))
    const input = host.querySelector('input.card-title') as HTMLInputElement
    await typeIn(input, 'The fix for the long li')
    // The call is put away in another browser: the card would leave this filter, and its field with it
    data['workspaces:list'] = [LISBON, NOTES, { ...PR, call: null }, { ...RUNS, call: CALL }]
    await draw()
    expect([host.querySelector('input.card-title'), document.activeElement]).toEqual([input, input])
    await typeIn(input, 'The fix for the long list')
    await key(input, 'Enter')
    expect(calls('workspaces:rename')).toEqual([{ key: PR.key, title: 'The fix for the long list' }])
    expect(names()).toEqual(['Test run time'])
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r))
    })
    expect(document.activeElement).toBe(card('Test run time'))
    expect(box()).toBeNull()
  })

  test('a name kept by pressing something else leaves the keyboard there, and one kept by Enter gives it to the card', async () => {
    await draw()
    const frame = () =>
      act(async () => {
        await new Promise((r) => requestAnimationFrame(r))
      })
    const renamed = async (to: string) => {
      await ask(card('Three days in Lisbon'))
      await click(row('Rename'))
      const input = host.querySelector('input.card-title') as HTMLInputElement
      await typeIn(input, to)
      return input
    }
    const other = document.body.appendChild(document.createElement('input'))
    try {
      await renamed('Lisbon, in May')
      await act(async () => other.focus())
      await frame()
      expect(document.activeElement).toBe(other)
      // The Enter that takes a word from an input method, and the Escape that puts one away, are not the field's
      const input = await renamed('リスボン')
      await key(input, 'Enter', { isComposing: true })
      await key(input, 'Escape', { isComposing: true })
      expect(host.querySelector('input.card-title')).toBe(input)
      expect(calls('workspaces:rename')).toHaveLength(1)
      await key(input, 'Enter')
      await frame()
      expect(document.activeElement).toBe(card('Three days in Lisbon'))
      expect(calls('workspaces:rename')).toEqual([
        { key: LISBON.key, title: 'Lisbon, in May' },
        { key: LISBON.key, title: 'リスボン' },
      ])
    } finally {
      other.remove()
    }
  })

  test('a name given on another screen while the field is open is in the field where nothing was typed, and leaving it so gives no name', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    await click(row('Rename'))
    const input = host.querySelector('input.card-title') as HTMLInputElement
    const named = async (title: string) => {
      data['workspaces:list'] = (data['workspaces:list'] as { key: string }[]).map((w) => (w.key === LISBON.key ? { ...w, title } : w))
      await draw()
    }
    await named('Lisbon in the rain')
    expect(input.value).toBe('Lisbon in the rain')
    await act(async () => input.blur())
    expect(calls('workspaces:rename')).toEqual([])
    // What the person typed is not replaced
    await ask(card('Lisbon in the rain'))
    await click(row('Rename'))
    const again = host.querySelector('input.card-title') as HTMLInputElement
    await typeIn(again, 'Lisbon, in May')
    await named('Lisbon in the sun')
    expect(again.value).toBe('Lisbon, in May')
    await key(again, 'Escape')
  })

  test('a field open on a card that goes, as one archived on another screen does, is not open on it once it is back', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    await click(row('Rename'))
    const list = data['workspaces:list'] as { key: string }[]
    data['workspaces:list'] = list.filter((w) => w.key !== LISBON.key)
    await draw()
    data['workspaces:list'] = list
    await draw()
    expect([card('Three days in Lisbon') !== undefined, host.querySelector('input.card-title')]).toEqual([true, null])
  })

  test('Escape in the field leaves a workspace’s name as it was', async () => {
    await draw()
    await ask(card('Three days in Lisbon'))
    await click(row('Rename'))
    const input = host.querySelector('input.card-title') as HTMLInputElement
    await typeIn(input, 'Something else')
    await key(input, 'Escape')
    expect(calls('workspaces:rename')).toEqual([])
    expect(card('Three days in Lisbon')).toBeDefined()
  })

  test('a card pinned with the keys, which goes to the front, hands them to the one that comes into its place, and one that stays keeps them', async () => {
    await draw()
    const pin = async (title: string) => {
      card(title).focus()
      await click(action(title, 'Pin'))
      return titleOf(document.activeElement!)?.textContent
    }
    expect(await pin('Outage note to customers')).toBe('Three days in Lisbon')
    // The first after the pinned stays the first after them, but for the pinned that is older than it
    data['artifacts:list'] = PAGES.filter((p) => p.slug !== 'brief')
    await draw()
    expect(await pin('Pull request 557')).toBe('Pull request 557')
  })

  test('for a page it copies the link, pins and deletes, and deleting asks first', async () => {
    await draw()
    await ask(card('Outage note to customers'))
    expect(rows()).toEqual(['Copy link', 'Pin', 'Delete'])
    // Only what cannot be undone is said in red
    expect([...menu()!.querySelectorAll('[data-danger]')].map((b) => b.textContent)).toEqual(['Delete'])
    await click(row('Delete'))
    expect(question()).toBe('Delete “Outage note to customers”? It will leave every display.')
    // Declined, nothing is deleted, and the keys are back on the card
    await answer(false)
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r))
    })
    expect([calls('artifacts:remove'), document.activeElement]).toEqual([[], card('Outage note to customers')])
    await ask(card('Outage note to customers'))
    await click(row('Delete'))
    await answer(true)
    expect(calls('artifacts:remove')).toEqual([{ artifactId: 'id-outage' }])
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

  /** Asks for a card's menu with the menu key, or Shift and F10, which a browser gives the middle of the card for its place and says of the mouse. */
  const withKeys = (title: string) =>
    act(async () => {
      const asked = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: -1, clientX: 795, clientY: 373 })
      Object.defineProperty(asked, 'pointerType', { value: 'mouse' })
      card(title).dispatchEvent(asked)
    })

  test('asked for with the keys it opens at the card, and with the mouse, or Control and a press on a Mac, where the pointer is', async () => {
    await draw()
    const title = 'Three days in Lisbon'
    card(title).getBoundingClientRect = () => ({ left: 40, top: 120, width: 320, height: 250 }) as DOMRect
    const at = () => [menu()!.style.left, menu()!.style.top]
    await withKeys(title)
    expect([at(), document.activeElement?.textContent]).toEqual([['52px', '132px'], 'Rename'])
    await key(document.activeElement!, 'Escape')
    for (const by of [{ button: 2 }, { button: 0, ctrlKey: true }]) {
      await act(
        async () => void card(title).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300, ...by })),
      )
      expect(at()).toEqual(['200px', '300px'])
      await key(document.activeElement!, 'Escape')
    }
  })

  test('a card deleted or archived with the keys hands them to the card that comes into its place, or else the one before it', async () => {
    await draw()
    const order = names()
    const after = (title: string) => order[order.indexOf(title) + 1]
    // From its menu, asked for with the keys
    const outage = after('Outage note to customers')!
    card('Outage note to customers').focus()
    await withKeys('Outage note to customers')
    await click(row('Delete'))
    await answer(true)
    expect(calls('artifacts:remove')).toEqual([{ artifactId: 'id-outage' }])
    expect(titleOf(document.activeElement!)?.textContent).toBe(outage)
    // As it does where the card has gone from the grid before It has answered
    let say!: () => void
    answered = new Promise((r) => (say = r))
    const brief = names()[names().indexOf('This morning’s brief') + 1]!
    await withKeys('This morning’s brief')
    await click(row('Delete'))
    await answer(true)
    data['artifacts:list'] = PAGES.filter((p) => p.title !== 'This morning’s brief')
    await draw()
    await act(async () => say())
    answered = undefined
    expect(question()).toBeNull()
    expect(titleOf(document.activeElement!)?.textContent).toBe(brief)
    data['artifacts:list'] = PAGES
    await draw()
    // Archived from its menu too
    const pull = names()[names().indexOf('Pull request 557') + 1]!
    await withKeys('Pull request 557')
    await click(row('Archive'))
    expect(titleOf(document.activeElement!)?.textContent).toBe(pull)
    // From its tray, with the keys
    const last = order.at(-1)!
    action(last, 'Archive').focus()
    await click(action(last, 'Archive'))
    expect(titleOf(document.activeElement!)?.textContent).toBe(order.at(-2))
  })
})

describe('while It has been away for longer than a machine may be quiet', () => {
  test('what was at work is still shown at work, as it was last heard, and is not said to be not answering', async () => {
    const { connectionIs } = await import('./lib')
    const states = () => ['Test run time', 'Release notes for version 50'].map((t) => item(t).dataset.state)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'], now: NOW })
    try {
      connectionIs(false)
      vi.setSystemTime(NOW + 10 * MIN)
      await draw()
      expect(states()).toEqual(['working', 'working'])
      expect(host.textContent).not.toContain('Not answering')
      // Back for a minute, and still nothing heard from the machine: now that is so
      connectionIs(true)
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
      expect(states()).toEqual(['working', 'working'])
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
      expect(states()).toEqual(['rest', 'rest'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the archived pages', () => {
  test('are the last of the filters once there are any, lit while they are shown as cards, and each can be brought back', async () => {
    await draw()
    expect(chips()).toEqual(['All', 'Claude Code', 'Codex', 'Working', 'Needs you', 'Finished', 'Pinned'])
    const OLD = ws('woldaaaaaaaaaaaaaaaa', 'A scoreboard for the quiz', { archivedAt: NOW - 3 * 24 * 60 * MIN })
    data['workspaces:archived'] = { count: 1, workspaces: [OLD], next: null }
    await draw()
    expect(chips().at(-1)).toBe('Archived')
    // It is of every agent app, so the one that was chosen is let go of
    await click(filter('Codex'))
    await click(filter('Archived'))
    const lit = () => [...host.querySelectorAll('.grid-toolbar [aria-pressed="true"]')].map((b) => b.textContent)
    expect(lit()).toEqual(['Archived'])
    expect(names()).toEqual(['A scoreboard for the quiz'])
    // And it is offered in no second place
    expect([...host.querySelectorAll('button')].filter((b) => b.textContent === 'Archived')).toHaveLength(1)
    expect(sub('A scoreboard for the quiz')).toBe('Claude Code · 3 d ago · studio')
    expect(item('A scoreboard for the quiz').querySelector('.card-actions')).toBeNull()
    await click(item('A scoreboard for the quiz').querySelector('.card-back') as HTMLButtonElement)
    expect(calls('workspaces:unarchive')).toEqual([{ key: OLD.key }])
    // Where it went is said, as after Undo and from the workspace's own menu
    expect(toasts()).toContain('“A scoreboard for the quiz” is back among your pages.')
    // The last of them brought back, the filter stays for as long as it is what is shown. All leads back to the grid, and so does it, pressed again
    data['workspaces:archived'] = { count: 0, workspaces: [], next: null }
    await draw()
    expect([lit(), host.querySelector('.grid-empty-line')!.textContent]).toEqual([['Archived'], 'Nothing in this filter'])
    await click(filter('All'))
    expect([names().length, chips().includes('Archived')]).toEqual([6, false])
    data['workspaces:archived'] = { count: 1, workspaces: [OLD], next: null }
    await draw()
    await click(filter('Archived'))
    await click(filter('Archived'))
    expect([names().length, lit()]).toEqual([6, ['All']])
  })

  /** Two pages of what was archived, as the backend gives them. */
  const twoPages = () => {
    const old = (key: string, title: string) => ws(key, title, { archivedAt: NOW - 3 * 24 * 60 * MIN })
    const first = { count: 3, workspaces: [old('wquizaaaaaaaaaaaaaaa', 'A scoreboard for the quiz'), old('wmenuaaaaaaaaaaaaaaa', 'The menu')], next: 'more' }
    const rest = { count: 3, workspaces: [old('wchessaaaaaaaaaaaaaa', 'Evening chess')], next: null }
    data['workspaces:archived'] = (args: { cursor?: string | null }) => (args.cursor === 'more' ? rest : first)
  }

  test('come a few at a time, and the search looks through all of them, with the way back still there', async () => {
    twoPages()
    await draw()
    await click(filter('Archived'))
    expect(names()).toEqual(['A scoreboard for the quiz', 'The menu'])
    // They come in the order they were archived in, and no other is offered
    expect(host.querySelector('.grid-sort')).toBeNull()
    query = 'chess'
    await draw()
    expect(names()).toEqual(['Evening chess'])
    expect(filter('Archived').getAttribute('aria-pressed')).toBe('true')
    query = 'a chessboard'
    await draw()
    expect(cards()).toHaveLength(0)
    expect(host.querySelector('.grid-empty-line')!.textContent).toBe('Nothing in this filter matches “a chessboard”')
    // With the search cleared there are as many as were asked for before it, and More brings the rest
    query = ''
    await draw()
    expect(names()).toEqual(['A scoreboard for the quiz', 'The menu'])
    await click(host.querySelector('.grid-more button') as HTMLButtonElement)
    expect(names()).toEqual(['A scoreboard for the quiz', 'The menu', 'Evening chess'])
    expect(host.querySelector('.grid-more')).toBeNull()
  })

  test('the keyboard goes to the next one’s button as one is brought back, and to the first of the next few as More brings them', async () => {
    twoPages()
    await draw()
    await click(filter('Archived'))
    const back = (title: string) => item(title).querySelector('.card-back') as HTMLButtonElement
    const more = host.querySelector('.grid-more button') as HTMLButtonElement
    more.focus()
    await click(more)
    expect(document.activeElement).toBe(card('Evening chess'))
    back('A scoreboard for the quiz').focus()
    await click(back('A scoreboard for the quiz'))
    const given = data['workspaces:archived'] as (args: { cursor?: string | null }) => { workspaces: { title: string }[] }
    data['workspaces:archived'] = (args: { cursor?: string | null }) => {
      const page = given(args)
      return { ...page, workspaces: page.workspaces.filter((w) => w.title !== 'A scoreboard for the quiz') }
    }
    await draw()
    expect(names()).toEqual(['The menu', 'Evening chess'])
    expect(document.activeElement).toBe(back('The menu'))
  })

  test('a search asks for as many at once as It gives, and for nothing anew of what is there already, as it is begun and as it is let go of', async () => {
    const asks = new Set<string>()
    const old = (key: string) => ws(key, `Page ${key}`, { archivedAt: NOW - MIN })
    const answers = [
      { count: 3, workspaces: [old('w1')], next: 'a' },
      { count: 3, workspaces: [old('w2')], next: 'b' },
      { count: 3, workspaces: [old('w3')], next: null },
    ]
    data['workspaces:archived'] = ({ cursor, numItems }: { cursor?: string | null; numItems: number }) => {
      if (numItems > 0) asks.add(`${cursor}: ${numItems}`)
      return answers[cursor === 'b' ? 2 : cursor === 'a' ? 1 : 0]
    }
    await draw()
    await click(filter('Archived'))
    await click(host.querySelector('.grid-more button') as HTMLButtonElement)
    expect([...asks]).toEqual(['null: 24', 'a: 24'])
    query = 'page'
    await draw()
    expect([names().length, [...asks]]).toEqual([3, ['null: 24', 'a: 24', 'b: 50']])
    query = ''
    await draw()
    expect([names().length, asks.size]).toEqual([2, 3])
  })

  test('have the keys back on the one that was opened, as every other card does', async () => {
    const { noteOpen } = await import('./grid')
    twoPages()
    await draw()
    await click(filter('Archived'))
    const link = card(names()[1]!)
    link.focus()
    await goTo(link.getAttribute('href')!)
    noteOpen({ workspace: link.dataset.key!.slice(2) })
    link.blur()
    await goTo('/')
    expect(document.activeElement).toBe(card(names()[1]!))
  })

  test('take the arrows as every other card does', async () => {
    twoPages()
    await draw()
    await click(filter('Archived'))
    const all = cards()
    for (const [i, el] of all.entries()) el.getBoundingClientRect = () => ({ left: 40 + i * 340, top: 120, width: 320, height: 250 }) as DOMRect
    all[0]!.focus()
    await key(all[0]!, 'ArrowRight')
    expect(document.activeElement).toBe(all[1])
    await key(all[1]!, 'ArrowLeft')
    expect(document.activeElement).toBe(all[0])
  })

  test('opened while It cannot be reached, it is said when they come, and not shown as if nothing were archived', async () => {
    data['workspaces:archived'] = { count: 1, workspaces: [], next: null }
    await draw()
    const archived = filter('Archived')
    delete data['workspaces:archived']
    lost = true
    try {
      await click(archived)
      expect(host.querySelector('.grid')!.textContent).toBe('Can’t reach It. What you archived is shown when It is back.')
    } finally {
      lost = false
    }
  })

  test('are still led to where nothing else is left: with every page archived, the way to them is under what is said to someone with no pages', async () => {
    const OLD = ws('woldaaaaaaaaaaaaaaaa', 'A scoreboard for the quiz', { archivedAt: NOW - 3 * 24 * 60 * MIN })
    data['workspaces:list'] = []
    data['artifacts:list'] = []
    data['workspaces:archived'] = { count: 1, workspaces: [OLD], next: null }
    data['tour:get'] = { waitingUntil: null, by: null, askedAt: null, takenAt: null, doneAt: null }
    await draw()
    expect(host.querySelector('.grid-toolbar')).toBeNull()
    // It is part of the first screen, which is drawn over whatever is beside it
    const archived = host.querySelector('main.hello .grid-archived') as HTMLButtonElement
    expect(archived.textContent).toBe('Archived')
    await click(archived)
    expect(names()).toEqual(['A scoreboard for the quiz'])
    // And back, to what someone with no pages is shown, with the way to them still there
    await click(filter('Archived'))
    expect(cards()).toHaveLength(0)
    expect(host.querySelector('.grid-archived')).not.toBeNull()
  })
})

describe('what starts an agent', () => {
  const NEW = ws('wnewaaaaaaaaaaaaaaaa', 'A scoreboard for Friday', { facts: working, updatedAt: NOW })
  /** Writes in the composer, and sends what is written. */
  const write = (words: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), words)
      box()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const send = async (words: string, more: KeyboardEventInit = {}) => {
    await click(host.querySelector('.pl-words') as HTMLElement)
    await write(words)
    await key(box()!, 'Enter', more)
    await act(async () => new Promise((r) => setTimeout(r, 20)))
  }

  test('is the pill, which floats over the grid’s foot, outside the grid', async () => {
    await draw()
    const dock = host.querySelector('.pl-dock') as HTMLElement
    expect(dock.closest('main')).toBeNull()
    expect(dock.previousElementSibling?.matches('main.grid-view')).toBe(true)
    expect(dock.querySelector('.pl-say')!.textContent).toBe('Make something new')
  })

  test('counts at the pill’s end the cards at work, and that count shows them', async () => {
    await draw()
    const working = host.querySelector('.pl-working') as HTMLElement
    expect(working.textContent).toBe('2 working')
    // On a phone the row of filters goes on past the edge: the one it presses is brought into sight
    const seen: unknown[] = []
    filter('Working').scrollIntoView = (how) => void seen.push(how)
    await click(working)
    expect(seen).toEqual([{ inline: 'center', block: 'nearest' }])
    expect(filter('Working').getAttribute('aria-pressed')).toBe('true')
    expect(names()).toEqual(['Test run time', 'Release notes for version 50'])
  })

  test('the count shows every card it counts, with a filter by agent app taken off', async () => {
    data['workspaces:list'] = [LISBON, { ...NOTES, harness: 'codex' }, PR, RUNS]
    await draw()
    await click(filter('Claude Code'))
    const working = host.querySelector('.pl-working') as HTMLElement
    expect(working.textContent).toBe('2 working')
    await click(working)
    expect([filter('Working').getAttribute('aria-pressed'), filter('Claude Code').getAttribute('aria-pressed')]).toEqual(['true', 'false'])
    expect(names()).toEqual(['Test run time', 'Release notes for version 50'])
  })

  test('with no pages and no workspaces there are no filters, and the pill is still there', async () => {
    data['workspaces:list'] = []
    data['artifacts:list'] = []
    await draw()
    expect(host.querySelector('.grid-toolbar')).toBeNull()
    expect(cards()).toHaveLength(0)
    expect(host.querySelector('.pl')).not.toBeNull()
  })

  test('after a start the person stays on Pages, and the new card comes up first after the pinned with the keys on it, and no other card moves', async () => {
    await draw()
    const before = names()
    await send('A scoreboard for Friday')
    expect(calls('workspaces:start')).toHaveLength(1)
    expect(went).toEqual([])
    expect(box()).toBeNull()
    // The backend lists it a moment later
    data['workspaces:list'] = [NEW, LISBON, NOTES, PR, RUNS]
    await draw()
    expect(names()).toEqual([before[0], 'A scoreboard for Friday', ...before.slice(1)])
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
    // The backend lists it a moment later, and it goes first among everything but the pinned
    data['workspaces:list'] = [NEW, LISBON, NOTES, PR, RUNS]
    await draw()
    expect(names().slice(0, 2)).toEqual(['This morning’s brief', 'A scoreboard for Friday'])
    expect(document.activeElement).toBe(card('A scoreboard for Friday'))
  })

  test('what is written on while a start is on its way keeps its composer and the keyboard, as the start is made and as its card comes', async () => {
    const { guardTyping } = await import('./keys')
    const stop = guardTyping()
    let make!: () => void
    made = new Promise((ok) => {
      make = ok
    })
    try {
      await draw()
      await send('A scoreboard for Friday')
      await write('And then the November detail')
      await key(box()!, 'l')
      await act(async () => make())
      // What it sent is gone, and the next letter goes where the one before it did
      expect(document.activeElement).toBe(box())
      expect(box()!.value).toBe('And then the November detail')
      data['workspaces:list'] = [NEW, LISBON, NOTES, PR, RUNS]
      await draw()
      expect(card('A scoreboard for Friday')).toBeDefined()
      expect(document.activeElement).toBe(box())
    } finally {
      made = undefined
      stop()
    }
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
