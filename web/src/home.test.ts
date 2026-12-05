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
vi.mock('convex/react', () => ({
  useConvex: () => ({ query: async () => ({}) }),
  useMutation: (fn: unknown) => async (args: Record<string, unknown>) => {
    asked.push({ name: getFunctionName(fn as never), args })
    return { stopping: true }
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
async function shown(owner = true) {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.workspaces, TAKES.asks, TAKES.screens, TAKES.showOn])
  const { Home, UndoToast } = await import('./home')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement('div', null, createElement(Home, { owner, pages: [], displayId: 'd-here' }), createElement(UndoToast))))
}
const card = (title: string) => [...host.querySelectorAll('.h-ask')].find((c) => c.textContent?.includes(title)) as HTMLElement
const buttons = (within: Element) => [...within.querySelectorAll('button')].map((b) => b.textContent?.trim())

beforeEach(() => {
  asked.length = 0
  went.length = 0
  localStorage.clear()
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
    const undo = host.querySelector('.h-undo') as HTMLElement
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
})
