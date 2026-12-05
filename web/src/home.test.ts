// The home in a stand-in browser with a stand-in backend. What it must get right: one answer has
// one place, so a choice on a workspace's page is only pointed to while a question with no place
// on a page is answered on its card with the agent's own answers; a workspace dropped on a screen
// is shown there by its page; P pins and E archives with a way back; and a paired screen is shown
// what is going on with nothing to start.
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
  useConvex: () => ({ query: async (fn: unknown) => data[getFunctionName(fn as never)] ?? {} }),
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
// The pictures of pages, and the film's things, have tests of their own
vi.mock('./preview', () => ({ Preview: () => null }))
vi.mock('./film/tiles', () => ({ drawTiles: () => new Promise(() => {}) }))
vi.mock('./welcome', () => ({ TourAsk: () => null, useTour: () => ({ known: true, done: true }) }))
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
const WHOLE = 'Translate the onboarding pages into Spanish, keeping the product names in English, and show me each page beside the English one'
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

let root: Root
let host: HTMLElement
async function shown(owner = true, more: string[] = []) {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.workspaces, TAKES.asks, TAKES.screens, TAKES.showOn, ...more])
  const { Home } = await import('./home')
  const { Toasts } = await import('./notifications')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement('div', null, createElement(Home, { owner, pages: [], displayId: 'd-here' }), createElement(Toasts))))
}
const card = (title: string) => [...host.querySelectorAll('.h-ask')].find((c) => c.textContent?.includes(title)) as HTMLElement
const buttons = (within: Element) => [...within.querySelectorAll('button')].map((b) => b.textContent?.trim())

