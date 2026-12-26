// What the grid of pages works out from what the backend gives: one card for each workspace and
// each page that is no workspace's face, how each card stands and what it says of that, what came
// of a card since the person last opened it, the filters, the order and how it is held, and where
// the arrows lead among the cards.
import { ALIVE, type WorkspaceFacts } from '@it/protocol'
import { describe, expect, test } from 'vitest'
import {
  agentsAtWork,
  arranged,
  asLeft,
  type Box,
  cardOfPage,
  cardOfWorkspace,
  cardsOf,
  findable,
  found,
  type GridCard,
  inFilter,
  liveFirstKept,
  newsOf,
  noteSeen,
  type PageCardRow,
  pageCard,
  type SeenKept,
  sameCards,
  screenCards,
  seenAt,
  seenKept,
  sorted,
  stepAmong,
  stepFrom,
  turnsAt,
  type WorkspaceCardRow,
  workspaceCard,
} from './grid-data'
import type { ScreenRow } from './start-data'

const NO_SCREENS: ScreenRow[] = []
const NOW = new Date(2026, 11, 5, 18, 42).getTime()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const facts = (over: Partial<WorkspaceFacts> = {}): WorkspaceFacts => ({
  start: 'handed_off',
  startStopped: false,
  bound: true,
  via: null,
  run: null,
  turn: null,
  ended: null,
  stoppedAt: null,
  machine: { seenAt: NOW - 5_000, off: false, revoked: false },
  ...over,
})
const ws = (key: string, over: Partial<WorkspaceCardRow> = {}): WorkspaceCardRow => ({
  key,
  title: `Workspace ${key}`,
  harness: 'claude-code',
  via: null,
  machine: { id: 'm1', name: 'studio' },
  folder: 'it',
  status: 'idle',
  failure: null,
  stopping: false,
  facts: facts(),
  said: null,
  doing: null,
  doings: [],
  face: null,
  call: null,
  pinned: false,
  createdAt: NOW - 60 * MIN,
  updatedAt: NOW - 30 * MIN,
  archivedAt: null,
  ...over,
})
const page = (slug: string, over: Partial<PageCardRow> = {}): PageCardRow => ({
  id: `id-${slug}`,
  slug,
  title: `Page ${slug}`,
  version: 1,
  updatedAt: NOW - 20 * MIN,
  agent: 'codex',
  machine: 'laptop',
  pending: 0,
  pinned: false,
  session: { harness: 'codex', id: `s-${slug}` },
  call: null,
  work: { turn: null, machineSeenAt: NOW - 5_000, stoppedAt: null },
  saidAt: null,
  ...over,
})
const screen = (over: Partial<ScreenRow>): ScreenRow => ({
  id: 'd1',
  name: 'TV',
  here: false,
  kind: 'tv',
  viewport: null,
  paired: true,
  lastSeenAt: NOW,
  awakeUntil: NOW + MIN,
  shows: null,
  lockedTo: null,
  ...over,
})
/** Everything from before an hour ago counts as seen, and nothing was opened since. */
const SEEN: SeenKept = { since: NOW - HOUR, at: {} }
const working = facts({ turn: { since: NOW - 3 * MIN, endedAt: null } })
const call = { id: 'c1', sentence: 'Two openings are on the page. Choose one.', at: NOW - 4 * MIN, framed: true }
const cards = (pages: PageCardRow[], workspaces: WorkspaceCardRow[], seen = SEEN, screens: ScreenRow[] = []) => cardsOf(pages, workspaces, screens, NOW, seen)
const byKey = (all: GridCard[]) => Object.fromEntries(all.map((c) => [c.key, c]))

