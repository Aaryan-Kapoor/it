// What a card says of its agent, that it needs the person, is at work or has finished, reaches the
// card the moment this tab is told of it: a question that comes, one that is answered somewhere
// else, and every other such change, on the owner's grid and on a paired screen's. It does where the
// grid is in view, where a page lay over it meanwhile, where the tab slept, and where the connection
// was gone and the change came while it was. No clock goes on here by itself, so whatever a card
// says, it says at once and not a moment later. The grids are the site's own, with the lists as the
// site puts them together; the service is a stand-in, which tells a query what is so now, and tells
// nothing while the connection is gone.
import { ALIVE, TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { Activity, act, createElement, type FunctionComponent, type ReactNode, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = new Date(2026, 11, 5, 18, 42).getTime()
const [SEC, MIN] = [1000, 60_000]

// ---------- the stand-in service ----------

/** What is so, by the function that tells it. */
let so: Record<string, unknown> = {}
/** What this tab was last told. */
let told: Record<string, unknown> = {}
let there = true
const hearers = new Set<() => void>()
const links = new Set<() => void>()
const tell = () => {
  if (!there) return
  told = so
  for (const hear of [...hearers]) hear()
}
vi.mock('convex/react', async () => {
  const { useSyncExternalStore } = await import('react')
  const hear = (fn: () => void) => {
    hearers.add(fn)
    return () => void hearers.delete(fn)
  }
  const client = {
    query: async () => null,
    mutation: async () => null,
    connectionState: () => ({ isWebSocketConnected: there, connectionRetries: there ? 0 : 9 }),
    subscribeToConnectionState: (fn: () => void) => {
      links.add(fn)
      return () => void links.delete(fn)
    },
  }
  return {
    useAction: () => async () => null,
    useConvex: () => client,
    useMutation: () => async () => null,
    // As the real one is: whoever asks is drawn again as the answer is another, and nobody else is
    useQuery: (fn: unknown, args: unknown) => useSyncExternalStore(hear, () => (args === 'skip' ? undefined : told[getFunctionName(fn as never)])),
  }
})
vi.mock('./session', () => ({ useSession: () => ({ user: 'ann', service: undefined }) }))
vi.mock('./mount', () => ({ Mount: () => null, Mounts: () => null }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ---------- what there is: a workspace with its page, and a page by itself ----------

const facts = {
  start: 'handed_off',
  startStopped: false,
  bound: true,
  via: null,
  run: null,
  turn: null as object | null,
  ended: null as object | null,
  stoppedAt: null as number | null,
  machine: { seenAt: NOW, off: false, revoked: false },
}
const TRIP = {
  key: 'wtripaaaaaaaaaaaaaaa',
  title: 'Trip',
  harness: 'codex',
  via: null,
  machine: { id: 'm1', name: 'studio' },
  folder: 'trips',
  folderPath: '~/trips',
  status: 'idle',
  failure: null,
  stopping: false,
  facts,
  said: null as object | null,
  doing: null as object | null,
  doings: [],
  waitsOn: null,
  call: null as object | null,
  pinned: false,
  mode: null,
  face: { slug: 'trip', title: 'Trip', version: 1 },
  showOn: null,
  createdAt: NOW - 90 * MIN,
  updatedAt: NOW - 30 * MIN,
  archivedAt: null,
}
const page = (slug: string, title: string, over: object = {}) => ({
  id: `id-${slug}`,
  slug,
  title,
  version: 1,
  updatedAt: NOW - 30 * MIN,
  agent: 'codex',
  machine: 'studio',
  session: { harness: 'codex', id: `s-${slug}` },
  pending: 0,
  pinned: false,
  call: null as object | null,
  work: { turn: null, machineSeenAt: NOW, stoppedAt: null },
  saidAt: null,
  workspace: null as string | null,
  face: false,
  ...over,
})
const FACE = page('trip', 'Trip', { workspace: TRIP.key, face: true })
const PLAN = page('plan', 'Plan')
const question = (id: string, sentence = 'Which week suits you?') => ({ id, sentence, at: NOW, framed: false })
type Workspace = typeof TRIP
type Page = typeof PLAN
/** Has the service hold these, for whoever asks. */
const hold = (trip: Partial<Workspace> = {}, plan: Partial<Page> = {}, atWork: object = {}, spoken: object = {}) => {
  so = {
    ...so,
    'workspaces:list': [{ ...TRIP, ...trip }],
    'artifacts:list': [FACE, { ...PLAN, ...plan }],
    'artifacts:atWork': atWork,
    'artifacts:spoken': spoken,
  }
}

// ---------- the site around the two grids ----------

const GRIDS = ['the owner’s grid', 'a paired screen’s grid'] as const
type Which = (typeof GRIDS)[number]
const Kept = Activity as FunctionComponent<{ mode: 'visible' | 'hidden'; children?: ReactNode }>
let root: Root
let host: HTMLElement
let grid: Which
let mode: 'visible' | 'hidden' = 'visible'
/** What the page that lies over the grid does as it closes. */
let closing: (() => void) | undefined
async function draw() {
  const { PagesGrid } = await import('./grid')
  const { Grid } = await import('./pages')
  const { usePageList } = await import('./lately')
  const { useKept } = await import('./quietly')
  const { api } = await import('./lib')
  const { usePutAway } = await import('./call')
  /** Each question’s own way to be put away, as the head that shows it has it. */
  const Asked = ({ id }: { id: string }) => {
    putAway[id] = usePutAway({ ...question(id) } as never, () => {}).putAway
    return null
  }
  const Owners = () => createElement(PagesGrid, { pages: usePageList(), query: '', onQuery: () => {} })
  const Screens = () =>
    createElement(Grid, { pages: usePageList(), workspaces: useKept(api.workspaces.list, {}) as never, owner: false, query: '', onQuery: () => {} })
  const Page = () => {
    useEffect(() => () => closing?.(), [])
    return null
  }
  // The same two for as long as a test goes on, so that the grid under a page is the one that was there
  site ??= { Grid: grid === GRIDS[0] ? Owners : Screens, Page, Asked }
  await act(async () =>
    root.render(
      createElement(
        'div',
        null,
        createElement(Kept, { mode }, createElement(site!.Grid)),
        mode === 'hidden' ? createElement(site!.Page) : null,
        ['c1', 'p1'].map((id) => createElement(site!.Asked, { key: id, id })),
      ),
    ),
  )
}
let site: { Grid: FunctionComponent; Page: FunctionComponent; Asked: FunctionComponent<{ id: string }> } | undefined
const putAway: Record<string, () => Promise<boolean>> = {}
/** What a card says of its agent: how it stands, the words and the red of its mark, the white dot of what is new, and the name a screen reader is told. */
function says(title: string) {
  const li = [...host.querySelectorAll<HTMLElement>('.page-card')].find((c) => c.querySelector('.card-title')?.textContent === title)!
  const mark = li.querySelector('.card-state')
  return {
    is: li.dataset.state,
    says: mark?.textContent ?? null,
    failed: mark?.hasAttribute('data-failed') ?? false,
    fresh: li.querySelector('.card-unseen') !== null,
    named: li
      .querySelector('.card-preview')!
      .getAttribute('aria-label')!
      .split(', ')
      .slice(1)
      // That it changed this minute is said too, and is not of how its agent stands
      .filter((word) => word !== 'live')
      .join(', '),
  }
}
const REST = { is: 'rest', says: null, failed: false, fresh: false, named: '' }
const asks = (sentence = 'Which week suits you?') => ({ is: 'needs', says: sentence, failed: false, fresh: false, named: `Needs you, ${sentence}` })
const works = (sentence: string | null = null) => ({
  is: 'working',
  says: sentence ?? 'Working',
  failed: false,
  fresh: false,
  named: sentence ? `Working, ${sentence}` : 'Working',
})
const stands = (mark: string, failed = false) => ({ is: 'rest', says: mark, failed, fresh: false, named: mark })
/** Something came of it that the person has not seen: on the owner's grid alone, as a screen keeps nothing of what was opened there. */
const finished = () => (grid === GRIDS[0] ? { ...REST, fresh: true, named: 'Finished' } : REST)

/** The connection goes, or is back, as the site hears of it. */
const line = async (is: boolean) => {
  const { connectionIs } = await import('./lib')
  there = is
  connectionIs(is)
  for (const hear of [...links]) hear()
}

// ---------- each change, and each way it comes ----------

const turn = { since: NOW - MIN, endedAt: null }
const WORKS = { facts: { ...facts, turn } }
const DOING = { ...WORKS, doing: { text: 'Checking train times', at: NOW } }
const AT_WORK = { 'id-plan': { since: NOW - MIN, machineSeenAt: NOW } }
/** One change of what the service holds: which card is looked at, from what, to what, and what the card says before it and after. */
const CHANGES: { what: string; card: 'Trip' | 'Plan'; from: () => void; to: () => void; before: () => object; after: () => object }[] = [
  { what: 'a workspace’s agent asks', card: 'Trip', from: () => hold(), to: () => hold({ call: question('c1') }), before: () => REST, after: () => asks() },
  { what: 'a page’s agent asks', card: 'Plan', from: () => hold(), to: () => hold({}, { call: question('c1') }), before: () => REST, after: () => asks() },
  {
    what: 'an agent at work asks',
    card: 'Trip',
    from: () => hold(DOING),
    to: () => hold({ ...DOING, call: question('c1') }),
    before: () => works('Checking train times'),
    after: () => asks(),
  },
  {
    what: 'an agent asks something else instead',
    card: 'Plan',
    from: () => hold({}, { call: question('c1') }),
    to: () => hold({}, { call: question('c2', 'And which hotel?') }),
    before: () => asks(),
    after: () => asks('And which hotel?'),
  },
  {
    what: 'a workspace’s question is answered somewhere else',
    card: 'Trip',
    from: () => hold({ call: question('c1') }),
    to: () => hold(),
    before: () => asks(),
    after: () => REST,
  },
  {
    what: 'a page’s question is answered somewhere else, and its agent goes on',
    card: 'Plan',
    from: () => hold({}, { call: question('c1') }),
    to: () => hold({}, {}, AT_WORK),
    before: () => asks(),
    after: () => works(),
  },
  { what: 'a workspace’s agent begins', card: 'Trip', from: () => hold(), to: () => hold(WORKS), before: () => REST, after: () => works() },
  { what: 'a page’s agent begins', card: 'Plan', from: () => hold(), to: () => hold({}, {}, AT_WORK), before: () => REST, after: () => works() },
  {
    what: 'an agent at work says what it does',
    card: 'Trip',
    from: () => hold(DOING),
    to: () => hold({ ...DOING, doing: { text: 'Comparing hotels', at: NOW } }),
    before: () => works('Checking train times'),
    after: () => works('Comparing hotels'),
  },
  {
    what: 'a workspace’s agent finishes',
    card: 'Trip',
    from: () => hold(DOING),
    to: () => hold({ facts: { ...facts, turn: { ...turn, endedAt: NOW } }, said: { text: 'Booked.', at: NOW } }),
    before: () => works('Checking train times'),
    after: finished,
  },
  {
    what: 'a page’s agent finishes',
    card: 'Plan',
    from: () => hold({}, {}, AT_WORK),
    to: () => hold({}, {}, {}, { 'id-plan': NOW }),
    before: () => works(),
    after: finished,
  },
  {
    what: 'an agent’s start fails',
    card: 'Trip',
    from: () => hold({ facts: { ...facts, start: 'leased', bound: false } }),
    to: () => hold({ facts: { ...facts, bound: false, ended: { at: NOW, outcome: 'failed', failure: 'unknown' } } }),
    before: () => works(),
    after: () => stands('Could not start', true),
  },
  {
    what: 'an agent that was cut off is stopped somewhere else',
    card: 'Trip',
    from: () => hold({ facts: { ...facts, turn: { ...turn, endedAt: NOW - 30 * SEC, cut: true } } }),
    to: () => hold({ facts: { ...facts, turn: { ...turn, endedAt: NOW - 30 * SEC, cut: true }, stoppedAt: NOW } }),
    before: () => stands('Cut off'),
    after: () => stands('Stopped'),
  },
  {
    what: 'an agent is stopped somewhere else',
    card: 'Trip',
    from: () => hold(WORKS),
    to: () => hold({ facts: { ...facts, turn, stoppedAt: NOW } }),
    before: () => works(),
    after: () => stands('Stopped'),
  },
]
/** How it comes to this tab. Each is given what has the service hold something else. */
const WAYS: Record<string, (change: () => void) => Promise<void>> = {
  'with the grid in view': async (change) => {
    await act(async () => {
      change()
      tell()
    })
  },
  'while a page lay over the grid': async (change) => {
    mode = 'hidden'
    await draw()
    await act(async () => {
      change()
      tell()
    })
    mode = 'visible'
    await draw()
  },
  'after the tab slept for two hours': async (change) => {
    const { stillAwake, learnClock } = await import('./lib')
    change()
    vi.setSystemTime(Date.now() + 120 * MIN)
    // Heard from at the end of it, as whatever goes on is
    so = later(so, 120 * MIN)
    await act(async () => stillAwake())
    await act(async () => {
      learnClock(Date.now())
      tell()
    })
  },
  'where the connection was gone, and it came before that was back': async (change) => {
    await act(async () => line(false))
    change()
    tell()
    vi.setSystemTime(Date.now() + 10 * MIN)
    so = later(so, 10 * MIN)
    await act(async () => {
      await line(true)
      tell()
    })
  },
  'after the connection was gone and is back': async (change) => {
    await act(async () => line(false))
    vi.setSystemTime(Date.now() + 10 * MIN)
    await act(async () => line(true))
    change()
    so = later(so, 10 * MIN)
    await act(async () => tell())
  },
}
/** The same, with the machine heard from so much later. */
function later(held: Record<string, unknown>, ms: number): Record<string, unknown> {
  const spaces = (held['workspaces:list'] as Workspace[]).map((w) => ({ ...w, facts: { ...w.facts, machine: { ...w.facts.machine, seenAt: NOW + ms } } }))
  const atWork = Object.fromEntries(
    Object.entries(held['artifacts:atWork'] as Record<string, object>).map(([id, its]) => [id, { ...its, machineSeenAt: NOW + ms }]),
  )
  return { ...held, 'workspaces:list': spaces, 'artifacts:atWork': atWork }
}

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
  localStorage.clear()
  localStorage.setItem('it.person', 'ann')
  // Everything up to a quarter of an hour ago was seen here
  localStorage.setItem('it.grid.seen', JSON.stringify({ since: NOW - 15 * MIN, at: {} }))
  history.replaceState(null, '', '/')
  const { learnTakes, learnClock, connectionIs, stillAwake } = await import('./lib')
  learnTakes([TAKES.workspaces, TAKES.pins, TAKES.screens, TAKES.showOn, TAKES.archived, TAKES.attention, TAKES.lately, TAKES.heard])
  learnClock(NOW)
  connectionIs(true)
  stillAwake()
  so = {
    'machines:list': [],
    'machines:heard': {},
    'displays:screens': [],
    'workspaces:archived': { count: 0, workspaces: [], next: null },
    'deletions:list': [],
    'attention:open': [],
  }
  there = true
  mode = 'visible'
  site = undefined
  closing = undefined
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe.each(GRIDS)('on %s', (which) => {
  beforeEach(() => {
    grid = which
  })
  describe.each(Object.keys(WAYS))('%s', (way) => {
    test.each(CHANGES)('the card says so at once: $what', async ({ card, from, to, before, after }) => {
      from()
      tell()
      await draw()
      expect(says(card)).toEqual(before())
      await WAYS[way]!(to)
      expect(says(card)).toEqual(after())
    })
  })

  test('a line that an agent with no page yet says is on its card at once, in place of the oldest there', async () => {
    const lines = (...texts: string[]) => ({ ...WORKS, face: null as never, doings: texts.map((text, i) => ({ text, at: NOW - 60 * SEC + i })) as never })
    const words = () => [...host.querySelectorAll('.card-words > span')].map((w) => w.textContent)
    hold(lines('One', 'Two', 'Three', 'Four'))
    tell()
    await draw()
    expect(words()).toEqual(['One', 'Two', 'Three', 'Four'])
    await act(async () => {
      hold(lines('One', 'Two', 'Three', 'Four', 'Five'))
      tell()
    })
    expect(words()).toEqual(['Two', 'Three', 'Four', 'Five'])
  })

  test('a question that is put away here leaves the card at once, and the next one, in the very same words, is on it at once', async () => {
    hold({ call: question('c1') }, { call: question('p1') })
    tell()
    await draw()
    await act(async () => {
      void putAway.c1!()
      void putAway.p1!()
    })
    expect([says('Trip'), says('Plan')]).toEqual([REST, REST])
    await act(async () => {
      hold({ call: question('c2') }, { call: question('p2') })
      tell()
    })
    expect([says('Trip'), says('Plan')]).toEqual([asks(), asks()])
  })

  test('one that is put away as its page closes is gone from the card the moment the grid is back', async () => {
    hold({}, { call: question('p1') })
    tell()
    mode = 'visible'
    await draw()
    mode = 'hidden'
    await draw()
    closing = () => void putAway.p1!()
    mode = 'visible'
    await draw()
    expect(says('Plan')).toEqual(REST)
  })

  test('an agent whose machine falls quiet is said to be not answering within a few seconds of when that is taken to be so, and at work again as it is heard from', async () => {
    hold(DOING, {}, AT_WORK)
    tell()
    await draw()
    await act(async () => void (await vi.advanceTimersByTimeAsync(ALIVE.onlineMs - SEC)))
    expect([says('Trip').is, says('Plan').is]).toEqual(['working', 'working'])
    await act(async () => void (await vi.advanceTimersByTimeAsync(6 * SEC)))
    expect([says('Trip'), says('Plan')]).toEqual([stands('Not answering'), stands('Not answering')])
    so = later(so, ALIVE.onlineMs + 6 * SEC)
    await act(async () => tell())
    expect([says('Trip'), says('Plan')]).toEqual([works('Checking train times'), works()])
  })
})

describe('what is new on the owner’s grid', () => {
  beforeEach(() => {
    grid = GRIDS[0]
    hold({ said: { text: 'Booked.', at: NOW } }, {}, {}, { 'id-plan': NOW })
    tell()
  })

  test('is no more the moment it was seen in another tab of the browser', async () => {
    await draw()
    expect([says('Trip'), says('Plan')]).toEqual([finished(), finished()])
    localStorage.setItem('it.grid.seen', JSON.stringify({ since: NOW - 15 * MIN, at: { [`w:${TRIP.key}`]: NOW, 'p:plan': NOW } }))
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: 'it.grid.seen' })))
    expect([says('Trip'), says('Plan')]).toEqual([REST, REST])
  })

  test('is no more the moment the grid is back from the page it came on, which is noted as seen only as it closes', async () => {
    const { noteSeen } = await import('./grid-data')
    await draw()
    mode = 'hidden'
    await draw()
    closing = () => void noteSeen('p:plan', NOW + SEC, 'ann')
    mode = 'visible'
    await draw()
    expect([says('Trip'), says('Plan')]).toEqual([finished(), REST])
  })
})