beforeEach(() => {
  asked.length = 0
  went.length = 0
  answers = {}
  localStorage.clear()
  history.replaceState(null, '', '/')
  data = {
    'workspaces:list': [LOOKS, TIDY, CHAIR],
    'machines:list': [machine],
    'displays:screens': [screen({ id: 'd-here', name: 'This browser', here: true }), screen({ id: 'd-tv', name: 'Living room TV', kind: 'tv' })],
  }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the home', () => {
  test('a choice on its page is only pointed to, and a question with no place on a page is answered on its card', async () => {
    await shown()
    expect(host.querySelector('h1')!.textContent).toBe('One at work. Two need you.')
    const looks = card('Landing page, three looks')
    expect(looks.textContent).toContain('Claude Code is waiting on its page')
    expect(buttons(looks)).toEqual(['Open the page'])
    await act(async () => looks.querySelector('button')!.click())
    expect(went).toEqual(['/w/wlooksaaaaaaaaaaaaaa'])

    const tidy = card('Tidy the Downloads folder')
    expect(tidy.textContent).toContain('Codex asks')
    expect(tidy.textContent).toContain('They come to 4.1 GB.')
    expect(buttons(tidy)).toEqual(['Move them', 'Not now'])
    await act(async () => [...tidy.querySelectorAll('button')].find((b) => b.textContent === 'Move them')!.click())
    expect(asked.find((a) => a.name === 'workspaces:answer')!.args).toMatchObject({
      key: 'wtidyaaaaaaaaaaaaaaa',
      ask: 'ask1',
      choice: 'move',
      displayKey: 'display-key-0000000000',
      clientActionId: 'answer-ask1',
    })
    expect(tidy.textContent).toContain('Sent “Move them” to Codex.')
  })

  test('a workspace dropped on a screen is shown there by its page, and this browser takes no drop', async () => {
    await shown()
    const job = host.querySelector('.h-job[draggable="true"]') as HTMLElement
    expect(job.textContent).toContain('A chair for the reading nook')
    const drag = (type: string, on: Element) => {
      const e = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(e, 'dataTransfer', { value: { setData() {}, setDragImage() {}, effectAllowed: '', dropEffect: '' } })
      on.dispatchEvent(e)
      return e
    }
    await act(async () => void drag('dragstart', job))
    const tv = [...host.querySelectorAll('.h-side .h-dev')].find((d) => d.textContent?.includes('Living room TV'))!
    const here = [...host.querySelectorAll('.h-side .h-dev')].find((d) => d.textContent?.includes('This browser'))!
    expect(tv.className).toContain('is-candidate')
    expect(here.className).not.toContain('is-candidate')
    expect(drag('dragover', here).defaultPrevented).toBe(false)
    await act(async () => void drag('dragover', tv))
    expect(tv.textContent).toContain('Show it here')
    await act(async () => void drag('drop', tv))
    expect(asked.find((a) => a.name === 'displays:showOn')!.args).toEqual({ displayId: 'd-tv', slug: 'chair' })
    expect(tv.className).not.toContain('is-candidate')
  })

  test('P pins the row that has the keyboard, and E archives it with a way back', async () => {
    await shown()
    const row = host.querySelector('.h-wrow[data-key="wchairaaaaaaaaaaaaaa"]') as HTMLElement
    row.focus()
    await act(async () => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true })))
    expect(asked.at(-1)).toEqual({ name: 'workspaces:pin', args: { key: 'wchairaaaaaaaaaaaaaa' } })
    await act(async () => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true })))
    expect(asked.at(-1)).toEqual({ name: 'workspaces:archive', args: { key: 'wchairaaaaaaaaaaaaaa' } })
    // The site's own toast carries the way back
    const undo = host.querySelector('.toast--act') as HTMLElement
    expect(undo.textContent).toContain('Archived “A chair for the reading nook”.')
    await act(async () => undo.querySelector('button')!.click())
    expect(asked.at(-1)).toEqual({ name: 'workspaces:unarchive', args: { key: 'wchairaaaaaaaaaaaaaa' } })
  })

  test('a paired screen is shown what is going on, large, with nothing to start', async () => {
    await shown(false)
    expect(host.querySelector('.h-start')).toBeNull()
    expect(host.querySelector('.h-rail')).toBeNull()
    expect(host.querySelector('.h-tv h1')!.textContent).toBe('One at work. Two need you.')
    expect(host.querySelector('.h-tv-side')!.textContent).toContain('Its page is where you answer, here or on any screen.')
    expect(host.querySelectorAll('.h-tv button').length).toBe(0)
  })

  test('with nothing yet, the home asks what to make and shows the things It can be', async () => {
    data['workspaces:list'] = []
    await shown()
    expect(host.querySelector('h1')!.textContent).toBe('Nothing is running. What should we make?')
    expect(host.querySelector('.h-rail')).toBeNull()
    expect(host.querySelectorAll('.h-gal--big .h-thing').length).toBe(12)
  })

  test('a failed start says what happened in the workspace’s own words, starts again with the whole of what was asked, and says its files are not sent again', async () => {
    data['workspaces:list'] = [FAILED]
    data['machines:list'] = [TWO_APPS]
    data['workspaces:prompt'] = { prompt: WHOLE, files: [{ name: 'sketch.png', type: 'image/png', size: 4000 }] }
    answers['workspaces:start'] = { key: 'wagainaaaaaaaaaaaaaa' }
    await shown(true, [TAKES.startPrompt])
    const failed = card('Onboarding, in Spanish')
    expect(failed.textContent).toContain('Claude Code could not start')
    expect(failed.textContent).toContain('Claude Code started on studio and stopped with code 1 a second later, before it said anything through It.')
    expect(failed.textContent).toContain('The file sent with the first try, sketch.png, cannot be sent again.')
    expect(buttons(failed)).toEqual(['Try again', 'Start it with Codex instead'])
    await act(async () => [...failed.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!.click())
    expect(asked.find((a) => a.name === 'workspaces:start')!.args).toMatchObject({
      prompt: WHOLE,
      harness: 'claude-code',
      folder: '~/code/it-site',
      mode: 'auto',
    })
    expect(asked.find((a) => a.name === 'workspaces:archive')!.args).toEqual({ key: 'wfailaaaaaaaaaaaaaaa' })
    expect(went).toEqual(['/w/wagainaaaaaaaaaaaaaa'])
  })

  test('“Start it with … instead” opens the start box filled in with what was asked, and starts nothing', async () => {
    data['workspaces:list'] = [FAILED]
    data['machines:list'] = [TWO_APPS]
    data['workspaces:prompt'] = { prompt: WHOLE, files: [] }
    await shown(true, [TAKES.startPrompt])
    await act(async () => [...card('Onboarding, in Spanish').querySelectorAll('button')].find((b) => b.textContent === 'Start it with Codex instead')!.click())
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect((host.querySelector('.h-start textarea') as HTMLTextAreaElement).value).toBe(WHOLE)
    expect(host.querySelector('[data-picker="app"]')!.textContent).toContain('Codex')
    expect(asked.some((a) => a.name === 'workspaces:start')).toBe(false)
  })

  test('the rail’s foot says how many are archived, and opens them, each of which can be brought back', async () => {
    data['workspaces:archived'] = {
      count: 2,
      workspaces: [
        { ...CHAIR, key: 'woldaaaaaaaaaaaaaaaa', title: 'Tax documents, 2026', archivedAt: NOW - 3 * 86_400_000 },
        { ...LOOKS, key: 'wold2aaaaaaaaaaaaaaa', title: 'Evening chess', archivedAt: NOW - 86_400_000 },
      ],
      next: null,
    }
    await shown(true, [TAKES.archived])
    const foot = host.querySelector('.h-rail-arch') as HTMLButtonElement
    expect(foot.textContent).toBe('Archived 2')
    await act(async () => foot.click())
    const rail = host.querySelector('.h-rail') as HTMLElement
    expect(rail.getAttribute('aria-label')).toBe('Archived workspaces')
    const rows = [...rail.querySelectorAll('.h-wrow--arch')]
    expect(rows.map((r) => r.querySelector('.h-wrow-name')!.textContent)).toEqual(['Tax documents, 2026', 'Evening chess'])
    expect(rows[0]!.textContent).toContain('3 days ago · Claude Code')
    await act(async () => (rows[0]!.querySelector('.h-arch-back') as HTMLButtonElement).click())
    expect(asked.at(-1)).toEqual({ name: 'workspaces:unarchive', args: { key: 'woldaaaaaaaaaaaaaaaa' } })
    expect([...host.querySelectorAll('.toast')].map((t) => t.textContent)).toContain('“Tax documents, 2026” is back among your workspaces.')
    // And back to the workspaces
    await act(async () => (rail.querySelector('.h-back') as HTMLButtonElement).click())
    expect(host.querySelector('.h-rail')!.getAttribute('aria-label')).toBe('Workspaces')
  })

  test('Try again pressed twice makes one start, and pressed again after a lost answer is the same start, until it is refused for good', async () => {
    data['workspaces:list'] = [FAILED]
    data['machines:list'] = [TWO_APPS]
    data['workspaces:prompt'] = { prompt: WHOLE, files: [] }
    const { ConvexError } = await import('convex/values')
    let answer!: { ok: (v: unknown) => void; no: (e: unknown) => void }
    answers['workspaces:start'] = () =>
      new Promise((ok, no) => {
        answer = { ok, no }
      })
    await shown(true, [TAKES.startPrompt])
    const again = () => [...card('Onboarding, in Spanish').querySelectorAll('button')].find((b) => b.textContent === 'Try again') as HTMLButtonElement
    const starts = () => asked.filter((a) => a.name === 'workspaces:start')
    // Two presses before the first is answered
    await act(async () => {
      again().click()
      again().click()
    })
    expect(starts()).toHaveLength(1)
    expect(again().disabled).toBe(true)
    // The answer is lost on the way: pressed again, it is the same start
    await act(async () => answer.no(new Error('The connection was lost.')))
    await act(async () => again().click())
    expect(starts()).toHaveLength(2)
    expect(starts()[1]!.args.clientId).toBe(starts()[0]!.args.clientId)
    // Refused for good: what is pressed next is another start
    await act(async () => answer.no(new ConvexError({ code: 'invalid', message: 'No.' })))
    await act(async () => again().click())
    expect(starts()[2]!.args.clientId).not.toBe(starts()[0]!.args.clientId)
    await act(async () => answer.ok({ key: 'wagainaaaaaaaaaaaaaa' }))
    expect(went).toEqual(['/w/wagainaaaaaaaaaaaaaa'])
  })

  test('a card whose agent asked a question and works on offers Stop, and a card whose agent waits idle does not', async () => {
    const working = { ...TIDY, facts: { ...facts, turn: { since: NOW - 60_000, endedAt: null } } }
    data['workspaces:list'] = [working, LOOKS]
    await shown()
    const tidy = card('Tidy the Downloads folder')
    expect(buttons(tidy)).toEqual(['Move them', 'Not now', 'Stop'])
    await act(async () => [...tidy.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Stop')!.click())
    expect(asked.at(-1)).toEqual({ name: 'workspaces:stop', args: { key: 'wtidyaaaaaaaaaaaaaaa' } })
    // Waiting on its page with nothing running, and asking with nothing running: no Stop
    expect(buttons(card('Landing page, three looks'))).toEqual(['Open the page'])
  })
})