describe('the cards', () => {
  test('there is one card for every workspace and for every page that is not a workspace’s face', () => {
    const all = cards(
      [page('plan'), page('other', { pending: 3 }), page('draft', { version: null }), page('putting-up', { version: null, workspace: 'wb' })],
      [ws('wa', { face: { slug: 'plan', title: 'Page plan', version: 1 } }), ws('wb'), ws('wold', { archivedAt: NOW - DAY })],
    )
    // The workspace whose face is `plan` is that page's one card. A page with nothing published is a
    // card of its own, drawn as its stand-in, but where it is a workspace's, whose card stands for it;
    // an archived workspace is no card
    expect(all.map((c) => c.key).sort()).toEqual(['p:draft', 'p:other', 'w:wa', 'w:wb'])
    const c = byKey(all)
    expect(c['w:wa']).toMatchObject({
      href: '/w/wa',
      id: 'wa',
      app: 'Claude Code',
      agent: 'claude-code',
      picture: { id: 'id-plan', title: 'Page plan', version: 1 },
      words: [],
    })
    expect(c['p:other']).toMatchObject({
      href: '/p/other',
      id: 'other',
      app: 'Codex',
      agent: 'codex',
      picture: { id: 'id-other', version: 1 },
      pending: 3,
      harness: 'codex',
      machine: 'laptop',
    })
    expect(c['p:draft']).toMatchObject({ picture: { id: 'id-draft', version: null } })
    expect([workspaceCard('wa'), pageCard('other')]).toEqual(['w:wa', 'p:other'])
  })

  test('the first page of an agent at work is no second card in the moment before it is opened, and is a card where it is not', () => {
    const started = ws('wa', { facts: working })
    const first = (over: Partial<PageCardRow> = {}) => page('plan', { workspace: 'wa', updatedAt: NOW - 1000, ...over })
    const keys = (p: PageCardRow, w: WorkspaceCardRow = started) => cards([p], [w]).map((c) => c.key)
    expect(keys(first())).toEqual(['w:wa'])
    expect(keys(first({ face: true }), { ...started, face: { slug: 'plan', title: 'Page plan', version: 1 } })).toEqual(['w:wa'])
    // Left unopened, made anew, or put up by an agent that has ended since, it can be reached from its own card
    expect(keys(first({ updatedAt: NOW - 11_000 }))).toEqual(['w:wa', 'p:plan'])
    expect(keys(first({ version: 2 }))).toEqual(['w:wa', 'p:plan'])
    expect(keys(first(), ws('wa'))).toEqual(['w:wa', 'p:plan'])
  })

  test('a workspace with no page yet shows its agent’s latest words, the newest last', () => {
    const [c] = cards(
      [],
      [
        ws('wa', {
          facts: working,
          doings: [
            { text: 'Reading the 38 changes', at: NOW - 3 * MIN },
            { text: 'Writing “What is new”', at: NOW - MIN },
          ],
          said: { text: 'Grouping them: what is new, what is fixed.', at: NOW - 2 * MIN },
        }),
      ],
    )
    expect(c?.words).toEqual(['Reading the 38 changes', 'Grouping them: what is new, what is fixed.', 'Writing “What is new”'])
    expect(c?.picture).toBeNull()
  })

  test('a card that needs the person says its call in the agent’s own sentence, for a workspace and for a page', () => {
    const c = byKey(
      cards([page('outage', { call }), page('face')], [ws('wa', { call, face: { slug: 'face', title: 'Face', version: 2 } }), ws('wb', { call })]),
    )
    for (const key of ['p:outage', 'w:wa', 'w:wb']) expect(c[key]).toMatchObject({ state: 'needs', sentence: call.sentence, mark: null, unseen: false })
  })

  test('a card whose agent is at work says what it is doing where it has a page, and only Working where it has none or is a page of its own', () => {
    const c = byKey(
      cards(
        [page('runs'), page('alone', { work: { turn: { since: NOW - MIN, endedAt: null }, machineSeenAt: NOW - 5_000, stoppedAt: null } })],
        [
          ws('wa', { facts: working, face: { slug: 'runs', title: 'Runs', version: 1 }, doing: { text: 'finding what got slower', at: NOW - 10_000 } }),
          ws('wb', { facts: working, doing: { text: 'Reading what you asked', at: NOW - 10_000 } }),
          ws('wc', { facts: working, face: null }),
        ],
      ),
    )
    expect(c['w:wa']).toMatchObject({ state: 'working', sentence: 'finding what got slower', mark: null })
    // Before it has a page its words are the picture, and the corner says that it is at work
    expect(c['w:wb']).toMatchObject({ state: 'working', sentence: null, mark: 'Working' })
    expect(c['w:wc']).toMatchObject({ state: 'working', sentence: null, mark: 'Working' })
    expect(c['p:alone']).toMatchObject({ state: 'working', sentence: null, mark: 'Working' })
  })

  test('a page’s agent is at work only while its machine is there to say so, and not past a stop', () => {
    const turn = { since: NOW - MIN, endedAt: null }
    const state = (work: PageCardRow['work']) => cards([page('p', { work })], [])[0]?.state
    expect(state({ turn, machineSeenAt: NOW - 5_000, stoppedAt: null })).toBe('working')
    expect(state({ turn, machineSeenAt: NOW - ALIVE.onlineMs - 1000, stoppedAt: null })).toBe('rest')
    expect(state({ turn, machineSeenAt: NOW - 5_000, stoppedAt: NOW })).toBe('rest')
    expect(state({ turn: { since: NOW - MIN, endedAt: NOW - 1000 }, machineSeenAt: NOW - 5_000, stoppedAt: null })).toBe('rest')
    // A backend that says nothing of a page's work says nothing of it here
    expect(state(undefined)).toBe('rest')
  })

  test('a page whose machine went quiet with its agent at work says so as a workspace does, and has not finished', () => {
    const turn = { since: NOW - MIN, endedAt: null }
    const of = (over: Partial<PageCardRow>) => cards([page('p', { updatedAt: NOW - 5 * MIN, ...over })], [])[0]!
    const quiet = of({ work: { turn, machineSeenAt: NOW - ALIVE.onlineMs - 1000, stoppedAt: null } })
    expect(quiet).toMatchObject({ state: 'rest', mark: 'Not answering', unseen: false })
    expect(inFilter(quiet, 'finished')).toBe(false)
    // Stopped since, or ended before, there is nothing it is not known of
    expect(of({ work: { turn, machineSeenAt: null, stoppedAt: NOW } })).toMatchObject({ mark: null, unseen: true })
    expect(of({ work: { turn: { ...turn, endedAt: NOW }, machineSeenAt: null, stoppedAt: null } })).toMatchObject({ mark: null, unseen: true })
    // And a call is said first
    expect(of({ call, work: { turn, machineSeenAt: null, stoppedAt: null } })).toMatchObject({ state: 'needs', mark: null })
  })

  test('a start that failed and a workspace that was stopped say so in the corner, and neither needs the person', () => {
    const c = byKey(
      cards(
        [],
        [
          ws('wfail', { status: 'failed', facts: facts({ bound: false, ended: { at: NOW - 5 * MIN, outcome: 'failed', failure: 'exited' } }) }),
          ws('wstop', { facts: facts({ stoppedAt: NOW - MIN }) }),
        ],
      ),
    )
    expect(c['w:wfail']).toMatchObject({ state: 'rest', mark: 'Could not start', failed: true })
    expect(c['w:wstop']).toMatchObject({ state: 'rest', mark: 'Stopped', failed: false })
  })

  test('each failure is said in its own words in the corner, as the workspace says it', () => {
    const heard = { asked: NOW - 30 * MIN, claimed: null, began: NOW - 29 * MIN, bound: null, heard: NOW - 20 * MIN, ended: null }
    const c = byKey(
      cards(
        [],
        [
          ws('werr', { milestones: heard, facts: facts({ ended: { at: NOW - 5 * MIN, outcome: 'failed', failure: 'exited' } }) }),
          ws('wgone', { facts: facts({ machine: { seenAt: null, off: false, revoked: true } }) }),
          ws('wwoke', { facts: facts({ turn: { since: NOW - HOUR, endedAt: NOW - HOUR }, woke: { at: NOW - MIN, why: 'Codex exited with 1' } }) }),
        ],
      ),
    )
    expect([c['w:werr']?.mark, c['w:wgone']?.mark, c['w:wwoke']?.mark]).toEqual(['Stopped with an error', 'Machine removed', 'Could not reopen'])
    expect(Object.values(c).map((x) => x.failed)).toEqual([true, true, true])
  })

  test('a call its agent made needs the person though its run failed since: it can still be answered', () => {
    const call = { id: 'q', sentence: 'Which week suits you?', at: NOW - MIN, framed: true }
    const [c] = cards([], [ws('wq', { call, facts: facts({ ended: { at: NOW - 5_000, outcome: 'failed', failure: 'exited' } }) })])
    expect(c).toMatchObject({ state: 'needs', sentence: 'Which week suits you?' })
    expect(inFilter(c!, 'needs')).toBe(true)
  })

  test('one whose call the person answered or put away here asks them no more, and says that it waits where It cannot be reached', () => {
    const call = { id: 'c1', sentence: 'Which week suits you?', at: NOW, framed: true }
    const asking = [cardOfWorkspace(ws('a', { call }), null, [], NOW, SEEN), cardOfPage(page('b', { call: { ...call, id: 'c2' } }), [], NOW, SEEN)]
    const looks = (cards: GridCard[]) => cards.map((c) => [c.state, c.sentence, c.mark])
    const asks = ['needs', 'Which week suits you?', null]
    expect(looks(asLeft(asking, new Set(), true))).toEqual([asks, asks])
    expect(looks(asLeft(asking, new Set(['c1']), true))).toEqual([['rest', null, null], asks])
    expect(looks(asLeft(asking, new Set(['c2']), false))).toEqual([asks, ['rest', null, 'Waiting for It']])
  })

  test('one whose machine is not answering is neither at work nor finished, and one cut off when It stopped says so', () => {
    const quiet = facts({ machine: { seenAt: NOW - ALIVE.onlineMs - 5_000, off: false, revoked: false }, turn: { since: NOW - HOUR, endedAt: null } })
    const ended = {
      asked: NOW - HOUR,
      claimed: null,
      began: null,
      bound: null,
      heard: null,
      ended: { at: NOW - MIN, outcome: 'ok', failure: null, code: null },
    }
    const c = byKey(
      cards(
        [],
        [
          ws('wquiet', { facts: quiet, milestones: ended, said: { text: 'Reading', at: NOW - MIN } }),
          ws('wcut', { facts: facts({ turn: { since: NOW - HOUR, endedAt: NOW - MIN, cut: true } }) }),
        ],
      ),
    )
    expect(c['w:wquiet']).toMatchObject({ state: 'rest', mark: 'Not answering', unseen: false })
    expect(c['w:wcut']).toMatchObject({ state: 'rest', mark: 'Cut off' })
  })

  test('a start that waits for the starts its machine runs at once is not at work yet', () => {
    const [c] = cards([], [ws('wq', { facts: facts({ start: 'pending', bound: false, ahead: 3 }) })])
    expect(c).toMatchObject({ state: 'rest', mark: 'Waiting to start' })
    expect(cards([], [ws('wq', { facts: facts({ start: 'pending', bound: false, ahead: 1 }) })])[0]).toMatchObject({ state: 'working', mark: 'Working' })
  })

  test('nor is one that waits for a machine that is off, or one that is being stopped, whatever its agent said last', () => {
    const c = byKey(
      cards(
        [page('face')],
        [
          ws('woff', { facts: facts({ start: 'pending', bound: false, machine: { seenAt: NOW - HOUR, off: false, revoked: false } }) }),
          ws('wstopping', {
            facts: { ...working, run: { since: NOW - 3 * MIN, stopping: true } },
            face: { slug: 'face', title: 'Face', version: 1 },
            doing: { text: 'Comparing', at: NOW - 1000 },
          }),
          // As Stop in the workspace leaves it, which notes at once that it was stopped, before its machine has ended the run
          ws('wasked', { facts: { ...working, stoppedAt: NOW, run: { since: NOW - 3 * MIN, stopping: true } } }),
          ws('wstopped', { facts: { ...working, stoppedAt: NOW, run: null } }),
        ],
      ),
    )
    expect(c['w:wasked']).toMatchObject({ state: 'rest', mark: 'Stopping' })
    expect(c['w:wstopped']).toMatchObject({ state: 'rest', mark: 'Stopped' })
    expect(c['w:woff']).toMatchObject({ state: 'rest', mark: 'Waiting to start' })
    expect(c['w:wstopping']).toMatchObject({ state: 'rest', sentence: null, mark: 'Stopping' })
    expect(Object.values(c).filter((x) => inFilter(x, 'working'))).toEqual([])
  })

  test('on a screen a page’s card says how its agent stands as the owner’s says it, and leaves no mark of what was opened', () => {
    const pages = [
      page('trains', { workspace: 'wtrains', face: true, saidAt: NOW - 500 }),
      page('hotel', { workspace: 'whotel', face: true }),
      page('outage', { call, updatedAt: NOW - MIN }),
      page('alone', { updatedAt: NOW - MIN }),
    ]
    const listed = [
      ws('wtrains', {
        facts: working,
        doing: { text: 'Checking train times', at: NOW - 1000 },
        pinned: true,
        updatedAt: NOW - 1000,
        title: 'Trains',
        face: { slug: 'trains', title: 'Page trains', version: 1 },
      }),
      ws('whotel', {
        face: { slug: 'hotel', title: 'Page hotel', version: 1 },
        status: 'failed',
        facts: facts({ ended: { at: NOW - 5 * MIN, outcome: 'failed', failure: 'exited' } }),
      }),
    ]
    const drawn = screenCards(pages, listed, NOW)
    expect(drawn.map((c) => [c.href, c.state, c.sentence ?? c.mark, c.unseen])).toEqual([
      ['/w/wtrains', 'working', 'Checking train times', false],
      ['/w/whotel', 'rest', 'Could not start', false],
      ['/p/outage', 'needs', call.sentence, false],
      ['/p/alone', 'rest', null, false],
    ])
    // It is the owner's own card, and opens the workspace as the owner's does
    const { unseen: _, ...its } = cards(pages, listed).find((c) => c.key === 'w:wtrains')!
    expect(drawn[0]).toMatchObject({ ...its, title: 'Trains', pinned: true, at: NOW - 500 })
    // A backend from before workspaces lists none, and its pages are cards all the same
    expect(screenCards(pages, undefined, NOW).map((c) => c.href)).toEqual(['/p/trains', '/p/hotel', '/p/outage', '/p/alone'])
  })

  test('on a screen a workspace with no page yet has a card too, which says how its agent stands and opens the workspace, and which stays the same card once it has its page', () => {
    const listed = [
      ws('wnone', { title: 'The capital', said: { text: 'It is Lisbon.', at: NOW - MIN } }),
      ws('wfails', { status: 'failed', facts: facts({ ended: { at: NOW - 5 * MIN, outcome: 'failed', failure: 'exited' } }) }),
      ws('wmaking', { facts: working }),
      ws('wold', { archivedAt: NOW - DAY }),
    ]
    // The page its agent has put up and is about to open is no second card beside it
    const coming = page('making', { workspace: 'wmaking', updatedAt: NOW - 1000 })
    const drawn = screenCards([coming, page('mine')], listed, NOW)
    expect(drawn.map((c) => [c.key, c.href, c.mark, c.unseen])).toEqual([
      ['w:wnone', '/w/wnone', null, false],
      ['w:wfails', '/w/wfails', 'Could not start', false],
      ['w:wmaking', '/w/wmaking', 'Working', false],
      ['p:mine', '/p/mine', null, false],
    ])
    expect(drawn[0]!.words).toEqual(['It is Lisbon.'])
    // Opened, the page stands for the workspace, in the card that was there
    const opened = [listed[0]!, listed[1]!, { ...listed[2]!, face: { slug: 'making', title: 'Page making', version: 1 } }]
    const later = screenCards([{ ...coming, face: true }, page('mine')], opened, NOW)
    expect(later.map((c) => [c.key, c.href])).toEqual([
      ['w:wnone', '/w/wnone'],
      ['w:wfails', '/w/wfails'],
      ['w:wmaking', '/w/wmaking'],
      ['p:mine', '/p/mine'],
    ])
  })

  test('the page an archived workspace shows is put away with it, and is no card or finding of its own', () => {
    // The backend lists no archived workspace, and says of its page that it is that workspace's face
    const pages = [page('plan', { workspace: 'wold', face: true }), page('notes', { workspace: 'wold' }), page('mine', { workspace: 'wa', face: true })]
    const listed = [ws('wa', { face: { slug: 'mine', title: 'Page mine', version: 1 } })]
    expect(cards(pages, listed).map((c) => c.key)).toEqual(['w:wa', 'p:notes'])
    expect(findable(pages, listed).map((x) => x.href)).toEqual(['/w/wa', '/p/notes'])
    // Without the workspaces, as a backend from before them has it, the pages are what there is
    expect(findable(pages, undefined).map((x) => x.href)).toEqual(['/p/plan', '/p/notes', '/p/mine'])
    // And a screen's cards leave it out as well
    expect(screenCards(pages, listed, NOW).map((c) => c.href)).toEqual(['/w/wa', '/p/notes'])
  })

  test('a page and its workspace have one moment, by which their card, the finder and the bar go: when either changed or its agent said something', () => {
    const at = (p: Partial<PageCardRow>, w: Partial<WorkspaceCardRow>) => {
      const pages = [page('plan', { workspace: 'wa', face: true, ...p })]
      const listed = [ws('wa', { face: { slug: 'plan', title: 'Page plan', version: 1 }, ...w })]
      // The bar has the page as it is open, which holds its agent's words and not only when they came
      const { saidAt, ...open } = pages[0]!
      const bar = newsOf({ ...open, said: saidAt ? { at: saidAt } : null }, listed[0])
      return [cards(pages, listed)[0]!.at, findable(pages, listed)[0]!.updatedAt, bar]
    }
    const old = NOW - HOUR
    for (const [p, w] of [
      [{ updatedAt: NOW }, { updatedAt: old }],
      [{ updatedAt: old, saidAt: NOW }, { updatedAt: old }],
      [{ updatedAt: old }, { updatedAt: NOW }],
    ])
      expect(at(p!, w!)).toEqual([NOW, NOW, NOW])
  })

  test('a page its workspace has moved on from says which workspace it is from, and the one agent of both is counted once', () => {
    const face = { slug: 'second', title: 'Page second', version: 1 }
    const turn = { turn: { since: NOW - MIN, endedAt: null }, machineSeenAt: NOW, stoppedAt: null }
    const pages = [
      page('first', { workspace: 'wa', work: turn }),
      page('second', { workspace: 'wa', face: true, work: turn }),
      // An agent of its own app with two pages, and one with one
      page('one', { session: { harness: 'codex', id: 's1' }, work: turn }),
      page('two', { session: { harness: 'codex', id: 's1' }, work: turn }),
      page('alone', { session: { harness: 'claude-code', id: 's1' }, work: turn }),
    ]
    const drawn = cards(pages, [ws('wa', { title: 'A week in Lisbon', facts: working, face })])
    expect(drawn.map((c) => [c.key, c.from])).toEqual([
      ['w:wa', null],
      ['p:first', 'A week in Lisbon'],
      ['p:one', null],
      ['p:two', null],
      ['p:alone', null],
    ])
    expect(drawn.filter((c) => c.state === 'working')).toHaveLength(5)
    expect(agentsAtWork(drawn)).toBe(3)
    // While that agent calls for the person it is not counted as at work by the page before either
    expect(agentsAtWork(cards(pages, [ws('wa', { call, facts: working, face })]))).toBe(2)
  })

  test('the line under a card names the other screen that shows it, or that it is to be shown on', () => {
    const tv = screen({ id: 'd-tv', name: 'TV' })
    const here = screen({ id: 'd-here', name: 'Desk', here: true, shows: { slug: 'plan', title: 'Plan', workspace: null } })
    const c = byKey(
      cardsOf(
        [page('plan'), page('wall')],
        [ws('wa', { showOn: 'd-tv' }), ws('wb', { showOn: 'd-here' })],
        [here, { ...tv, shows: { slug: 'wall', title: 'Wall', workspace: null } }],
        NOW,
        SEEN,
      ),
    )
    expect(c['w:wa']?.screen).toBe('TV')
    expect(c['p:wall']?.screen).toBe('TV')
    // This screen is no other screen
    expect(c['p:plan']?.screen).toBeNull()
    expect(c['w:wb']?.screen).toBeNull()
  })
})

describe('what came of a card since it was last opened', () => {
  test('a card is marked when it finished, said something or changed its page after the person last had it open', () => {
    const fresh = byKey(
      cards(
        [page('new', { updatedAt: NOW - 5 * MIN }), page('old', { updatedAt: NOW - 2 * HOUR }), page('said', { updatedAt: NOW - 2 * HOUR, saidAt: NOW - MIN })],
        [
          ws('wdone', {
            milestones: {
              asked: NOW - 30 * MIN,
              claimed: null,
              began: null,
              bound: null,
              heard: null,
              ended: { at: NOW - 6 * MIN, outcome: 'ok', failure: null, code: 0 },
            },
          }),
          ws('wsaid', { said: { text: 'The plan is on the page.', at: NOW - 2 * MIN } }),
          ws('wquiet'),
        ],
      ),
    )
    expect(Object.fromEntries(Object.entries(fresh).map(([k, c]) => [k, c.unseen]))).toEqual({
      'p:new': true,
      'p:old': false,
      'p:said': true,
      'w:wdone': true,
      'w:wsaid': true,
      'w:wquiet': false,
    })
    // Opened since, nothing is new about them
    const opened: SeenKept = { since: NOW - HOUR, at: { 'p:new': NOW - MIN, 'w:wsaid': NOW - MIN } }
    const after = byKey(
      cards([page('new', { updatedAt: NOW - 5 * MIN })], [ws('wsaid', { said: { text: 'The plan is on the page.', at: NOW - 2 * MIN } })], opened),
    )
    expect([after['p:new']?.unseen, after['w:wsaid']?.unseen]).toEqual([false, false])
  })

  test('one that failed, was stopped or was cut off did not finish, and is not among those that did', () => {
    const said = { text: 'On it.', at: NOW - 2 * MIN }
    const all = cards(
      [],
      [
        ws('wfail', { status: 'failed', said, facts: facts({ bound: false, ended: { at: NOW - MIN, outcome: 'failed', failure: 'exited' } }) }),
        ws('wstop', { said, facts: facts({ stoppedAt: NOW - MIN }) }),
        ws('wcut', { said, facts: facts({ turn: { since: NOW - HOUR, endedAt: NOW - MIN, cut: true } }) }),
        ws('wdone', { said }),
      ],
    )
    expect(all.filter((c) => c.unseen).map((c) => c.key)).toEqual(['w:wdone'])
    expect(all.filter((c) => inFilter(c, 'finished')).map((c) => c.key)).toEqual(['w:wdone'])
  })

  test('what an agent says is news of a page’s card as of a workspace’s: both are as new as the words', () => {
    const at = NOW - 10_000
    const pages = [page('alone', { saidAt: at }), page('face', { saidAt: at })]
    const list = [ws('wa', { said: { text: 'Done', at }, updatedAt: at }), ws('wb', { face: { slug: 'face', title: 'Face', version: 1 } })]
    expect(cards(pages, list).map((c) => [c.key, c.at])).toEqual([
      ['w:wa', at],
      ['w:wb', at],
      ['p:alone', at],
    ])
    expect(findable(pages, list).map((x) => x.updatedAt)).toEqual([at, at, at])
  })

  test('a card at work or one that needs the person carries its own chip, and no dot', () => {
    const c = byKey(cards([page('p', { updatedAt: NOW - MIN, call })], [ws('wa', { facts: working, said: { text: 'On it.', at: NOW - MIN } })]))
    expect([c['p:p']?.unseen, c['w:wa']?.unseen]).toEqual([false, false])
  })

  test('a browser begins to keep what was opened when the grid is first drawn in it, so that nothing from before is marked', () => {
    localStorage.setItem('it.person', 'ann')
    const held = new Map<string, string>()
    const store = { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v) }
    const first = seenKept(NOW, 'ann', store)
    expect(first).toEqual({ since: NOW, at: {} })
    // Kept: asked again later, it is still since then
    expect(seenKept(NOW + HOUR, 'ann', store).since).toBe(NOW)
    expect(seenAt(first, 'p:x')).toBe(NOW)
    const noted = noteSeen('p:x', NOW + MIN, 'ann', store)
    expect(seenAt(noted, 'p:x')).toBe(NOW + MIN)
    expect(seenAt(seenKept(NOW + HOUR, 'ann', store), 'p:x')).toBe(NOW + MIN)
    // An earlier moment noted later moves nothing back
    expect(seenAt(noteSeen('p:x', NOW, 'ann', store), 'p:x')).toBe(NOW + MIN)
    // A browser that keeps nothing marks nothing, and does not fail
    expect(seenKept(NOW, 'ann', null)).toEqual({ since: NOW, at: {} })
    expect(() => noteSeen('p:y', NOW, 'ann', null)).not.toThrow()
  })
})

describe('the filters and the search', () => {
  const all = cards(
    [page('needs', { call }), page('pinned', { pinned: true, updatedAt: NOW - 2 * HOUR }), page('fresh', { updatedAt: NOW - MIN })],
    [ws('wwork', { facts: working, title: 'Release notes' }), ws('wrest', { machine: { id: 'm2', name: 'tower' }, via: 't3' })],
  )
  const keys = (f: Parameters<typeof inFilter>[1]) =>
    all
      .filter((c) => inFilter(c, f))
      .map((c) => c.key)
      .sort()

  test('each filter holds the cards in its state, and Finished the cards something came of', () => {
    expect(keys('all')).toHaveLength(5)
    expect(keys('working')).toEqual(['w:wwork'])
    expect(keys('needs')).toEqual(['p:needs'])
    expect(keys('finished')).toEqual(['p:fresh'])
    expect(keys('pinned')).toEqual(['p:pinned'])
  })

  test('the search finds a card by its name, its id, its agent app or its machine, in any letter case', () => {
    const hits = (typed: string) =>
      all
        .filter((c) => found(c, typed))
        .map((c) => c.key)
        .sort()
    expect(hits('release')).toEqual(['w:wwork'])
    expect(hits('TOWER')).toEqual(['w:wrest'])
    expect(hits('codex')).toEqual(['p:fresh', 'p:needs', 'p:pinned'])
    expect(hits('  ')).toHaveLength(5)
    // Each word by itself, in any order, and wherever it is said of the card
    expect(hits('page  fresh')).toEqual(['p:fresh'])
    expect(hits('fresh codex')).toEqual(['p:fresh'])
    expect(hits('fresh claude')).toEqual([])
    expect(hits('a chessboard')).toEqual([])
    // By its id, as a page is: its slug, or a workspace's key
    expect(hits('needs')).toEqual(['p:needs'])
    expect(hits('wrest')).toEqual(['w:wrest'])
  })
})

test('a workspace is not found by some letters of its key, which nobody is shown, and is by the whole of it, as a page is by a part of its id', () => {
  const key = 'wgffu6dgrzbnh5pmqzafy'
  const of = (id: string) => ({ id, title: 'Plan a week in Lisbon', app: 'Codex', machine: 'studio' })
  expect([found(of(key), 'qz'), found(of(key), key), found(of('lisbon-qz'), 'qz')]).toEqual([false, true, true])
})

describe('the order', () => {
  const a = page('a', { title: 'Alpha', updatedAt: NOW - 50 * MIN })
  const b = page('b', { title: 'Bravo', updatedAt: NOW - 10 * MIN, pinned: true })
  const c = page('c', { title: 'Charlie', updatedAt: NOW - 30 * MIN, call })
  const w = ws('w', { title: 'Delta', facts: working, updatedAt: NOW - 40 * MIN })
  const e = page('e', { title: 'Echo', updatedAt: NOW - 5 * MIN })
  const all = cards([a, b, c, e], [w])
  const titles = (list: GridCard[]) => list.map((x) => x.title)

  test('the pinned lead in every order, and with Working and Needs you first, among them and among the rest the cards that need the person come first, then those at work, then the others, each in the chosen order', () => {
    expect(titles(sorted(all, 'newest', true))).toEqual(['Bravo', 'Charlie', 'Delta', 'Echo', 'Alpha'])
    expect(titles(sorted(all, 'oldest', true))).toEqual(['Bravo', 'Charlie', 'Delta', 'Alpha', 'Echo'])
    expect(titles(sorted(all, 'az', true))).toEqual(['Bravo', 'Charlie', 'Delta', 'Alpha', 'Echo'])
    expect(titles(sorted(all, 'za', true))).toEqual(['Bravo', 'Charlie', 'Delta', 'Echo', 'Alpha'])
    // A pinned card that needs the person leads the pinned
    const pinnedCall = cards([a, b, { ...c, pinned: true }, e], [w])
    expect(titles(sorted(pinnedCall, 'newest', true))).toEqual(['Charlie', 'Bravo', 'Delta', 'Echo', 'Alpha'])
  })

  test('with that switched off, the pinned lead and every card is in the chosen order alone', () => {
    expect(titles(sorted(all, 'newest', false))).toEqual(['Bravo', 'Echo', 'Charlie', 'Delta', 'Alpha'])
    expect(titles(sorted(all, 'oldest', false))).toEqual(['Bravo', 'Alpha', 'Delta', 'Charlie', 'Echo'])
    expect(titles(sorted(all, 'az', false))).toEqual(['Bravo', 'Alpha', 'Charlie', 'Delta', 'Echo'])
    expect(titles(sorted(all, 'za', false))).toEqual(['Bravo', 'Echo', 'Delta', 'Charlie', 'Alpha'])
  })

  test('numbers in names are in order as numbers', () => {
    const weeks = cards(
      ['Week 10', 'Week 2', 'Week 1', 'Version 1.10', 'Version 1.9'].map((title, i) => page(`w${i}`, { title })),
      [],
    )
    expect(titles(sorted(weeks, 'az', false))).toEqual(['Version 1.9', 'Version 1.10', 'Week 1', 'Week 2', 'Week 10'])
    expect(titles(sorted(weeks, 'za', false))).toEqual(['Week 10', 'Week 2', 'Week 1', 'Version 1.10', 'Version 1.9'])
  })

  test('once drawn, a card stays where it is when its agent finishes, and a new card goes first after the pinned without moving another', () => {
    const drawn = arranged(all, null, 'newest', true)
    expect(titles(drawn.cards)).toEqual(['Bravo', 'Charlie', 'Delta', 'Echo', 'Alpha'])
    // The workspace finishes and the call is answered: sorted afresh they would move, and held they do not
    const later = cards([a, b, { ...c, call: null }, e], [{ ...w, facts: facts(), updatedAt: NOW }])
    expect(titles(sorted(later, 'newest', true))).toEqual(['Bravo', 'Delta', 'Echo', 'Charlie', 'Alpha'])
    const held = arranged(later, drawn.order, 'newest', true)
    expect(titles(held.cards)).toEqual(['Bravo', 'Charlie', 'Delta', 'Echo', 'Alpha'])
    // A card that was not there goes first among the rest, the pinned still lead, and the others keep their places
    const more = arranged([...later, ...cards([page('f', { title: 'Foxtrot' })], [])], held.order, 'newest', true)
    expect(titles(more.cards)).toEqual(['Bravo', 'Foxtrot', 'Charlie', 'Delta', 'Echo', 'Alpha'])
    // A new pinned card goes first of all
    const pinnedToo = arranged([...later, ...cards([page('g', { title: 'Golf', pinned: true })], [])], held.order, 'newest', true)
    expect(titles(pinnedToo.cards)).toEqual(['Golf', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Alpha'])
    // One that left, as a card leaves a filter, has its place again when it is back
    const without = arranged(
      later.filter((x) => x.title !== 'Bravo'),
      more.order,
      'newest',
      true,
    )
    expect(titles(without.cards)).toEqual(['Charlie', 'Delta', 'Echo', 'Alpha'])
    expect(titles(arranged(later, without.order, 'newest', true).cards)).toEqual(['Bravo', 'Charlie', 'Delta', 'Echo', 'Alpha'])
  })

  test('what this browser kept of the switch is read as it was kept, and anything else is the default', () => {
    expect([liveFirstKept(null), liveFirstKept('on'), liveFirstKept('off')]).toEqual([true, true, false])
  })
})

describe('the arrows among the cards', () => {
  // Four columns of three rows, the last row with two cards
  const boxes: Box[] = Array.from({ length: 10 }, (_, i) => ({ left: 40 + (i % 4) * 340, top: 120 + Math.floor(i / 4) * 280, width: 320, height: 250 }))

  test('left and right go to the card before and after, and stop at the ends', () => {
    expect(stepFrom(boxes, 5, 'ArrowRight')).toBe(6)
    expect(stepFrom(boxes, 5, 'ArrowLeft')).toBe(4)
    // From the end of a row, right goes on to the next row
    expect(stepFrom(boxes, 3, 'ArrowRight')).toBe(4)
    expect(stepFrom(boxes, 0, 'ArrowLeft')).toBeNull()
    expect(stepFrom(boxes, 9, 'ArrowRight')).toBeNull()
  })

  test('up and down go to the card of the next row that is nearest above or below', () => {
    expect(stepFrom(boxes, 1, 'ArrowDown')).toBe(5)
    expect(stepFrom(boxes, 5, 'ArrowUp')).toBe(1)
    expect(stepFrom(boxes, 5, 'ArrowDown')).toBe(9)
    // Where the row below is short, the nearest card of it
    expect(stepFrom(boxes, 7, 'ArrowDown')).toBe(9)
    expect(stepFrom(boxes, 2, 'ArrowUp')).toBeNull()
    expect(stepFrom(boxes, 8, 'ArrowDown')).toBeNull()
  })
})

describe('the arrows, measuring only the cards between', () => {
  test('go where they go with every card measured, from every card of grids of every width', () => {
    for (let count = 1; count <= 23; count++)
      for (let across = 1; across <= 6; across++) {
        const boxes: Box[] = Array.from({ length: count }, (_, i) => ({
          left: 40 + (i % across) * 340,
          top: 120 + Math.floor(i / across) * 280,
          width: 320,
          height: 250,
        }))
        for (let at = 0; at < count; at++)
          for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] as const) {
            let measured = 0
            const to = stepAmong(count, at, key, (i) => {
              measured++
              return boxes[i]!
            })
            expect([count, across, at, key, to]).toEqual([count, across, at, key, stepFrom(boxes, at, key)])
            // The rest of its row, the row it goes to, and the first of the one after
            expect(measured).toBeLessThanOrEqual(2 * across + 1)
          }
      }
    expect(stepAmong(3, -1, 'ArrowRight', () => ({ left: 0, top: 0, width: 1, height: 1 }))).toBeNull()
  })
})

describe('the cards as they were', () => {
  const said = (over: { pages?: PageCardRow[]; spaces?: WorkspaceCardRow[]; now?: number } = {}) =>
    cardsOf(
      over.pages ?? [page('a'), page('b', { work: { turn: { since: NOW - MIN, endedAt: null }, machineSeenAt: NOW, stoppedAt: null } } as never), page('f')],
      over.spaces ?? [ws('wa', { face: { slug: 'f', title: 'Page f', version: 1 } }), ws('wb')],
      NO_SCREENS,
      over.now ?? NOW,
      { since: NOW - HOUR, at: {} },
    )

  test('are the very ones they were while they say the same, however often the backend says them, and so is the whole list', () => {
    const before = sameCards([], said())
    const after = sameCards(before, said())
    expect(after).toBe(before)
    // With the time gone on, and nothing standing otherwise for it
    expect(sameCards(before, said({ now: NOW + 5_000 }))).toBe(before)
  })

  test('one that says something else is another, and the rest are the ones they were', () => {
    const before = sameCards([], said())
    const pages = [page('a', { title: 'Another name' }), page('b', { pending: 3 }), page('f', { version: 2 })]
    const after = sameCards(before, said({ pages }))
    expect(after).not.toBe(before)
    const kept = after.filter((c) => before.includes(c)).map((c) => c.key)
    expect(kept).toEqual(['w:wb'])
    expect(after.find((c) => c.id === 'a')?.title ?? after.find((c) => c.title === 'Another name')?.title).toBe('Another name')
  })

  describe('one that differs in a single thing is another, whichever that is', () => {
    const call = { id: 'c1', sentence: 'Which week?', at: NOW, framed: false }
    const cards = said({
      pages: [page('a', { call, workspace: 'wb', session: { harness: 'codex', id: 's1' } } as never), page('f')],
      spaces: [ws('wa', { face: { slug: 'f', title: 'Page f', version: 1 }, call } as never), ws('wb', { said: { text: 'Done.', at: NOW } } as never)],
    })
    const other = (v: unknown): unknown =>
      typeof v === 'boolean'
        ? !v
        : typeof v === 'number'
          ? v + 1
          : typeof v === 'string'
            ? `${v}, and more`
            : Array.isArray(v)
              ? [...v, 'One more line']
              : 'something'
    /** Within what a card was made from, only what the card and its grid go by: the rest says nothing that a field of the card does not. */
    const within: Record<string, string[]> = {
      picture: ['id', 'title', 'version'],
      call: ['id'],
      workspace: ['face.slug'],
      page: ['id', 'version', 'face', 'workspace', 'session.harness', 'session.id'],
    }
    const changed = (o: Record<string, unknown>, [at, ...rest]: string[]): Record<string, unknown> => ({
      ...o,
      [at!]: rest.length ? changed(o[at!] as Record<string, unknown>, rest) : other(o[at!]),
    })
    const things = Object.keys(cards[0]!)
      .filter((k) => k !== 'key')
      .flatMap((k) => within[k]?.map((path) => `${k}.${path}`) ?? [k])
    test.each(things)('its %s', (thing) => {
      const [field] = thing.split('.') as [keyof GridCard]
      const has = cards.filter((c) => !within[field] || (c[field] !== null && (thing !== 'workspace.face.slug' || c.workspace?.face)))
      expect(has.length).toBeGreaterThan(0)
      for (const c of has) {
        const now = changed(c as never, thing.split('.')) as never as GridCard
        expect(sameCards([c], [now])[0]).toBe(now)
        // And one that differs in nothing is the one it was
        expect(sameCards([c], [{ ...c }])[0]).toBe(c)
      }
    })

    // The oldest of its lines goes as a new one comes: there are as many as before
    test('its words, where there are as many', () => {
      const c = { ...cards[0]!, words: ['One', 'Two', 'Three', 'Four'] }
      const now = { ...c, words: ['Two', 'Three', 'Four', 'Five'] }
      expect(sameCards([c], [now])[0]).toBe(now)
      expect(sameCards([c], [{ ...c, words: [...c.words] }])[0]).toBe(c)
    })
  })

  test('one that came or left makes another list of the same cards', () => {
    const before = sameCards([], said())
    const more = sameCards(before, said({ spaces: [ws('wa', { face: { slug: 'f', title: 'Page f', version: 1 } }), ws('wb'), ws('wc')] }))
    expect([more.length, before.every((c) => more.includes(c))]).toEqual([before.length + 1, true])
    const less = sameCards(more, said())
    expect([less.length, less.every((c) => more.includes(c)), less === more]).toEqual([before.length, true, false])
  })
})

describe('when a card stands otherwise by the time alone', () => {
  test('is when a page that was just put up is a card of its own, where its workspace shows none', () => {
    const put = page('new', { workspace: 'wa', version: 1, updatedAt: NOW - 3_000 } as never)
    const at = turnsAt([put, page('b')], [ws('wa', { facts: facts({ turn: { since: NOW - MIN, endedAt: null } }) })])
    expect(at.sort()).toEqual([NOW + 7_000, NOW - 5_000 + ALIVE.onlineMs])
    const cards = (now: number) =>
      cardsOf([put], [ws('wa', { facts: facts({ turn: { since: NOW - MIN, endedAt: null } }) })], NO_SCREENS, now, { since: NOW, at: {} }).length
    expect([cards(NOW + 6_999), cards(NOW + 7_000)]).toEqual([1, 2])
  })

  test('is when a machine with something at work on it has not been heard from for so long, each once', () => {
    const turn = { since: NOW - MIN, endedAt: null }
    const times = turnsAt(
      [
        page('a', { work: { turn, machineSeenAt: NOW - 5_000, stoppedAt: null } } as never),
        page('b', { work: { turn, machineSeenAt: NOW - 5_000, stoppedAt: null } } as never),
        page('c', { work: { turn: null, machineSeenAt: NOW - 7_000, stoppedAt: null } } as never),
      ],
      [ws('wa', { facts: facts({ turn }) }), ws('wb'), ws('wc', { facts: facts({ turn, machine: { seenAt: NOW - 9_000, off: false, revoked: false } }) })],
    )
    expect(times.sort()).toEqual([NOW - 9_000 + ALIVE.onlineMs, NOW - 5_000 + ALIVE.onlineMs])
  })

  test('and no card stands otherwise a moment before the first of those than it does now', () => {
    const turn = { since: NOW - MIN, endedAt: null }
    const pages = [page('a', { work: { turn, machineSeenAt: NOW - 5_000, stoppedAt: null } } as never), page('b')]
    const spaces = [
      ws('wa', { facts: facts({ turn }) }),
      ws('wb'),
      ws('wc', { facts: facts({ start: 'pending', machine: { seenAt: NOW - 20_000, off: false, revoked: false } }) }),
    ]
    const states = (now: number) =>
      cardsOf(pages, spaces, NO_SCREENS, now, { since: NOW - HOUR, at: {} }).map((c) => [c.key, c.state, c.sentence, c.mark, c.unseen])
    const first = Math.min(...turnsAt(pages, spaces))
    expect(states(first - 1)).toEqual(states(NOW))
    expect(states(first + 1)).not.toEqual(states(NOW))
    // And after the last of them, none ever does again
    const last = Math.max(...turnsAt(pages, spaces))
    expect(states(last + DAY)).toEqual(states(last + 1))
  })
})

describe('what the finder lists and the bar counts', () => {
  test('every workspace that is not archived, opening as itself, and every page that is no workspace’s face', () => {
    const listed = findable(
      [page('plan', { updatedAt: NOW - 2 * MIN }), page('other'), page('putting-up', { version: null, workspace: 'wb' })],
      [
        ws('wa', { title: 'Kitchen', face: { slug: 'plan', title: 'Page plan', version: 1 }, updatedAt: NOW - 30 * MIN }),
        ws('wb', { title: 'Notes', via: 't3' }),
        ws('wold', { archivedAt: NOW - DAY }),
      ],
    )
    expect(listed.map((x) => [x.title, x.href]).sort()).toEqual([
      ['Kitchen', '/w/wa'],
      ['Notes', '/w/wb'],
      ['Page other', '/p/other'],
    ])
    // A workspace is as new as its page
    expect(listed.find((x) => x.slug === 'wa')).toMatchObject({ app: 'Claude Code', machine: 'studio', updatedAt: NOW - 2 * MIN })
    // Without workspaces it is every page
    expect(findable([page('plan'), page('draft', { version: null })], undefined).map((x) => x.href)).toEqual(['/p/plan', '/p/draft'])
  })
})
